# 📞 전화·문자 예약 접수 에이전트 (한국AI통신)

> 영업시간이 끝난 밤에도 업장 번호로 걸려 온 전화와 문자로 예약을 받고, **확인 문자**를 보내고, 사장님께는 **아침에 한 번에** 정리해 알려 주는 에이전트입니다.
> 업장 정보는 `config/business.json` 하나만 고치면 되고, 설치할 라이브러리가 없습니다(Node.js만 있으면 됨).

![시뮬레이터 — 문자 예약과 아침 리포트까지 끝난 화면](docs/media/sim-end.png)

| 손님이 하는 일 | 에이전트가 하는 일 |
|---|---|
| 업장 번호로 **전화** → 키패드로 항목·날짜·시간 선택 | 영업시간·휴무일·정원을 보고 **남은 시간만** 읽어 줌 → 예약 저장 → **확인 문자** 발송 |
| **문자**로 `커트 내일 오후 3시` 한 줄 | 문장에서 항목·날짜·시간을 읽고 `예약할까요? (네/아니요)` → 확정 문자 |
| 문자로 `확인` / `취소` / `변경` | 이 번호의 예약을 찾아 보여 주거나 취소·변경 (변경 = 새 예약 + 기존 예약 취소) |
| 문자로 `주차 되나요?` | 설정한 FAQ로 바로 답장, 모르는 질문은 사장님께 넘김 |
| 밤 10시에 예약 | 사장님 휴대폰은 새벽에 울리지 않게 **보류** → 다음 날 아침 **운영 리포트**에 묶어서 |

한국AI통신 모집 분야 중 **③ 예약 접수(전화·문자 → 확인 문자)** 를 중심으로, **② 문자 FAQ 응답**과 **운영 리포트**까지 함께 다룹니다.

---

## 1분 만에 보기 (실제 번호 없이)

```bash
git clone <이 저장소> && cd koreaaitel-reservation-agent
npm run demo        # 터미널에서 전체 시나리오 재생
npm run sim         # 브라우저 시뮬레이터 → http://localhost:3000
npm test            # 자동 테스트 19개
```

- 필요한 것: **Node.js 20 이상**. `npm install`은 필요 없습니다 (외부 라이브러리 0개).
- 시뮬레이터에서 **▶ 자동 데모**를 누르면 아래 시나리오가 화면에서 그대로 재생됩니다. 키패드를 직접 눌러 봐도 됩니다.
- 시뮬레이터는 '한국AI통신 역할'을 대신합니다. 한국AI통신이 보내는 것과 **같은 형식의 서명된 웹훅**을 서버로 보내므로, 서명 검증부터 VoiceML 응답·문자 발송 요청까지 **운영과 똑같은 코드**를 지납니다. 문자는 실제로 보내지 않고(드라이런) 보낼 요청만 화면 가운데에 보여 줍니다.

| ① 밤 10시 반 전화 예약 | ② 문자로 시간 변경 |
|---|---|
| ![전화 예약](docs/media/sim-call.png) | ![문자 변경](docs/media/sim-sms.png) |

터미널 데모 전체 출력: [`docs/demo-output.txt`](docs/demo-output.txt)

---

## 어떻게 동작하나

```mermaid
flowchart TB
  P["📞 손님 전화"] --> N["한국AI통신 업장 번호<br/>routingType: webhook"]
  S["💬 손님 문자"] --> W["한국AI통신 계정 웹훅<br/>message.received"]
  N -->|"서명된 웹훅 (X-Signature)"| V["/voice · /voice/step<br/>VoiceML로 메뉴·키패드 응답"]
  W -->|"서명된 웹훅 (X-Signature)"| M["/sms<br/>문장 해석·대화 상태"]
  C[("business.json<br/>영업시간·항목·정원·FAQ")] --> V & M
  V & M <--> D[("예약 장부")]
  V & M -->|"확인 문자 · 사장님 알림"| API["한국AI통신 REST<br/>POST /messages (SMS·알림톡)"]
  R["/cron/daily-report<br/>매일 아침 운영 리포트"] --> API
  API --> O["📩 손님 · 사장님 휴대폰"]
```

### 전화 예약 흐름 (VoiceML)

