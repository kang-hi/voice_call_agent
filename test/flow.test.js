// 서버를 실제로 띄우고 서명된 웹훅으로 전화·문자 흐름 전체를 확인한다.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildContext } from "../src/index.js";
import { createApp } from "../src/server.js";
import { simulateCall, simulateSms } from "../src/sim-phone.js";
import { signWebhook } from "../src/koreaaitel.js";

let ctx, server, base;
const sent = (to) => ctx.client.outbox.filter((m) => m.body.To === to).map((m) => m.body.Body);
const lastTo = (to) => sent(to).at(-1);

before(async () => {
  ctx = buildContext({ SIMULATOR: "1", DATA_DIR: mkdtempSync(join(tmpdir(), "rsv-test-")), PORT: "0", BUSINESS_CONFIG: "config/business.json" });
  server = createApp(ctx).listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://localhost:${server.address().port}`;
  ctx.publicUrl = base;
});
after(() => server.close());

const reset = async (iso) => {
  await fetch(`${base}/sim/reset`, { method: "POST" });
  ctx.setClock(new Date(iso));
};

test("전화 예약: 밤에 걸어도 예약 → 저장 → 손님 확인 문자, 사장님 알림은 아침까지 보류", async () => {
  await reset("2026-12-07T22:30:00+09:00");
  const lines = await simulateCall(base, { from: "01055556666", keys: ["1", "1", "1", "3", "1"] });
  assert.match(lines[0].text, /영업시간이 아니지만/);
  assert.match(lines.at(-2).text, /예약이 확정됐어요/);
  const [r] = ctx.store.reservations;
  assert.deepEqual({ date: r.date, time: r.time, serviceId: r.serviceId, phone: r.phone, channel: r.channel }, { date: "2026-12-08", time: "11:00", serviceId: "cut", phone: "01055556666", channel: "phone" });
  assert.match(lastTo("01055556666"), new RegExp(`예약번호: ${r.code}`));
  assert.equal(sent(ctx.cfg.ownerPhone).length, 0);
  assert.equal(ctx.store.data.ownerQueue.length, 1);
});

test("영업시간 중엔 사장님께 바로 알림 + 직원 연결(0번) 메뉴가 보임", async () => {
  await reset("2026-12-07T14:00:00+09:00");
  const lines = await simulateCall(base, { from: "01055556666", keys: ["0"] });
  assert.match(lines[0].text, /직원 연결은 0번/);
  assert.ok(lines.some((l) => l.text.includes("01011112222로 연결")));
  await simulateCall(base, { from: "01055556666", keys: ["1", "2", "1", "1", "1"] });
  assert.match(lastTo(ctx.cfg.ownerPhone), /전화 예약/);
});

test("전화: 아무것도 안 누르면 두 번 다시 묻고 끊으며 문자 예약을 안내", async () => {
  await reset("2026-12-07T14:00:00+09:00");
  const lines = await simulateCall(base, { from: "01055556666", keys: ["", "", ""] });
  assert.match(lines.at(-2).text, /문자로 '예약'/);
  assert.equal(lines.filter((l) => l.text === "(아무것도 안 누름)").length, 3);
});

test("전화: 없는 번호는 다시 묻고, 3번으로 내 예약 취소", async () => {
  await reset("2026-12-07T14:00:00+09:00");
  await simulateCall(base, { from: "01055556666", keys: ["7", "1", "1", "1", "1", "1"] });
  assert.equal(ctx.store.reservations.length, 1);
  const lines = await simulateCall(base, { from: "01055556666", keys: ["3", "9"] });
  assert.ok(lines.some((l) => /예약을 취소했어요/.test(l.text)));
  assert.equal(ctx.store.reservations[0].status, "canceled");
  assert.match(lastTo("01055556666"), /취소됐어요/);
});

