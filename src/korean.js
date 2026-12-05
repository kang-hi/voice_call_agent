// 받침에 맞는 조사 고르기: josa("펌", "은/는") → "펌은", josa("커트", "으로/로") → "커트로"
export function hasBatchim(word) {
  const ch = String(word).trim().at(-1) ?? "";
  const code = ch.charCodeAt(0) - 0xac00;
  if (code < 0 || code > 11171) return /[0136789LMNRlmnr]$/.test(ch); // 숫자·영문: 일·삼·육·칠·팔·구·십 등
  return code % 28 !== 0;
}
const rieul = (word) => (String(word).trim().at(-1).charCodeAt(0) - 0xac00) % 28 === 8;

export function josa(word, pair) {
  const [withB, withoutB] = pair.split("/");
  if (pair === "으로/로") return word + (hasBatchim(word) && !rieul(word) ? "으로" : "로");
  return word + (hasBatchim(word) ? withB : withoutB);
}
