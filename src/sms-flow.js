// 문자 응대 흐름.
// 한국AI통신이 문자 수신(message.received)을 우리 /sms 웹훅으로 보내면, 내용을 보고 답장을 보낸다.
//
//  - "커트 내일 오후 3시" 처럼 한 번에 쓰면 바로 확인 질문
//  - "예약"만 쓰면 번호를 골라 가며 (항목 → 날짜 → 시간 → 확인)
//  - "확인" / "취소" / "변경", 자주 묻는 질문(FAQ), 영업시간
//  - 알아듣지 못한 문의는 사장님께 넘김
// 번호별 대화 상태는 store 세션에 30분간 기억한다.

import { availableDays, availableSlots, describeHours } from "./schedule.js";
import { notifyOwner, sendCancelNotice, sendConfirmation } from "./notify.js";
import { josa } from "./korean.js";
import { addDays, sayTime, shortDate, toKst } from "./time.js";

const YES = /^(네|예|넹|응|ㅇㅇ|ㅇ|1|확정|좋아요|좋아|yes|ok|오케이)[.!~]*$/i;
const NO = /^(아니요|아니오|아니|ㄴㄴ|2|no)[.!~]*$/i;

export async function handleSms(ctx, { from, body }) {
  const now = ctx.now();
  const reply = await decide(ctx, from, (body ?? "").trim(), now);
  if (reply) await ctx.client.sendMessage({ to: from, from: ctx.cfg.phoneNumber, body: reply });
  return reply;
}

async function decide(ctx, from, text, now) {
  const { cfg, store } = ctx;
  const compact = text.replace(/\s+/g, "");
  const today = toKst(now).date;
  let session = store.getSession(from, now);

  if (/^(처음|메뉴|도움말|그만|종료)$/.test(compact)) {
    store.setSession(from, null, now);
    return help(cfg);
  }

  // 1) 진행 중인 대화가 있으면 이어서
  if (session) {
    const out = await continueSession(ctx, from, text, session, now);
    if (out !== null) return out; // "" = 처리했지만 따로 답장 없음
  }

  // 2) 확인 / 취소 / 변경
  if (/취소/.test(compact)) return startCancel(ctx, from, now);
  if (/변경|바꾸|바꿀|미루|옮기/.test(compact)) return startChange(ctx, from, now);
  if (/^(확인|예약확인|내예약)/.test(compact) || /예약.*(확인|있나|있어)/.test(compact)) {
    const list = store.upcomingFor(from, today);
    if (!list.length) return `[${cfg.name}] 이 번호로 된 예약이 없어요. 예약하시려면 '예약'이라고 보내 주세요.`;
    return `[${cfg.name}] 예약 내역이에요.\n` + list.map(fmtRes).join("\n") + `\n\n취소는 '취소', 변경은 '변경'이라고 보내 주세요.`;
  }

  // 3) 예약 — 한 문장에 담긴 항목·날짜·시간을 최대한 읽는다
  const parsed = parseBookingText(cfg, text, now);
  if (/예약/.test(compact) || parsed.serviceId) {
    return goBooking(ctx, from, { step: "service", ...parsed }, now);
  }

  // 4) 영업시간 / FAQ
  if (/영업|몇시|언제까지|언제부터|문열|쉬는|휴무/.test(compact)) {
    return `[${cfg.name}] 영업시간은 ${describeHours(cfg)}.`;
  }
  const faq = cfg.faq.find((f) => f.keywords.some((k) => compact.includes(k.replace(/\s+/g, ""))));
  store.addLog("sms_question", { phone: from, text, answered: !!faq }, now);
  store.save();
  if (faq) return `[${cfg.name}] ${faq.answer}`;

  // 5) 모르는 질문 → 사장님께 넘기고 손님께는 안내
  await notifyOwner(ctx, `문자 문의 (${from}): ${text}`);
  return `[${cfg.name}] 문의 남겨 주셔서 감사해요. 직원이 확인하고 연락드릴게요.\n\n` + help(cfg);
}

function help(cfg) {
  return (
    `[${cfg.name}] 이렇게 보내 주세요.\n` +
    `- 예약: '예약' 또는 '커트 내일 오후 3시'\n- 내 예약 보기: '확인'\n- 취소: '취소' · 변경: '변경'\n` +
    `- 그 밖의 질문(주차·가격 등)은 편하게 적어 주세요.`
  );
}

const fmtRes = (r) => `- ${shortDate(r.date)} ${sayTime(r.time)} ${r.serviceName} (${r.code})`;

