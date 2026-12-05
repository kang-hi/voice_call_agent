// 실제 번호 연결: 한국AI통신 번호로 오는 전화를 /voice로, 문자 수신을 /sms로 보내도록 설정한다.
//   npm run setup-number           → 무엇을 바꿀지 보여 주기만 (아무것도 바꾸지 않음)
//   npm run setup-number -- --yes  → 실제로 설정
//
// 필요한 환경변수(.env): KOREAAITEL_API_KEY, KOREAAITEL_ACCOUNT_ID, PUBLIC_URL, BUSINESS_CONFIG

import { loadConfig } from "../src/config.js";
import { KoreaAITelClient } from "../src/koreaaitel.js";

const env = process.env;
const cfg = loadConfig(env.BUSINESS_CONFIG ?? "config/business.json");
const publicUrl = (env.PUBLIC_URL ?? "").replace(/\/$/, "");
if (!/^https:\/\//.test(publicUrl)) {
  console.error("PUBLIC_URL에 이 서버의 https 공개 주소를 넣어 주세요. (예: https://rsv.example.com)");
  process.exit(1);
}

const plan = [
  ["PUT", `/numbers/${cfg.phoneNumber}`, { routingType: "webhook", webhookUrl: `${publicUrl}/voice`, webhookMethod: "POST", statusCallback: `${publicUrl}/status` }],
  ["POST", "/webhooks", { url: `${publicUrl}/sms`, events: ["message.received", "message.failed"] }],
];

console.log(`\n${cfg.name} (${cfg.phoneNumber}) 연결 계획`);
for (const [m, p, b] of plan) console.log(`  ${m} /v1/accounts/{accountId}${p}\n    ${JSON.stringify(b)}`);

if (!process.argv.includes("--yes")) {
  console.log("\n바꾸지 않았어요. 실제로 설정하려면: npm run setup-number -- --yes\n");
  process.exit(0);
}

const client = new KoreaAITelClient({ apiKey: env.KOREAAITEL_API_KEY, accountId: env.KOREAAITEL_ACCOUNT_ID, baseUrl: env.KOREAAITEL_BASE_URL });
if (client.dryRun) {
  console.error("KOREAAITEL_API_KEY와 KOREAAITEL_ACCOUNT_ID가 필요해요. (.env 파일)");
  process.exit(1);
}
try {
  await client.routeNumberToWebhook(cfg.phoneNumber, { webhookUrl: `${publicUrl}/voice`, statusCallback: `${publicUrl}/status` });
  console.log("✓ 전화 → /voice 연결");
  const wh = await client.createWebhook({ url: `${publicUrl}/sms`, events: ["message.received", "message.failed"] });
  console.log("✓ 문자 수신 → /sms 연결", wh?.webhookId ?? "");
  console.log("\n이제 업장 번호로 전화·문자를 보내 시험해 보세요.\n");
} catch (e) {
  console.error("설정 실패:", e.message);
  process.exit(1);
}
