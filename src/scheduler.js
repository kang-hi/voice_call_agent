// 서버 안에서 1분마다 도는 예약 작업. 서버가 24시간 켜져 있으니 외부 크론이 필요 없다.
//  - 아침 리포트 (reportTime, 기본 9시)        — 놓쳤으면 3시간 안에는 늦게라도 보냄
//  - 전날 리마인드 (reminderTime, 기본 18시)    — 내일 예약 손님께 한 번씩
//  - 개인정보 파기 (하루 한 번)                — retentionDays 지난 예약의 전화번호 삭제
// 각 작업은 '오늘 이미 했는지'를 DB에 적어 두어, 서버가 재시작돼도 두 번 하지 않는다.

import { sendDailyReport, sendReminders } from "./notify.js";
import { addDays, toKst, toMinutes } from "./time.js";

export async function tick(ctx) {
  const { cfg, store } = ctx;
  const t = ctx.now();
  const k = toKst(t);
  const done = store.getSetting("jobs") ?? {};
  const mark = (job) => { done[job] = k.date; store.setSetting("jobs", done); };
  const due = (job, hhmm, windowMin) => done[job] !== k.date && k.minutes >= toMinutes(hhmm) && k.minutes < toMinutes(hhmm) + windowMin;
  const ran = [];

  if (due("report", cfg.reportTime, 180)) {
    mark("report"); // 먼저 표시 — 발송이 실패해도 1분마다 다시 보내지 않게
    await sendDailyReport(ctx);
    ran.push("report");
  }
  if (due("reminder", cfg.reminderTime, 180)) {
    mark("reminder");
    const n = await sendReminders(ctx);
    ran.push(`reminder:${n}`);
  }
  if (done.purge !== k.date) {
    mark("purge");
    const cutoff = addDays(k.date, -cfg.retentionDays);
    const r = store.purgeBefore(cutoff, new Date(t.getTime() - cfg.retentionDays * 86400000).toISOString());
    ran.push(`purge:${r.reservations}`);
  }
  return ran;
}

export function startScheduler(ctx) {
  const run = () => tick(ctx).then((r) => r.length && ctx.log("예약 작업", r.join(", "))).catch((e) => ctx.reportError("예약 작업", e));
  run();
  return setInterval(run, 60 * 1000);
}