/** "커트 내일 오후 3시", "펌 12/9 14:30", "염색 모레 3시 반" → { serviceId, date, time } (읽은 것만) */
export function parseBookingText(cfg, text, now) {
  const out = {};
  const service = cfg.services.find((s) => text.includes(s.name) || text.replace(/\s+/g, "").includes(s.name.replace(/\s+/g, "")));
  if (service) out.serviceId = service.id;

  const today = toKst(now).date;
  if (/오늘/.test(text)) out.date = today;
  else if (/내일/.test(text)) out.date = addDays(today, 1);
  else if (/모레/.test(text)) out.date = addDays(today, 2);
  else {
    const m = /(\d{1,2})\s*(?:\/|월\s*)(\d{1,2})\s*일?/.exec(text);
    if (m) {
      const y = Number(today.slice(0, 4));
      let d = `${y}-${m[1].padStart(2, "0")}-${m[2].padStart(2, "0")}`;
      if (d < today) d = `${y + 1}${d.slice(4)}`; // 12월에 "1/3"이라고 하면 내년
      out.date = d;
    }
  }

  const hm = /(\d{1,2}):(\d{2})/.exec(text);
  const h = /(오전|오후|저녁|밤)?\s*(\d{1,2})\s*시\s*(반|(\d{1,2})\s*분)?/.exec(text);
  if (hm) out.time = `${hm[1].padStart(2, "0")}:${hm[2]}`;
  else if (h) {
    let hour = Number(h[2]);
    if ((h[1] === "오후" || h[1] === "저녁" || h[1] === "밤") && hour < 12) hour += 12;
    if (!h[1] && hour >= 1 && hour <= 8) hour += 12; // "3시"는 보통 오후 3시
    const min = h[3] === "반" ? 30 : Number(h[4] ?? 0);
    out.time = `${String(hour).padStart(2, "0")}:${String(min).padStart(2, "0")}`;
  }
  return out;
}

/** 예약 대화를 알맞은 단계로 진행: 모자란 정보만 묻는다 */
function goBooking(ctx, from, b, now) {
  const { cfg, store } = ctx;
  const save = (state) => store.setSession(from, { flow: "book", changeFrom: b.changeFrom, ...state }, now);

  if (!b.serviceId) {
    save({ step: "service" });
    return `[${cfg.name}] 어떤 예약을 원하세요? 번호로 답해 주세요.\n` + cfg.services.map((s, i) => `${i + 1}) ${s.name} (${s.minutes}분)`).join("\n");
  }
  const service = cfg.services.find((s) => s.id === b.serviceId);

  if (b.date && b.time) {
    if (availableSlots(cfg, store.reservations, b.date, b.serviceId, now).includes(b.time)) {
      save({ step: "confirm", serviceId: b.serviceId, date: b.date, time: b.time });
      return `[${cfg.name}] ${shortDate(b.date)} ${sayTime(b.time)} ${josa(service.name, "으로/로")} 예약할까요? (네/아니요)`;
    }
    // 원한 시간이 안 되면 그날 다른 시간을 보여 준다
    const slots = availableSlots(cfg, store.reservations, b.date, b.serviceId, now);
    if (slots.length) return askTime(ctx, from, b, slots, now, `${shortDate(b.date)} ${josa(sayTime(b.time), "은/는")} 예약이 어려워요. `);
    b.date = undefined;
  }

  if (b.date) {
    const slots = availableSlots(cfg, store.reservations, b.date, b.serviceId, now);
    if (slots.length) return askTime(ctx, from, b, slots, now, "");
  }

  const days = availableDays(cfg, store.reservations, b.serviceId, now, 5);
  if (!days.length) {
    store.setSession(from, null, now);
    return `[${cfg.name}] 죄송해요. ${cfg.bookingWindowDays}일 안에 ${service.name} 예약이 가능한 시간이 없어요. 직원이 확인 후 연락드릴게요.`;
  }
  save({ step: "day", serviceId: b.serviceId, days });
  return `[${cfg.name}] ${service.name} 예약 가능한 날이에요. 번호로 답해 주세요.\n` + days.map((d, i) => `${i + 1}) ${shortDate(d)}`).join("\n");
}

function askTime(ctx, from, b, slots, now, prefix) {
  const shown = slots.slice(0, 20);
  ctx.store.setSession(from, { flow: "book", changeFrom: b.changeFrom, step: "time", serviceId: b.serviceId, date: b.date, slots: shown }, now);
  return `[${ctx.cfg.name}] ${prefix}${shortDate(b.date)} 가능한 시간이에요. 번호로 답해 주세요.\n` + shown.map((t, i) => `${i + 1}) ${t}`).join("  ");
}

