// 손님에게 가는 확인 문자, 사장님에게 가는 알림, 매일 아침 운영 리포트.

import { isOpenNow } from "./schedule.js";
import { addDays, sayTime, shortDate, toKst } from "./time.js";

/** 예약 확인 — 알림톡이 설정돼 있으면 알림톡, 아니면 문자 */
export async function sendConfirmation(ctx, r, note = "") {
  const { cfg, client } = ctx;
  const when = `${shortDate(r.date)} ${sayTime(r.time)}`;
  const a = cfg.alimtalk;
  if (a.channelId && a.confirmTemplateId) {
    return client.sendAlimtalk({
      to: r.phone, from: cfg.phoneNumber, channelId: a.channelId, templateId: a.confirmTemplateId,
      variables: { 업장명: cfg.name, 예약일시: when, 예약항목: r.serviceName, 예약번호: r.code },
    });
  }
  const body =
    `[${cfg.name}] 예약이 확정됐어요.${note ? " " + note : ""}\n` +
    `- 일시: ${when}\n- 항목: ${r.serviceName}\n- 예약번호: ${r.code}\n` +
    `- 주소: ${cfg.address ?? ""}\n\n` +
    `확인·취소·변경은 이 번호로 '확인', '취소', '변경'이라고 문자 주세요.`;
  return client.sendMessage({ to: r.phone, from: cfg.phoneNumber, body, subject: `${cfg.name} 예약 확정` });
}

export async function sendCancelNotice(ctx, r) {
  const { cfg, client } = ctx;
  const body = `[${cfg.name}] ${shortDate(r.date)} ${sayTime(r.time)} ${r.serviceName} 예약(${r.code})이 취소됐어요.`;
  return client.sendMessage({ to: r.phone, from: cfg.phoneNumber, body });
}

/**
 * 사장님 알림 — 영업시간이면 바로 문자, 밤·휴무일이면 모아 두었다가 다음 날 아침 리포트에 묶는다.
 * (새벽에 사장님 휴대폰이 울리지 않게)
 */
export async function notifyOwner(ctx, text) {
  const { cfg, client, store, now } = ctx;
  if (!cfg.ownerPhone) return;
  const t = now();
  if (isOpenNow(cfg, t)) return client.sendMessage({ to: cfg.ownerPhone, from: cfg.phoneNumber, body: `[예약 에이전트] ${text}` });
  store.queueOwnerNote(text, t);
}

/** 운영 리포트 — 지난 24시간 예약·취소·문의 수 + 오늘 예약 목록 + 밤사이 쌓인 알림 */
export async function sendDailyReport(ctx) {
  const { cfg, client, store, now } = ctx;
  const t = now();
  const today = toKst(t).date;
  const since = t.getTime() - 24 * 60 * 60 * 1000;
  const recent = store.logsSince(new Date(since).toISOString());
  const count = (type) => recent.filter((l) => l.type === type).length;
  const todays = store.reservations
    .filter((r) => r.status === "confirmed" && r.date === today)
    .sort((a, b) => a.time.localeCompare(b.time));
  const queued = store.takeOwnerQueue();

  const lines = [
    `[${cfg.name}] ${shortDate(today)} 운영 리포트`,
    `지난 24시간: 새 예약 ${count("reserved")}건 · 취소 ${count("canceled")}건 · 문자 문의 ${count("sms_question")}건`,
    `오늘 예약 ${todays.length}건${todays.length ? ":" : ""}`,
    ...todays.map((r) => `- ${r.time} ${r.serviceName} (${r.phone.slice(-4)})`),
  ];
  if (queued.length) lines.push(`영업시간 밖 알림 ${queued.length}건:`, ...queued.map((q) => `- ${q.text}`));
  const tomorrow = store.reservations.filter((r) => r.status === "confirmed" && r.date === addDays(today, 1)).length;
  lines.push(`내일 예약 ${tomorrow}건`);
  const body = lines.join("\n");
  if (cfg.ownerPhone) await client.sendMessage({ to: cfg.ownerPhone, from: cfg.phoneNumber, body, subject: "운영 리포트" });
  return body;
}

/** 전날 리마인드 — 내일 예약이 있는 손님께 한 번씩 */
export async function sendReminders(ctx) {
  const { cfg, client, store, now } = ctx;
  const t = now();
  const tomorrow = addDays(toKst(t).date, 1);
  let sent = 0;
  for (const r of store.toRemind(tomorrow)) {
    const body = `[${cfg.name}] 내일 ${shortDate(r.date)} ${sayTime(r.time)} ${r.serviceName} 예약이 있어요(${r.code}). 못 오시게 되면 이 번호로 '취소'라고 답장 주세요.`;
    await client.sendMessage({ to: r.phone, from: cfg.phoneNumber, body });
    store.markReminded(r.code, t);
    sent++;
  }
  return sent;
}