test("문자: 한 문장 예약 → 확인 → 취소, FAQ, 모르는 질문은 사장님께", async () => {
  await reset("2026-12-07T14:00:00+09:00");
  const P = "01077778888";
  await simulateSms(base, P, "펌 내일 오후 2시 가능해요?");
  assert.match(lastTo(P), /오후 2시 펌으로 예약할까요/);
  await simulateSms(base, P, "네");
  assert.match(lastTo(P), /예약이 확정됐어요/);
  assert.equal(sent(P).length, 2); // 확정 문자가 곧 답장 — 중복 발송 없음
  await simulateSms(base, P, "확인");
  assert.match(lastTo(P), /12\/8\(화\) 오후 2시 펌/);
  await simulateSms(base, P, "주차 돼요?");
  assert.match(lastTo(P), /공영주차장/);
  await simulateSms(base, P, "애견 동반 가능한가요");
  assert.match(lastTo(P), /직원이 확인하고/);
  assert.match(lastTo(ctx.cfg.ownerPhone), /애견 동반/);
  await simulateSms(base, P, "취소");
  await simulateSms(base, P, "네");
  assert.match(lastTo(P), /취소했어요/);
  assert.equal(ctx.store.reservations[0].status, "canceled");
});

test("문자: 원하는 시간이 꽉 차면 그날 다른 시간을 보여 줌", async () => {
  await reset("2026-12-07T14:00:00+09:00");
  for (const p of ["01000000001", "01000000002"]) {
    await simulateSms(base, p, "커트 내일 3시");
    await simulateSms(base, p, "네");
  }
  await simulateSms(base, "01000000003", "커트 내일 3시");
  assert.match(lastTo("01000000003"), /오후 3시는 예약이 어려워요[\s\S]*14:30/);
});

test("문자: 변경 = 새 시간 예약 + 기존 예약 취소", async () => {
  await reset("2026-12-07T14:00:00+09:00");
  const P = "01055556666";
  await simulateSms(base, P, "커트 내일 11시");
  await simulateSms(base, P, "네");
  await simulateSms(base, P, "변경");
  await simulateSms(base, P, "모레 4시");
  assert.match(lastTo(P), /12\/9\(수\) 오후 4시 커트로 예약할까요/);
  await simulateSms(base, P, "네");
  const [old, neu] = ctx.store.reservations;
  assert.equal(old.status, "canceled");
  assert.deepEqual([neu.date, neu.time, neu.status], ["2026-12-09", "16:00", "confirmed"]);
  assert.match(lastTo(P), /기존 예약\(R\d+\)은 취소하고/);
});

test("보안: 서명이 틀리거나, 오래된 문자 웹훅은 401", async () => {
  await reset("2026-12-07T14:00:00+09:00");
  const forged = await (await fetch(`${base}/sim/forged`, { method: "POST" })).json();
  assert.equal(forged.status, 401);
  const params = { From: "01055556666", To: "07012341234", Body: "예약", Status: "received", Direction: "inbound", Timestamp: "2026-12-07T04:00:00Z" };
  const r = await fetch(`${base}/sms`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", "X-Signature": signWebhook(`${base}/sms`, params, ctx.signingSecret) },
    body: new URLSearchParams(params),
  });
  assert.equal(r.status, 401); // 서명은 맞지만 1시간 지난 재전송
  assert.equal(ctx.client.outbox.length, 0);
});

test("운영 리포트: 오늘 예약 목록 + 밤사이 보류한 알림", async () => {
  await reset("2026-12-07T22:30:00+09:00");
  await simulateSms(base, "01077778888", "펌 내일 오후 2시");
  await simulateSms(base, "01077778888", "네");
  ctx.setClock(new Date("2026-12-08T09:00:00+09:00"));
  const { text } = await (await fetch(`${base}/sim/report`, { method: "POST" })).json();
  assert.match(text, /새 예약 1건/);
  assert.match(text, /14:00 펌 \(8888\)/);
  assert.match(text, /영업시간 밖 알림 1건/);
  assert.equal(ctx.store.data.ownerQueue.length, 0);
});
