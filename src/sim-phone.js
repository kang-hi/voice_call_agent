// 가짜 전화기: 서버가 돌려준 VoiceML을 실제 통화처럼 해석해 '들리는 말'을 글로 남긴다.
// 데모 대본(scripts/demo.mjs)과 자동 테스트가 함께 쓴다. (브라우저 시뮬레이터는 같은 규칙을 화면에서 수행)

import { parseXml } from "./voiceml.js";

export async function simulateCall(baseUrl, { from, keys, onLine = () => {} }) {
  const callId = "CA-sim-" + Math.random().toString(36).slice(2, 8);
  const lines = [];
  const push = (who, text) => { lines.push({ who, text }); onLine(who, text); };
  const queue = [...keys];

  const post = async (payload) => {
    const r = await fetch(`${baseUrl}/sim/voice`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ callId, from, ...payload }) });
    const { status, text } = await r.json();
    if (status !== 200) throw new Error(`VoiceML 요청 실패 ${status}: ${text}`);
    return parseXml(text);
  };

  let doc = await post({});
  for (let hops = 0; hops < 60; hops++) {
    let next = null;
    for (const verb of doc.children) {
      if (verb.name === "Say") push("에이전트", verb.text);
      else if (verb.name === "Gather") {
        for (const c of verb.children) if (c.name === "Say") push("에이전트", c.text);
        if (!queue.length) { push("손님", "(전화를 끊음)"); return lines; }
        const k = queue.shift();
        push("손님", k === "" ? "(아무것도 안 누름)" : `[${k}] 누름`);
        if (k === "") continue; // Gather 시간 초과 → 다음 동사로
        next = { url: verb.attrs.action, digits: k };
        break;
      } else if (verb.name === "Redirect") { next = { url: verb.text }; break; }
      else if (verb.name === "Dial") push("시스템", `직원 번호 ${verb.children[0]?.text}로 연결`);
      else if (verb.name === "Hangup") { push("시스템", "통화 종료"); return lines; }
    }
    if (!next) { push("시스템", "통화 종료"); return lines; }
    doc = await post(next);
  }
  throw new Error("통화가 끝나지 않아요 (무한 반복?)");
}

export async function simulateSms(baseUrl, from, text) {
  const r = await fetch(`${baseUrl}/sim/sms`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ from, text }) });
  const out = await r.json();
  if (out.status !== 204) throw new Error(`문자 웹훅 실패 ${out.status}: ${out.text}`);
}
