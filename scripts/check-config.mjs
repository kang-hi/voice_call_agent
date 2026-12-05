// 업장 설정 파일 검사: npm run check-config [파일 경로]
import { loadConfig } from "../src/config.js";
import { describeHours } from "../src/schedule.js";
const path = process.argv[2] ?? process.env.BUSINESS_CONFIG ?? "config/business.json";
try {
  const c = loadConfig(path);
  console.log(`✓ ${path} 문제없어요.`);
  console.log(`  업장: ${c.name} (${c.phoneNumber})`);
  console.log(`  영업시간: ${describeHours(c)}`);
  console.log(`  예약 항목: ${c.services.map((s, i) => `${i + 1}번 ${s.name}(${s.minutes}분)`).join(", ")}`);
  console.log(`  FAQ ${c.faq.length}개 · 같은 시간 정원 ${c.capacityPerSlot}명 · ${c.bookingWindowDays}일 앞까지 예약`);
} catch (e) {
  console.error(e.message);
  process.exit(1);
}
