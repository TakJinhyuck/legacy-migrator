/**
 * Phase 5 인수 시험 P5-01 ~ P5-20 — 합성 fixture(fixtures/migration/*)를 임시 폴더로 복사해 사용한다.
 * 원본 fixture 는 수정하지 않는다. AI·네트워크·빌드 실행 없음.
 */
import assert from 'node:assert/strict';
import { cp, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path, { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { generateGradleProject } from '../src/lib/migration/gradle';
import { buildInventory, hashTree } from '../src/lib/migration/inventory';
import { buildLedger } from '../src/lib/migration/ledger';
import { exportRun, runMigration, StaleRunError, type MigrationRun } from '../src/lib/migration/pipeline';
import { BASELINE_PROFILE, FIXTURE_PROFILE, validateProfile } from '../src/lib/migration/profile';
import { buildSpringPlan } from '../src/lib/migration/springPlan';
import { compareSync, takeSnapshot } from '../src/lib/migration/sync';
import { compareCase, runVerification, type Observation } from '../src/lib/migration/verify';
import { scanProject } from '../src/lib/scanner';
import { readZipEntries } from '../src/lib/migration/zip';

const FIX = path.resolve('fixtures/migration');
let work: string;
let legacy: string;
let cloud: string;
let fixtureRun: MigrationRun;
let baselineRun: MigrationRun;

async function copyFixture(name: string, into: string) {
  const dst = join(into, name);
  await cp(join(FIX, name), dst, { recursive: true });
  return dst;
}

const noTools = { java: false, gradle: false, maven: false, details: ['java: 없음', 'gradle: 없음', 'mvn: 없음'] };

before(async () => {
  work = await mkdtemp(join(tmpdir(), 'mig-p5-'));
  legacy = await copyFixture('member-legacy', work);
  cloud = await copyFixture('member-cloud', work);
  fixtureRun = await runMigration({ legacyRoot: legacy, targetRoot: cloud, profile: FIXTURE_PROFILE, now: '2026-12-23T00:00:00.000Z' });
  baselineRun = await runMigration({ legacyRoot: legacy, profile: BASELINE_PROFILE, now: '2026-12-23T00:00:00.000Z' });
});
after(async () => {
  await rm(work, { recursive: true, force: true });
});

const item = (run: MigrationRun, kind: string, pred: (s: string) => boolean = () => true) => run.inventory.items.filter((i) => i.kind === kind && pred(i.symbol));

describe('Phase 5 · Spring·JEUS 이관', () => {
  it('P5-01 XML URL 매핑과 오버로드 → 정확한 후보, 모호하면 표시', async () => {
    assert.equal(item(fixtureRun, 'xml-url-mapping', (s) => s === '/member/legacyList.do').length, 1);
    const entry = (url: string) => fixtureRun.inventory.items.find((i) => i.kind === 'web-entry' && i.details.url === url)!;
    assert.deepEqual(entry('/member/detail.do').details.statements, ['com.legacy.member.dao.MemberMapper.findByName@oracle']);
    assert.deepEqual(entry('/member/byNo.do').details.statements, ['com.legacy.member.dao.MemberMapper.findById']);
    // 모호한 오버로드 — 인자 타입을 알 수 없으면 자동 연결하지 않고 미해결로 남긴다
    const dir = await mkdtemp(join(tmpdir(), 'mig-amb-'));
    try {
      await writeFile(join(dir, 'C.java'), 'package d;\n@Controller\npublic class C {\n private S s;\n @RequestMapping("/x")\n public String x(Object v) { return s.find(v.get()); }\n}');
      await writeFile(join(dir, 'S.java'), 'package d;\n@Service\npublic class S {\n private M m;\n public String find(String a) { return m.a(a); }\n public String find(Long b) { return m.b(b); }\n}');
      await writeFile(join(dir, 'M.java'), 'package d;\npublic interface M { String a(String a); String b(Long b); }');
      await writeFile(join(dir, 'M.xml'), '<mapper namespace="d.M"><select id="a">SELECT 1 FROM A</select><select id="b">SELECT 1 FROM B</select></mapper>');
      const inv = await buildInventory(dir);
      const api = inv.scan.apis[0];
      assert.equal(api.statements.length, 0, '모호한 호출은 SQL 로 연결하지 않는다');
      assert.ok(api.unresolvedCount > 0);
      assert.ok(inv.items.some((i) => i.kind === 'uncertain' && /edges/.test(i.symbol)));
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('P5-02 미연결 SQL·야간 배치·JMS → 독립 이관 항목', () => {
    const unused = item(fixtureRun, 'sql', (s) => s.endsWith('countUnused'))[0];
    assert.equal(unused.details.linked, false);
    const billing = item(fixtureRun, 'batch', (s) => s === 'com.legacy.batch.BillingJob')[0];
    assert.equal(billing.details.schedule, '0 0 1 * * ?');
    assert.equal(item(fixtureRun, 'scheduled', (s) => s.startsWith('com.legacy.batch.CleanupTask')).length, 1);
    assert.ok(item(fixtureRun, 'jms').length >= 1);
    const kinds = fixtureRun.ledger.entries.map((e) => e.kind);
    for (const k of ['batch', 'scheduled', 'jms', 'sql']) assert.ok(kinds.includes(k as never), `${k} 대장 항목`);
  });

  it('P5-03 누락 JAR·외부 Bean·파싱 실패 → 미분석 범위 노출, 완료 판정 차단', () => {
    const inv = fixtureRun.inventory;
    assert.equal(inv.complete, false);
    assert.ok(inv.unanalyzed.some((u) => u.file.endsWith('broken-context.xml')));
    assert.ok(inv.completeReasons.some((r) => /미분석/.test(r)));
    assert.ok(inv.completeReasons.some((r) => /좌표 미확정/.test(r)));
    assert.ok(inv.completeReasons.some((r) => /Bean/.test(r)));
    assert.equal(fixtureRun.ledger.metrics.noMissing, false);
    // 비밀 파일: 존재·제외 사유만
    const secret = inv.files.find((f) => f.path.endsWith('secret.key'))!;
    assert.equal(secret.status, 'excluded');
    assert.equal(secret.sha256, undefined);
    const pw = inv.items.find((i) => i.kind === 'config-key' && i.details.key === 'db.password')!;
    assert.equal(pw.details.value, null);
    assert.ok(!JSON.stringify(inv).includes('fake-password-not-real'));
  });

  it('P5-04 Java EE·SE javax 혼용 → 검증된 Jakarta 대상만 제안', () => {
    const j = fixtureRun.springPlan.jakarta;
    assert.ok(j.some((x) => x.from === 'javax.servlet.http.HttpServletRequest' && x.status === 'propose' && x.to === 'jakarta.servlet.http.HttpServletRequest'));
    for (const se of ['javax.sql.DataSource', 'javax.crypto.Cipher', 'javax.naming.InitialContext']) assert.ok(j.some((x) => x.from === se && x.status === 'keep-se' && x.to === null), se);
    const pending = baselineRun.springPlan.jakarta.filter((x) => x.from.startsWith('javax.servlet'));
    assert.ok(pending.length && pending.every((x) => x.status === 'pending-target'), 'Boot 미정이면 제안 보류');
    assert.ok(baselineRun.recipes.records.filter((r) => r.recipe === 'jakarta-import').every((r) => r.outcome === 'blocked'));
  });

  it('P5-05 JNDI 2개와 XA → 단일 로컬 트랜잭션 자동 대체 금지', () => {
    const xa = fixtureRun.springPlan.items.find((i) => i.id === 'tx-xa')!;
    assert.equal(xa.status, 'blocked');
    const yml = fixtureRun.gradle.files.find((f) => f.path.endsWith('application.yml'))!.content;
    assert.match(yml, /DataSource 가 여러 개/);
    assert.doesNotMatch(yml, /^ {2}datasource:/m);
    assert.match(yml, /\$\{MEMBER_DS_URL\}/);
    assert.match(yml, /\$\{BILLING_DS_URL\}/);
  });

  it('P5-06 Maven·Ant 혼합과 사내 라이브러리 → 모듈·scope 대응표, 미확정 좌표 분리', () => {
    const mods = item(fixtureRun, 'module').map((m) => m.details.tool);
    assert.ok(mods.includes('maven') && mods.includes('ant'));
    const rows = fixtureRun.gradle.dependencies;
    const ojdbc = rows.find((r) => r.source.startsWith('com.oracle:ojdbc6'))!;
    assert.equal(ojdbc.sourceScope, 'provided');
    assert.notEqual(ojdbc.targetConfiguration, 'compileOnly');
    const blocked = fixtureRun.gradle.blocked.map((b) => b.source);
    assert.ok(blocked.some((b) => b.startsWith('com.company.framework:company-common')));
    assert.ok(blocked.some((b) => b.includes('company-auth')));
    assert.ok(blocked.some((b) => b.includes('company-batch-core')));
    assert.equal(rows.find((r) => r.source.startsWith('com.legacy:member-core'))?.status, 'mapped');
    const build = fixtureRun.gradle.files.find((f) => f.path === 'build.gradle')!.content;
    assert.doesNotMatch(build, /compileOnly/);
    assert.match(build, /BLOCKED: com\.company\.framework:company-common/);
  });

  it('P5-07 대상 버전 미확정·비호환 → 초안 표시, 빌드 가능 단정 금지', () => {
    const g = baselineRun.gradle;
    assert.equal(g.draft, true);
    assert.equal(g.buildable, '미실행');
    assert.match(g.files.find((f) => f.path === 'build.gradle')!.content, /<미정:bootVersion>/);
    const bad = { ...FIXTURE_PROFILE, target: { ...FIXTURE_PROFILE.target, javaRelease: 11 } };
    const v = validateProfile(bad);
    assert.equal(v.impossible, true);
    assert.ok(v.issues.some((i) => i.code === 'INCOMPATIBLE'));
    const inc = generateGradleProject({ ...fixtureRun.inventory, scan: undefined as never }, bad);
    assert.ok(inc.draftReasons.some((r) => r.startsWith('비호환')));
    assert.ok(fixtureRun.gradle.draftReasons.includes('대상 빌드 미실행 — 빌드 가능 여부를 단정하지 않음'));
  });

  it('P5-08 Phase 4 단순 SELECT·키 타입·조인 → 키 타입 일치, 조인은 별도 검토', () => {
    const plan = baselineRun.jpa.plan;
    const member = plan.entities.find((e) => e.table === 'MEMBER')!;
    assert.equal(member.status, 'READY');
    assert.equal(member.idType, 'Long');
    const repo = baselineRun.jpa.files.find((f) => f.kind === 'repository')!.content;
    assert.match(repo, /Repository<Member, Long>/);
    assert.equal(plan.methods.find((m) => m.sqlId.endsWith('.findById'))!.methodName, 'findById');
  });

  it('P5-09 테넌트 조건·부분 컬럼 → 무조건 findById·전체 Entity 반환 금지', () => {
    const plan = baselineRun.jpa.plan;
    const tenant = plan.methods.find((m) => m.sqlId.endsWith('findByIdAndTenant'))!;
    assert.notEqual(tenant.methodName, 'findById');
    assert.notEqual(tenant.status, 'READY');
    const partial = plan.methods.find((m) => m.sqlId.endsWith('findByName') && m.status !== 'BLOCKED')!;
    assert.notEqual(partial.returnType, 'Member');
    assert.notEqual(partial.status, 'READY');
  });

  it('P5-10 Oracle DATE·빈 문자열 → 시간 손실·NULL 차이 비교', () => {
    const member = baselineRun.jpa.plan.entities.find((e) => e.table === 'MEMBER')!;
    assert.equal(member.fields.find((f) => f.column === 'JOINED_AT')!.javaType, 'LocalDateTime');
    const scan = fixtureRun.jpa.plan.methods.find((m) => m.sqlId.endsWith('countUnused'));
    assert.ok(scan);
    // Oracle '' = NULL 과 MySQL '' 은 다르다 → 관측 비교에서 불일치
    const r = compareCase({ caseId: 'empty', origin: 'baseline-execution', db: { rows: [{ NAME: null }] } }, { caseId: 'empty', origin: 'target-execution', db: { rows: [{ NAME: '' }] } });
    assert.equal(r.status, '불일치');
  });

  it('P5-11 공통 include 수정 → 관련 SQL·호출 API·배치 모두 재검증', async () => {
    const base = await buildInventory(legacy, { role: 'legacy' });
    const s0 = takeSnapshot(base);
    const f = join(legacy, 'member-core/src/main/resources/mapper/CommonSql.xml');
    const orig = await readFile(f, 'utf8');
    try {
      await writeFile(f, orig.replace('DELETED = 0', 'DELETED = 0 AND USE_YN = 1'));
      const s1 = takeSnapshot(await buildInventory(legacy, { role: 'legacy' }));
      const sync = compareSync({ baseline: { source: s0, target: null }, current: { source: s1, target: null } });
      const ids = sync.revalidate.map((r) => r.stableId);
      assert.ok(ids.some((i) => i.endsWith('findByIdAndTenant')));
      assert.ok(ids.some((i) => i.endsWith('purgeDeleted')));
      assert.ok(ids.some((i) => i.startsWith('web-entry:') && i.includes('/member/tenant.do')));
      assert.ok(ids.some((i) => i.startsWith('scheduled:') && i.includes('CleanupTask')));
      assert.ok(!ids.some((i) => i.endsWith('listByStatus')), '무관한 SQL 은 재검증하지 않음');
    } finally {
      await writeFile(f, orig);
    }
  });

  it('P5-12 대상만 수정·양쪽 동시 수정 → 수동 변경 보존과 충돌 표시', async () => {
    const [li, ti] = [await buildInventory(legacy, { role: 'legacy' }), await buildInventory(cloud, { role: 'target' })];
    const base = { source: takeSnapshot(li), target: takeSnapshot(ti) };
    const svc = join(cloud, 'src/main/java/com/cloud/member/service/MemberService.java');
    const ctl = join(cloud, 'src/main/java/com/cloud/member/web/MemberController.java');
    const xml = join(legacy, 'member-core/src/main/resources/mapper/MemberMapper.xml');
    const [o1, o2, o3] = await Promise.all([readFile(svc, 'utf8'), readFile(ctl, 'utf8'), readFile(xml, 'utf8')]);
    try {
      await writeFile(svc, o1.replace('// manual:', '// manual(2차):'));
      await writeFile(ctl, o2.replace('return "member/detail";', 'return "member/detail2";'));
      await writeFile(xml, o3.replace('FROM MEMBER WHERE MEMBER_NO = #{memberNo}\n', 'FROM MEMBER WHERE MEMBER_NO = #{memberNo} AND 1 = 1\n'));
      const [l2, t2] = [await buildInventory(legacy, { role: 'legacy' }), await buildInventory(cloud, { role: 'target' })];
      const ledger = buildLedger(li, ti);
      const refs = Object.fromEntries(ledger.entries.map((e) => [e.stableId, e.targetRefs.map((r) => r.path)]));
      const sync = compareSync({ baseline: base, current: { source: takeSnapshot(l2), target: takeSnapshot(t2) }, targetRefs: refs });
      assert.ok(sync.preservedTargetEdits.includes('src/main/java/com/cloud/member/service/MemberService.java'));
      assert.ok(sync.conflicts.some((c) => c.targetPath.endsWith('web/MemberController.java')), JSON.stringify(sync.conflicts));
      assert.equal(sync.files.find((x) => x.path.endsWith('web/MemberController.java'))?.state, 'both-changed');
      assert.equal(sync.autoDeletes, 0);
    } finally {
      await Promise.all([writeFile(svc, o1), writeFile(ctl, o2), writeFile(xml, o3)]);
    }
  });

  it('P5-13 원본 삭제·이름 변경 → 대상 자동 삭제 0건', async () => {
    const s0 = takeSnapshot(await buildInventory(legacy, { role: 'legacy' }));
    const t0 = await hashTree(cloud);
    const del = join(legacy, 'member-core/src/main/java/com/legacy/member/dao/LegacyJdbcDao.java');
    const from = join(legacy, 'member-core/src/main/java/com/legacy/common/util/DateUtil2.java');
    const to = join(legacy, 'member-core/src/main/java/com/legacy/common/util/StrictDate.java');
    const keep = await readFile(del, 'utf8');
    try {
      await rm(del);
      await rename(from, to);
      const s1 = takeSnapshot(await buildInventory(legacy, { role: 'legacy' }));
      const sync = compareSync({ baseline: { source: s0, target: null }, current: { source: s1, target: null } });
      assert.ok(sync.files.some((f) => f.state === 'source-deleted' && f.path.endsWith('LegacyJdbcDao.java')));
      assert.ok(sync.files.some((f) => f.state === 'source-renamed' && f.renamedTo?.endsWith('StrictDate.java')));
      assert.equal(sync.autoDeletes, 0);
      assert.equal(await hashTree(cloud), t0, '대상 트리 불변');
    } finally {
      await rename(to, from);
      await writeFile(del, keep);
    }
  });

  it('P5-14 반환 목록에 add 호출 → 변경 불가 목록 자동 치환 금지', () => {
    const rec = fixtureRun.recipes.records.find((r) => r.recipe === 'stream-tolist')!;
    assert.equal(rec.outcome, 'blocked');
    assert.ok(rec.blockedBy[0].includes('호출부가 반환 목록을 수정'));
    assert.ok(!fixtureRun.recipes.patches.some((p) => p.diff.includes('.toList()')));
  });

  it('P5-15 단건 없음 응답·예외 롤백 차이 → 실패', () => {
    const b: Observation = { caseId: 'none', origin: 'baseline-execution', http: { status: 200, body: [] } };
    const t: Observation = { caseId: 'none', origin: 'target-execution', http: { status: 404, body: { error: 'not found' } } };
    assert.equal(compareCase(b, t).status, '불일치');
    const rb = compareCase({ caseId: 'rb', origin: 'baseline-execution', error: { type: 'BizException', rolledBack: true }, db: { after: { STATUS: 'WAIT' } } }, { caseId: 'rb', origin: 'target-execution', error: { type: 'BizException', rolledBack: false }, db: { after: { STATUS: 'ACTIVE' } } });
    assert.equal(rb.status, '불일치');
    assert.ok(rb.differences.some((d) => d.kind === 'db') && rb.differences.some((d) => d.kind === 'error'));
  });

  it('P5-16 응답 동일·외부 결제 요청 중복 → 부작용 검증 실패', () => {
    const http = { status: 200, body: { ok: true } };
    const r = compareCase({ caseId: 'pay', origin: 'baseline-execution', http, sideEffects: [{ type: 'payment.charge', key: 'ORD-1', count: 1 }] }, { caseId: 'pay', origin: 'target-execution', http, sideEffects: [{ type: 'payment.charge', key: 'ORD-1', count: 2 }] });
    assert.equal(r.status, '불일치');
    assert.deepEqual(r.differences.map((d) => d.kind), ['side-effect']);
  });

  it('P5-17 배치 다중 인스턴스·재시작 → 중복 실행·중단 복구 비교', () => {
    const r = compareCase(
      { caseId: 'batch', origin: 'baseline-execution', batch: [{ instance: 'jeus-1', processedKeys: ['A', 'B', 'C'] }] },
      { caseId: 'batch', origin: 'target-execution', batch: [{ instance: 'pod-1', processedKeys: ['A', 'B'] }, { instance: 'pod-2', processedKeys: ['B', 'C'], restarted: true }] },
    );
    assert.equal(r.status, '불일치');
    assert.ok(r.differences.some((d) => d.path === 'batch.B' && d.target === 2));
    assert.ok(fixtureRun.springPlan.items.some((i) => i.area === 'batch' && i.checks.includes('인스턴스 2개')));
  });

  it('P5-18 원본 실행 불가 → 미실행 또는 계약 일부 통과만 허용', () => {
    const t: Observation = { caseId: 'c', origin: 'target-execution', http: { status: 200, body: [1] } };
    assert.equal(compareCase(undefined, t).status, '미실행');
    assert.equal(compareCase({ caseId: 'c', origin: 'generated', http: { status: 200, body: [1] } }, t).status, '미실행', '생성기 기대값은 증거가 아님');
    assert.equal(compareCase({ caseId: 'c', origin: 'approved-sample', http: { status: 200, body: [1] } }, t).status, '계약 일부 통과');
    const rep = runVerification({ staticIssues: [], baseline: [{ caseId: 'c', origin: 'approved-sample', http: { status: 200, body: [1] } }], target: [t], tools: noTools });
    assert.equal(rep.equivalence, '계약 일부 통과');
    assert.equal(rep.stages.find((s) => s.id === 'L1')!.status, '환경 차단');
  });

  it('P5-19 스캔·미리보기·ZIP 반복 → 레거시·대상 해시 불변, AI 0회, 결정적', async () => {
    const origFetch = globalThis.fetch;
    let calls = 0;
    globalThis.fetch = (async () => {
      calls++;
      throw new Error('network blocked in test');
    }) as typeof fetch;
    const out = await mkdtemp(join(tmpdir(), 'mig-out-'));
    try {
      const h0 = [await hashTree(legacy), await hashTree(cloud)];
      const r1 = await runMigration({ legacyRoot: legacy, targetRoot: cloud, profile: FIXTURE_PROFILE, now: '2026-12-23T00:00:00.000Z' });
      const r2 = await runMigration({ legacyRoot: legacy, targetRoot: cloud, profile: FIXTURE_PROFILE, now: '2026-12-23T00:00:00.000Z' });
      assert.equal(r1.runId, r2.runId);
      const e1 = await exportRun(r1, out);
      const e2 = await exportRun(r2, out);
      assert.notEqual(e1.dir, e2.dir, '경로 충돌 시 새 실행 디렉터리');
      assert.ok(e1.zip.equals(e2.zip), '같은 입력 → 같은 ZIP');
      assert.deepEqual(e1.invariance, { legacy: true, target: true, standards: [] });
      assert.deepEqual([await hashTree(legacy), await hashTree(cloud)], h0);
      assert.equal(calls, 0);
      assert.equal(r1.aiCalls, 0);
      const names = readZipEntries(e1.zip).map((e) => e.path);
      for (const p of ['inventory.json', 'traceability.csv', 'migration-report.md', 'manifest.json', 'verification/report.json']) assert.ok(names.includes(p), p);
      assert.ok(names.some((n) => n.startsWith('target-preview/')));
      assert.ok(names.some((n) => n.startsWith('patches/01-compatibility/')));
      assert.ok(!names.some((n) => n.startsWith('patches/03-company/')), '회사 표준 미승인 → 03 없음');
      const all = readZipEntries(e1.zip).map((e) => e.content.toString('utf8')).join('\n');
      assert.ok(!all.includes('fake-password-not-real') && !all.includes('FAKE-SECRET-KEY'), '비밀값 혼입 없음');
    } finally {
      globalThis.fetch = origFetch;
      await rm(out, { recursive: true, force: true });
    }
  });

  it('P5-20 대상 수동 변경 후 예전 계획 사용 → 재분석 안내, 낡은 변경안 적용 차단', async () => {
    const run = await runMigration({ legacyRoot: legacy, targetRoot: cloud, profile: FIXTURE_PROFILE });
    const f = join(cloud, 'src/main/resources/application.yml');
    const orig = await readFile(f, 'utf8');
    const out = await mkdtemp(join(tmpdir(), 'mig-stale-'));
    try {
      await writeFile(f, orig + '\n# 개발자 수정\n');
      await assert.rejects(exportRun(run, out), (e: unknown) => e instanceof StaleRunError && e.status === 409 && e.changed.includes('기존 대상'));
    } finally {
      await writeFile(f, orig);
      await rm(out, { recursive: true, force: true });
    }
  });

  it('보조: Spring 계획은 같은 입력에 같은 결과, 스캐너 G03 회귀 유지', async () => {
    const inv = await buildInventory(legacy);
    assert.deepEqual(buildSpringPlan(inv, FIXTURE_PROFILE), buildSpringPlan(inv, FIXTURE_PROFILE));
    const scan = await scanProject(legacy);
    assert.ok(scan.apis.length >= 5);
  });
});
