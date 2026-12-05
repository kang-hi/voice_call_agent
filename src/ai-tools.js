// AI 음성 예약에서 모델이 부르는 도구들.
// 키패드·문자 예약과 같은 규칙(schedule.js)·같은 저장소·같은 알림을 쓴다 — AI는 '말로 묻고 답하는 창구'일 뿐,
// 예약이 되는지 안 되는지는 항상 이 코드가 정한다. (모델이 시간을 지어내 예약하는 일을 막음)
//
// 각 도구는 (ctx, call, args) → 결과 객체. call = { from } 은 지금 통화의 발신 번호.
// 손님 번호는 모델이 말로 받아 적은 값보다 발신 번호를 우선 쓴다(잘못 들은 번호로 문자가 가지 않게).

import { availableDays, availableSlots, describeHours, isOpenNow } from "./schedule.js";
import { notifyOwner, sendCancelNotice, sendConfirmation } from "./notify.js";
import { addDays, sayDate, shortDate, toKst } from "./time.js";

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const TIME = /^\d{2}:\d{2}$/;
const phoneOk = (p) => /^01\d{8,9}$/.test(p ?? "");
const dayLabel = (d) => sayDate(d); // "12월 8일 화요일" — 말로 읽기 좋은 꼴

function findService(cfg, q) {
  const s = String(q ?? "").trim();
  return cfg.services.find((x) => x.id === s) ?? cfg.services.find((x) => x.name === s) ?? cfg.services.find((x) => s && (x.name.includes(s) || s.includes(x.name)));
}

export const TOOL_DEFS = [
  {
    name: "get_business_info",
    description: "업장 이름·주소·영업시간·예약 항목(소요 시간)·자주 묻는 질문 답을 가져온다. 통화 시작 직후나 손님이 위치·가격·주차 등을 물을 때 쓴다.",
    parameters: {},
    required: [],
  },
  {
    name: "find_available_days",
    description: "고른 항목으로 예약 가능한 가장 빠른 날짜들을 찾는다. 손님이 날짜를 정하지 않았을 때 쓴다.",
    parameters: { service: { type: "string", description: "예약 항목 이름 (예: 커트)" } },
    required: ["service"],
  },
  {
    name: "find_available_times",
    description: "특정 날짜에 그 항목으로 비어 있는 시작 시각 목록. 날짜는 오늘 날짜(get_business_info의 today)를 기준으로 YYYY-MM-DD로 바꿔서 넣는다.",
    parameters: {
      service: { type: "string", description: "예약 항목 이름" },
      date: { type: "string", description: "YYYY-MM-DD" },
    },
    required: ["service", "date"],
  },
  {
    name: "create_reservation",
    description: "예약을 확정한다. 반드시 손님에게 날짜·시각·항목을 다시 말해 주고 '네'를 들은 뒤에만 부른다. 결과의 ok가 false면 message를 손님께 전하고 다른 시간을 찾는다.",
    parameters: {
      service: { type: "string", description: "예약 항목 이름" },
      date: { type: "string", description: "YYYY-MM-DD" },
      time: { type: "string", description: "HH:MM (24시간)" },
      phone: { type: "string", description: "발신 번호가 없을 때만: 손님이 불러 준 휴대폰 번호(숫자만)" },
    },
    required: ["service", "date", "time"],
  },
  {
    name: "list_my_reservations",
    description: "지금 전화한 손님 번호로 잡힌 앞으로의 예약 목록. 확인·취소·변경 요청 때 먼저 부른다.",
    parameters: {},
    required: [],
  },
  {
    name: "cancel_reservation",
    description: "손님 예약을 취소한다. 어떤 예약인지 말로 확인받은 뒤에 부른다. 변경은 '새 예약 → 기존 취소' 순서로 한다.",
    parameters: { code: { type: "string", description: "예약번호 (R로 시작)" } },
    required: ["code"],
  },
  {
    name: "connect_staff",
    description: "손님이 직원과 직접 통화하길 원하거나 도구로 해결할 수 없는 요청일 때 직원에게 연결한다. 영업시간이 아니면 연결되지 않으니 결과 message를 전한다.",
    parameters: { reason: { type: "string", description: "연결 이유 한 줄" } },
    required: [],
  },
];

