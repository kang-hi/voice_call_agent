// 영업시간·휴무일·정원을 보고 예약 가능한 날짜와 시간을 계산한다.

import { addDays, toHHMM, toKst, toMinutes, weekdayOf, weekdayKo, sayTime } from "./time.js";

/** 그 날의 영업 시간 [시작분, 끝분] 또는 휴무면 null */
export function openRange(cfg, date) {
  if (cfg.holidays.includes(date)) return null;
  const h = cfg.hours[weekdayOf(date)];
  return h ? [toMinutes(h[0]), toMinutes(h[1])] : null;
}

export function isOpenNow(cfg, now) {
  const k = toKst(now);
  const r = openRange(cfg, k.date);
  return !!r && k.minutes >= r[0] && k.minutes < r[1];
}

/** 이 예약이 [start, end) 분 구간과 겹치는가 */
function overlaps(res, date, start, end) {
  if (res.date !== date || res.status !== "confirmed") return false;
  const s = toMinutes(res.time);
  return s < end && start < s + res.minutes;
}

/**
 * 그 날 그 항목으로 예약할 수 있는 시작 시각 목록("HH:MM").
 * 시술 시간 전체가 영업시간 안에 들어가고, 시술이 걸치는 모든 칸에 자리가 남아야 한다.
 */
export function availableSlots(cfg, reservations, date, serviceId, now) {
  const service = cfg.services.find((s) => s.id === serviceId);
  const range = openRange(cfg, date);
  if (!service || !range) return [];
  const k = toKst(now);
  const earliest = date === k.date ? k.minutes + cfg.minLeadMinutes : -1;
  if (date < k.date) return [];

  const slots = [];
  for (let start = range[0]; start + service.minutes <= range[1]; start += cfg.slotMinutes) {
    if (start < earliest) continue;
    let ok = true;
    for (let t = start; t < start + service.minutes; t += cfg.slotMinutes) {
      const used = reservations.filter((r) => overlaps(r, date, t, t + cfg.slotMinutes)).length;
      if (used >= cfg.capacityPerSlot) { ok = false; break; }
    }
    if (ok) slots.push(toHHMM(start));
  }
  return slots;
}

/** 예약 가능한 가장 가까운 날짜 limit개 */
export function availableDays(cfg, reservations, serviceId, now, limit = 3) {
  const days = [];
  const today = toKst(now).date;
  for (let i = 0; i <= cfg.bookingWindowDays && days.length < limit; i++) {
    const d = addDays(today, i);
    if (availableSlots(cfg, reservations, d, serviceId, now).length) days.push(d);
  }
  return days;
}

/** "월~목 오전 10시~오후 8시, 금 …, 일요일 휴무" 같은 안내 문장 */
export function describeHours(cfg) {
  const order = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"];
  const groups = [];
  for (const wd of order) {
    const h = cfg.hours[wd];
    const key = h ? `${sayTime(h[0])}부터 ${sayTime(h[1])}까지` : "휴무";
    const last = groups.at(-1);
    if (last && last.key === key) last.days.push(wd);
    else groups.push({ key, days: [wd] });
  }
  return groups
    .map((g) => {
      const names = g.days.length > 2 ? `${weekdayKo(g.days[0])}요일부터 ${weekdayKo(g.days.at(-1))}요일` : g.days.map((d) => `${weekdayKo(d)}요일`).join("과 ");
      return g.key === "휴무" ? `${names}은 쉬어요` : `${names}은 ${g.key}`;
    })
    .join(", ");
}
