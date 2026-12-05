// VoiceML(통화 제어 XML) 만들기 + 읽기.
// 만들기: 우리 서버가 한국AI통신에 돌려주는 응답.
// 읽기: 시뮬레이터·데모·테스트가 그 응답을 '전화기'처럼 해석할 때 쓴다. (우리가 만든 단순한 XML만 읽으면 됨)

export const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

const attrs = (a = {}) =>
  Object.entries(a)
    .filter(([, v]) => v !== undefined && v !== null)
    .map(([k, v]) => ` ${k}="${esc(v)}"`)
    .join("");

export const say = (text) => `<Say language="ko">${esc(text)}</Say>`;
export const pause = (length = 1) => `<Pause length="${length}"/>`;
export const gather = (a, ...inner) => `<Gather${attrs(a)}>${inner.join("")}</Gather>`;
export const redirect = (url) => `<Redirect>${esc(url)}</Redirect>`;
export const dial = (number, a) => `<Dial${attrs(a)}><Number>${esc(number)}</Number></Dial>`;
export const hangup = () => `<Hangup/>`;
export const response = (...verbs) => `<?xml version="1.0" encoding="UTF-8"?><Response>${verbs.join("")}</Response>`;

/** 아주 작은 XML 해석기 — { name, attrs, children, text } 트리를 돌려준다. */
export function parseXml(xml) {
  const src = xml.replace(/<\?xml[^>]*\?>/, "").trim();
  let i = 0;
  const unesc = (s) => s.replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");

  function node() {
    const open = /^<([A-Za-z]+)((?:\s+[A-Za-z]+="[^"]*")*)\s*(\/?)>/.exec(src.slice(i));
    if (!open) throw new Error("VoiceML 해석 실패: " + src.slice(i, i + 40));
    i += open[0].length;
    const el = { name: open[1], attrs: {}, children: [], text: "" };
    for (const m of open[2].matchAll(/([A-Za-z]+)="([^"]*)"/g)) el.attrs[m[1]] = unesc(m[2]);
    if (open[3]) return el;
    while (!src.startsWith(`</${el.name}>`, i)) {
      if (src[i] === "<") el.children.push(node());
      else {
        const end = src.indexOf("<", i);
        el.text += unesc(src.slice(i, end));
        i = end;
      }
    }
    i += el.name.length + 3;
    return el;
  }
  return node();
}