/** 도구 실행. call = { from, transfer?(number) } */
export async function runTool(ctx, call, name, args = {}) {
  const { cfg, store } = ctx;
  const now = ctx.now();
  const today = toKst(now).date;
  store.addLog("ai_tool", { name, args, from: call.from ?? null }, now);

  switch (name) {
    case "get_business_info":
      return {
        name: cfg.name,
        address: cfg.address,
        today,
        todayLabel: dayLabel(today),
        openNow: isOpenNow(cfg, now),
        hours: describeHours(cfg),
        holidays: cfg.holidays.filter((d) => d >= today && d <= addDays(today, cfg.bookingWindowDays)),
        bookingWindowDays: cfg.bookingWindowDays,
        services: cfg.services.map((s) => ({ name: s.name, minutes: s.minutes })),
        faq: cfg.faq.map((f) => ({ about: f.keywords.join(", "), answer: f.answer })),
        callerNumberKnown: phoneOk(call.from),
      };

    case "find_available_days": {
      const s = findService(cfg, args.service);
      if (!s) return { ok: false, message: `그런 항목은 없어요. 가능한 항목: ${cfg.services.map((x) => x.name).join(", ")}` };
      const days = availableDays(cfg, store.reservations, s.id, now, 3);
      return { ok: true, service: s.name, days: days.map((d) => ({ date: d, label: dayLabel(d), firstTimes: availableSlots(cfg, store.reservations, d, s.id, now).slice(0, 4) })) };
    }

    case "find_available_times": {
      const s = findService(cfg, args.service);
      if (!s) return { ok: false, message: `그런 항목은 없어요. 가능한 항목: ${cfg.services.map((x) => x.name).join(", ")}` };
      if (!DATE.test(args.date ?? "")) return { ok: false, message: "날짜는 YYYY-MM-DD로 넣어 주세요." };
      if (args.date < today || args.date > addDays(today, cfg.bookingWindowDays)) return { ok: false, message: `예약은 오늘부터 ${cfg.bookingWindowDays}일 뒤까지만 받아요.` };
      const times = availableSlots(cfg, store.reservations, args.date, s.id, now);
      return { ok: true, service: s.name, date: args.date, label: dayLabel(args.date), times, message: times.length ? undefined : "그날은 빈 시간이 없어요. 다른 날을 찾아보세요." };
    }

    case "create_reservation": {
      const s = findService(cfg, args.service);
      if (!s) return { ok: false, message: "항목을 다시 확인해 주세요." };
      if (!DATE.test(args.date ?? "") || !TIME.test(args.time ?? "")) return { ok: false, message: "날짜·시각 형식이 맞지 않아요." };
      const phone = phoneOk(call.from) ? call.from : String(args.phone ?? "").replace(/\D/g, "");
      if (!phoneOk(phone)) return { ok: false, message: "확인 문자를 보낼 휴대폰 번호가 필요해요. 손님께 번호를 여쭤 보세요." };
      // 확정 직전에 자리를 다시 본다 — 통화 중에 다른 손님이 먼저 잡았을 수 있음
      if (!availableSlots(cfg, store.reservations, args.date, s.id, now).includes(args.time)) {
        const alt = availableSlots(cfg, store.reservations, args.date, s.id, now).slice(0, 4);
        return { ok: false, message: "방금 그 시간이 마감됐어요.", otherTimesSameDay: alt };
      }
      const r = store.addReservation({ phone, serviceId: s.id, serviceName: s.name, minutes: s.minutes, date: args.date, time: args.time, channel: "ai", now });
      await sendConfirmation(ctx, r).catch((e) => ctx.reportError?.("확인 문자", e));
      await notifyOwner(ctx, `AI 전화 예약 ${r.code}: ${shortDate(r.date)} ${r.time} ${r.serviceName} (${phone})`).catch((e) => ctx.reportError?.("사장님 알림", e));
      return { ok: true, code: r.code, date: r.date, label: dayLabel(r.date), time: r.time, service: r.serviceName, smsSentTo: phone.slice(-4) };
    }

    case "list_my_reservations": {
      if (!phoneOk(call.from)) return { ok: false, message: "발신 번호를 알 수 없어 예약을 찾지 못해요. 문자로 '예약 확인'을 보내 달라고 안내해 주세요." };
      const list = store.upcomingFor(call.from, today);
      return { ok: true, reservations: list.map((r) => ({ code: r.code, date: r.date, label: dayLabel(r.date), time: r.time, service: r.serviceName })) };
    }

    case "cancel_reservation": {
      const mine = phoneOk(call.from) ? store.upcomingFor(call.from, today) : [];
      const target = mine.find((r) => r.code === String(args.code ?? "").toUpperCase());
      if (!target) return { ok: false, message: "이 번호로 잡힌 그 예약을 찾지 못했어요." };
      const r = store.cancelReservation(target.code, now);
      await sendCancelNotice(ctx, r).catch((e) => ctx.reportError?.("취소 문자", e));
      await notifyOwner(ctx, `AI 전화 취소 ${r.code}: ${shortDate(r.date)} ${r.time} ${r.serviceName}`).catch((e) => ctx.reportError?.("사장님 알림", e));
      return { ok: true, canceled: r.code };
    }

    case "connect_staff": {
      if (!cfg.transferNumber || !isOpenNow(cfg, now)) {
        await notifyOwner(ctx, `전화 연결 요청 (${call.from ?? "번호 없음"}): ${args.reason ?? ""}`).catch(() => {});
        return { ok: false, message: "지금은 직원 연결이 안 되는 시간이에요. 사장님께 전해 두었고, 영업시간에 다시 연락드린다고 안내해 주세요." };
      }
      if (!call.transfer) return { ok: false, message: "연결 기능을 쓸 수 없어요." };
      // 번호는 설정에 정한 직원 번호로만 — 모델이 고른 번호로는 절대 넘기지 않는다
      await call.transfer(cfg.transferNumber);
      return { ok: true, message: "직원에게 연결하고 있어요." };
    }

    default:
      return { ok: false, message: `모르는 도구: ${name}` };
  }
}

