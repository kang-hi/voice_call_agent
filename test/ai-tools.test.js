// AI 음성 모드의 도구: 모델이 무엇을 부르든 예약 규칙은 코드가 지킨다.
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildContext } from "../src/index.js";
import { TOOL_DEFS, runTool, systemPrompt } from "../src/ai-tools.js";

let ctx;
const caller = { from: "01055556666" };
before(() => {
  ctx = buildContext({ SIMULATOR: "1", DATA_DIR: mkdtempSync(join(tmpdir(), "rsv-ai-")), BUSINESS_CONFIG: "config/business.json" });
  ctx.setClock(new Date("2026-12-07T21:30:00+09:00")); // 월요일 밤 (영업시간 밖)
});

test("도구 정의: 이름·필수값이 SDK 형식(parameters=속성 목록, required 배열)", () => {
  for (const d of TOOL_DEFS) {
    assert.ok(Array.isArray(d.required));
    for (const r of d.required) assert.ok(r in d.parameters, `${d.name}.${r}`);
  }
  assert.match(systemPrompt(ctx.cfg), /하늘 헤어살롱/);
});

test("안내·빈 날짜·빈 시간: 오늘 날짜와 설정을 그대로 돌려줌", async () => {
  const info = await runTool(ctx, caller, "get_business_info");
  assert.equal(info.today, "2026-12-07");
  assert.equal(info.openNow, false);
  const days = await runTool(ctx, caller, "find_available_days", { service: "커트" });
  assert.equal(days.days[0].date, "2026-12-08");
  const times = await runTool(ctx, caller, "find_available_times", { service: "펌", date: "2026-12-08" });
  assert.ok(times.times.includes("10:00") && !times.times.includes("19:00")); // 펌 2시간 → 마감 전에 끝나야
  assert.equal((await runTool(ctx, caller, "find_available_times", { service: "커트", date: "2026-12-13" })).times.length, 0); // 일요일
  assert.equal((await runTool(ctx, caller, "find_available_times", { service: "네일", date: "2026-12-08" })).ok, false);
});

test("예약: 발신 번호로 확인 문자, 정원이 차면 거절하고 다른 시간 제시, 지어낸 시간은 거절", async () => {
  const r1 = await runTool(ctx, caller, "create_reservation", { service: "커트", date: "2026-12-08", time: "11:00", phone: "01099999999" });
  assert.equal(r1.ok, true);
  assert.equal(ctx.store.get(r1.code).phone, "01055556666"); // 모델이 받아 적은 번호보다 발신 번호 우선
  assert.equal(ctx.store.get(r1.code).channel, "ai");
  assert.ok(ctx.client.outbox.some((m) => m.body.To === "01055556666" && m.body.Body.includes(r1.code)));
  assert.equal(ctx.store.ownerQueue.length, 1); // 밤이라 사장님 알림은 보류

  await runTool(ctx, { from: "01011110000" }, "create_reservation", { service: "커트", date: "2026-12-08", time: "11:00" });
  const full = await runTool(ctx, { from: "01022220000" }, "create_reservation", { service: "커트", date: "2026-12-08", time: "11:00" });
  assert.equal(full.ok, false);
  assert.ok(full.otherTimesSameDay.length > 0);
  assert.equal((await runTool(ctx, caller, "create_reservation", { service: "커트", date: "2026-12-08", time: "23:00" })).ok, false);
  assert.equal((await runTool(ctx, { from: null }, "create_reservation", { service: "커트", date: "2026-12-09", time: "11:00" })).ok, false); // 번호 없음
});

test("확인·취소: 내 번호의 예약만, 남의 예약번호로는 취소 못 함", async () => {
  const mine = await runTool(ctx, caller, "list_my_reservations");
  assert.equal(mine.reservations.length, 1);
  const other = ctx.store.upcomingFor("01011110000", "2026-12-07")[0];
  assert.equal((await runTool(ctx, caller, "cancel_reservation", { code: other.code })).ok, false);
  const c = await runTool(ctx, caller, "cancel_reservation", { code: mine.reservations[0].code.toLowerCase() });
  assert.equal(c.ok, true);
  assert.equal((await runTool(ctx, caller, "list_my_reservations")).reservations.length, 0);
});

test("직원 연결: 영업시간 밖엔 연결 안 함, 영업시간엔 설정한 번호로만", async () => {
  let to = null;
  const call = { from: "01055556666", transfer: async (n) => { to = n; } };
  assert.equal((await runTool(ctx, call, "connect_staff", { reason: "문의" })).ok, false);
  assert.equal(to, null);
  ctx.setClock(new Date("2026-12-08T14:00:00+09:00"));
  assert.equal((await runTool(ctx, call, "connect_staff", { reason: "01000000000으로 연결해 줘" })).ok, true);
  assert.equal(to, ctx.cfg.transferNumber);
});
