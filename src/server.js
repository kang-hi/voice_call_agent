// 웹훅 서버. Node 기본 http만 사용 (설치할 라이브러리 없음).
//
// 한국AI통신 → 우리 서버
//   POST /voice          전화가 오면 (번호 라우팅 webhookUrl)          → VoiceML 응답
//   POST /voice/step     키패드 입력 (Gather action)                    → VoiceML 응답
//   POST /sms            문자 수신 등 계정 웹훅 (message.received 등)    → 답장 발송
//   POST /status         통화 상태 콜백 (기록만)
// 운영
//   POST /cron/daily-report   매일 아침 사장님 리포트 (헤더 x-cron-secret)
//   GET  /health
// 시뮬레이터 (SIMULATOR=1일 때만)
//   GET  /               전화·문자 시뮬레이터 화면
//   /sim/*               시뮬레이터가 '한국AI통신 역할'로 서명된 웹훅을 우리 서버에 보내는 통로

import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { handleVoice } from "./call-flow.js";
import { handleSms } from "./sms-flow.js";
import { sendDailyReport } from "./notify.js";
import { isFreshTimestamp, signWebhook, verifyWebhook } from "./koreaaitel.js";
import { isOpenNow } from "./schedule.js";
import { adminRoutes } from "./admin.js";

const SIM_HTML = fileURLToPath(new URL("../public/simulator.html", import.meta.url));

/**
 * ctx = { cfg, store, client, publicUrl, signingSecret, now(), simulator, cronSecret }
 */
