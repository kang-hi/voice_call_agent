import { test } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { loadConfig, validateConfig } from "../src/config.js";
import { availableDays, availableSlots, isOpenNow } from "../src/schedule.js";
import { KoreaAITelClient, isFreshTimestamp, signWebhook, smsBytes, splitSms, SMS_MAX_BYTES, verifyWebhook } from "../src/koreaaitel.js";
import { parseBookingText } from "../src/sms-flow.js";
import { josa } from "../src/korean.js";
import { parseXml, response, say, gather } from "../src/voiceml.js";

const cfg = loadConfig("config/business.json");
const at = (iso) => new Date(iso);
const res = (date, time, minutes = 30) => ({ date, time, minutes, status: "confirmed" });

test("영업시간: 월요일 밤엔 닫힘, 낮엔 열림, 일요일·공휴일은 휴무", () => {
  assert.equal(isOpenNow(cfg, at("2026-12-07T22:30:00+09:00")), false);
  assert.equal(isOpenNow(cfg, at("2026-12-07T14:00:00+09:00")), true);
  assert.equal(isOpenNow(cfg, at("2026-12-13T14:00:00+09:00")), false); // 일요일
  assert.deepEqual(availableSlots(cfg, [], "2026-12-25", "cut", at("2026-12-20T09:00:00+09:00")), []); // 크리스마스 휴무
});

test("예약 가능 시간: 마감 전 시술이 끝나야 하고, 당일은 1시간 뒤부터", () => {
  const now = at("2026-12-07T09:00:00+09:00");
  const perm = availableSlots(cfg, [], "2026-12-08", "perm", now); // 120분, 20시 마감
  assert.equal(perm[0], "10:00");
  assert.equal(perm.at(-1), "18:00");
  const today = availableSlots(cfg, [], "2026-12-07", "cut", at("2026-12-07T15:10:00+09:00"));
  assert.equal(today[0], "16:30"); // 15:10 + 60분 = 16:10 이후 첫 칸
});

test("정원: 같은 시간 2명 차면 그 시간과 겹치는 긴 시술도 막힘", () => {
  const now = at("2026-12-07T09:00:00+09:00");
  const booked = [res("2026-12-08", "14:00"), res("2026-12-08", "14:00")];
  const cut = availableSlots(cfg, booked, "2026-12-08", "cut", now);
  assert.ok(!cut.includes("14:00") && cut.includes("14:30"));
  const perm = availableSlots(cfg, booked, "2026-12-08", "perm", now);
  assert.ok(!perm.includes("12:30") && !perm.includes("13:00") && perm.includes("12:00")); // 12:30~14:30은 14시와 겹침
  const canceled = [{ ...booked[0], status: "canceled" }, booked[1]];
  assert.ok(availableSlots(cfg, canceled, "2026-12-08", "cut", now).includes("14:00"));
});

test("가장 빠른 날: 일요일은 건너뜀", () => {
  const days = availableDays(cfg, [], "cut", at("2026-12-12T19:00:00+09:00"), 2); // 토요일 저녁(18시 마감 뒤)
  assert.deepEqual(days, ["2026-12-14", "2026-12-15"]);
});

test("웹훅 서명: 문서 알고리즘(URL + 정렬된 key+value → HMAC-SHA256 → Base64)과 일치", () => {
  const url = "https://example.com/sms";
  const params = { To: "07012341234", From: "01055556666", Body: "예약" };
  const manual = createHmac("sha256", "secret").update(url + "Body예약From01055556666To07012341234").digest("base64");
  assert.equal(signWebhook(url, params, "secret"), manual);
  assert.equal(verifyWebhook({ url, params, signature: manual, signingSecret: "secret" }), true);
  assert.equal(verifyWebhook({ url, params: { ...params, Body: "취소" }, signature: manual, signingSecret: "secret" }), false);
  assert.equal(verifyWebhook({ url: url + "?x=1", params, signature: manual, signingSecret: "secret" }), false);
  assert.equal(verifyWebhook({ url, params, signature: undefined, signingSecret: "secret" }), false);
});

