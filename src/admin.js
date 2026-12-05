// 사장님용 관리 화면 (/admin) — 비밀번호 하나로 로그인.
// 예약 장부 보기·직접 추가·취소, 업장 설정(영업시간·휴무일·항목·FAQ 등) 고치기, 최근 오류 보기.

import { createHmac, timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { availableSlots, isOpenNow } from "./schedule.js";
import { sendCancelNotice, sendConfirmation } from "./notify.js";
import { addDays, toKst } from "./time.js";

const ADMIN_HTML = fileURLToPath(new URL("../public/admin.html", import.meta.url));
const COOKIE = "rsv_admin";
const failures = new Map(); // ip → [시각…] 로그인 실패 제한

const token = (ctx) => createHmac("sha256", ctx.adminPassword + ":" + ctx.signingSecret).update("admin-session-v1").digest("base64url");
const same = (a, b) => { const x = Buffer.from(a ?? ""); const y = Buffer.from(b ?? ""); return x.length === y.length && timingSafeEqual(x, y); };

function cookieOf(req) {
  const m = new RegExp(`(?:^|;\\s*)${COOKIE}=([^;]+)`).exec(req.headers.cookie ?? "");
  return m?.[1];
}

/** 처리했으면 true */
export async function adminRoutes(ctx, req, url, raw, send) {
  if (!url.pathname.startsWith("/admin")) return false;
  const json = (status, o) => send(status, JSON.stringify(o), "application/json; charset=utf-8");

  if (req.method === "GET" && (url.pathname === "/admin" || url.pathname === "/admin/")) {
    send(200, readFileSync(ADMIN_HTML, "utf8"), "text/html; charset=utf-8");
    return true;
  }
  if (!ctx.adminPassword) { json(503, { error: "ADMIN_PASSWORD 환경변수를 넣어야 관리 화면을 쓸 수 있어요." }); return true; }

  if (req.method === "POST" && url.pathname === "/admin/login") {
    const ip = req.socket.remoteAddress ?? "";
    const recent = (failures.get(ip) ?? []).filter((t) => Date.now() - t < 10 * 60 * 1000);
    if (recent.length >= 10) { json(429, { error: "비밀번호를 너무 많이 틀렸어요. 10분 뒤에 다시 해 주세요." }); return true; }
    const { password } = safeParse(raw);
    if (!same(password, ctx.adminPassword)) {
      failures.set(ip, [...recent, Date.now()]);
      json(401, { error: "비밀번호가 맞지 않아요." });
      return true;
    }
    const secure = ctx.publicUrl.startsWith("https://") ? "; Secure" : "";
    res(send).cookie = `${COOKIE}=${token(ctx)}; HttpOnly; SameSite=Strict; Path=/admin; Max-Age=${60 * 60 * 24 * 30}${secure}`;
    json(200, { ok: true });
    return true;
  }
  if (req.method === "POST" && url.pathname === "/admin/logout") {
    res(send).cookie = `${COOKIE}=; Path=/admin; Max-Age=0`;
    json(200, { ok: true });
    return true;
  }

  // ── 여기부터 로그인 필요 ──
  if (!same(cookieOf(req), token(ctx))) { json(401, { error: "로그인이 필요해요." }); return true; }
  const body = safeParse(raw);
  const now = ctx.now();
  const today = toKst(now).date;

  if (req.method === "GET" && url.pathname === "/admin/api/state") {
    const from = url.searchParams.get("from") ?? addDays(today, -7);
    const to = url.searchParams.get("to") ?? addDays(today, ctx.cfg.bookingWindowDays);
    const list = ctx.store.reservationsBetween(from, to);
    const confirmed = (d) => list.filter((r) => r.date === d && r.status === "confirmed").length;
    json(200, {
      cfg: ctx.cfg,
      today,
      now: now.toISOString(),
      open: isOpenNow(ctx.cfg, now),
      reservations: list,
      stats: { today: confirmed(today), tomorrow: confirmed(addDays(today, 1)) },
      ownerQueue: ctx.store.ownerQueue,
      errors: ctx.store.logsSince(new Date(now.getTime() - 7 * 86400000).toISOString()).filter((l) => l.type === "error").slice(-10).reverse(),
      mode: { voice: ctx.voiceMode, dryRun: ctx.client.dryRun, simulator: ctx.simulator },
    });
    return true;
  }

  if (req.method === "GET" && url.pathname === "/admin/api/slots") {
    json(200, { slots: availableSlots(ctx.cfg, ctx.store.reservations, url.searchParams.get("date"), url.searchParams.get("serviceId"), new Date(0)) });
    return true;
  }

  if (req.method === "PUT" && url.pathname === "/admin/api/settings") {
    try {
      const cfg = ctx.setCfg(body.cfg);
      ctx.store.addLog("settings", { by: "admin" }, now);
      json(200, { ok: true, cfg });
    } catch (e) {
      json(400, { error: e.message });
    }
    return true;
  }
  if (req.method === "POST" && url.pathname === "/admin/api/settings/reset") {
    ctx.resetCfg();
    json(200, { ok: true, cfg: ctx.cfg });
    return true;
  }

  if (req.method === "POST" && url.pathname === "/admin/api/reservations") {
    const s = ctx.cfg.services.find((x) => x.id === body.serviceId);
    if (!s || !/^\d{4}-\d{2}-\d{2}$/.test(body.date ?? "") || !/^\d{2}:\d{2}$/.test(body.time ?? "")) { json(400, { error: "항목·날짜·시간을 골라 주세요." }); return true; }
    if (body.phone && !/^0\d{8,10}$/.test(body.phone)) { json(400, { error: "휴대폰 번호는 숫자만 적어 주세요." }); return true; }
    // 사장님은 꽉 찬 시간에도 넣을 수 있게 (force) — 대신 먼저 한 번 알려 줌
    if (!body.force && !availableSlots(ctx.cfg, ctx.store.reservations, body.date, s.id, new Date(0)).includes(body.time)) {
      json(409, { error: "그 시간은 정원이 찼거나 영업시간 밖이에요. 그래도 넣을까요?", needForce: true });
      return true;
    }
    const r = ctx.store.addReservation({ phone: body.phone || null, serviceId: s.id, serviceName: s.name, minutes: s.minutes, date: body.date, time: body.time, channel: "admin", memo: body.memo, now });
    if (r.phone && body.notify) await sendConfirmation(ctx, r).catch((e) => ctx.reportError?.("확인 문자", e));
    json(200, { ok: true, reservation: r });
    return true;
  }

  const cancel = /^\/admin\/api\/reservations\/(R\d+)\/cancel$/.exec(url.pathname);
  if (req.method === "POST" && cancel) {
    const r = ctx.store.cancelReservation(cancel[1], now);
    if (!r) { json(404, { error: "이미 취소됐거나 없는 예약이에요." }); return true; }
    if (r.phone && body.notify) await sendCancelNotice(ctx, r).catch((e) => ctx.reportError?.("취소 문자", e));
    json(200, { ok: true, reservation: r });
    return true;
  }

  json(404, { error: "없는 주소예요." });
  return true;
}

function safeParse(raw) {
  try { return raw ? JSON.parse(raw) : {}; } catch { return {}; }
}

// send에 Set-Cookie 헤더를 얹기 위한 작은 장치 (server.js의 send가 읽음)
function res(send) {
  send.headers ??= {};
  return { set cookie(v) { send.headers["Set-Cookie"] = v; } };
}
