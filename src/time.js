// 한국 시간(KST, UTC+9) 기준 날짜·시각 도우미.
// 서버가 어느 나라에 있든 업장 시간은 항상 KST로 계산한다. (한국은 서머타임이 없어 +9 고정)

const KST_OFFSET_MS = 9 * 60 * 60 * 1000;
export const WEEKDAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
const WEEKDAY_KO = ["일", "월", "화", "수", "목", "금", "토"];

/** Date → { date: "2026-12-07", minutes: 분(0~1439), weekday: "mon" } (KST) */
export function toKst(now) {
  const k = new Date(now.getTime() + KST_OFFSET_MS);
  const date = k.toISOString().slice(0, 10);
  return { date, minutes: k.getUTCHours() * 60 + k.getUTCMinutes(), weekday: WEEKDAYS[k.getUTCDay()] };
}

/** KST 날짜 + "HH:MM" → Date */
export function kstToDate(date, hhmm) {
  const [h, m] = hhmm.split(":").map(Number);
  const [y, mo, d] = date.split("-").map(Number);
  return new Date(Date.UTC(y, mo - 1, d, h, m) - KST_OFFSET_MS);
}

export function addDays(date, n) {
  const [y, m, d] = date.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}

export function weekdayOf(date) {
  const [y, m, d] = date.split("-").map(Number);
  return WEEKDAYS[new Date(Date.UTC(y, m - 1, d)).getUTCDay()];
}

export function toMinutes(hhmm) {
  const [h, m] = hhmm.split(":").map(Number);
  return h * 60 + m;
}

export function toHHMM(minutes) {
  return `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
}

/** "2026-12-07" → "12월 7일 월요일" */
export function sayDate(date) {
  const [, m, d] = date.split("-").map(Number);
  const wd = WEEKDAY_KO[WEEKDAYS.indexOf(weekdayOf(date))];
  return `${m}월 ${d}일 ${wd}요일`;
}

/** "2026-12-07" → "12/7(월)" — 문자용 짧은 표기 */
export function shortDate(date) {
  const [, m, d] = date.split("-").map(Number);
  return `${m}/${d}(${WEEKDAY_KO[WEEKDAYS.indexOf(weekdayOf(date))]})`;
}

/** "14:30" → "오후 2시 30분" */
export function sayTime(hhmm) {
  const [h, m] = hhmm.split(":").map(Number);
  const ampm = h < 12 ? "오전" : h === 12 ? "낮" : "오후";
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${ampm} ${h12}시${m ? ` ${m}분` : ""}`;
}

export function weekdayKo(weekday) {
  return WEEKDAY_KO[WEEKDAYS.indexOf(weekday)];
}
