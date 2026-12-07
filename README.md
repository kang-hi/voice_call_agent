# 📞 전화·문자 예약 접수 에이전트 (한국AI통신)

> 영업시간이 끝난 밤에도 업장 번호로 걸려 온 전화와 문자로 예약을 받고, **확인 문자**를 보내고, 사장님께는 **아침에 한 번에** 정리해 알려 주는 에이전트입니다.
> 업장 정보는 사장님이 **휴대폰 관리 화면**에서 고치고, 전화는 **키패드 메뉴**(추가 비용 없음)와 **AI 음성**(말로 예약) 중 고를 수 있습니다.

![시뮬레이터 — 문자 예약과 아침 리포트까지 끝난 화면](docs/media/sim-end.png)

| 손님이 하는 일 | 에이전트가 하는 일 |
|---|---|
| 업장 번호로 **전화** → 키패드로 항목·날짜·시간 선택 | 영업시간·휴무일·정원을 보고 **남은 시간만** 읽어 줌 → 예약 저장 → **확인 문자** 발송 |
| **문자**로 `커트 내일 오후 3시` 한 줄 | 문장에서 항목·날짜·시간을 읽고 `예약할까요? (네/아니요)` → 확정 문자 |
| 문자로 `확인` / `취소` / `변경` | 이 번호의 예약을 찾아 보여 주거나 취소·변경 (변경 = 새 예약 + 기존 예약 취소) |
| 문자로 `주차 되나요?` | 설정한 FAQ로 바로 답장, 모르는 질문은 사장님께 넘김 |
| 밤 10시에 예약 | 사장님 휴대폰은 새벽에 울리지 않게 **보류** → 다음 날 아침 **운영 리포트**에 묶어서 |
| (AI 음성 모드) "내일 오후에 펌 되나요?" | 말을 알아듣고 빈 시간을 **코드로 조회**해 안내 → 확인 후 예약 → 확인 문자 |
| 예약 전날 | 저녁 6시에 **리마인드 문자** (`취소`라고 답장하면 바로 취소) |

| 사장님이 하는 일 | 화면 |
|---|---|
| 휴대폰으로 **예약 장부** 보기, 전화·방문 예약 **직접 넣기**, 취소 | `/admin` 예약 탭 |
| 영업시간·휴무일·항목·정원·FAQ·알림 시각 **고치기** (다음 전화부터 바로 적용) | `/admin` 설정 탭 |
| 장애가 나면 **문자로 알림**(1시간에 1번), 최근 오류 보기 | `/admin` 상태 탭 |

한국AI통신 모집 분야 중 **③ 예약 접수(전화·문자 → 확인 문자)** 를 중심으로, **② 문자 FAQ 응답**과 **운영 리포트**까지 함께 다룹니다.

---

## 1분 만에 보기 (실제 번호 없이)

```bash
git clone <이 저장소> && cd koreaaitel-reservation-agent
npm run demo        # 터미널에서 전체 시나리오 재생
npm run sim         # 브라우저 시뮬레이터 → http://localhost:3000
npm test            # 자동 테스트 28개
```

- 필요한 것: **Node.js 22.13 이상**(내장 SQLite 사용). 먼저 `npm install` (AI 음성 모드용 한국AI통신 SDK·OpenAI 2개뿐, 키패드·문자만 쓰면 불러오지도 않음).
- 관리 화면: 시뮬레이터를 켠 채 http://localhost:3000/admin — 비밀번호 `admin` (시뮬레이터 전용)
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

## 사장님 관리 화면 (`/admin`)

| 예약 장부 | 설정 |
|---|---|
| ![예약 장부](docs/media/admin-reservations.jpg) | ![설정](docs/media/admin-settings.jpg) |

- 날짜를 누르면 그날 예약(📞 전화 · 💬 문자 · 🤖 AI · ✍️ 직접), 전화번호를 누르면 바로 통화.
- **예약 직접 넣기**: 빈 시간만 고를 수 있고, 꽉 찬 시간은 "그래도 넣을까요?"를 한 번 묻습니다. 넣은 예약은 에이전트도 피해서 안내합니다.
- **설정 저장**은 서버가 한 번 더 검사합니다(잘못된 시각·빈 항목 등은 한국어 오류로 거절). 저장한 설정은 DB에 남고, '설정 파일 내용으로 되돌리기'로 처음 상태로 돌아갑니다.
- 로그인: 비밀번호 하나(`ADMIN_PASSWORD`) → HttpOnly·SameSite=Strict 쿠키, 10분에 10번 틀리면 잠깐 막힘.

