// 실행 진입점: 환경변수 → 설정·저장소·API 연결 → 서버 시작.
//   npm start        실제 운영 (한국AI통신 키가 있으면 진짜로 발송)
//   npm run sim      시뮬레이터 (http://localhost:3000)

import { join } from "node:path";
import { loadConfig } from "./config.js";
import { Store } from "./store.js";
import { KoreaAITelClient } from "./koreaaitel.js";
import { createApp } from "./server.js";

export function buildContext(env = process.env) {
  const cfg = loadConfig(env.BUSINESS_CONFIG ?? "config/business.json");
  const simulator = env.SIMULATOR === "1";
  const port = Number(env.PORT ?? 3000);
  const publicUrl = (env.PUBLIC_URL ?? `http://localhost:${port}`).replace(/\/$/, "");

  // 시뮬레이터는 실제 키를 쓰지 않는다 — 실수로 진짜 문자가 나가지 않게
  const client = new KoreaAITelClient(simulator ? {} : { apiKey: env.KOREAAITEL_API_KEY, accountId: env.KOREAAITEL_ACCOUNT_ID, baseUrl: env.KOREAAITEL_BASE_URL });

  const signingSecret = env.KOREAAITEL_WEBHOOK_SIGNING_SECRET ?? (simulator ? "sim-local-secret" : undefined);
  if (!signingSecret) throw new Error("KOREAAITEL_WEBHOOK_SIGNING_SECRET(웹훅 서명 키)가 필요해요. 대시보드 > 개발자 > 웹훅에서 확인하세요.");

  let clockOffset = 0;
  const ctx = {
    cfg,
    store: new Store(join(env.DATA_DIR ?? "data", simulator ? "sim.json" : "store.json")),
    client,
    publicUrl,
    port,
    signingSecret,
    simulator,
    cronSecret: env.CRON_SECRET,
    now: () => new Date(Date.now() + clockOffset),
    setClock: (d) => { clockOffset = d ? d.getTime() - Date.now() : 0; },
    log: (...a) => console.log(new Date().toISOString(), ...a),
  };
  return ctx;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const ctx = buildContext();
  createApp(ctx).listen(ctx.port, () => {
    console.log(`\n${ctx.cfg.name} 예약 에이전트 실행 중`);
    console.log(ctx.simulator ? `시뮬레이터: http://localhost:${ctx.port}` : `웹훅 주소: ${ctx.publicUrl}/voice (전화), ${ctx.publicUrl}/sms (문자)`);
    console.log(ctx.client.dryRun ? "발송 모드: 드라이런 (실제로 보내지 않음)\n" : "발송 모드: 실제 발송\n");
  });
}
