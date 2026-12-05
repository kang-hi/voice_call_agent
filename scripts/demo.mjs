// 터미널 데모: 실제 번호 없이 '밤 10시 반에 걸려 온 예약 전화 → 확인 문자 → 문자로 변경·FAQ → 다음 날 아침 리포트'를 재생한다.
//   npm run demo
// 서버를 진짜로 띄우고, 한국AI통신과 같은 형식의 '서명된 웹훅'을 보내 전부 실제 코드 경로로 돈다.

import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildContext } from "../src/index.js";
import { createApp } from "../src/server.js";
import { simulateCall, simulateSms } from "../src/sim-phone.js";

const C = { dim: "\x1b[2m", bold: "\x1b[1m", cyan: "\x1b[36m", yellow: "\x1b[33m", green: "\x1b[32m", magenta: "\x1b[35m", reset: "\x1b[0m" };
const color = process.stdout.isTTY ? C : Object.fromEntries(Object.keys(C).map((k) => [k, ""]));
const title = (t) => console.log(`\n${color.bold}━━ ${t} ━━${color.reset}`);
const pause = (ms) => new Promise((r) => setTimeout(r, process.env.FAST ? 0 : ms));

const ctx = buildContext({ ...process.env, SIMULATOR: "1", DATA_DIR: mkdtempSync(join(tmpdir(), "rsv-demo-")), PORT: "0" });
ctx.log = () => {};
const server = createApp(ctx).listen(0);
await new Promise((r) => server.once("listening", r));
const base = `http://localhost:${server.address().port}`;
ctx.publicUrl = base;

let seen = 0;
function showOutbox() {
  for (const m of ctx.client.outbox.slice(seen)) {
    const b = m.body;
    const who = b.To === ctx.cfg.ownerPhone ? "사장님 휴대폰" : `손님 휴대폰 ${b.To}`;
    const text = b.Body ?? `알림톡 ${JSON.stringify(b.Kakao)}`;
    console.log(`${color.magenta}  📩 [${who}] ← ${m.method} ${m.path}${color.reset}`);
    console.log(text.split("\n").map((l) => `${color.dim}     ${l}${color.reset}`).join("\n"));
  }
  seen = ctx.client.outbox.length;
}
const line = (who, text) => {
  const c = who === "손님" ? color.yellow : who === "시스템" ? color.dim : color.cyan;
  console.log(`${c}  ${who === "에이전트" ? "🤖" : who === "손님" ? "🙋" : "  "} ${text}${color.reset}`);
};

const GUEST = "01055556666";
// 2026-12-07(월) 밤 10시 30분 — 영업시간이 끝난 뒤
ctx.setClock(new Date("2026-12-07T22:30:00+09:00"));

title("1. 밤 10시 30분, 영업이 끝난 뒤 예약 전화");
await simulateCall(base, { from: GUEST, keys: ["1", "1", "1", "3", "1"], onLine: line });
showOutbox();
await pause(400);

title("2. 손님이 문자로 시간 변경");
for (const text of ["변경", "2", "3"]) {
  console.log(`${color.yellow}  🙋 문자: ${text}${color.reset}`);
  await simulateSms(base, GUEST, text);
  showOutbox();
  await pause(300);
}
const last = ctx.store.getSession(GUEST, ctx.now());
if (last?.step === "confirm") { console.log(`${color.yellow}  🙋 문자: 네${color.reset}`); await simulateSms(base, GUEST, "네"); showOutbox(); }

title("3. 다른 손님: 한 문장으로 문자 예약 + 자주 묻는 질문");
const GUEST2 = "01077778888";
for (const text of ["주차 되나요?", "펌 내일 오후 2시 가능해요?", "네"]) {
  console.log(`${color.yellow}  🙋 문자(${GUEST2}): ${text}${color.reset}`);
  await simulateSms(base, GUEST2, text);
  showOutbox();
  await pause(300);
}

title("4. 다음 날 아침 9시 — 사장님께 운영 리포트");
ctx.setClock(new Date("2026-12-08T09:00:00+09:00"));
await fetch(`${base}/sim/report`, { method: "POST" });
showOutbox();

title("5. 보안: 서명 없는 가짜 웹훅은 거절");
const forged = await (await fetch(`${base}/sim/forged`, { method: "POST" })).json();
console.log(`  가짜 서명으로 /sms 호출 → HTTP ${forged.status} (${forged.text})`);

console.log(`\n${color.green}예약 ${ctx.store.reservations.length}건 기록 · API 요청 ${ctx.client.outbox.length}건 (드라이런: 실제로는 보내지 않음)${color.reset}\n`);
server.close();