---

## AI 음성 모드 (`VOICE_MODE=ai`)

키패드 대신 손님이 **말로** 예약합니다. 한국AI통신 SDK(`ClawOpsAgent`)가 번호의 통화를 받고, OpenAI Realtime(음성↔음성)이 대화합니다.

```text
손님  "내일 오후에 펌 되나요?"
AI    → find_available_times(펌, 2026-12-08)   ← 코드가 영업시간·정원·시술 길이로 계산
AI    "내일 12월 8일 화요일은 오후 한 시, 두 시, 세 시가 비어 있어요."
손님  "두 시요"
AI    "12월 8일 화요일 오후 두 시, 펌 맞으세요?"  → 손님 "네"
AI    → create_reservation(...)  → 확인 문자 발송, 사장님 알림
```

- **예약 판정은 항상 코드가 합니다.** 모델은 도구 7개(`src/ai-tools.js`: 안내·빈 날짜·빈 시간·예약·내 예약·취소·직원 연결)를 부를 뿐이고, 없는 시간·꽉 찬 시간·영업시간 밖은 도구가 거절합니다. 키패드·문자와 같은 `schedule.js` 규칙을 씁니다.
- **손님 번호는 발신 번호 우선** — 모델이 잘못 받아 적은 번호로 문자가 가지 않게.
- **직원 연결은 설정한 번호로만** — SDK 내장 '통화 전환' 도구는 모델이 아무 번호로나 넘길 수 있어 끄고, `connect_staff`가 `transferNumber`로만 넘깁니다(영업시간에만).
- 비용이 붙습니다(통화 1분당 OpenAI 요금) → [월 비용표](docs/COSTS.md). 키패드 모드는 이 비용이 없습니다.

---

## 우리 업장에 맞게 쓰기

처음 값은 `config/business.json`에 넣고(`npm run check-config`로 검사하면 틀린 곳을 한국어로 알려 줌), 그 뒤로는 사장님이 관리 화면에서 고칩니다.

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
  "reportTime": "09:00",             // 아침 운영 리포트
  "reminderTime": "18:00",           // 전날 리마인드 문자
  "retentionDays": 90,               // 지난 예약의 손님 전화번호를 며칠 뒤 지울지
  "transferNumber": "01011112222",   // 0번 직원 연결 (영업시간에만)
  "alimtalk": { "channelId": "", "confirmTemplateId": "" }  // 채우면 확인 문자 대신 알림톡
}
```

미용실 대신 병원(`진료`, `검진`), 학원(`상담`, `레벨 테스트`), 식당(`2인석`, `4인석`)처럼 항목 이름과 시간만 바꿔 쓰면 됩니다. 긴 시술(예: 펌 120분)은 **걸치는 모든 칸에 자리가 있을 때만**, **마감 전에 끝날 때만** 시간 목록에 나옵니다.

---

## 실제 번호로 운영하기 (한국 리전 서버)

서버는 24시간 켜져 있어야 하고(밤 전화·1분마다 도는 예약 작업), **반드시 국내 IP**여야 합니다. 한국AI통신은 국외 IP에서 보내는 문자를 `403 overseas_ip_blocked`로 막습니다 — 처음엔 Railway(싱가포르)에 올렸다가 전화는 되는데 문자만 안 나가서 옮겼습니다. 지금은 **AWS Lightsail 서울**(Ubuntu 24.04, 512MB)에서 돌고 있습니다.

1. **한국AI통신**에서 번호를 받고, 대시보드 › 개발자에서 **API 키 · Account ID · Webhook Signing Secret**을 확인합니다.
2. 한국 리전 리눅스 서버를 만들고 설치 스크립트를 실행합니다 (Lightsail이면 '시작 스크립트'에 넣으면 첫 부팅 때 자동 실행):
   ```bash
   curl -fsSL https://raw.githubusercontent.com/kang-hi/voice_call_agent/main/deploy/server-setup.sh | sudo bash
   ```
   스왑 1GB(512MB 서버에서 설치 중 메모리 부족 방지) → Node 22 → 저장소 → systemd 서비스(`voice-agent`, 실패 시 재시작) → Caddy HTTPS를 차례로 설치합니다. 도메인이 없으면 `<공인IP>.sslip.io`로 인증서를 받습니다. 방화벽에 **443** 포트를 열어 둡니다.
3. `/etc/voice-agent.env`에 키를 넣고 `sudo systemctl restart voice-agent`. 키는 코드·저장소에 넣지 않습니다.
   - `KOREAAITEL_API_KEY` `KOREAAITEL_ACCOUNT_ID` `KOREAAITEL_WEBHOOK_SIGNING_SECRET` `ADMIN_PASSWORD`
   - `PUBLIC_URL` · `DATA_DIR` · `PORT`는 스크립트가 채웁니다 (`PUBLIC_URL`은 한국AI통신에 등록할 주소와 글자까지 같아야 서명이 맞음)
4. `/admin` → 설정에서 업장 번호·사장님 휴대폰·직원 연결 번호를 저장합니다 (공개 저장소에 실제 번호를 두지 않으려고 설정 파일엔 예시 번호만 있음).
5. 번호와 웹훅을 연결합니다. 먼저 계획만 보고, 맞으면 `--yes`:
   ```bash
   npm run setup-number
   npm run setup-number -- --yes
   ```
   - `PUT /numbers/{업장번호}` → `routingType: webhook`, `webhookUrl: {PUBLIC_URL}/voice` (AI 음성 모드면 이 단계의 번호 연결은 건너뜀 — SDK가 통화를 받음)
   - `POST /webhooks` → `{PUBLIC_URL}/sms`, 이벤트 `message.received`, `message.failed`
6. `https://…/health`가 `ok`인지, `/admin`에 로그인되는지 확인하고, 업장 번호로 전화·문자를 한 번씩 해 봅니다.
7. 코드 업데이트: `sudo -u voiceagent git -C /opt/voice-agent pull && sudo systemctl restart voice-agent`

