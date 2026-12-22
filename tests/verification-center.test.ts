/**
 * Phase 7 인수 시험 P7-12 ~ P7-17, P7-24 ~ P7-26 — 실행센터·기준선·결과물 (합성 자료, 네트워크 0회)
 */
import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { reviseBaseline } from '../src/lib/verification/baseline';
import { cancelRun, compareRuns, markStale, recoverRuns, runOverview, startRun } from '../src/lib/verification/center';
import { generateJunit, writeExport, reportCsv, reportMarkdown } from '../src/lib/verification/export';
import { previewAnalysis } from '../src/lib/verification/ai';
import { applySampleFix, openSample, sampleSender } from '../src/lib/verification/sample';
import { ForbiddenError, ConflictError, loadManifest, loadResult, loadResults, loadSuite, runDir, saveManifest, saveSuite } from '../src/lib/verification/store';
import { scanProject } from '../src/lib/scanner';
import { hashTree } from '../src/lib/migration/inventory';
import { readZipEntries } from '../src/lib/migration/zip';
import type { TestCase } from '../src/lib/verification/types';
import { ensureProject } from '../src/lib/migration/projects';

const tmp = (p = 'p7r-') => mkdtempSync(path.join(os.tmpdir(), p));
const tc = (caseId: string, over: Partial<TestCase> = {}): TestCase => ({ caseId, mappingId: caseId, mode: 'file_pair', risk: 'read_only', fixtureVersion: 'v1', input: {}, requiredChecks: ['http.status', 'json.body'], expectedSource: 'original-observation', baseline: { status: 200, body: { v: 1 } }, candidate: { status: 200, body: { v: 1 } }, ...over });

async function project(dataDir: string, name = 'p') {
  const root = tmp(`p7root-${name}-`);
  return (await ensureProject(root, 'legacy', dataDir, name)).projectId;
}

async function suiteOf(dataDir: string, projectId: string, cases: TestCase[], suiteId = 'S1', baseline?: { baselineId: string; version: number }) {
  return saveSuite({ suiteId, projectId, name: 'test', mode: 'file_pair', fixtureVersion: 'v1', cases, sourceAlias: 'legacy@A', targetAlias: 'cloud@B', baseline }, dataDir);
}

