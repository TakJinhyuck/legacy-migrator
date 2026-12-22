/**
 * 합성 fixture 의 가짜 JAR(클래스 없는 빈 매니페스트 ZIP)을 만든다. 실제 라이브러리 바이너리가 아니다.
 * 사용: npx tsx scripts/make-fixture-jars.ts
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { buildZip } from '../src/lib/migration/zip';

const base = path.resolve(__dirname, '..', 'fixtures', 'migration', 'member-legacy');
const jars: [string, string][] = [
  ['member-web/src/main/webapp/WEB-INF/lib/company-auth-1.2.jar', 'Implementation-Title: company-auth (fake)'],
  ['member-web/src/main/webapp/WEB-INF/lib/commons-lang-2.6.jar', 'Implementation-Title: commons-lang (fake)\nImplementation-Version: 2.6'],
  ['member-batch/lib/company-batch-core-3.1.jar', 'Implementation-Title: company-batch-core (fake)'],
  ['member-batch/lib/quartz-2.2.3.jar', 'Implementation-Title: quartz (fake)'],
];
for (const [rel, manifest] of jars) {
  const abs = path.join(base, rel);
  mkdirSync(path.dirname(abs), { recursive: true });
  writeFileSync(abs, buildZip([{ path: 'META-INF/MANIFEST.MF', content: `Manifest-Version: 1.0\n${manifest}\n` }]));
}
console.log(`fake jars: ${jars.length}`);
