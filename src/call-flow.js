// 전화 예약 흐름 (VoiceML).
// 손님이 업장 번호로 전화 → 한국AI통신이 우리 /voice로 물어봄 → 우리가 VoiceML로 "이렇게 말하고, 키패드를 받아라"라고 답함.
// 손님이 누른 번호는 Gather의 action 주소(/voice/step?...)로 다시 들어온다.
// 상태(고른 항목·날짜 등)는 action 주소의 쿼리에 담아서, 서버가 통화별 메모리를 들고 있을 필요가 없다.
//
//   처음 → [1 예약] 항목 → 날짜 → 시간 → 확인 → 저장 + 확인 문자 + 사장님 알림
//         [2 영업시간·위치 안내 + 같은 내용 문자]
//         [3 내 예약 확인·취소]
//         [0 직원 연결 (영업시간에만)]

import { availableDays, availableSlots, describeHours, isOpenNow } from "./schedule.js";
import { notifyOwner, sendCancelNotice, sendConfirmation } from "./notify.js";
import { sayDate, sayTime, shortDate, toKst } from "./time.js";
import { josa } from "./korean.js";
import { dial, gather, hangup, pause, redirect, response, say } from "./voiceml.js";

const PAGE = 8; // 시간은 한 번에 8개까지 (1~8번), 9번은 다음 시간대

function stepUrl(ctx, params) {
  const q = new URLSearchParams(Object.entries(params).filter(([, v]) => v !== undefined && v !== ""));
  return `${ctx.publicUrl}/voice/step?${q}`;
}

/** 번호를 받는 질문 하나: 안내를 읽고 → 키패드 1자리 → 아무것도 안 누르면 다시 묻기(2번까지) */
function askBase(ctx, state, text, retries = 0) {
  const next = stepUrl(ctx, { ...state, r: undefined });
  if (retries >= 3) {
    return response(say(`입력이 없어 전화를 끊을게요. 문자로 '예약'이라고 보내 주셔도 예약할 수 있어요. 감사합니다.`), hangup());
  }
  return response(
    gather({ numDigits: 1, timeout: 6, action: next }, say(text)),
    say("입력이 없었어요."),
    redirect(stepUrl(ctx, { ...state, r: retries + 1, repeat: 1 })),
  );
}