test("재전송 방어: 15분 넘은 Timestamp는 거절", () => {
  const now = at("2026-12-07T12:00:00Z");
  assert.equal(isFreshTimestamp("2026-12-07T11:50:00Z", now), true);
  assert.equal(isFreshTimestamp("2026-12-07T11:40:00Z", now), false);
  assert.equal(isFreshTimestamp("2026-12-07T12:05:00Z", now), false);
  assert.equal(isFreshTimestamp(undefined, now), false);
});

test("문자 한 문장 읽기", () => {
  const now = at("2026-12-07T22:30:00+09:00");
  assert.deepEqual(parseBookingText(cfg, "펌 내일 오후 2시 가능해요?", now), { serviceId: "perm", date: "2026-12-08", time: "14:00" });
  assert.deepEqual(parseBookingText(cfg, "커트 12/9 3시 반", now), { serviceId: "cut", date: "2026-12-09", time: "15:30" });
  assert.deepEqual(parseBookingText(cfg, "두피클리닉 1월 3일 11:00", now), { serviceId: "clinic", date: "2027-01-03", time: "11:00" });
  assert.deepEqual(parseBookingText(cfg, "오전 10시 되나요", now), { time: "10:00" });
});

test("조사", () => {
  assert.equal(josa("펌", "은/는"), "펌은");
  assert.equal(josa("커트", "은/는"), "커트는");
  assert.equal(josa("펌", "으로/로"), "펌으로");
  assert.equal(josa("커트", "으로/로"), "커트로");
  assert.equal(josa("두피 클리닉", "으로/로"), "두피 클리닉으로");
});

test("VoiceML 만들기·읽기, 특수문자 이스케이프", () => {
  const xml = response(gather({ numDigits: 1, action: "https://x/voice/step?a=1&b=2" }, say("A&B <안내>")));
  const doc = parseXml(xml);
  assert.equal(doc.name, "Response");
  assert.equal(doc.children[0].attrs.action, "https://x/voice/step?a=1&b=2");
  assert.equal(doc.children[0].children[0].text, "A&B <안내>");
});

test("설정 파일 오류는 한국어로 알려 줌", () => {
  assert.throws(() => validateConfig({ name: "x", phoneNumber: "123", hours: {}, slotMinutes: 7, capacityPerSlot: 0, services: [] }), /phoneNumber[\s\S]*slotMinutes[\s\S]*capacityPerSlot[\s\S]*services/);
});

test("문자 나누기: 90바이트 안으로 끊고, 줄바꿈에서 우선 끊는다", () => {
  assert.equal(smsBytes("가a1"), 4);
  const long = "[하늘 헤어살롱] 예약을 도와드릴게요.\n원하시는 시술 번호를 답장해 주세요.\n1 커트 30분\n2 펌 120분\n3 염색 90분\n4 두피 클리닉 60분";
  const parts = splitSms(long);
  assert.ok(parts.length >= 2);
  for (const p of parts) assert.ok(smsBytes(p) <= SMS_MAX_BYTES - 7, p);
  assert.equal(parts.join(" ").replace(/\s+/g, ""), long.replace(/\s+/g, ""));
});

test("LMS 미지원(422 type_not_supported)이면 SMS 여러 통으로 나눠 보내고, 그다음부턴 바로 나눈다", async () => {
  const sent = [];
  const fetchImpl = async (url, opt) => {
    const b = JSON.parse(opt.body);
    if (smsBytes(b.Body) > SMS_MAX_BYTES) return new Response(JSON.stringify({ code: "type_not_supported", error: "LMS 미지원" }), { status: 422 });
    sent.push(b.Body);
    return new Response(JSON.stringify({ ok: true }), { status: 201 });
  };
  const c = new KoreaAITelClient({ apiKey: "k", accountId: "a", fetchImpl });
  const long = "가나다라마바사아자차카타파하 ".repeat(8);
  const r = await c.sendMessage({ to: "01000000000", from: "07000000000", body: long });
  assert.ok(r.split >= 2);
  assert.ok(sent.every((b) => smsBytes(b) <= SMS_MAX_BYTES) && sent[0].startsWith("(1/"));
  const before = c.outbox.length;
  await c.sendMessage({ to: "01000000000", from: "07000000000", body: long });
  assert.equal(c.outbox.length - before, r.split); // 거절 시도 없이 바로 나눔
});