describe('Phase 7 실행센터·결과물 (P7-12 ~ P7-17, P7-24 ~ P7-26)', () => {
  it('P7-12 같은 실행 버튼 중복 클릭 → requestId 별 실행 하나', async () => {
    const dataDir = tmp();
    const pid = await project(dataDir);
    await suiteOf(dataDir, pid, [tc('A'), tc('B')]);
    const reqs = await Promise.all([1, 2, 3, 4].map(() => startRun({ projectId: pid, suiteId: 'S1', requestId: 'dup-click-0001' }, { dataDir })));
    assert.equal(new Set(reqs.map((r) => r.runId)).size, 1);
    assert.equal(reqs.filter((r) => !r.deduplicated).length, 1);
    await reqs[0].done;
    const runs = readdirSync(path.join(dataDir, 'workspace', 'projects', pid, 'verification', 'runs'));
    assert.equal(runs.length, 1);
    // 다른 requestId 는 새 실행
    const other = await startRun({ projectId: pid, suiteId: 'S1', requestId: 'dup-click-0002' }, { dataDir });
    assert.notEqual(other.runId, reqs[0].runId);
    await other.done;
  });

  it('P7-13 실행 중단과 서버 재시작 → 미종료 요청 미확정, 임의 재전송 없음', async () => {
    const dataDir = tmp();
    const pid = await project(dataDir);
    let sent = 0;
    const sender = async () => {
      sent++;
      return { status: 200, body: { v: 1 } };
    };
    const cases = ['A', 'B', 'C', 'D', 'E'].map((id) => tc(id, { candidate: undefined, mode: 'baseline_replay', target: { targetId: 'fake', request: { method: 'GET', path: '/api/x' } } }));
    await suiteOf(dataDir, pid, cases);
    const targets = [{ targetId: 'fake', kind: 'fake' as const, environment: 'fake' as const, allowedPaths: ['/api'], timeoutMs: 500 }];
    const r = await startRun({ projectId: pid, suiteId: 'S1', requestId: 'cancel-run-0001' }, { dataDir, targets, sender, delayMs: 40 });
    await new Promise((res) => setTimeout(res, 60));
    const c1 = await cancelRun(pid, r.runId, dataDir);
    const c2 = await cancelRun(pid, r.runId, dataDir);
    assert.equal(c1.state, 'CANCELLED');
    assert.equal(c2.state, 'CANCELLED', '중복 중지 요청에도 같은 결과');
    const sentAtCancel = sent;
    assert.ok(sent < 5, `중지 후 신규 요청 중단 (보낸 수 ${sent})`);
    await new Promise((res) => setTimeout(res, 150));
    assert.equal(sent, sentAtCancel, '중지 이후 추가 전송 없음');
    const rs = await loadResults(pid, r.runId, dataDir);
    assert.ok(rs.some((x) => x.status === 'CANCELLED'));
    assert.equal(c1.summary!.total, 5);

    // 서버 재시작 흉내: 다른 프로세스가 남긴 RUNNING 실행
    const m = (await loadManifest(pid, r.runId, dataDir))!;
    const ghost = { ...m, runId: 'ghostrun0001', state: 'RUNNING' as const, ownerBoot: 'previous-boot', progress: { done: 1, total: 5 }, summary: null };
    await saveManifest(ghost, dataDir);
    const before = sent;
    const rec = await recoverRuns(pid, dataDir);
    assert.equal(rec.length, 1);
    assert.equal(rec[0].state, 'UNCERTAIN');
    assert.match(rec[0].note!, /미확정/);
    assert.equal(sent, before, '자동 재개·재전송 없음');
    const ghostResults = await loadResults(pid, 'ghostrun0001', dataDir);
    assert.ok(ghostResults.every((x) => x.status === 'NOT_RUN'));
  });

  it('P7-14 변경된 SQL 조각과 예전 결과 → 영향 항목 재검증 표시', async () => {
    const dataDir = tmp();
    const pid = await project(dataDir);
    const scan = await scanProject(path.resolve('fixtures/migration/member-legacy'));
    const tenantKey = scan.statements.find((s) => s.id === 'findByIdAndTenant')!.key;
    const fragment = scan.statements.find((s) => s.id === 'findByIdAndTenant')!.includes[0];
    await suiteOf(dataDir, pid, [tc('TENANT', { links: { sqlKeys: [tenantKey] } }), tc('BYID', { links: { sqlKeys: [scan.statements.find((s) => s.id === 'findById')!.key] } }), tc('NOLINK')]);
    const r = await startRun({ projectId: pid, suiteId: 'S1', requestId: 'stale-run-0001' }, { dataDir });
    await r.done;
    const mark = await markStale(pid, r.runId, { fragments: [fragment] }, scan, dataDir);
    assert.ok(mark.caseIds.includes('TENANT'), JSON.stringify(mark));
    assert.ok(!mark.caseIds.includes('BYID'), '무관한 SQL 은 재검증 대상 아님');
    assert.ok(mark.caseIds.includes('NOLINK'), '연결 근거가 없으면 보수적으로 재검증');
    const ov = await runOverview(pid, r.runId, dataDir);
    assert.ok(ov.stale!.caseIds.includes('TENANT'));
    const all = await markStale(pid, r.runId, { ruleVersion: true }, scan, dataDir);
    assert.equal(all.caseIds.length, 3, '비교 규칙 변경은 묶음 전체');
    // 예전 결과 자체는 그대로
    assert.equal((await loadResult(pid, r.runId, 'TENANT', dataDir))!.status, 'PASS');
  });

  it('P7-15 같은 ID 의 다른 프로젝트 → 기준·결과·AI 캐시 혼용 없음', async () => {
    const dataDir = tmp();
    const a = await project(dataDir, 'a');
    const b = await project(dataDir, 'b');
    await suiteOf(dataDir, a, [tc('SAME', { candidate: { status: 200, body: { v: 2 } } })]);
    await suiteOf(dataDir, b, [tc('SAME')]);
    const ra = await startRun({ projectId: a, suiteId: 'S1', requestId: 'proj-iso-0001' }, { dataDir });
    const rb = await startRun({ projectId: b, suiteId: 'S1', requestId: 'proj-iso-0001' }, { dataDir });
    assert.notEqual(ra.runId, rb.runId, '같은 requestId 라도 프로젝트별');
    await Promise.all([ra.done, rb.done]);
    assert.equal((await loadResult(a, ra.runId, 'SAME', dataDir))!.status, 'DIFF');
    assert.equal((await loadResult(b, rb.runId, 'SAME', dataDir))!.status, 'PASS');
    assert.equal(await loadResult(b, ra.runId, 'SAME', dataDir), null, '다른 프로젝트의 실행은 보이지 않음');
    await reviseBaseline({ projectId: a, baselineId: 'base', expectedVersion: 0, changes: {}, source: 'reviewed-baseline', inputVersion: 'v1', approver: '담당', role: 'approver', reason: 'r' }, dataDir);
    await assert.rejects(reviseBaseline({ projectId: b, baselineId: 'base', expectedVersion: 1, changes: {}, source: 'reviewed-baseline', inputVersion: 'v1', approver: '담당', role: 'approver', reason: 'r' }, dataDir), ConflictError, '기준 버전도 프로젝트별');
    // AI 캐시 키는 프로젝트를 포함
    const pa = await previewAnalysis({ projectId: a, runId: ra.runId, caseId: 'SAME' }, { llmProvider: 'mock' }, { dataDir });
    await assert.rejects(previewAnalysis({ projectId: b, runId: ra.runId, caseId: 'SAME' }, { llmProvider: 'mock' }, { dataDir }), /찾을 수 없습니다/);
    assert.ok(pa.ticket.inputHash);
  });

  it('P7-16 승인 기준 개정과 예외 만료 → 과거 불변, 새 버전만 적용', async () => {
    const dataDir = tmp();
    const pid = await project(dataDir);
    const v1 = await reviseBaseline({ projectId: pid, baselineId: 'member', expectedVersion: 0, changes: { A: { status: 200, body: { grade: 'GOLD' } } }, source: 'reviewed-baseline', inputVersion: 'v1', approver: '업무담당', role: 'approver', reason: '최초 기준' }, dataDir);
    await suiteOf(dataDir, pid, [tc('A', { candidate: { status: 200, body: { grade: 'Gold' } } })], 'S1', { baselineId: 'member', version: 1 });
    const r1 = await startRun({ projectId: pid, suiteId: 'S1', requestId: 'base-run-0001' }, { dataDir });
    await r1.done;
    assert.equal((await loadResult(pid, r1.runId, 'A', dataDir))!.status, 'DIFF');
    await assert.rejects(reviseBaseline({ projectId: pid, baselineId: 'member', expectedVersion: 1, changes: {}, source: 'reviewed-baseline', inputVersion: 'v1', approver: 'x', role: 'viewer', reason: 'x' }, dataDir), ForbiddenError);
    await assert.rejects(reviseBaseline({ projectId: pid, baselineId: 'member', expectedVersion: 0, changes: {}, source: 'reviewed-baseline', inputVersion: 'v1', approver: 'x', role: 'approver', reason: 'x' }, dataDir), ConflictError);
    await assert.rejects(reviseBaseline({ projectId: pid, baselineId: 'member', expectedVersion: 1, changes: {}, source: 'estimated', inputVersion: 'v1', approver: 'x', role: 'approver', reason: 'x' }, dataDir), /추정값/);
    const v2 = await reviseBaseline({ projectId: pid, baselineId: 'member', expectedVersion: 1, changes: { A: { status: 200, body: { grade: 'Gold' } } }, source: 'reviewed-baseline', inputVersion: 'v1', approver: '업무담당', role: 'approver', reason: '표기 변경 승인' }, dataDir);
    assert.equal(v2.version, 2);
    assert.equal(v1.expected.A.body && (v1.expected.A.body as { grade: string }).grade, 'GOLD');
    const s2 = await suiteOf(dataDir, pid, [tc('A', { candidate: { status: 200, body: { grade: 'Gold' } } })], 'S1', { baselineId: 'member', version: 2 });
    const r2 = await startRun({ projectId: pid, suiteId: 'S1', revision: s2.revision, requestId: 'base-run-0002' }, { dataDir });
    await r2.done;
    assert.equal((await loadResult(pid, r2.runId, 'A', dataDir))!.status, 'PASS', '새 버전 기준으로 판정');
    assert.equal((await loadResult(pid, r1.runId, 'A', dataDir))!.status, 'DIFF', '과거 결과 불변');
    // 만료된 예외는 적용하지 않음
    const expired = { id: 'EX-OLD', path: '/at', transform: 'same-instant' as const, reason: '임시', owner: '담당', approvedAt: '2026-01-01', expiresAt: '2026-06-30' };
    await suiteOf(dataDir, pid, [tc('T', { baseline: { status: 200, body: { at: '2026-12-22T09:00:00+09:00' } }, candidate: { status: 200, body: { at: '2026-12-22T00:00:00Z' } }, compare: { exceptions: [expired] } })], 'S2');
    const r3 = await startRun({ projectId: pid, suiteId: 'S2', requestId: 'base-run-0003' }, { dataDir });
    await r3.done;
    const t = (await loadResult(pid, r3.runId, 'T', dataDir))!;
    assert.equal(t.status, 'DIFF');
    assert.ok(t.warnings.some((w) => w.includes('만료')));
  });

  it('P7-17 Agent 없는 포터블 환경 → 샘플·비교·재실행·보고서 정상, AI 는 비활성', async () => {
    const dataDir = tmp();
    const s = await openSample({ dataDir });
    const r = await startRun({ projectId: s.projectId, suiteId: s.suite.suiteId, requestId: 'portable-0001' }, { dataDir, targets: s.targets, sender: sampleSender });
    const m = await r.done;
    assert.equal(m.summary!.counts.PASS, 2);
    // 수정된 합성 응답으로 이 건만 재실행 → 이전 결과 보존, 해결된 차이와 새 차이 구분
    const fix = await applySampleFix(s.projectId, s.suite.suiteId, { dataDir });
    const child = await startRun({ projectId: s.projectId, suiteId: s.suite.suiteId, revision: fix.suite.revision, caseIds: [fix.caseId], parentRunId: r.runId, requestId: 'portable-0002' }, { dataDir, targets: s.targets, sender: sampleSender });
    await child.done;
    const ov = await runOverview(s.projectId, child.runId, dataDir);
    const c = ov.comparison!.cases.find((x) => x.caseId === 'MEMBER-001')!;
    assert.deepEqual(c.resolvedDiffs.sort(), ['/grade#missing', '/point#type']);
    assert.deepEqual(c.newDiffs, ['/grade#value']);
    assert.equal(c.trend, '지속 실패');
    assert.equal(ov.comparison!.comparable, false, '대상 버전이 달라 부모 결과와 합쳐 전체 성공으로 표시하지 않음');
    assert.equal((await loadResult(s.projectId, r.runId, 'MEMBER-001', dataDir))!.differences.length, 2, '이전 결과 보존');
    // 실패만 재실행
    const failed = await startRun({ projectId: s.projectId, suiteId: s.suite.suiteId, revision: s.suite.revision, parentRunId: r.runId, onlyFailed: true, requestId: 'portable-0003' }, { dataDir, targets: s.targets, sender: sampleSender });
    const fm = await failed.done;
    assert.deepEqual(fm.caseIds.sort(), ['BENEFIT-001', 'MEMBER-001', 'MEMBER-003']);
    const fov = await runOverview(s.projectId, failed.runId, dataDir);
    assert.equal(fov.comparison!.comparable, true);
    assert.ok(fov.comparison!.cases.some((x) => x.caseId === 'MEMBER-002' && x.trend === '이번 미실행'));
    // 보고서
    const suite = (await loadSuite(s.projectId, s.suite.suiteId, s.suite.revision, dataDir))!;
    const md = reportMarkdown({ manifest: m, suite, results: await loadResults(s.projectId, r.runId, dataDir), summary: m.summary!, aiAnalyses: 0 });
    assert.match(md, /AI 분석 0회/);
    assert.match(md, /비교 일치율\(PASS\/\(PASS\+DIFF\)\): 2\/4/);
    await assert.rejects(previewAnalysis({ projectId: s.projectId, runId: r.runId, caseId: 'MEMBER-001' }, { llmProvider: 'none' }, { dataDir }), ForbiddenError);
  });

  it('P7-24 자격증명·민감 데이터 포함 가상 자료 → 로그·화면·CSV·AI 입력·ZIP 유출 없음', async () => {
    const dataDir = tmp();
    const pid = await project(dataDir);
    const SECRET = 'P@ssw0rd-FAKE-7781';
    const sensitive = { status: 200, headers: { Authorization: 'Bearer eyJhbGciOiJIUzI1NiJ9.ZmFrZS1wYXlsb2Fk.c2lnbmF0dXJl', 'Set-Cookie': 'JSESSIONID=FAKESESSION123' }, body: { email: 'fake.user@example.com', phone: '010-1234-5678', password: SECRET, memo: `jdbc:oracle:thin:@fake-db:1521/X password=${SECRET}`, grade: 'GOLD' } };
    await suiteOf(dataDir, pid, [tc('PII', { input: { email: 'fake.user@example.com', token: 'tok-FAKE-9999' }, baseline: sensitive, candidate: { ...sensitive, body: { ...sensitive.body, grade: 'SILVER' } } })]);
    const r = await startRun({ projectId: pid, suiteId: 'S1', requestId: 'pii-run-0001' }, { dataDir });
    const m = await r.done;
    const suite = (await loadSuite(pid, 'S1', undefined, dataDir))!;
    const results = await loadResults(pid, r.runId, dataDir);
    const out = await writeExport({ manifest: m, suite, results, summary: m.summary!, aiAnalyses: 0 }, ['markdown', 'csv', 'html', 'json', 'junit'], { dataDir, targetRoot: null, tools: { java: false, gradle: false, maven: false, details: [] } });
    const preview = await previewAnalysis({ projectId: pid, runId: r.runId, caseId: 'PII' }, { llmProvider: 'mock' }, { dataDir });
    const texts = [
      ...readZipEntries(out.zip).map((e) => e.content.toString('utf8')),
      preview.sendText,
      reportCsv({ manifest: m, suite, results, summary: m.summary!, aiAnalyses: 0 }),
      ...walk(path.join(dataDir, 'workspace')).map((f) => readFileSync(f, 'utf8')),
    ];
    for (const t of texts) {
      for (const raw of [SECRET, 'fake.user@example.com', '010-1234-5678', 'FAKESESSION123', 'eyJhbGciOiJIUzI1NiJ9', 'tok-FAKE-9999', 'jdbc:oracle:thin:@fake-db']) assert.ok(!t.includes(raw), `유출: ${raw}`);
    }
    assert.equal(preview.leaks.length, 0);
    assert.equal(results[0].status, 'DIFF', '마스킹은 비교 결과를 바꾸지 않음');
  });

  it('P7-25 JUnit 생성 후 JDK 미설치 → 코드 생성과 컴파일 미실행 구분', async () => {
    const dataDir = tmp();
    const s = await openSample({ dataDir });
    const r = await startRun({ projectId: s.projectId, suiteId: s.suite.suiteId, requestId: 'junit-run-0001' }, { dataDir, targets: s.targets, sender: sampleSender });
    await r.done;
    const results = await loadResults(s.projectId, r.runId, dataDir);
    const j = generateJunit(s.suite, results, path.resolve('fixtures/migration/member-cloud'), { java: false, gradle: false, maven: false, details: ['java: 없음', 'gradle: 없음', 'mvn: 없음'] });
    assert.equal(j.stages.generate, '완료');
    assert.equal(j.stages.compile, '환경 차단');
    assert.equal(j.stages.run, '환경 차단');
    assert.equal(j.build.template, 'junit5-spring-boot3');
    assert.ok(j.files.some((f) => f.path.endsWith('ContractTest.java')), JSON.stringify(j.files.map((f) => f.path)));
    const doc = j.files.find((f) => f.path === 'VERIFICATION.md')!.content;
    assert.match(doc, /\| 코드 생성 \| 완료 \|/);
    assert.match(doc, /\| 컴파일 \| 환경 차단/);
    const designOnly = generateJunit(s.suite, results, null, { java: false, gradle: false, maven: false, details: [] });
    assert.equal(designOnly.build.template, 'design-only');
    assert.ok(!designOnly.files.some((f) => f.path.endsWith('.java')), '버전 미확정이면 설계 목록부터');
    const est = generateJunit({ ...s.suite, cases: [{ ...s.suite.cases[0], expectedSource: 'estimated' }] }, [], null, { java: true, gradle: true, maven: false, details: [] });
    assert.equal(est.regressionBasis, '회귀 기준 부족');
  });

  it('P7-26 분석부터 내보내기까지 반복 → 프로젝트 해시 불변, 결과 재현, 원본 쓰기 0건', async () => {
    const work = tmp('p7src-');
    cpSync(path.resolve('fixtures/verification'), path.join(work, 'fixtures', 'verification'), { recursive: true });
    cpSync(path.resolve('fixtures/migration/member-legacy'), path.join(work, 'fixtures', 'migration', 'member-legacy'), { recursive: true });
    cpSync(path.resolve('fixtures/migration/member-cloud'), path.join(work, 'fixtures', 'migration', 'member-cloud'), { recursive: true });
    const before = await hashTree(work);
    const files0 = walk(work).length;
    const outcomes: string[] = [];
    for (let i = 0; i < 2; i++) {
      const dataDir = tmp();
      const s = await openSample({ appDir: work, dataDir });
      const r = await startRun({ projectId: s.projectId, suiteId: s.suite.suiteId, requestId: `repeat-run-000${i}` }, { dataDir, targets: s.targets, sender: sampleSender });
      const m = await r.done;
      const results = await loadResults(s.projectId, r.runId, dataDir);
      const exp = await writeExport({ manifest: m, suite: s.suite, results, summary: m.summary!, aiAnalyses: 0 }, ['csv', 'junit'], { dataDir, targetRoot: path.join(work, 'fixtures', 'migration', 'member-cloud'), tools: { java: false, gradle: false, maven: false, details: [] } });
      assert.ok(exp.dir.startsWith(dataDir), '결과물은 사용자 데이터 홈에만');
      outcomes.push(JSON.stringify(results.map((x) => [x.caseId, x.status, x.differences.map((d) => [d.id, d.path, d.kind])])));
      assert.ok(!existsSync(path.join(work, 'workspace')));
    }
    assert.equal(outcomes[0], outcomes[1], '같은 입력 → 같은 결과');
    assert.equal(await hashTree(work), before, '원본 해시 불변');
    assert.equal(walk(work).length, files0, '원본 폴더 파일 추가 0건');
  });

  it('보조: compareRuns — 원본·기준 버전이 다르면 합치지 않음', async () => {
    const dataDir = tmp();
    const pid = await project(dataDir);
    await suiteOf(dataDir, pid, [tc('A')]);
    const r = await startRun({ projectId: pid, suiteId: 'S1', requestId: 'cmp-run-0001' }, { dataDir });
    const m = await r.done;
    const res = await loadResults(pid, r.runId, dataDir);
    const cmp = compareRuns({ manifest: { ...m, hashes: { ...m.hashes, source: 'other' } }, results: res }, { manifest: m, results: res });
    assert.equal(cmp.comparable, false);
    assert.match(cmp.reason!, /원본/);
    writeFileSync(path.join(runDir(pid, r.runId, dataDir), 'note.txt'), 'x');
  });
});

function walk(dir: string): string[] {
  if (!existsSync(dir)) return [];
  const out: string[] = [];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...walk(p));
    else if (!p.endsWith('.zip')) out.push(p);
  }
  return out;
}