export async function handleVoice(ctx, query, params) {
  const step = query.step ?? "start";
  const state = { ...query };
  delete state.repeat;
  const digits = query.repeat ? undefined : params.Digits;
  const from = params.From;
  const now = ctx.now();
  const { cfg, store } = ctx;
  // 아무것도 안 눌러서 다시 묻는 중이면 그 횟수를 이어 간다 (세 번 연속이면 끊음)
  const retries = query.repeat ? Number(query.r ?? 0) : 0;
  const ask = (s, text) => askBase(ctx, s, text, retries);

  // Redirect로 같은 단계를 다시 묻는 경우: 손님 입력 없이 질문만 다시
  const reask = () => handlers[step].question();

  const handlers = {
    start: {
      question: () => {
        const open = isOpenNow(cfg, now);
        const hello = state.again
          ? ""
          : `안녕하세요, ${cfg.name}입니다. ${open ? "" : "지금은 영업시간이 아니지만, 전화로 바로 예약하실 수 있어요. "}`;
        const menu = `예약은 1번, 영업시간과 위치 안내는 2번, 예약 확인과 취소는 3번${open && cfg.transferNumber ? ", 직원 연결은 0번" : ""}을 눌러 주세요.`;
        return ask({ step: "menu", again: 1 }, hello + menu);
      },
    },
    menu: {
      question: () => handlers.start.question(),
      answer: async (d) => {
        if (d === "1") return handlers.service.question();
        if (d === "2") {
          const info = `영업시간은 ${describeHours(cfg)}. 주소는 ${cfg.address}입니다.`;
          if (from) await ctx.client.sendMessage({ to: from, from: cfg.phoneNumber, body: `[${cfg.name}] ${info}\n예약은 이 번호로 '예약'이라고 문자 주세요.` });
          return response(say(info + (from ? " 같은 내용을 문자로도 보내 드렸어요." : "")), pause(1), redirect(stepUrl(ctx, { step: "start", again: 1 })));
        }
        if (d === "3") return handlers.manage.question();
        if (d === "0" && cfg.transferNumber && isOpenNow(cfg, now)) {
          return response(say("직원에게 연결할게요. 잠시만 기다려 주세요."), dial(cfg.transferNumber, { timeout: 20 }), say("지금은 직원이 받을 수 없어요. 문자로 남겨 주시면 연락드릴게요."), hangup());
        }
        return null;
      },
    },
    service: {
      question: () => {
        const list = cfg.services.map((s, i) => `${josa(s.name, "은/는")} ${i + 1}번`).join(", ");
        return ask({ step: "service" }, `어떤 예약을 원하세요? ${list}을 눌러 주세요.`);
      },
      answer: async (d) => {
        const s = cfg.services[Number(d) - 1];
        if (!s) return null;
        state.s = s.id;
        return handlers.day.question();
      },
    },
    day: {
      days: () => availableDays(cfg, store.reservations, state.s, now, 3),
      question: () => {
        const days = handlers.day.days();
        if (!days.length) return response(say(`죄송해요. ${cfg.bookingWindowDays}일 안에 예약할 수 있는 시간이 없어요. 직원이 확인 후 연락드릴게요.`), hangup());
        const list = days.map((d, i) => `${sayDate(d)}은 ${i + 1}번`).join(", ");
        return ask({ step: "day", s: state.s }, `가장 빠른 날은 ${list}입니다.`);
      },
      answer: async (d) => {
        const day = handlers.day.days()[Number(d) - 1];
        if (!day) return null;
        Object.assign(state, { d: day, o: 0 });
        return handlers.time.question();
      },
    },
    time: {
      slots: () => availableSlots(cfg, store.reservations, state.d, state.s, now),
      question: () => {
        const all = handlers.time.slots();
        const o = Number(state.o ?? 0) % Math.max(all.length, 1);
        const page = all.slice(o, o + PAGE);
        if (!page.length) return handlers.day.question();
        const list = page.map((t, i) => `${sayTime(t)} ${i + 1}번`).join(", ");
        const more = all.length > o + PAGE ? " 더 늦은 시간은 9번," : "";
        return ask({ step: "time", s: state.s, d: state.d, o }, `${sayDate(state.d)} 예약 가능한 시간은 ${list}.${more} 다른 날짜는 별표를 눌러 주세요.`);
      },
      answer: async (d) => {
        if (d === "*") return handlers.day.question();
        const all = handlers.time.slots();
        const o = Number(state.o ?? 0);
        if (d === "9" && all.length > o + PAGE) { state.o = o + PAGE; return handlers.time.question(); }
        const t = all.slice(o, o + PAGE)[Number(d) - 1];
        if (!t) return null;
        state.t = t;
        return handlers.confirm.question();
      },
    },
    confirm: {
      question: () => {
        const s = cfg.services.find((x) => x.id === state.s);
        return ask({ step: "confirm", s: state.s, d: state.d, t: state.t }, `${sayDate(state.d)} ${sayTime(state.t)}, ${josa(s.name, "으로/로")} 예약할까요? 확정은 1번, 시간을 다시 고르려면 2번을 눌러 주세요.`);
      },
      answer: async (d) => {
        if (d === "2") { state.o = 0; return handlers.time.question(); }
        if (d !== "1") return null;
        // 고르는 사이에 다른 손님이 먼저 예약했을 수 있으니 저장 직전에 다시 확인
        if (!availableSlots(cfg, store.reservations, state.d, state.s, now).includes(state.t)) {
          return response(say("방금 그 시간이 마감됐어요. 다른 시간을 골라 주세요."), redirect(stepUrl(ctx, { step: "time", s: state.s, d: state.d, repeat: 1 })));
        }
        const s = cfg.services.find((x) => x.id === state.s);
        const r = store.addReservation({ phone: from, serviceId: s.id, serviceName: s.name, minutes: s.minutes, date: state.d, time: state.t, channel: "phone", now });
        if (from) await sendConfirmation(ctx, r);
        await notifyOwner(ctx, `전화 예약 ${r.code}: ${shortDate(r.date)} ${r.time} ${r.serviceName} (${from ?? "번호 없음"})`);
        const code = r.code.slice(1).split("").join(" ");
        return response(say(`예약이 확정됐어요. 예약번호는 알 ${code}번입니다. ${from ? "확인 문자를 보내 드렸어요. " : ""}감사합니다.`), hangup());
      },
    },
    manage: {
      list: () => store.upcomingFor(from, toKst(now).date),
      question: () => {
        const list = handlers.manage.list();
        if (!list.length) return response(say("이 번호로 된 예약이 없어요. 예약하시려면 1번을 눌러 주세요."), redirect(stepUrl(ctx, { step: "start", again: 1 })));
        const r = list[0];
        return ask({ step: "manage" }, `${sayDate(r.date)} ${sayTime(r.time)} ${r.serviceName} 예약이 있어요.${list.length > 1 ? ` 그 밖에 ${list.length - 1}건이 더 있어요.` : ""} 이 예약을 취소하려면 9번, 처음으로 가려면 별표를 눌러 주세요.`);
      },
      answer: async (d) => {
        if (d === "*") return handlers.start.question();
        if (d !== "9") return null;
        const r = store.cancelReservation(handlers.manage.list()[0]?.code, now);
        if (!r) return null;
        await sendCancelNotice(ctx, r);
        await notifyOwner(ctx, `전화 취소 ${r.code}: ${shortDate(r.date)} ${r.time} ${r.serviceName}`);
        return response(say("예약을 취소했어요. 취소 문자를 보내 드렸어요. 감사합니다."), hangup());
      },
    },
  };

  const h = handlers[step];
  if (!h) return handlers.start.question();
  if (digits === undefined || !h.answer) return reask();
  const out = await h.answer(digits);
  if (out) return out;
  // 없는 번호를 누름 → 같은 질문 다시
  return response(say("잘못 누르셨어요."), redirect(stepUrl(ctx, { ...state, repeat: 1 })));
}
