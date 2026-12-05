// 업장 설정 파일(config/business.json)을 읽고 검사한다.
// 고객이 직접 고치는 파일이라, 틀린 곳을 한국어로 정확히 알려 주는 것이 중요하다.

import { readFileSync } from "node:fs";
import { WEEKDAYS, toMinutes } from "./time.js";

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
const PHONE = /^0\d{8,10}$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

export function loadConfig(path) {
  let raw;
  try {
    raw = JSON.parse(readFileSync(path, "utf8"));
  } catch (e) {
    throw new Error(`설정 파일을 읽을 수 없어요: ${path} (${e.message})`);
  }
  return validateConfig(raw);
}

export function validateConfig(c) {
  const errors = [];
  const need = (cond, msg) => cond || errors.push(msg);

  need(typeof c.name === "string" && c.name.trim(), "name(업장 이름)이 필요해요.");
  need(PHONE.test(c.phoneNumber ?? ""), "phoneNumber는 한국AI통신에서 받은 번호를 숫자만 적어 주세요. 예: 07012341234");
  if (c.ownerPhone) need(PHONE.test(c.ownerPhone), "ownerPhone(사장님 휴대폰)은 숫자만 적어 주세요.");
  if (c.transferNumber) need(PHONE.test(c.transferNumber), "transferNumber(직원 연결 번호)는 숫자만 적어 주세요.");

  need(c.hours && typeof c.hours === "object", "hours(요일별 영업시간)가 필요해요.");
  for (const wd of WEEKDAYS) {
    const h = c.hours?.[wd];
    if (h === null || h === undefined) continue; // 휴무
    need(
      Array.isArray(h) && h.length === 2 && HHMM.test(h[0]) && HHMM.test(h[1]) && toMinutes(h[0]) < toMinutes(h[1]),
      `hours.${wd}는 ["10:00", "20:00"]처럼 시작·끝 시각을 적거나, 쉬는 날이면 null로 두세요.`,
    );
  }
  for (const d of c.holidays ?? []) need(DATE.test(d), `holidays의 "${d}"는 2026-12-25처럼 적어 주세요.`);

  need(Number.isInteger(c.slotMinutes) && c.slotMinutes >= 10 && 60 % c.slotMinutes === 0, "slotMinutes는 10·15·20·30·60 중 하나로 적어 주세요.");
  need(Number.isInteger(c.capacityPerSlot) && c.capacityPerSlot >= 1, "capacityPerSlot(같은 시간에 받을 수 있는 손님 수)은 1 이상이어야 해요.");
  c.bookingWindowDays ??= 14;
  c.minLeadMinutes ??= 60;
  c.reportTime ??= "09:00";     // 사장님 아침 리포트
  c.reminderTime ??= "18:00";   // 전날 리마인드 문자
  c.retentionDays ??= 90;       // 지난 예약의 전화번호 보관 기간 (개인정보 파기)
  need(HHMM.test(c.reportTime) && HHMM.test(c.reminderTime), "reportTime·reminderTime은 \"09:00\"처럼 적어 주세요.");
  need(Number.isInteger(c.retentionDays) && c.retentionDays >= 1, "retentionDays(전화번호 보관 일수)는 1 이상이어야 해요.");

  need(Array.isArray(c.services) && c.services.length >= 1 && c.services.length <= 9, "services(예약 항목)는 1~9개여야 해요. (전화 키패드 1~9번에 하나씩)");
  for (const s of c.services ?? []) {
    need(s.id && s.name, "services의 각 항목에 id와 name이 필요해요.");
    need(Number.isInteger(s.minutes) && s.minutes > 0 && s.minutes % c.slotMinutes === 0, `services "${s.name}"의 minutes는 ${c.slotMinutes}의 배수여야 해요.`);
  }
  for (const f of c.faq ?? []) need(Array.isArray(f.keywords) && f.keywords.length && f.answer, "faq의 각 항목에 keywords(배열)와 answer가 필요해요.");

  if (errors.length) throw new Error("설정 파일을 고쳐 주세요:\n- " + errors.join("\n- "));
  c.faq ??= [];
  c.holidays ??= [];
  c.alimtalk ??= {};
  return c;
}
