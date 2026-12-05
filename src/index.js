// 실행 진입점: 환경변수 → 설정·저장소·API 연결 → 서버 시작 (+ AI 음성 에이전트, 예약 작업).
//   npm start        실제 운영 (한국AI통신 키가 있으면 진짜로 발송)
//   npm run sim      시뮬레이터 (http://localhost:3000)

import { join } from "node:path";
import { loadConfig, validateConfig } from "./config.js";
import { Store } from "./store.js";
import { KoreaAITelClient } from "./koreaaitel.js";
import { createApp } from "./server.js";
import { startScheduler } from "./scheduler.js";

export function buildContext(env = process.env) {
  const simulator = env.SIMULATOR === "1";
  const fileCfg = loadConfig(env.BUSINESS_CONFIG ?? "config/business.json");
  const port = Number(env.PORT ?? 3000);
  const publicUrl = (env.PUBLIC_URL ?? `http://localhost:${port}`).replace(/\/$/, "");
  const store = new Store(join(env.DATA_DIR ?? "data", simulator ? "sim.db" : "store.db"));

  // 관리 화면에서 고친 설정이 있으면 그것을, 없으면 설정 파일을 쓴다
  let cfg = fileCfg;
  const saved = store.getSetting("business");
  if (saved) {
    try { cfg = validateConfig(saved); } catch (e) { console.error("저장된 설정이 잘못돼 설정 파일을 씁니다:", e.message); }
  }

  // 시뮬레이터는 실제 키를 쓰지 않는다 — 실수로 진짜 문자가 나가지 않게
  const client = new KoreaAITelClient(simulator ? {} : { apiKey: env.KOREAAITEL_API_KEY, accountId: env.KOREAAITEL_ACCOUNT_ID, baseUrl: env.KOREAAITEL_BASE_URL });

  const signingSecret = env.KOREAAITEL_WEBHOOK_SIGNING_SECRET ?? (simulator ? "sim-local-secret" : undefined);
  if (!signingSecret) throw new Error("KOREAAITEL_WEBHOOK_SIGNING_SECRET(웹훅 서명 키)가 필요해요. 대시보드 > 개발자 > 웹훅에서 확인하세요.");

  let clockOffset = 0;
  let lastAlertAt = 0;
  const ctx = {
    get cfg() { return cfg; },
    setCfg(next) {
      cfg = validateConfig(structuredClone(next));
      store.setSetting("business", cfg);
      return cfg;
    },
    resetCfg() {
      cfg = fileCfg;
      store.db.prepare("delete from settings where key = 'business'").run();
    },
    store,
    client,
    publicUrl,
    port,
    signingSecret,
    simulator,
    voiceMode: env.VOICE_MODE === "ai" ? "ai" : "keypad",
    adminPassword: env.ADMIN_PASSWORD ?? (simulator ? "admin" : undefined),
    cronSecret: env.CRON_SECRET,
    now: () => new Date(Date.now() + clockOffset),
    setClock: (d) => { clockOffset = d ? d.getTime() - Date.now() : 0; },
    log: (...a) => console.log(new Date().toISOString(), ...a),
    /**
     * 장애 기록 + 사장님께 알림(1시간에 한 번까지). 문자 API 자체가 고장이면 알림도 실패하므로
     * 관리 화면의 '최근 오류'와 서버 기록(/health)에도 남긴다.
     */
    reportError(where, err) {
      const msg = `${where}: ${err?.message ?? err}`;
      console.error(new Date().toISOString(), "오류", msg);
      store.addLog("error", { where, message: String(err?.message ?? err) }, ctx.now());
      if (simulator || !cfg.ownerPhone || Date.now() - lastAlertAt < 60 * 60 * 1000) return;
      lastAlertAt = Date.now();
      client.sendMessage({ to: cfg.ownerPhone, from: cfg.phoneNumber, body: `[예약 에이전트 장애] ${msg}`.slice(0, 1000) }).catch(() => {});
    },
  };
  return ctx;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const ctx = buildContext();
  createApp(ctx).listen(ctx.port, () => {
    console.log(`\n${ctx.cfg.name} 예약 에이전트 실행 중`);
    console.log(ctx.simulator ? `시뮬레이터: http://localhost:${ctx.port}` : `웹훅 주소: ${ctx.publicUrl}/voice (전화), ${ctx.publicUrl}/sms (문자)`);
    console.log(`관리 화면: ${ctx.publicUrl}/admin${ctx.adminPassword ? "" : " (ADMIN_PASSWORD를 넣어야 열려요)"}`);
    console.log(ctx.client.dryRun ? "발송 모드: 드라이런 (실제로 보내지 않음)" : "발송 모드: 실제 발송");
    console.log(`전화 응대: ${ctx.voiceMode === "ai" ? "AI 음성" : "키패드(VoiceML)"}\n`);
  });
  if (!ctx.simulator) startScheduler(ctx);
  if (ctx.voiceMode === "ai" && !ctx.simulator) {
    const { startAiAgent } = await import("./ai-agent.js");
    startAiAgent(ctx).catch((e) => ctx.reportError("AI 음성 에이전트", e));
  }
}
