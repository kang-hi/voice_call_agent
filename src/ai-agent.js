// AI 음성 예약 모드 (VOICE_MODE=ai) — 한국AI통신 SDK + OpenAI Realtime(음성↔음성).
// 손님이 말로 "내일 오후에 커트 되나요?" 하면 모델이 ai-tools.js의 도구로 빈 시간을 찾고 예약한다.
//
// 필요한 환경변수: KOREAAITEL_API_KEY, KOREAAITEL_ACCOUNT_ID, OPENAI_API_KEY
// 이 모드에선 번호를 웹훅(VoiceML)에 연결하지 않는다 — SDK가 번호의 통화를 직접 받는다.
// 문자(/sms)·관리 화면·예약 작업은 같은 서버에서 그대로 돈다.

import { ClawOpsAgent, OpenAIRealtime, BuiltinTool } from "@koreaaitel/sdk/agent";
import { TOOL_DEFS, runTool, systemPrompt } from "./ai-tools.js";

export async function startAiAgent(ctx) {
  const missing = ["KOREAAITEL_API_KEY", "KOREAAITEL_ACCOUNT_ID", "OPENAI_API_KEY"].filter((k) => !process.env[k]);
  if (missing.length) throw new Error(`AI 음성 모드에 필요한 환경변수가 없어요: ${missing.join(", ")}`);

  const agent = new ClawOpsAgent({
    from: ctx.cfg.phoneNumber,
    session: new OpenAIRealtime({
      systemPrompt: systemPrompt(ctx.cfg),
      // 기본은 SDK 기본 모델. 비용을 줄이려면 OPENAI_REALTIME_MODEL=gpt-realtime-2.1-mini (약 1/3 가격, docs/COSTS.md)
      ...(process.env.OPENAI_REALTIME_MODEL ? { model: process.env.OPENAI_REALTIME_MODEL } : {}),
      voice: "marin",
      language: "ko",
      transcriptionPrompt: `${ctx.cfg.name}, 예약, 취소, 변경, ${ctx.cfg.services.map((s) => s.name).join(", ")}`,
    }),
    // 내장 '통화 전환'은 모델이 아무 번호로나 넘길 수 있어서 끈다. 직원 연결은 connect_staff(설정한 번호만)로.
    builtinTools: [BuiltinTool.HANG_UP],
  });

  // SDK는 도구 핸들러에 '어느 통화인지'를 넘기지 않는다 → 통화 시작·끝에서 지금 통화를 기억해 둔다.
  // 한 번호에 동시 통화가 2건 이상이면 누가 누군지 구분할 수 없으므로, 그때는 번호가 필요한 도구가 거절된다.
  const active = new Map(); // callId → CallSession
  const current = () => (active.size === 1 ? [...active.values()][0] : null);

  agent.on("call_start", (call) => {
    active.set(call.callId, call);
    ctx.store.addLog("ai_call", { event: "start", from: call.fromNumber, callId: call.callId }, ctx.now());
    ctx.log("AI 통화 시작", call.fromNumber);
  });
  agent.on("call_end", (call) => {
    active.delete(call.callId);
    ctx.store.addLog("ai_call", { event: "end", callId: call.callId, seconds: call.endedDuration ?? call.duration }, ctx.now());
  });
  agent.on("call_failed", (call, err) => {
    if (call?.callId) active.delete(call.callId);
    ctx.reportError("AI 통화 실패", err ?? "알 수 없음");
  });

  for (const def of TOOL_DEFS) {
    agent.tool({
      ...def,
      handler: async (args) => {
        const call = current();
        const info = call
          ? { from: call.fromNumber, transfer: (to) => call.transfer(to, { mode: "blind" }) }
          : { from: null };
        try {
          return await runTool(ctx, info, def.name, args);
        } catch (e) {
          ctx.reportError(`AI 도구 ${def.name}`, e);
          return { ok: false, message: "잠시 문제가 생겼어요. 사장님께 전해 드린다고 안내해 주세요." };
        }
      },
    });
  }

  ctx.log(`AI 음성 에이전트 대기 중 (${ctx.cfg.phoneNumber})`);
  await agent.serve();
}