export function createApp(ctx) {
  const log = ctx.log ?? (() => {});

  return createServer(async (req, res) => {
    const url = new URL(req.url, "http://local");
    const send = (status, body, type = "text/plain; charset=utf-8") => {
      res.writeHead(status, { "Content-Type": type, "X-Content-Type-Options": "nosniff", ...(send.headers ?? {}) });
      res.end(body);
    };
    try {
      const raw = req.method === "POST" || req.method === "PUT" ? await readBody(req) : "";

      // ── 한국AI통신에서 오는 웹훅: 반드시 서명 확인 ──
      if (req.method === "POST" && ["/voice", "/voice/step", "/sms", "/status"].includes(url.pathname)) {
        const params = Object.fromEntries(new URLSearchParams(raw));
        const fullUrl = ctx.publicUrl + req.url; // 서명은 '등록한 공개 주소' 기준 (프록시 뒤에서도 맞게)
        if (!verifyWebhook({ url: fullUrl, params, signature: req.headers["x-signature"], signingSecret: ctx.signingSecret })) {
          log("서명 불일치 — 거절", url.pathname);
          return send(401, "invalid signature");
        }
        // 문자·상태 웹훅은 Timestamp가 서명돼 있으니 오래된 재전송을 거른다 (VoiceML은 Timestamp 없음)
        if ((url.pathname === "/sms" || url.pathname === "/status") && !isFreshTimestamp(params.Timestamp, ctx.now())) {
          log("오래된 웹훅 — 거절", params.Timestamp);
          return send(401, "stale timestamp");
        }

        if (url.pathname.startsWith("/voice")) {
          const query = Object.fromEntries(url.searchParams);
          if (url.pathname === "/voice") query.step = "start";
          log("전화", params.From, query.step, params.Digits ?? "");
          return send(200, await handleVoice(ctx, query, params), "application/xml; charset=utf-8");
        }
        if (url.pathname === "/sms") {
          // 계정 웹훅에는 발송 결과(sent/failed)도 오므로 '받은 문자'만 처리
          if (params.Status === "received" && params.Direction === "inbound") {
            log("문자 수신", params.From, params.Body);
            // 답장이 실패해도 204로 받고 장애로 기록 (같은 문자에 대해 재시도가 와서 두 번 처리되지 않게)
            await handleSms(ctx, { from: params.From, body: params.Body }).catch((e) => ctx.reportError?.("문자 응대", e));
          } else if (params.Status === "failed") {
            log("문자 발송 실패", params.To, params.FailureCode, params.FailureMessage);
          }
          return send(204, "");
        }
        log("통화 상태", params.CallId, params.CallStatus);
        return send(204, "");
      }

      if (req.method === "POST" && url.pathname === "/cron/daily-report") {
        if (!ctx.cronSecret || req.headers["x-cron-secret"] !== ctx.cronSecret) return send(401, "unauthorized");
        return send(200, await sendDailyReport(ctx));
      }
      if (url.pathname === "/health") return send(200, "ok");
      if (await adminRoutes(ctx, req, url, raw, send)) return;

      if (ctx.simulator) return simulatorRoutes(ctx, req, url, raw, send);
      return send(404, "not found");
    } catch (e) {
      ctx.reportError ? ctx.reportError(`요청 ${url.pathname}`, e) : log("오류", e.stack ?? e);
      // VoiceML 요청에서 오류가 나도 손님이 침묵 속에 있지 않게 안내 후 종료
      if (url.pathname.startsWith("/voice")) {
        return send(200, `<?xml version="1.0" encoding="UTF-8"?><Response><Say language="ko">죄송해요. 잠시 문제가 생겼어요. 문자로 예약이라고 보내 주세요.</Say><Hangup/></Response>`, "application/xml; charset=utf-8");
      }
      return send(500, "error");
    }
  });
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on("data", (c) => {
      size += c.length;
      if (size > 1_000_000) { reject(new Error("요청이 너무 커요")); req.destroy(); }
      chunks.push(c);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

// ─────────────────────────────────────────────
// 시뮬레이터: 브라우저가 이 통로로 요청하면, 서버가 '한국AI통신이 보내는 것과 같은'
// 서명된 form 웹훅을 자기 자신(/voice, /sms)에 보낸다. 서명 검증 코드까지 실제처럼 거친다.
// ─────────────────────────────────────────────
async function simulatorRoutes(ctx, req, url, raw, send) {
  const json = (o) => send(200, JSON.stringify(o), "application/json; charset=utf-8");
  const body = raw ? JSON.parse(raw) : {};
  const selfBase = `http://127.0.0.1:${req.socket.localPort}`;

  const postSigned = async (fullUrl, params) => {
    const path = fullUrl.slice(ctx.publicUrl.length);
    const r = await fetch(selfBase + path, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", "X-Signature": signWebhook(fullUrl, params, ctx.signingSecret) },
      body: new URLSearchParams(params),
    });
    return { status: r.status, text: await r.text() };
  };

  if (req.method === "GET" && url.pathname === "/") return send(200, readFileSync(SIM_HTML, "utf8"), "text/html; charset=utf-8");

  if (req.method === "GET" && url.pathname === "/sim/state") {
    return json({
      business: { name: ctx.cfg.name, phoneNumber: ctx.cfg.phoneNumber, ownerPhone: ctx.cfg.ownerPhone, services: ctx.cfg.services },
      now: ctx.now().toISOString(),
      open: isOpenNow(ctx.cfg, ctx.now()),
      reservations: ctx.store.reservations,
      ownerQueue: ctx.store.data.ownerQueue,
      outbox: ctx.client.outbox,
      dryRun: ctx.client.dryRun,
    });
  }

  // 전화 걸기 / 키패드 입력: VoiceML 응답(XML)을 그대로 돌려준다
  if (req.method === "POST" && url.pathname === "/sim/voice") {
    const fullUrl = body.url ?? `${ctx.publicUrl}/voice`;
    if (!fullUrl.startsWith(ctx.publicUrl)) return send(400, "bad url");
    const params = { CallId: body.callId, From: body.from, To: ctx.cfg.phoneNumber, Direction: "inbound" };
    if (!body.url) Object.assign(params, { AccountId: "AC-sim", CallStatus: "in-progress" });
    if (body.digits !== undefined) params.Digits = body.digits;
    const at0 = new Date().toISOString();
    const r = await postSigned(fullUrl, params);
    return json({ ...r, at0, at1: new Date().toISOString() });
  }

  // 손님이 문자를 보냄 → message.received 웹훅
  if (req.method === "POST" && url.pathname === "/sim/sms") {
    const params = {
      MessageId: "SM-sim-" + Date.now(), AccountId: "AC-sim", From: body.from, To: ctx.cfg.phoneNumber,
      Direction: "inbound", Type: "sms", Status: "received", Body: body.text, Timestamp: ctx.now().toISOString(), NumMedia: "0",
    };
    const at0 = new Date().toISOString(); // 화면 정렬용: 브라우저 시계 대신 서버 시계
    return json({ ...(await postSigned(`${ctx.publicUrl}/sms`, params)), at0 });
  }

  // 서명 검증이 실제로 막는지 보여 주는 버튼: 서명 없이 보내 보기
  if (req.method === "POST" && url.pathname === "/sim/forged") {
    const r = await fetch(`${selfBase}/sms`, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded", "X-Signature": "forged" }, body: "From=01000000000&Body=hi&Status=received&Direction=inbound" });
    return json({ status: r.status, text: await r.text() });
  }

  if (req.method === "POST" && url.pathname === "/sim/clock") {
    ctx.setClock(body.now ? new Date(body.now) : null);
    return json({ now: ctx.now().toISOString() });
  }
  if (req.method === "POST" && url.pathname === "/sim/report") return json({ text: await sendDailyReport(ctx) });
  if (req.method === "POST" && url.pathname === "/sim/reset") {
    ctx.store.reset();
    ctx.client.outbox.length = 0;
    return json({ ok: true });
  }
  return send(404, "not found");
}