/** 시스템 프롬프트 — 설정이 바뀌면 다음 통화부터 새로 만든다 */
export function systemPrompt(cfg) {
  return [
    `당신은 '${cfg.name}'의 전화 예약 담당입니다. 한국어 존댓말로, 한 번에 한두 문장씩 짧게 말합니다.`,
    `첫마디: "${cfg.name}입니다. 예약 도와드릴게요." — 그리고 바로 get_business_info를 불러 오늘 날짜와 항목을 확인합니다.`,
    "규칙:",
    "- 빈 시간·예약 가능 여부는 반드시 도구 결과로만 말합니다. 시간을 추측하거나 지어내지 않습니다.",
    "- 시각은 '오후 두 시', '열한 시 반'처럼 말로 읽고, 날짜는 '12월 8일 화요일'처럼 말합니다. 'R1234' 같은 예약번호는 문자로 간다고만 말합니다.",
    "- 예약 전에 '○월 ○일 ○요일 오후 ○시, ○○ 맞으세요?'라고 다시 확인하고, 네라고 하면 create_reservation을 부릅니다.",
    "- 시간을 고를 땐 후보를 서너 개만 말합니다. 전부 읽지 않습니다.",
    "- 가격·주차·위치는 get_business_info의 faq 답 그대로만 말합니다. 모르는 건 '사장님께 전해 드릴게요'라고 하고 connect_staff를 씁니다.",
    "- 예약·취소·안내가 끝나고 손님이 더 없다고 하면 인사하고 hang_up으로 끊습니다.",
    "- 의료·법률 같은 상담이나 다른 업무 요청은 정중히 거절합니다. 손님 개인정보를 되묻거나 소리 내어 반복하지 않습니다.",
    "- 항목·영업시간·가격은 설정에서 바뀔 수 있으니 매 통화 get_business_info 결과를 따릅니다.",
  ].join("\n");
}