```mermaid
sequenceDiagram
  participant 손님
  participant KAT as 한국AI통신
  participant 에이전트
  손님->>KAT: 업장 번호로 전화
  KAT->>에이전트: POST /voice (X-Signature)
  에이전트-->>KAT: VoiceML — Say "안녕하세요… 예약은 1번…" + Gather(action=/voice/step?step=menu)
  손님->>KAT: [1]
  KAT->>에이전트: POST /voice/step?step=menu  Digits=1
  에이전트-->>KAT: 항목 → 날짜 → 시간 → 확인 (같은 방식으로 반복)
  손님->>KAT: [1] 확정
  KAT->>에이전트: POST /voice/step?step=confirm&s=cut&d=2026-12-08&t=11:00  Digits=1
  에이전트->>에이전트: 저장 직전 자리 다시 확인 → 예약 저장
  에이전트->>KAT: POST /v1/accounts/{id}/messages (확인 문자)
  에이전트-->>KAT: VoiceML — Say "예약이 확정됐어요…" + Hangup
  KAT->>손님: 📩 [하늘 헤어살롱] 예약이 확정됐어요 …
```

- 고른 항목·날짜·시간은 **Gather의 action 주소 쿼리**에 담아 넘깁니다. 서버가 통화별 상태를 메모리에 들고 있지 않아서, 서버가 재시작되거나 여러 대여도 통화가 끊기지 않습니다. (주소 전체가 서명 대상이라 손님이 값을 조작할 수도 없음)
- 아무것도 누르지 않으면 같은 질문을 다시 하고, 세 번 연속 무응답이면 "문자로 '예약'이라고 보내 주세요"라고 안내하고 끊습니다.
- 영업시간 중에만 `0번 직원 연결`(`<Dial>`)이 메뉴에 나옵니다.
- 시간은 한 번에 8개까지 읽고(1~8번), `9번`은 다음 시간대, `*`는 날짜 다시 고르기.

---

## 우리 업장에 맞게 쓰기

`config/business.json`만 고치면 됩니다. 고친 뒤 `npm run check-config`로 검사하면 틀린 곳을 한국어로 알려 줍니다.

```jsonc
{
  "name": "하늘 헤어살롱",
  "phoneNumber": "07012341234",      // 한국AI통신에서 받은 업장 번호
  "ownerPhone": "01011112222",       // 알림·리포트를 받을 사장님 휴대폰
  "hours": { "mon": ["10:00", "20:00"], "sun": null },   // null = 휴무
  "holidays": ["2026-12-25"],
  "slotMinutes": 30,                 // 예약 칸 단위
  "capacityPerSlot": 2,              // 같은 시간에 받을 수 있는 손님 수 (디자이너 2명 등)
  "bookingWindowDays": 14,           // 며칠 앞까지 받을지
  "minLeadMinutes": 60,              // 지금부터 최소 몇 분 뒤부터 받을지
  "services": [ { "id": "cut", "name": "커트", "minutes": 30 } ],   // 최대 9개 (키패드 1~9)
  "faq": [ { "keywords": ["주차"], "answer": "건물 뒤편 공영주차장…" } ],
  "transferNumber": "01011112222",   // 0번 직원 연결 (영업시간에만)
  "alimtalk": { "channelId": "", "confirmTemplateId": "" }  // 채우면 확인 문자 대신 알림톡
}
```

미용실 대신 병원(`진료`, `검진`), 학원(`상담`, `레벨 테스트`), 식당(`2인석`, `4인석`)처럼 항목 이름과 시간만 바꿔 쓰면 됩니다. 긴 시술(예: 펌 120분)은 **걸치는 모든 칸에 자리가 있을 때만**, **마감 전에 끝날 때만** 시간 목록에 나옵니다.

---

## 실제 번호로 운영하기

1. 한국AI통신에서 번호를 받고, 대시보드 › 개발자에서 **API 키 · Account ID · Webhook Signing Secret**을 확인합니다.
2. `.env.example`을 `.env`로 복사해 값을 넣습니다. (`.env`는 git에 올라가지 않습니다)
3. 서버를 https 주소로 띄웁니다. (Render·Fly.io·Railway 등 Node가 도는 곳 어디든) `PUBLIC_URL`은 **한국AI통신에 등록한 주소와 글자까지 같아야** 서명이 맞습니다.
   ```bash
   npm start
   ```
4. 번호와 웹훅을 연결합니다. 먼저 계획만 보고, 맞으면 `--yes`:
   ```bash
   npm run setup-number
   npm run setup-number -- --yes
   ```
   - `PUT /numbers/{업장번호}` → `routingType: webhook`, `webhookUrl: {PUBLIC_URL}/voice`
   - `POST /webhooks` → `{PUBLIC_URL}/sms`, 이벤트 `message.received`, `message.failed`
5. 매일 아침 리포트: 크론(Vercel Cron, GitHub Actions, cron-job.org 등)으로 매일 9시에
   `POST {PUBLIC_URL}/cron/daily-report` (헤더 `x-cron-secret: {CRON_SECRET}`)

---

## 한국AI통신 기능을 어디에 썼나