체험 계정처럼 **장문 문자(LMS)를 못 쓰는 계정**이면 90바이트(한글 45자)를 넘는 답장이 `422 type_not_supported`로 거절됩니다. 그러면 줄바꿈·띄어쓰기에서 끊어 `(1/3)`처럼 SMS 여러 통으로 나눠 보내고, 그 뒤로는 처음부터 나눕니다.

아침 리포트·전날 리마인드·개인정보 파기는 **서버 안에서** 1분마다 시각을 보고 돌립니다(외부 크론 불필요). 서버가 재시작돼도 '오늘 이미 했는지'를 DB에 적어 두어 두 번 보내지 않고, 놓쳤으면 3시간 안에는 늦게라도 보냅니다.

월 운영 비용은 [`docs/COSTS.md`](docs/COSTS.md)에 정리했습니다.

---

## 한국AI통신 기능을 어디에 썼나

| 기능 | 문서 | 이 저장소 |
|---|---|---|
| 번호 라우팅(webhook) | `PUT /v1/accounts/{id}/numbers/{number}` | `scripts/setup-number.mjs` |
| VoiceML `<Say>` `<Gather>` `<Redirect>` `<Dial>` `<Hangup>` | 통화 제어 XML | `src/call-flow.js`, `src/voiceml.js` |
| AI 음성 에이전트 `ClawOpsAgent` + `OpenAIRealtime` + `agent.tool()` | Node SDK `@koreaaitel/sdk/agent` | `src/ai-agent.js`, `src/ai-tools.js` |
| 문자 수신 웹훅 `message.received` | 계정 웹훅 (form-urlencoded) | `src/server.js` → `src/sms-flow.js` |
| 문자 발송 (SMS/LMS 자동) | `POST /v1/accounts/{id}/messages` | `src/koreaaitel.js` `sendMessage` |
| 알림톡 (설정 시, 실패하면 문자로 대체 발송) | 같은 경로 + `Kakao{ChannelId, TemplateId, Variables}` | `src/notify.js` `sendConfirmation` |
| 웹훅 서명 검증 `X-Signature` | URL + 정렬된 key+value → HMAC-SHA256 → Base64 | `src/koreaaitel.js` `verifyWebhook` (+ 테스트) |
| 재전송 방어 | `Timestamp` 15분 / 미래 30초 | `isFreshTimestamp` |
| 통화 상태 콜백 | `statusCallback` | `/status` (기록) |

키패드·문자 경로는 REST를 `fetch`로 직접 부르고(SDK를 불러오지 않음), AI 음성 모드만 SDK를 씁니다.

---

## 안전장치