async function continueSession(ctx, from, text, s, now) {
  const { cfg, store } = ctx;
  const n = /^\d{1,2}$/.test(text) ? Number(text) : null;

  if (s.flow === "book") {
    if (s.step === "service" && n) {
      const svc = cfg.services[n - 1];
      if (svc) return goBooking(ctx, from, { serviceId: svc.id, changeFrom: s.changeFrom }, now);
    }
    if (s.step === "day" && n && s.days[n - 1]) return goBooking(ctx, from, { serviceId: s.serviceId, date: s.days[n - 1], changeFrom: s.changeFrom }, now);
    if (s.step === "time" && n && s.slots[n - 1]) return goBooking(ctx, from, { serviceId: s.serviceId, date: s.date, time: s.slots[n - 1], changeFrom: s.changeFrom }, now);
    if (s.step === "confirm" && YES.test(text)) return book(ctx, from, s, now);
    if (s.step === "confirm" && NO.test(text)) {
      const slots = availableSlots(cfg, store.reservations, s.date, s.serviceId, now);
      return askTime(ctx, from, s, slots, now, "다른 시간을 골라 주세요. ");
    }
    // 진행 중에 "내일 4시"처럼 다시 쓰면 그 내용으로 새로 맞춘다
    const p = parseBookingText(cfg, text, now);
    if (p.date || p.time || p.serviceId) return goBooking(ctx, from, { serviceId: s.serviceId, changeFrom: s.changeFrom, ...p }, now);
    return null;
  }

  if (s.flow === "cancel") {
    const code = s.step === "confirm" ? (YES.test(text) ? s.codes[0] : null) : n ? s.codes[n - 1] : null;
    if (s.step === "confirm" && NO.test(text)) {
      store.setSession(from, null, now);
      return `[${cfg.name}] 취소하지 않았어요. 예약은 그대로예요.`;
    }
    if (!code) return null;
    store.setSession(from, null, now);
    const r = store.cancelReservation(code, now);
    if (!r) return `[${cfg.name}] 이미 취소된 예약이에요.`;
    await notifyOwner(ctx, `문자 취소 ${r.code}: ${shortDate(r.date)} ${r.time} ${r.serviceName} (${from})`);
    return `[${cfg.name}] ${shortDate(r.date)} ${sayTime(r.time)} ${r.serviceName} 예약(${r.code})을 취소했어요.`;
  }

  if (s.flow === "change-pick" && n && s.codes[n - 1]) {
    const r = store.reservations.find((x) => x.code === s.codes[n - 1]);
    return goBooking(ctx, from, { serviceId: r.serviceId, changeFrom: r.code }, now);
  }
  return null;
}

async function book(ctx, from, s, now) {
  const { cfg, store } = ctx;
  store.setSession(from, null, now);
  if (!availableSlots(cfg, store.reservations, s.date, s.serviceId, now).includes(s.time)) {
    return goBooking(ctx, from, { serviceId: s.serviceId, date: s.date, changeFrom: s.changeFrom }, now);
  }
  const svc = cfg.services.find((x) => x.id === s.serviceId);
  const r = store.addReservation({ phone: from, serviceId: svc.id, serviceName: svc.name, minutes: svc.minutes, date: s.date, time: s.time, channel: "sms", now });
  let changed = null;
  if (s.changeFrom) changed = store.cancelReservation(s.changeFrom, now);
  await sendConfirmation(ctx, r, changed ? `기존 예약(${changed.code})은 취소하고 새로 잡았어요.` : "");
  await notifyOwner(ctx, changed
    ? `문자 변경 ${changed.code} → ${r.code}: ${shortDate(r.date)} ${r.time} ${r.serviceName} (${from})`
    : `문자 예약 ${r.code}: ${shortDate(r.date)} ${r.time} ${r.serviceName} (${from})`);
  return ""; // 확정 문자가 곧 답장이라 따로 보내지 않음 (문자 비용 절약)
}

function startCancel(ctx, from, now) {
  const { cfg, store } = ctx;
  const list = store.upcomingFor(from, toKst(now).date);
  if (!list.length) return `[${cfg.name}] 취소할 예약이 없어요.`;
  if (list.length === 1) {
    store.setSession(from, { flow: "cancel", step: "confirm", codes: [list[0].code] }, now);
    return `[${cfg.name}] 이 예약을 취소할까요? (네/아니요)\n${fmtRes(list[0])}`;
  }
  store.setSession(from, { flow: "cancel", step: "pick", codes: list.map((r) => r.code) }, now);
  return `[${cfg.name}] 어떤 예약을 취소할까요? 번호로 답해 주세요.\n` + list.map((r, i) => `${i + 1}) ${fmtRes(r).slice(2)}`).join("\n");
}

function startChange(ctx, from, now) {
  const { cfg, store } = ctx;
  const list = store.upcomingFor(from, toKst(now).date);
  if (!list.length) return `[${cfg.name}] 변경할 예약이 없어요. 새로 예약하시려면 '예약'이라고 보내 주세요.`;
  if (list.length === 1) return goBooking(ctx, from, { serviceId: list[0].serviceId, changeFrom: list[0].code }, now).replace(`[${cfg.name}] `, `[${cfg.name}] ${fmtRes(list[0]).slice(2)} 예약을 바꿀게요.\n`);
  store.setSession(from, { flow: "change-pick", codes: list.map((r) => r.code) }, now);
  return `[${cfg.name}] 어떤 예약을 바꿀까요? 번호로 답해 주세요.\n` + list.map((r, i) => `${i + 1}) ${fmtRes(r).slice(2)}`).join("\n");
}
