/**
 * Phase 7 인수 시험 P7-01 ~ P7-11 — 비교기·안전 게이트 (합성 자료만, 네트워크·AI 0회)
 */
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { startRun, runOverview } from '../src/lib/verification/center';
import { evaluateCase } from '../src/lib/verification/engine';
import { executeCase, type TargetDefinition } from '../src/lib/verification/runner';
import { openSample, sampleSender, sampleSenderLog } from '../src/lib/verification/sample';
import type { Observation, TestCase } from '../src/lib/verification/types';
import { aiCounters } from '../src/lib/verification/ai';

const tmp = () => mkdtempSync(path.join(os.tmpdir(), 'p7c-'));
const base = (over: Partial<TestCase> = {}): TestCase => ({ caseId: 'C1', mappingId: 'm', mode: 'file_pair', risk: 'read_only', fixtureVersion: 'v1', input: {}, requiredChecks: ['http.status', 'json.body'], expectedSource: 'original-observation', ...over });
const pair = (a: Observation, b: Observation, over: Partial<TestCase> = {}) => {
  const tc = base({ baseline: a, candidate: b, ...over });
  return evaluateCase(tc, tc.baseline, tc.candidate, { now: new Date('2026-12-22T00:00:00Z') });
};

describe('Phase 7 비교기 (P7-01 ~ P7-11)', () => {
  it('P7-01 최초 시연 6건 → PASS 2, DIFF 2, ERROR 1, BLOCKED 1 · AI 0회', async () => {
    const dataDir = tmp();
    const before = { ...aiCounters };
    const s = await openSample({ dataDir });
    assert.equal(s.suite.cases.length, 6);
    const r = await startRun({ projectId: s.projectId, suiteId: s.suite.suiteId, requestId: 'p7-01-aaaa' }, { dataDir, targets: s.targets, sender: sampleSender });
    const m = await r.done;
    assert.equal(m.state, 'FINISHED');
    assert.deepEqual(m.summary!.counts, { PASS: 2, DIFF: 2, ERROR: 1, BLOCKED: 1, NOT_RUN: 0, CANCELLED: 0 });
    assert.equal(m.summary!.total, 6);
    assert.equal(m.aiRequests, 0);
    assert.deepEqual(aiCounters, before);
    const ov = await runOverview(s.projectId, r.runId, dataDir);
    const by = Object.fromEntries(ov.results.map((x) => [x.caseId, x.status]));
    assert.deepEqual(by, { 'MEMBER-001': 'DIFF', 'MEMBER-002': 'PASS', 'MEMBER-003': 'DIFF', 'ORDER-001': 'PASS', 'BENEFIT-001': 'ERROR', 'PAYMENT-001': 'BLOCKED' });
    assert.equal(ov.results.find((x) => x.caseId === 'PAYMENT-001')!.targetRequests, 0, '결제 케이스는 대상 요청 0회');
    // 근거 링크: Controller → Service → Mapper → 대상 Repository
    const ev = s.evidence['member.lookup'];
    assert.equal(ev.state, '연결 확정');
    assert.deepEqual(ev.nodes.map((n) => `${n.side}:${n.layer}`), ['legacy:controller', 'legacy:service', 'legacy:mapper', 'legacy:sql', 'target:controller', 'target:service', 'target:repository']);
    assert.ok(ev.nodes.some((n) => n.label === 'MemberService#find(Long)'), '오버로드 find(Long) 정확 연결');
    assert.equal(s.evidence['order.list'].state, '연결 미확정', '진입점이 없으면 임의 연결하지 않음');
  });

  it('P7-02 JSON 키 순서만 다르면 PASS', () => {
    const r = pair({ status: 200, bodyText: '{"a":1,"b":{"x":true,"y":[1,2]}}' }, { status: 200, bodyText: '{"b":{"y":[1,2],"x":true},"a":1}' });
    assert.equal(r.status, 'PASS');
    assert.equal(r.differences.length, 0);
  });

  it('P7-03 point 타입 변경 + grade 누락 → 한 케이스 차이 2개', () => {
    const r = pair({ status: 200, body: { memberNo: 'M01', point: 5000, grade: 'GOLD' } }, { status: 200, body: { memberNo: 'M01', point: '5000' } });
    assert.equal(r.status, 'DIFF');
    assert.equal(r.differences.length, 2);
    assert.deepEqual(r.differences.map((d) => [d.id, d.path, d.kind, d.beforeType, d.afterType]), [
      ['D1', '/point', 'type', 'number', 'string'],
      ['D2', '/grade', 'missing', 'string', 'missing'],
    ]);
  });

  it('P7-04 null · 빈 문자열 · 필드 없음을 각각 구분', () => {
    const r = pair({ status: 200, body: { a: null, b: '', c: null, d: 'x' } }, { status: 200, body: { a: '', b: null, d: null } });
    const kinds = Object.fromEntries(r.differences.map((d) => [d.path, d.kind]));
    assert.equal(kinds['/a'], 'empty-vs-null');
    assert.equal(kinds['/b'], 'empty-vs-null');
    assert.equal(kinds['/c'], 'null-vs-missing');
    assert.equal(kinds['/d'], 'type');
    const r2 = pair({ status: 200, body: { a: 'x' } }, { status: 200, body: {} });
    assert.equal(r2.differences[0].kind, 'missing');
  });

  it('P7-05 배열 순서 정책·중복 키·중복 원소 수 — 손실 없음', () => {
    // 기본 순서 비교: 순서만 다르면 DIFF(order)
    const o = pair({ status: 200, body: [1, 2, 3] }, { status: 200, body: [3, 2, 1] });
    assert.equal(o.status, 'DIFF');
    assert.equal(o.differences[0].kind, 'order');
    // 다중집합: 중복 개수 차이 검출
    const ms = pair({ status: 200, body: [1, 1, 2] }, { status: 200, body: [1, 2, 2] }, { compare: { arrayMode: 'multiset' } });
    assert.equal(ms.status, 'DIFF');
    assert.equal(ms.differences.filter((d) => d.kind === 'count').length, 2);
    const msSame = pair({ status: 200, body: [2, 1, 1] }, { status: 200, body: [1, 2, 1] }, { compare: { arrayMode: 'multiset' } });
    assert.equal(msSame.status, 'PASS');
    // 승인 키 비교: 같은 키가 중복되면 마지막 행으로 덮지 않는다
    const keyed = pair({ status: 200, body: { items: [{ id: 'A', v: 1 }, { id: 'A', v: 2 }, { id: 'B', v: 3 }] } }, { status: 200, body: { items: [{ id: 'B', v: 3 }, { id: 'A', v: 1 }] } }, { compare: { arrayKeys: { '/items': 'id' } } });
    assert.equal(keyed.status, 'DIFF');
    assert.ok(keyed.differences.some((d) => d.kind === 'count' && d.before === 2 && d.after === 1), JSON.stringify(keyed.differences));
  });

  it('P7-06 큰 정수·소수 금액 정밀도와 날짜 offset — 승인된 시간 규칙만 적용', () => {
    const big = pair({ status: 200, bodyText: '{"id":9007199254740993}' }, { status: 200, bodyText: '{"id":9007199254740992}' });
    assert.equal(big.status, 'DIFF', 'JS Number 로는 같아 보이는 큰 정수도 원문 토큰으로 구분');
    const lossy = pair({ status: 200, body: { id: 9007199254740993 } }, { status: 200, body: { id: 9007199254740993 } });
    assert.ok(lossy.warnings.some((w) => w.includes('원문 토큰')), '파싱된 큰 정수는 재검증 경고');
    const money = pair({ status: 200, bodyText: '{"amount":12000.50}' }, { status: 200, bodyText: '{"amount":12000.5}' });
    assert.equal(money.status, 'PASS', '십진수 값이 같으면 일치');
    const money2 = pair({ status: 200, bodyText: '{"amount":0.3}' }, { status: 200, bodyText: '{"amount":0.30000000000000004}' });
    assert.equal(money2.status, 'DIFF', '부동소수 근사값은 차이');
    const dt = { status: 200, body: { at: '2026-12-22T09:00:00+09:00' } };
    const dt2 = { status: 200, body: { at: '2026-12-22T00:00:00Z' } };
    const noRule = pair(dt, dt2);
    assert.equal(noRule.status, 'DIFF');
    assert.equal(noRule.differences[0].kind, 'date-offset');
    const ex = { id: 'EX-1', path: '/at', transform: 'same-instant' as const, reason: 'UTC 직렬화로 변경 승인', owner: '검증담당', approvedAt: '2026-12-01', expiresAt: '2027-06-30' };
    const withRule = pair(dt, dt2, { compare: { exceptions: [ex] } });
    assert.equal(withRule.status, 'PASS');
    assert.equal(withRule.passedWithException, true, '승인 예외 통과는 일반 일치와 구분');
    assert.equal(withRule.rawDifferences.length, 1, '적용 전 차이도 보존');
    const dateOnly = pair({ status: 200, body: { d: '2026-12-22' } }, { status: 200, body: { d: '2026-12-22T00:00:00+09:00' } }, { compare: { exceptions: [{ ...ex, path: '/d' }] } });
    assert.equal(dateOnly.status, 'DIFF', '날짜만인 값에 임의 시간대를 붙이지 않음');
    const amountIgnore = pair({ status: 200, body: { amount: 1 } }, { status: 200, body: { amount: 2 } }, { compare: { exceptions: [{ ...ex, id: 'EX-2', path: '/amount', transform: 'ignore-value' }] } });
    assert.equal(amountIgnore.status, 'DIFF', '금액 필드 일괄 무시는 거절');
  });

  it('P7-07 양쪽 500 오류 + 정상 기대 → PASS 금지 (승인된 기대 오류만 통과)', () => {
    const r = pair({ status: 500, body: { e: 'x' } }, { status: 500, body: { e: 'x' } });
    assert.equal(r.status, 'ERROR');
    assert.notEqual(r.status, 'PASS');
    const ok = pair({ status: 500, body: { e: 'x' } }, { status: 500, body: { e: 'x' } }, { expectedError: { approvedBy: '업무담당', status: 500 } });
    assert.equal(ok.status, 'PASS');
  });

  it('P7-08 응답 동일 + 가짜 결제 호출 1회 vs 2회 → 부작용 DIFF', () => {
    const call = { target: 'payment-gateway', operation: 'approve', fields: { amount: 10000 } };
    const r = pair({ status: 200, body: { result: 'OK' }, sideEffects: [call] }, { status: 200, body: { result: 'OK' }, sideEffects: [call, call] }, { requiredChecks: ['http.status', 'json.body', 'side-effects'] });
    assert.equal(r.status, 'DIFF');
    assert.equal(r.differences[0].kind, 'side-effect-count');
    assert.equal(r.differences[0].after, 2);
  });

  it('P7-09 쓰기 GET·운영 대상·공유 DB·미분류 요청 → 대상 호출 0회, BLOCKED', async () => {
    let calls = 0;
    const sender = async () => {
      calls++;
      return { status: 200, body: {} };
    };
    const targets: TargetDefinition[] = [
      { targetId: 'dev', kind: 'fake', environment: 'fake', allowedPaths: ['/api'], timeoutMs: 200 },
      { targetId: 'prod', kind: 'fake', environment: 'prod', allowedPaths: ['/api'], timeoutMs: 200 },
      { targetId: 'unk', kind: 'fake', environment: 'unknown', allowedPaths: ['/api'], timeoutMs: 200 },
    ];
    const req = (targetId: string, method = 'GET') => ({ targetId, request: { method, path: '/api/x' } });
    const cases: TestCase[] = [
      base({ caseId: 'get-write', risk: 'blocked', target: req('dev'), baseline: { status: 200, body: {} } }), // GET 이지만 상태 변경 → blocked 로 검토됨
      base({ caseId: 'prod', target: req('prod'), baseline: { status: 200, body: {} } }),
      base({ caseId: 'unknown-env', target: req('unk'), baseline: { status: 200, body: {} } }),
      base({ caseId: 'shared-db', risk: 'isolated_write', target: req('dev', 'POST'), baseline: { status: 200, body: {} } }),
      base({ caseId: 'unclassified', risk: undefined, target: req('dev'), baseline: { status: 200, body: {} } }),
      base({ caseId: 'abs-url', target: { targetId: 'dev', request: { method: 'GET', path: 'http://evil.example/api/x' } }, baseline: { status: 200, body: {} } }),
    ];
    for (const tc of cases) {
      const r = await executeCase(tc, { targets, sender, env: { sharedOrLive: true, distinctResettableDbs: true, fakeExternals: true, resetVerified: true, ownerSelectedWrite: true } });
      assert.equal(r.status, 'BLOCKED', `${tc.caseId}: ${r.reason}`);
      assert.equal(r.targetRequests, 0);
    }
    assert.equal(calls, 0);
  });

  it('P7-10 Oracle 자료와 MySQL 결과: 행 수 같고 키가 다름 → 누락·추가 행 정확히', () => {
    const rows = (keys: string[]) => ({ columns: ['MEMBER_NO', 'NAME'], rows: keys.map((k) => ({ MEMBER_NO: k, NAME: `n${k}` })) });
    const r = pair({ rows: rows(['1', '2', '3']) }, { rows: { columns: ['member_no', 'name'], rows: ['1', '2', '4'].map((k) => ({ member_no: k, name: `n${k}` })) } }, { requiredChecks: ['db.rows'], compare: { rowKey: ['MEMBER_NO'], columnMap: { MEMBER_NO: 'member_no', NAME: 'name' } } });
    assert.equal(r.status, 'DIFF');
    const missing = r.differences.filter((d) => d.kind === 'row-missing');
    const added = r.differences.filter((d) => d.kind === 'row-added');
    assert.equal(missing.length, 1);
    assert.equal(added.length, 1);
    assert.match(missing[0].path, /3/);
    assert.match(added[0].path, /4/);
    assert.ok(!r.differences.some((d) => d.kind === 'row-count'), '행 수는 같음');
    // Oracle 빈 문자열 = NULL 차이는 자동 정규화하지 않음
    const en = pair({ rows: { columns: ['K', 'V'], rows: [{ K: 1, V: '' }] } }, { rows: { columns: ['K', 'V'], rows: [{ K: 1, V: null }] } }, { requiredChecks: ['db.rows'], compare: { rowKey: ['K'] } });
    assert.equal(en.differences[0].kind, 'empty-vs-null');
  });

  it('P7-11 DB 페이지 누락·표본·원본 기준 미확정 → 전체 검증 완료 금지', () => {
    const rs = { columns: ['K'], rows: [{ K: 1 }] };
    const page = pair({ rows: { ...rs, pages: { expected: 3, received: [1, 2, 3] } } }, { rows: { ...rs, pages: { expected: 3, received: [1, 3] } } }, { requiredChecks: ['db.rows'], compare: { rowKey: ['K'] } });
    assert.notEqual(page.status, 'PASS');
    assert.match(page.reason!, /페이지 2 누락/);
    const sample = pair({ rows: { ...rs, sample: true } }, { rows: rs }, { requiredChecks: ['db.rows'], compare: { rowKey: ['K'] } });
    assert.notEqual(sample.status, 'PASS');
    const tc = base({ baseline: undefined, candidate: { status: 200, body: {} } });
    const noBase = evaluateCase(tc, undefined, tc.candidate);
    assert.equal(noBase.status, 'BLOCKED');
    const est = pair({ status: 200, body: {} }, { status: 200, body: {} }, { expectedSource: 'estimated' });
    assert.equal(est.status, 'BLOCKED', '자동 추정 기대값만 있으면 완료 처리 안 함');
    const missingCheck = pair({ status: 200 }, { status: 200 }, { requiredChecks: ['http.status', 'json.body'] });
    assert.equal(missingCheck.status, 'ERROR', '필수 검증이 빠지면 PASS 금지');
  });

  it('보조: 가짜 송신기 시간 초과는 ERROR, 발견 차이 보존', async () => {
    const n = sampleSenderLog.length;
    const tc = base({ caseId: 'to', target: { targetId: 'fake-benefit', request: { method: 'GET', path: '/benefit/x' } }, baseline: { status: 200, body: {} } });
    const r = await executeCase(tc, { targets: [{ targetId: 'fake-benefit', kind: 'fake', environment: 'fake', allowedPaths: ['/benefit'], timeoutMs: 50 }], sender: sampleSender });
    assert.equal(r.status, 'ERROR');
    assert.equal(r.targetRequests, 1);
    assert.equal(sampleSenderLog.length, n + 1);
  });
});