- **서명 없는 요청은 401** — 모든 웹훅(`/voice`, `/sms`, `/status`)에서 `X-Signature`를 상수 시간 비교로 검증. 시뮬레이터의 🔒 버튼으로 확인할 수 있습니다.
- **오래된 문자 웹훅 재전송은 401** — 서명된 `Timestamp` 기준 15분.
- **겹치는 예약 방지** — 손님이 고르는 동안(전화·문자·AI 모두) 다른 손님이 먼저 잡았으면, 저장 직전에 다시 확인해 다른 시간을 권합니다.
- **AI가 지어낸 예약 차단** — 예약·취소·직원 연결은 코드가 판정. 남의 예약번호로는 취소할 수 없고, 직원 연결 번호는 설정값으로 고정.
- **새벽 알림 방지** — 영업시간 밖의 사장님 알림은 아침 리포트로 묶음. 손님 확인 문자는 손님이 방금 요청한 것의 답이라 바로 보냅니다.
- **개인정보 보관 기간** — 지난 예약의 손님 전화번호와 대화 기록을 `retentionDays`(기본 90일) 뒤 자동으로 지웁니다.
- **장애 알림** — 처리 중 오류는 기록하고 사장님께 문자(1시간에 1번까지), 관리 화면 '상태'에서 최근 7일 오류를 봅니다. 오류가 나도 전화는 "문자로 예약이라고 보내 주세요"라고 안내하고 끊습니다.
- **관리 화면** — 비밀번호 + HttpOnly·SameSite=Strict 쿠키, 로그인 실패 횟수 제한, 검색엔진 제외.
- **시뮬레이터는 실제 키를 쓰지 않음** — `npm run sim`은 `.env`에 키가 있어도 무시하고 드라이런.

## 구조

```
config/business.json     업장 처음 설정 (이후엔 관리 화면에서 고친 값이 DB에 저장됨)
src/
  index.js               환경변수 → 설정·저장소·API 연결, 서버·예약 작업·AI 에이전트 시작
  server.js              웹훅 서버 (node:http) + 시뮬레이터 통로
  admin.js               사장님 관리 화면 API (로그인·장부·직접 예약·설정)
  call-flow.js           전화 예약 흐름 (VoiceML 키패드)
  ai-agent.js ai-tools.js  AI 음성 모드 (SDK 연결 / 모델이 부르는 예약 도구)
  sms-flow.js            문자 대화 (한 문장 예약·확인·취소·변경·FAQ)
  schedule.js            영업시간·휴무·정원 → 예약 가능 시간
  scheduler.js           아침 리포트·전날 리마인드·개인정보 파기 (1분마다)
  notify.js              확인 문자·알림톡, 사장님 알림, 리포트, 리마인드
  koreaaitel.js          한국AI통신 REST + 서명 검증 + 드라이런
  store.js               예약 장부 (Node 내장 SQLite)
  voiceml.js time.js korean.js config.js sim-phone.js
public/                  simulator.html (시뮬레이터) · admin.html (관리 화면)
scripts/                 demo · check-config · setup-number
docs/                    COSTS.md (월 비용) · APPLICATION.md (신청서 문구)
test/                    단위 · 전화·문자 흐름 · 관리 화면·예약 작업 · AI 도구 (28개)
```

## 한계와 다음 단계

- **실제 계정·번호(070)로 시험했습니다 (2026-12-07).** 전화 키패드 예약 → 장부 저장, 문자 `예약` 대화 → 답장까지 확인했습니다. 시험하며 국외 IP 문자 차단(→ 한국 서버로 이전)과 LMS 미지원(→ SMS 분할)을 고쳤습니다. 통화 녹화는 덧붙일 예정입니다.
- AI 음성 모드는 SDK가 도구에 '어느 통화인지'를 넘기지 않아, 진행 중 통화의 발신 번호를 따로 기억합니다. 그래서 **한 번호의 동시 통화 2건 이상**이면 번호가 필요한 도구(예약·취소)가 거절됩니다. 작은 업장엔 충분하고, 늘릴 땐 통화별 세션을 나누면 됩니다.
- AI 모드의 첫 인사·항목 안내 문구는 서버 시작 때 만듭니다. 관리 화면에서 항목을 바꿔도 모델은 매 통화 `get_business_info`로 새 값을 읽지만, 음성 인식 힌트까지 바꾸려면 재시작이 필요합니다.
- 문자 문장 해석은 규칙 기반입니다(`내일`, `12/9`, `오후 3시 반`, `14:30` 등). 정해진 업무라 결과가 매번 같고 비용이 없습니다.
- 다음 후보: 노쇼 기록·재예약 권유, 여러 디자이너별 일정, 네이버 예약 등 외부 장부와 동기화.

## 라이선스

MIT
