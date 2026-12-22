/**
 * Phase 6 인수 시험 S01 ~ S22 — 회사 표준은 합성 fixture(standard-a·b)로만 시험한다. 하드코딩된 표준 없음.
 */
import assert from 'node:assert/strict';
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path, { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { analyzeFunctions, extractFunctions, compareCompanyFunction } from '../src/lib/migration/functions';
import { buildInventory, hashTree } from '../src/lib/migration/inventory';
import { analyzeUploads, makePlan } from '../src/lib/migration/jpa/analyze';
import { analyzePatterns } from '../src/lib/migration/patterns';
import { exportRun, runMigration, StaleRunError, type MigrationRun } from '../src/lib/migration/pipeline';
import { BASELINE_PROFILE, FIXTURE_PROFILE, findForbiddenContent, validateProfile } from '../src/lib/migration/profile';
import { runRecipes } from '../src/lib/migration/recipes';
import { RULE_CATALOG } from '../src/lib/migration/rules';
import {
  companyReplacements,
  computeStandardImpact,
  discoverStandard,
  effectiveApprovals,
  fixtureStandards,
  latestRevision,
  listRevisions,
  loadRevision,
  profileFromRevision,
  restoreRevision,
  reviewCandidate,
  RevisionConflictError,
  type Discovery,
} from '../src/lib/migration/standards';
import { compareCase, probeTools, runVerification } from '../src/lib/migration/verify';
import { scanProject } from '../src/lib/scanner';
import { readZipEntries } from '../src/lib/migration/zip';

const FIX = path.resolve('fixtures/migration');
const NOW = '2026-12-23T00:00:00.000Z';
let work: string;
let legacy: string;
let cloud: string;
let stdA: string;
let stdB: string;
let dataDir: string;
let base: MigrationRun;
let discA: Discovery;
let discB: Discovery;

const up = (name: string, content: string, role?: 'targetDdl') => ({ name, content, ...(role ? { role } : {}) });
const TARGET = { basePackage: 'example.member', jpaPackage: 'jakarta' as const, repositoryExposure: 'minimal' as const };

before(async () => {
  work = await mkdtemp(join(tmpdir(), 'mig-p6-'));
  dataDir = join(work, 'data');
  for (const n of ['member-legacy', 'member-cloud', 'standard-a', 'standard-b']) await cp(join(FIX, n), join(work, n), { recursive: true });
  [legacy, cloud, stdA, stdB] = ['member-legacy', 'member-cloud', 'standard-a', 'standard-b'].map((n) => join(work, n));
  base = await runMigration({ legacyRoot: legacy, targetRoot: cloud, profile: FIXTURE_PROFILE, standardRoots: [stdA, stdB], now: NOW });
  discA = await discoverStandard({ standardId: 'standard-a', label: 'A', kind: 'fixture', root: stdA }, base.functions.contractGroups);
  discB = await discoverStandard({ standardId: 'standard-b', label: 'B', kind: 'fixture', root: stdB }, base.functions.contractGroups);
});
after(async () => {
  await rm(work, { recursive: true, force: true });
});

const fnCand = (d: Discovery, from: string) => d.candidates.find((c) => c.kind === 'function-reuse' && c.replacement?.from === from);
const ISEMPTY = 'com.legacy.common.util.StringUtil#isEmpty(String)';

describe('Phase 6 · 공통 함수·패턴·회사 표준', () => {
  it('S01 회사 표준 미등록·대상 버전 미정 → 분석 가능, 승인 표시 없음, 미결정 값 표시', async () => {
    const v = validateProfile(BASELINE_PROFILE);
    assert.equal(v.ok, true);
    assert.equal(v.companyApproved, false);
    assert.deepEqual(v.undecided.sort(), ['target.basePackage', 'target.bootVersion', 'target.database', 'target.dsl', 'target.gradleVersion', 'target.javaRelease']);
    const run = await runMigration({ legacyRoot: legacy, profile: BASELINE_PROFILE, now: NOW });
    assert.ok(run.inventory.items.length > 0);
    assert.equal(run.profile.companyStandard, null);
    const md = (await import('../src/lib/migration/pipeline')).reportMarkdown(run);
    assert.match(md, /회사 표준 미등록/);
    assert.ok(!run.recipes.patches.some((p) => p.group === '03-company'));
    assert.ok(fixtureStandards().every((s) => s.kind === 'fixture' && /fixture/.test(s.label)), '표준은 fixture 로만 존재');
  });

  it('S02 같은 함수 두 개와 공백 규칙이 다른 함수 → 두 후보만 묶고 반례 표시', () => {
    const g = base.functions.contractGroups.find((x) => x.members.includes(ISEMPTY))!;
    assert.deepEqual(g.members.sort(), [ISEMPTY, 'com.legacy.common.util.TextHelper#isBlankText(String)']);
    assert.ok(!g.members.some((m) => m.includes('ValidUtil')));
    const dup = base.functions.candidates.find((c) => c.kind === 'internal-duplicate' && c.from.includes(ISEMPTY))!;
    assert.equal(dup.status, 'possible');
    assert.ok(dup.counterexamples.some((c) => c.input.startsWith('" "')) && dup.counterexamples.some((c) => c.input.startsWith('"\\t"')));
  });

  it('S03 null·U+2003·잘못된 날짜·금액 반올림 경계 → 결과 차이 시 자동 치환 차단', () => {
    const isBlank = base.functions.candidates.find((c) => c.kind === 'jdk-api' && c.from.includes(ISEMPTY) && c.to.includes('isBlank'))!;
    assert.equal(isBlank.status, 'blocked');
    assert.ok(isBlank.counterexamples.some((c) => c.input === '"\\u2003"'));
    assert.equal(base.functions.candidates.find((c) => c.id === 'diff:money-round')!.status, 'blocked');
    assert.equal(base.functions.candidates.find((c) => c.id === 'diff:date-parse')!.status, 'blocked');
    const b = fnCand(discB, ISEMPTY) ?? discB.candidates.find((c) => c.symbol.includes('TextUtils'));
    assert.ok(b);
    assert.equal(b.status, 'blocked', '표준 B 의 isBlank 는 U+2003 결과가 달라 차단');
  });

  it('S04 호출부가 반환 리스트에 add → 변경 불가 목록 자동 치환 금지', () => {
    const r = base.recipes.records.find((x) => x.recipe === 'stream-tolist')!;
    assert.equal(r.outcome, 'blocked');
    assert.ok(r.affectedCallers.length > 0);
  });

  it('S05 공통 JAR 에 이름만 있는 함수 → 계약·의존성 미확인으로 유지', async () => {
    const sig = discA.candidates.find((c) => c.kind === 'signature-only')!;
    assert.equal(sig.status, 'keep');
    assert.ok(sig.blockedBy.includes('implementation-unverified'));
    assert.equal(compareCompanyFunction(null, sig.symbol, []).status, 'keep');
    await assert.rejects(reviewCandidate({ profileId: 's05', expectedRevision: 0, candidate: sig, decision: 'approve', scope: ['*'], approver: '검토자', reason: '시험' }, dataDir), /구현 미검증/);
  });

  it('S06 미승인 회사 예제·상충한 두 승인 규칙 → 각각 추천만, 충돌 보류', async () => {
    const wa = discA.candidates.find((c) => c.kind === 'pattern' && c.symbol === 'response-wrapper=ApiResponse')!;
    const wb = discB.candidates.find((c) => c.kind === 'pattern' && c.symbol === 'response-wrapper=CommonResponse')!;
    assert.ok(wa && wb);
    // 승인자 없는 결정은 로컬 실험본 — 회사 승인 아님
    const r1 = await reviewCandidate({ profileId: 's06', expectedRevision: 0, candidate: wa, decision: 'approve', scope: ['*'], approver: null, reason: '실험', now: NOW }, dataDir);
    assert.equal(r1.approvals.length, 0);
    assert.equal(r1.experiments.length, 1);
    assert.equal(profileFromRevision(BASELINE_PROFILE, r1).companyStandard, null);
    const r2 = await reviewCandidate({ profileId: 's06', expectedRevision: 1, candidate: wa, decision: 'approve', scope: ['*'], approver: '아키텍트', reason: 'A 채택', now: NOW }, dataDir);
    const r3 = await reviewCandidate({ profileId: 's06', expectedRevision: 2, candidate: wb, decision: 'approve', scope: ['member'], approver: '아키텍트', reason: 'B 채택', now: NOW }, dataDir);
    assert.equal(r2.conflicts.length, 0);
    assert.equal(r3.conflicts.length, 1);
    assert.equal(effectiveApprovals(r3).length, 0, '상충 규칙은 자동 선택하지 않고 보류');
  });

  it('S07 회사 규칙 하나 승인 후 새 실행 → 변경 대상·의존 호출부만 재계산', async () => {
    const cand = fnCand(discA, ISEMPTY)!;
    assert.equal(cand.status, 'possible');
    const rev = await reviewCandidate({ profileId: 's07', expectedRevision: 0, candidate: cand, decision: 'approve', scope: ['*'], approver: '아키텍트', reason: '계약 동일 확인', now: NOW }, dataDir);
    assert.deepEqual(companyReplacements(rev).map((r) => r.to), ['example.standard.common.Texts#isBlank(String)']);
    const run = await runMigration({ legacyRoot: legacy, targetRoot: cloud, profile: profileFromRevision(FIXTURE_PROFILE, rev), standard: rev, standardRoots: [stdA], now: NOW });
    assert.equal(run.profile.mode, 'company');
    const company = run.recipes.patches.filter((p) => p.group === '03-company');
    assert.deepEqual(company.map((p) => p.file), ['member-web/src/main/java/com/legacy/member/web/MemberController.java']);
    assert.match(company[0].diff, /\+\s+if \(Texts\.isBlank\(name\)\)/);
    assert.match(company[0].diff, /\+import example\.standard\.common\.Texts;/);
    const impact = computeStandardImpact(run.recipes.outputs['02-modernize'], run.recipes.outputs['03-company']);
    assert.deepEqual(impact.changed, ['member-web/src/main/java/com/legacy/member/web/MemberController.java']);
    assert.ok(impact.unchanged.length > 10, '무관한 파일은 재생성하지 않음');
  });

  it('S08 표준과 기존 대상(작업본) 양쪽 변경 → 미리보기 충돌, 수동 편집 보존', () => {
    const prev = { 'A.java': 'class A { boolean x = StringUtil.isEmpty(s); }', 'B.java': 'class B {}' };
    const next = { 'A.java': 'class A { boolean x = Texts.isBlank(s); }', 'B.java': 'class B {}' };
    const current = { 'A.java': 'class A { boolean x = StringUtil.isEmpty(s); /* 개발자 수정 */ }', 'B.java': 'class B {}' };
    const imp = computeStandardImpact(prev, next, current);
    assert.deepEqual(imp.conflicts, ['A.java']);
    assert.deepEqual(imp.changed, []);
    assert.equal(imp.autoDeletes, 0);
  });

  it('S09 PK 와 일반 id 속성 공존 → 예약 findById 오용 금지', () => {
    const a = analyzeUploads([up('M.xml', '<mapper namespace="x.M"><select id="byId" resultType="x.V">SELECT MEMBER_NO, ID, NAME FROM MEMBER WHERE ID = #{id}</select></mapper>'), up('t.sql', 'CREATE TABLE MEMBER (MEMBER_NO BIGINT NOT NULL, ID VARCHAR(20) NOT NULL, NAME VARCHAR(50), PRIMARY KEY (MEMBER_NO));', 'targetDdl')]);
    const m = makePlan(a, TARGET).plan.methods[0];
    assert.notEqual(m.methodName, 'findById');
    assert.ok(m.reasons.some((r) => r.code === 'ID_PROPERTY_NOT_PK') || /findById\w+|findByIdValue|findMemberById/.test(m.methodName ?? ''), JSON.stringify(m));
  });

  it('S10 테넌트·논리 삭제 필터 → 필터 보존, 타 테넌트·삭제 데이터 미노출', () => {
    const t = base.jpa.plan.methods.find((m) => m.sqlId.endsWith('findByIdAndTenant'))!;
    assert.notEqual(t.methodName, 'findById');
    const text = JSON.stringify(t);
    assert.ok(/TENANT_ID|tenantId/.test(text) && /DELETED|deleted/.test(text), '테넌트·삭제 조건이 계획에 남음');
    const leak = compareCase({ caseId: 't', origin: 'baseline-execution', http: { status: 200, body: null } }, { caseId: 't', origin: 'target-execution', http: { status: 200, body: { memberNo: 1, tenantId: 'OTHER' } } });
    assert.equal(leak.status, '불일치', '다른 테넌트 데이터 노출은 불일치');
  });

  it('S11 일부 컬럼·집계·메서드명 충돌 → 무리한 Entity 반환·덮어쓰기 없음', () => {
    const ddl = 'CREATE TABLE MEMBER (MEMBER_NO BIGINT NOT NULL, STATUS VARCHAR(10) NOT NULL, PRIMARY KEY (MEMBER_NO));';
    const xml = (ns: string, rt: string) => `<mapper namespace="${ns}"><select id="byStatus" resultType="${rt}">SELECT MEMBER_NO, STATUS FROM MEMBER WHERE STATUS = #{status}</select></mapper>`;
    const a = analyzeUploads([up('A.xml', xml('x.A', 'x.V')), up('B.xml', '<mapper namespace="x.B"><select id="one" resultType="x.V">SELECT MEMBER_NO, STATUS FROM MEMBER WHERE STATUS = #{status}</select><select id="cnt" resultType="int">SELECT COUNT(*) FROM MEMBER WHERE STATUS = #{status}</select><select id="part" resultType="x.V">SELECT STATUS FROM MEMBER WHERE STATUS = #{status}</select></mapper>'), up('t.sql', ddl, 'targetDdl')]);
    a.input.statements.find((s) => s.id === 'one')!.callerReturnType = 'MemberVO';
    const plan = makePlan(a, TARGET).plan;
    const ms = plan.methods;
    assert.notEqual(ms.find((m) => m.sqlId.endsWith('part'))!.status, 'READY');
    assert.notEqual(ms.find((m) => m.sqlId.endsWith('cnt'))!.returnType, 'List<Member>');
    const one = ms.find((m) => m.sqlId.endsWith('.one'))!;
    assert.notEqual(one.status, 'READY', JSON.stringify(one.reasons));
  });

  it('S12 동적 조건·빈 IN·null 파라미터 → 기존 의미 처리 또는 검토', () => {
    const ddl = 'CREATE TABLE MEMBER (MEMBER_NO BIGINT NOT NULL, STATUS VARCHAR(10), PRIMARY KEY (MEMBER_NO));';
    const xml = `<mapper namespace="x.D">
      <select id="search" resultType="x.V">SELECT MEMBER_NO, STATUS FROM MEMBER <where><if test="status != null">STATUS = #{status}</if></where></select>
      <select id="inList" resultType="x.V">SELECT MEMBER_NO, STATUS FROM MEMBER WHERE MEMBER_NO IN <foreach collection="ids" item="i" open="(" close=")" separator=",">#{i}</foreach></select>
      <select id="byStatus" resultType="x.V">SELECT MEMBER_NO, STATUS FROM MEMBER WHERE STATUS = #{status}</select></mapper>`;
    const plan = makePlan(analyzeUploads([up('D.xml', xml), up('t.sql', ddl, 'targetDdl')]), TARGET).plan;
    for (const id of ['search', 'inList']) assert.notEqual(plan.methods.find((m) => m.sqlId.endsWith(id))!.status, 'READY', id);
    const by = plan.methods.find((m) => m.sqlId.endsWith('byStatus'))!;
    assert.ok(by.preconditions.some((p) => /null/i.test(p)), JSON.stringify(by.preconditions));
  });

  it('S13 할당 ID·version·DB 생성 키 → persist/merge 근거 없으면 쓰기 전환 보류', () => {
    const plan = makePlan(analyzeUploads([up('I.xml', '<mapper namespace="x.I"><insert id="ins">INSERT INTO MEMBER (MEMBER_NO, NAME) VALUES (#{memberNo}, #{name})</insert></mapper>'), up('t.sql', 'CREATE TABLE MEMBER (MEMBER_NO BIGINT NOT NULL, NAME VARCHAR(50), PRIMARY KEY (MEMBER_NO));', 'targetDdl')]), TARGET).plan;
    const m = plan.methods[0];
    assert.notEqual(m.status, 'READY');
    assert.ok(m.reasons.some((r) => r.code === 'PERSIST_MERGE_UNVERIFIED'));
  });

  it('S14 일괄 UPDATE 후 같은 Entity 조회 → 영향 행·영속성 컨텍스트 차이 검출', () => {
    const t = base.jpa.plan.methods.find((m) => m.sqlId.endsWith('purgeDeleted'))!;
    assert.ok(t.reasons.some((r) => r.code === 'BULK_WRITE'));
    const u = base.jpa.plan.methods.find((m) => m.sqlId.endsWith('updateStatus'))!;
    assert.ok(u.preconditions.some((p) => /STATUS = 'WAIT'/.test(p)));
    assert.ok(u.preconditions.some((p) => /영향 행 수/.test(p)));
  });

  it('S15 자기 호출·checked exception·복수 트랜잭션 → 경계·롤백 검증 전 완료 금지', async () => {
    const dir = await mkdtemp(join(tmpdir(), 's15-'));
    try {
      await writeFile(join(dir, 'PayService.java'), `package p;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
@Service
public class PayService {
    public void process(String id) throws Exception {
        charge(id);
    }
    @Transactional
    public void charge(String id) throws java.io.IOException {
    }
}`);
      const scan = await scanProject(dir);
      const src = new Map([['PayService.java', await readFile(join(dir, 'PayService.java'), 'utf8')]]);
      const risks = analyzePatterns(scan, src).risks;
      assert.ok(risks.some((r) => r.kind === 'self-invocation'), JSON.stringify(risks));
      assert.ok(risks.some((r) => r.kind === 'checked-exception-rollback'));
      assert.ok(base.springPlan.items.some((i) => i.id === 'tx-xa' && i.status === 'blocked'), '복수 DataSource·XA 는 보류');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('S16 다중 모듈·같은 Bean 타입 두 개 → 주입 대상 불명확 시 자동 변환 차단', async () => {
    const dir = await mkdtemp(join(tmpdir(), 's16-'));
    try {
      for (const m of ['mod-a', 'mod-b']) await mkdir(join(dir, m), { recursive: true });
      await writeFile(join(dir, 'mod-a/pom.xml'), '<project><artifactId>mod-a</artifactId></project>');
      await writeFile(join(dir, 'mod-b/pom.xml'), '<project><artifactId>mod-b</artifactId></project>');
      await writeFile(join(dir, 'Notifier.java'), 'package n;\npublic interface Notifier { void send(String m); }');
      await writeFile(join(dir, 'mod-a/MailNotifier.java'), 'package n;\n@Component\npublic class MailNotifier implements Notifier { public void send(String m) {} }');
      await writeFile(join(dir, 'mod-b/SmsNotifier.java'), 'package n;\n@Component\npublic class SmsNotifier implements Notifier { public void send(String m) {} }');
      await writeFile(join(dir, 'OrderService.java'), 'package n;\n@Service\npublic class OrderService {\n @Autowired\n private Notifier notifier;\n public void done() { notifier.send("x"); }\n}');
      const scan = await scanProject(dir);
      const risks = analyzePatterns(scan, new Map()).risks;
      const r = risks.find((x) => x.kind === 'ambiguous-injection');
      assert.ok(r, JSON.stringify(risks));
      assert.match(r.blocks, /생성자 주입 자동 변환/);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('S17 응답 래퍼 예외 API·뷰 이름 반환 → 승인된 예외와 원래 응답 방식 유지', () => {
    const w = discA.candidates.find((c) => c.symbol === 'response-wrapper=ApiResponse')!.observation!;
    assert.equal(w.text, '관찰 3/4, 예외 1건');
    assert.ok(w.exceptions[0].endsWith('FileController.java'));
    assert.ok(base.patterns.risks.some((r) => r.kind === 'view-controller' && /원래 응답 방식 유지/.test(r.message)));
  });

  it('S18 JPA 전환 후 SQL 호출 수 증가 → 성능 회귀 경고와 쿼리 수 근거', () => {
    const r = compareCase({ caseId: 'q', origin: 'baseline-execution', http: { status: 200, body: [1, 2] }, metrics: { sqlCount: 1 } }, { caseId: 'q', origin: 'target-execution', http: { status: 200, body: [1, 2] }, metrics: { sqlCount: 3 } });
    assert.equal(r.status, '통과');
    assert.ok(r.warnings?.some((w) => /1회 → 3회/.test(w)));
  });

  it('S19 같은 입력으로 두 번 적용 → 두 번째 추가 패치 0건, 중복 import·메서드 없음', () => {
    const once = base.recipes.outputs['03-company'];
    const again = runRecipes(once, { targetJava: 21, jpaPackage: 'jakarta', profileRevision: 1, company: [] });
    assert.equal(again.patches.length, 0);
    for (const [f, src] of Object.entries(once)) {
      const imports = src.split('\n').filter((l) => l.startsWith('import '));
      assert.equal(new Set(imports).size, imports.length, `중복 import: ${f}`);
    }
  });

  it('S20 JDK·사내 저장소 사용 불가 → 미실행 기록, Node 포터블 분석 유지', () => {
    const tools = probeTools('', 'linux');
    assert.equal(tools.java, false);
    const rep = runVerification({ staticIssues: [], baseline: [], target: [], tools });
    assert.equal(rep.stages.find((s) => s.id === 'L1')!.status, '환경 차단');
    assert.equal(rep.equivalence, '미실행');
    assert.ok(base.inventory.items.length > 50, '분석은 계속 동작');
  });

  it('S21 스캔 후 include 또는 대상 수정 → 낡은 패치 적용 거부·의존 범위 재검증', async () => {
    const run = await runMigration({ legacyRoot: legacy, targetRoot: cloud, profile: FIXTURE_PROFILE });
    const f = join(legacy, 'member-core/src/main/resources/mapper/CommonSql.xml');
    const orig = await readFile(f, 'utf8');
    const out = await mkdtemp(join(tmpdir(), 's21-'));
    try {
      await writeFile(f, orig.replace('DELETED = 0', 'DELETED = 1'));
      await assert.rejects(exportRun(run, out), (e: unknown) => e instanceof StaleRunError && e.changed.includes('레거시 원본'));
      const rerun = await runMigration({ legacyRoot: legacy, targetRoot: cloud, profile: FIXTURE_PROFILE, baseline: { source: run.snapshots.source, target: run.snapshots.target } });
      assert.ok(rerun.sync!.revalidate.some((r) => r.stableId.includes('tenant.do')));
    } finally {
      await writeFile(f, orig);
      await rm(out, { recursive: true, force: true });
    }
  });

  it('S22 전체 기본 흐름과 내보내기 → AI 요청 0회, 원본·기존 대상·표준 해시 불변', async () => {
    const origFetch = globalThis.fetch;
    let calls = 0;
    globalThis.fetch = (async () => {
      calls++;
      throw new Error('blocked');
    }) as typeof fetch;
    const out = await mkdtemp(join(tmpdir(), 's22-'));
    try {
      const h0 = await Promise.all([legacy, cloud, stdA, stdB].map((r) => hashTree(r)));
      const cand = fnCand(await discoverStandard({ standardId: 'standard-a', label: 'A', kind: 'fixture', root: stdA }, base.functions.contractGroups), ISEMPTY)!;
      const rev = await reviewCandidate({ profileId: 's22', expectedRevision: 0, candidate: cand, decision: 'approve', scope: ['*'], approver: '아키텍트', reason: '승인', now: NOW }, dataDir);
      const run = await runMigration({ legacyRoot: legacy, targetRoot: cloud, standardRoots: [stdA, stdB], profile: profileFromRevision(FIXTURE_PROFILE, rev), standard: rev, now: NOW });
      const ex = await exportRun(run, out);
      assert.deepEqual(ex.invariance, { legacy: true, target: true, standards: [true, true] });
      assert.deepEqual(await Promise.all([legacy, cloud, stdA, stdB].map((r) => hashTree(r))), h0);
      assert.equal(calls, 0);
      const names = readZipEntries(ex.zip).map((e) => e.path);
      assert.ok(names.some((n) => n.startsWith('patches/03-company/')));
      for (const p of ['profile/effective.json', 'inventory/functions.csv', 'inventory/patterns.json', 'mapping/sql-to-repository.csv', 'review.md']) assert.ok(names.includes(p), p);
    } finally {
      globalThis.fetch = origFetch;
      await rm(out, { recursive: true, force: true });
    }
  });

  it('보조: 개정 불변·기대 개정 충돌(409)·이전 개정 복원', async () => {
    const cand = fnCand(discA, ISEMPTY)!;
    await reviewCandidate({ profileId: 'rev', expectedRevision: 0, candidate: cand, decision: 'approve', scope: ['*'], approver: 'a', reason: 'r1', now: NOW }, dataDir);
    await reviewCandidate({ profileId: 'rev', expectedRevision: 1, candidate: cand, decision: 'reject', scope: ['*'], approver: 'a', reason: 'r2', now: NOW }, dataDir);
    await assert.rejects(reviewCandidate({ profileId: 'rev', expectedRevision: 1, candidate: cand, decision: 'approve', scope: ['*'], approver: 'a', reason: 'r3' }, dataDir), RevisionConflictError);
    const r1 = await loadRevision('rev', 1, dataDir);
    assert.equal(effectiveApprovals(r1).length, 1);
    const restored = await restoreRevision('rev', 1, 2, dataDir, NOW);
    assert.equal(restored.revision, 3);
    assert.deepEqual(restored.approvals, r1!.approvals);
    assert.deepEqual(await listRevisions('rev', dataDir), [1, 2, 3]);
    assert.equal((await latestRevision('rev', dataDir))!.basedOn, 1);
    // 복원본으로 다시 출력하면 같은 결과
    const a = await runMigration({ legacyRoot: legacy, profile: profileFromRevision(FIXTURE_PROFILE, r1), standard: r1, now: NOW });
    const b = await runMigration({ legacyRoot: legacy, profile: profileFromRevision(FIXTURE_PROFILE, restored), standard: restored, now: NOW });
    assert.deepEqual(a.recipes.outputs['03-company'], b.recipes.outputs['03-company']);
  });

  it('보조: JSON 실행 지시 거절·규칙 카탈로그 출처 기록', () => {
    assert.ok(findForbiddenContent({ ruleId: 'X', command: 'rm -rf /' }).length > 0);
    assert.ok(findForbiddenContent({ note: '<script>alert(1)</script>' }).length > 0);
    assert.ok(findForbiddenContent({ note: 'DROP TABLE MEMBER' }).length > 0);
    assert.equal(validateProfile({ ...BASELINE_PROFILE, extra: 1 }).ok, false);
    assert.equal(validateProfile({ ...BASELINE_PROFILE, ai: { automatic: true } }).ok, false);
    for (const r of RULE_CATALOG) assert.ok(r.sourceUrl.startsWith('https://') && /^\d{4}-\d{2}-\d{2}$/.test(r.checkedOn), r.ruleId);
    const fs = extractFunctions('X.java', 'package q; public class X { public static boolean e(String s) { return s.isEmpty(); } }');
    assert.equal(fs[0].behavior!['null'], 'NPE');
    assert.ok(analyzeFunctions([]).unsupportedNotes.length > 0);
  });
});

void buildInventory;