| 기능 | 문서 | 이 저장소 |
|---|---|---|
| 번호 라우팅(webhook) | `PUT /v1/accounts/{id}/numbers/{number}` | `scripts/setup-number.mjs` |
| VoiceML `<Say>` `<Gather>` `<Redirect>` `<Dial>` `<Hangup>` | 통화 제어 XML | `src/call-flow.js`, `src/voiceml.js` |
| 문자 수신 웹훅 `message.received` | 계정 웹훅 (form-urlencoded) | `src/server.js` → `src/sms-flow.js` |
| 문자 발송 (SMS/LMS 자동) | `POST /v1/accounts/{id}/messages` | `src/koreaaitel.js` `sendMessage` |
| 알림톡 (설정 시, 실패하면 문자로 대체 발송) | 같은 경로 + `Kakao{ChannelId, TemplateId, Variables}` | `src/notify.js` `sendConfirmation` |
| 웹훅 서명 검증 `X-Signature` | URL + 정렬된 key+value → HMAC-SHA256 → Base64 | `src/koreaaitel.js` `verifyWebhook` (+ 테스트) |
| 재전송 방어 | `Timestamp` 15분 / 미래 30초 | `isFreshTimestamp` |
| 통화 상태 콜백 | `statusCallback` | `/status` (기록) |

SDK 대신 REST를 `fetch`로 직접 불렀습니다. 설치 없이 바로 돌고, 다른 언어로 옮기기도 쉽습니다.

---

## 안전장치

- **서명 없는 요청은 401** — 모든 웹훅(`/voice`, `/sms`, `/status`)에서 `X-Signature`를 상수 시간 비교로 검증. 시뮬레이터의 🔒 버튼으로 확인할 수 있습니다.
- **오래된 문자 웹훅 재전송은 401** — 서명된 `Timestamp` 기준 15분.
- **겹치는 예약 방지** — 손님이 고르는 동안 다른 손님이 먼저 잡았으면, 저장 직전에 다시 확인해 다른 시간을 권합니다.
- **새벽 알림 방지** — 영업시간 밖의 사장님 알림은 아침 리포트로 묶음. 손님 확인 문자는 손님이 방금 요청한 것의 답이라 바로 보냅니다.
- **오류가 나도 침묵하지 않음** — 서버 오류 시 전화는 "문자로 예약이라고 보내 주세요"라고 안내하고 끊습니다.
- **시뮬레이터는 실제 키를 쓰지 않음** — `npm run sim`은 `.env`에 키가 있어도 무시하고 드라이런.
- **문자 비용 절약** — 문자 예약은 확정 문자가 곧 답장이라 따로 한 통 더 보내지 않습니다.

## 구조

```
config/business.json     업장 설정 (고객이 고치는 유일한 파일)
src/
  server.js              웹훅 서버 (node:http) + 시뮬레이터 통로
  call-flow.js           전화 예약 흐름 (VoiceML)
  sms-flow.js            문자 대화 (한 문장 예약·확인·취소·변경·FAQ)
  schedule.js            영업시간·휴무·정원 → 예약 가능 시간
  notify.js              확인 문자·알림톡, 사장님 알림, 운영 리포트
  koreaaitel.js          한국AI통신 REST + 서명 검증 + 드라이런
  store.js               예약 장부 (JSON 파일, 원자적 저장)
  voiceml.js time.js korean.js config.js sim-phone.js
public/simulator.html    브라우저 시뮬레이터 (외부 파일 없이 한 장)
scripts/                 demo · check-config · setup-number
test/                    단위 10개 + 서버를 띄운 흐름 9개
```

## 한계와 다음 단계

- **실제 한국AI통신 계정으로는 아직 시험하지 않았습니다.** 공개 문서(2026-12-05 기준)대로 구현했고, 같은 형식의 서명 웹훅으로 시뮬레이션·자동 테스트했습니다.
- 예약 장부는 JSON 파일입니다. 업장 한 곳에는 충분하고, 여러 업장·여러 서버로 늘릴 땐 `store.js`만 DB로 바꾸면 됩니다.
- 전화는 키패드(DTMF) 방식입니다. AI 비용이 들지 않고 어르신도 쓰기 쉽습니다. 말로 예약받는 AI 음성 모드는 한국AI통신 `ClawOpsAgent` + `agent.tool()`로 `availableSlots`·`addReservation`을 도구로 붙이면 같은 예약 규칙을 그대로 씁니다.
- 문자 문장 해석은 규칙 기반입니다(`내일`, `12/9`, `오후 3시 반`, `14:30` 등). 정해진 업무라 결과가 매번 같고 비용이 없습니다.
- 예약 전날 리마인드 문자, 노쇼 기록은 다음 단계 후보입니다.

## 라이선스

MIT
