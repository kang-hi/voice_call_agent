// 사장님 관리 화면 API와 예약 작업(리마인드·파기)을 확인한다.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildContext } from "../src/index.js";
import { createApp } from "../src/server.js";
import { tick } from "../src/scheduler.js";

let ctx, server, base, cookie = "";

before(async () => {
  ctx = buildContext({ SIMULATOR: "1", DATA_DIR: mkdtempSync(join(tmpdir(), "rsv-admin-")), PORT: "0", BUSINESS_CONFIG: "config/business.json" });
  server = createApp(ctx).listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://localhost:${server.address().port}`;
  ctx.publicUrl = base;
});
after(() => server.close());

const api = async (method, path, body) => {
  const r = await fetch(base + path, { method, headers: { "Content-Type": "application/json", cookie }, body: body && JSON.stringify(body) });
  const set = r.headers.get("set-cookie");
  if (set) cookie = set.split(";")[0];
  return { status: r.status, ...(await r.json().catch(() => ({}))) };
};

test("로그인: 틀린 비밀번호는 401, 로그인 전에는 장부를 못 봄", async () => {
  assert.equal((await api("GET", "/admin/api/state")).status, 401);
  assert.equal((await api("POST", "/admin/login", { password: "wrong" })).status, 401);
  assert.equal((await api("POST", "/admin/login", { password: "admin" })).status, 200);
  assert.match(cookie, /^rsv_admin=/);
  const s = await api("GET", "/admin/api/state");
  assert.equal(s.status, 200);
  assert.equal(s.cfg.name, "하늘 헤어살롱");
});

test("직접 예약: 빈 시간은 바로, 정원이 찬 시간은 409 → force로 넣기, 취소", async () => {
  await fetch(`${base}/sim/reset`, { method: "POST" });
  ctx.setClock(new Date("2026-12-07T12:00:00+09:00"));
  const one = { serviceId: "cut", date: "2026-12-08", time: "11:00", phone: "01055556666", notify: true };
  assert.equal((await api("POST", "/admin/api/reservations", one)).status, 200);
  assert.equal((await api("POST", "/admin/api/reservations", { ...one, phone: "01077778888" })).status, 200);
  const full = await api("POST", "/admin/api/reservations", { ...one, phone: "01099990000" });
  assert.equal(full.status, 409);
  assert.ok(full.needForce);
  const forced = await api("POST", "/admin/api/reservations", { ...one, phone: "01099990000", force: true });
  assert.equal(forced.status, 200);
  assert.ok(ctx.client.outbox.some((m) => m.body.To === "01055556666" && /예약/.test(m.body.Body)));

  const c = await api("POST", `/admin/api/reservations/${forced.reservation.code}/cancel`, { notify: false });
  assert.equal(c.reservation.status, "canceled");
  assert.equal((await api("POST", `/admin/api/reservations/${forced.reservation.code}/cancel`, {})).status, 404);
});

test("설정 저장: 잘못된 값은 400, 바꾼 값은 바로 적용·DB에 남음, 되돌리기", async () => {
  const s = await api("GET", "/admin/api/state");
  assert.equal((await api("PUT", "/admin/api/settings", { cfg: { ...s.cfg, reminderTime: "25:99" } })).status, 400);
  const next = { ...s.cfg, name: "바다 헤어", holidays: [...s.cfg.holidays, "2026-12-09"] };
  assert.equal((await api("PUT", "/admin/api/settings", { cfg: next })).status, 200);
  assert.equal(ctx.cfg.name, "바다 헤어");
  assert.equal(ctx.store.getSetting("business").name, "바다 헤어");
  assert.deepEqual((await api("GET", "/admin/api/slots?date=2026-12-09&serviceId=cut")).slots, []);
  await api("POST", "/admin/api/settings/reset");
  assert.equal(ctx.cfg.name, "하늘 헤어살롱");
});

test("예약 작업: 전날 18시 리마인드는 한 번만, 오래된 전화번호는 지움", async () => {
  await fetch(`${base}/sim/reset`, { method: "POST" });
  ctx.setClock(new Date("2026-12-07T12:00:00+09:00"));
  ctx.store.addReservation({ phone: "01055556666", serviceId: "cut", serviceName: "커트", minutes: 30, date: "2026-12-08", time: "11:00", channel: "sms", now: ctx.now() });
  ctx.store.addReservation({ phone: "01012121212", serviceId: "cut", serviceName: "커트", minutes: 30, date: "2026-08-01", time: "11:00", channel: "sms", now: new Date("2026-07-30T00:00:00Z") });

  ctx.setClock(new Date("2026-12-07T18:05:00+09:00"));
  const ran = await tick(ctx);
  assert.ok(ran.includes("reminder:1"), ran.join());
  assert.ok(ran.includes("purge:1"), ran.join());
  assert.match(ctx.client.outbox.filter((m) => m.body.To === "01055556666").at(-1).body.Body, /내일/);
  const old = ctx.store.reservations.find((r) => r.date === "2026-08-01");
  assert.equal(old.phone, null);

  ctx.setClock(new Date("2026-12-07T18:30:00+09:00"));
  assert.deepEqual(await tick(ctx), []);
});
