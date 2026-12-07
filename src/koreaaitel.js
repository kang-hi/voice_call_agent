// 한국AI통신 REST API 연결 + 웹훅 서명 검증.
// 공식 문서(https://koreaaitel.com/docs) 기준. SDK 없이 fetch로 직접 호출해서 설치할 것이 없다.
//
// API 키가 없으면 '드라이런' — 실제로 보내지 않고, 보냈을 요청을 outbox에 기록한다.
// 시뮬레이터와 테스트는 이 outbox를 보고 "어떤 문자가 나갔는지" 확인한다.

import { createHmac, timingSafeEqual } from "node:crypto";

export class KoreaAITelClient {
  constructor({ apiKey, accountId, baseUrl = "https://api.koreaaitel.com", fetchImpl = globalThis.fetch } = {}) {
    this.apiKey = apiKey;
    this.accountId = accountId;
    this.baseUrl = baseUrl.replace(/\/$/, "");
    this.fetch = fetchImpl;
    this.dryRun = !apiKey || !accountId;
    this.outbox = []; // 드라이런·실제 모두 보낸 요청을 남겨 둔다 (최근 200개)
  }

  async request(method, path, body) {
    const url = `${this.baseUrl}/v1/accounts/${this.accountId ?? "{accountId}"}${path}`;
    const entry = { at: new Date().toISOString(), method, path, body, dryRun: this.dryRun };
    this.outbox.push(entry);
    if (this.outbox.length > 200) this.outbox.shift();
    if (this.dryRun) return { dryRun: true };

    const res = await this.fetch(url, {
      method,
      headers: { Authorization: `Bearer ${this.apiKey}`, "Content-Type": "application/json" },
      body: body ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    const json = text ? safeJson(text) : null;
    entry.status = res.status;
    if (!res.ok) {
      // 문서: 오류는 code 필드로 구분 (예: recipient_blocked, from_not_registered)
      const err = new Error(`한국AI통신 API 오류 ${res.status} ${json?.code ?? ""} ${json?.message ?? text}`.trim());
      err.status = res.status;
      err.code = json?.code;
      throw err;
    }
    return json;
  }

  /**
   * 문자 발송 — 90바이트(한글 45자)를 넘으면 플랫폼이 LMS로 자동 전환.
   * 계정이 LMS를 못 쓰면(체험 계정 등, 422 type_not_supported) 짧은 SMS 여러 통으로 나눠 보낸다.
   * 한 번 거절되면 그 뒤로는 처음부터 나눠 보낸다.
   */
  async sendMessage({ to, from, body, subject }) {
    if (this.lmsUnsupported && smsBytes(body) > SMS_MAX_BYTES) return this.sendSplit({ to, from, body });
    try {
      return await this.request("POST", "/messages", { To: to, From: from, Body: body, ...(subject ? { Subject: subject } : {}) });
    } catch (e) {
      if (e.code !== "type_not_supported" || smsBytes(body) <= SMS_MAX_BYTES) throw e;
      this.lmsUnsupported = true;
      return this.sendSplit({ to, from, body });
    }
  }

  async sendSplit({ to, from, body }) {
    const parts = splitSms(body);
    const results = [];
    for (let i = 0; i < parts.length; i++) {
      const text = parts.length > 1 ? `(${i + 1}/${parts.length}) ${parts[i]}` : parts[i];
      results.push(await this.request("POST", "/messages", { To: to, From: from, Body: text }));
    }
    return { split: parts.length, results };
  }

  /** 알림톡 — 실패하면 치환된 본문이 문자로 대체 발송됨(Fallback 생략 시) */
  sendAlimtalk({ to, from, channelId, templateId, variables }) {
    return this.request("POST", "/messages", { To: to, From: from, Kakao: { ChannelId: channelId, TemplateId: templateId, Variables: variables } });
  }

  /** 번호로 걸려온 전화를 우리 VoiceML 웹훅으로 보내도록 설정 */
  routeNumberToWebhook(number, { webhookUrl, statusCallback }) {
    return this.request("PUT", `/numbers/${number}`, { routingType: "webhook", webhookUrl, webhookMethod: "POST", ...(statusCallback ? { statusCallback } : {}) });
  }

  /** 문자 수신 이벤트를 받을 계정 웹훅 등록 */
  createWebhook({ url, events }) {
    return this.request("POST", "/webhooks", { url, events });
  }
}

/** SMS 한 통 한도 (EUC-KR 기준 90바이트: 한글 2, 영문·숫자 1) */
export const SMS_MAX_BYTES = 90;
const PART_PREFIX_BYTES = 7; // "(1/3) " 자리

export function smsBytes(text) {
  let n = 0;
  for (const ch of String(text)) n += ch.codePointAt(0) > 127 ? 2 : 1;
  return n;
}

/** 긴 글을 SMS 크기로 나눈다 — 줄바꿈·띄어쓰기에서 끊고, 안 되면 글자 단위로 */
export function splitSms(text, max = SMS_MAX_BYTES - PART_PREFIX_BYTES) {
  const parts = [];
  let cur = "";
  const words = String(text).split(/(\n| )/);
  const push = () => { const t = cur.trim(); if (t) parts.push(t); cur = ""; };
  for (const w of words) {
    if (smsBytes(cur + w) <= max) { cur += w; continue; }
    push();
    if (smsBytes(w) <= max) { cur = w === "\n" || w === " " ? "" : w; continue; }
    for (const ch of w) {
      if (smsBytes(cur + ch) > max) push();
      cur += ch;
    }
  }
  push();
  return parts;
}

function safeJson(t) {
  try { return JSON.parse(t); } catch { return { raw: t }; }
}

/**
 * 웹훅 서명 만들기 — 문서의 알고리즘 그대로:
 * 등록한 URL 전체 + (파라미터를 키 사전순으로 정렬해 key+value를 구분자 없이 이어 붙인 것)
 * → HMAC-SHA256(서명 키) → Base64
 */
export function signWebhook(url, params, signingSecret) {
  const data = url + Object.keys(params).sort().map((k) => k + params[k]).join("");
  return createHmac("sha256", signingSecret).update(data, "utf8").digest("base64");
}

/** X-Signature 헤더 검증 (길이가 다르면 바로 실패, 같으면 시간 일정 비교) */
export function verifyWebhook({ url, params, signature, signingSecret }) {
  if (!signature || !signingSecret) return false;
  const expected = Buffer.from(signWebhook(url, params, signingSecret));
  const got = Buffer.from(signature);
  return expected.length === got.length && timingSafeEqual(expected, got);
}

/**
 * 재전송(replay) 방어 — 문자·상태 웹훅에는 서명된 Timestamp가 들어 있다.
 * 문서 권장: 15분보다 오래됐거나 30초 넘게 미래면 거절. (VoiceML 요청에는 Timestamp가 없음)
 */
export function isFreshTimestamp(timestamp, now = new Date(), maxAgeMs = 15 * 60 * 1000) {
  const t = Date.parse(timestamp);
  if (Number.isNaN(t)) return false;
  const age = now.getTime() - t;
  return age <= maxAgeMs && age >= -30 * 1000;
}
