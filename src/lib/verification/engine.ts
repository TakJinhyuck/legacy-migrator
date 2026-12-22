/**
 * 케이스 판정 엔진 — 안전 게이트, 계층별 비교, 상태 결정(PASS·DIFF·ERROR·BLOCKED·NOT_RUN·CANCELLED).
 * 필수 검증이 빠지면 PASS 금지. 오류가 나도 이미 발견한 차이는 보존한다.
 */
import { activeExceptions, compareJson, JsonSyntaxError, toNode } from './compare/json';
import { compareHttp, compareReferences, compareRows, compareSideEffects, compareText } from './compare/layers';
import type { CaseResult, CaseStatus, CheckResult, Difference, Observation, TestCase } from './types';

export const ENGINE_VERSION = 'verify-engine-1.0.0';

/** 실행 환경 안전 조건 — 쓰기 케이스는 전부 충족해야 실행 */
export interface SafetyEnv {
  /** 서로 다른 초기화 가능한 DB 두 개 */
  distinctResettableDbs?: boolean;
  /** 외부 연동이 모두 가상 수신기 */
  fakeExternals?: boolean;
  /** 실행 전후 초기화 검증 */
  resetVerified?: boolean;
  /** 담당자가 쓰기 실행을 별도로 선택 */
  ownerSelectedWrite?: boolean;
  /** 공유 DB·실서비스가 섞임 */
  sharedOrLive?: boolean;
}

export interface GateResult {
  allowed: boolean;
  reason?: string;
}

/** HTTP 메서드만으로 안전성을 정하지 않는다. 미분류는 blocked. */
export function gateCase(tc: TestCase, env: SafetyEnv = {}, targetEnv?: 'fake' | 'dev' | 'test' | 'prod' | 'unknown'): GateResult {
  if (!tc.risk) return { allowed: false, reason: '위험 등급 미분류 — blocked 로 처리 (read_only·isolated_write 검토 필요)' };
  if (tc.risk === 'blocked') return { allowed: false, reason: '검토 결과 실행 금지(blocked)' };
  if (tc.target && targetEnv && targetEnv !== 'fake' && targetEnv !== 'dev' && targetEnv !== 'test') return { allowed: false, reason: `대상 환경(${targetEnv})이 운영이거나 구분 불가 — 네트워크 실행 보류` };
  if (tc.risk === 'isolated_write') {
    const missing: string[] = [];
    if (env.sharedOrLive) return { allowed: false, reason: '공유 DB 또는 실서비스가 섞여 있어 쓰기 시험을 실행하지 않음' };
    if (!env.distinctResettableDbs) missing.push('서로 다른 초기화 가능 DB');
    if (!env.fakeExternals) missing.push('가상 외부 연동');
    if (!env.resetVerified) missing.push('실행 전후 초기화 검증');
    if (!env.ownerSelectedWrite) missing.push('담당자의 별도 쓰기 실행 선택');
    if (missing.length) return { allowed: false, reason: `격리 쓰기 조건 미충족: ${missing.join(', ')}` };
  }
  return { allowed: true };
}

export const KNOWN_CHECKS = ['http.status', 'http.headers', 'json.body', 'text.body', 'xml.body', 'db.rows', 'side-effects', 'references'] as const;

interface EvalOptions {
  now?: Date;
  /** 적용 버전 (예외 appliesTo 대조) */
  version?: string;
  targetRequests?: number;
}

const isServerError = (s?: number) => typeof s === 'number' && s >= 500;

export function evaluateCase(tc: TestCase, baseline: Observation | undefined, candidate: Observation | undefined, o: EvalOptions = {}): CaseResult {
  const now = o.now ?? new Date();
  const warnings: string[] = [];
  const raw: Omit<Difference, 'id'>[] = [];
  const remaining: Omit<Difference, 'id'>[] = [];
  const checks: CheckResult[] = [];
  const used = new Set<string>();
  const opts = tc.compare ?? {};
  const active = activeExceptions(opts.exceptions, o.version, now, warnings);
  const expectedSource = tc.expectedSource ?? (tc.baseline ? 'original-observation' : 'estimated');
  const add = (ds: Omit<Difference, 'id'>[], keep = true) => {
    raw.push(...ds);
    if (keep) remaining.push(...ds.filter((d) => !d.exceptionId));
  };
  const incomplete: string[] = [];
  let executionError: string | undefined;
  if (candidate?.error) executionError = `대상 실행 오류(${candidate.error.kind}): ${candidate.error.message}`;
  if (baseline?.error) executionError = `원본 관측 오류(${baseline.error.kind}): ${baseline.error.message}`;

  const required = tc.requiredChecks.length ? tc.requiredChecks : ['http.status', 'json.body'];
  for (const name of required) {
    if (!(KNOWN_CHECKS as readonly string[]).includes(name)) {
      checks.push({ name, status: 'error', note: '지원하지 않는 검증 이름' });
      continue;
    }
    if (!baseline || !candidate || (candidate.error && name !== 'http.status')) {
      checks.push({ name, status: 'missing', note: !baseline ? '원본 기준 없음' : '대상 결과 없음' });
      continue;
    }
    try {
      switch (name) {
        case 'http.status':
        case 'http.headers': {
          if (baseline.status === undefined || candidate.status === undefined) {
            checks.push({ name, status: 'missing', note: '상태 코드 없음' });
            break;
          }
          const r = compareHttp(baseline, candidate, opts);
          const ds = r.diffs.filter((d) => (name === 'http.status' ? d.path === 'http.status' || d.path === 'business.code' : d.path !== 'http.status' && d.path !== 'business.code'));
          add(ds);
          warnings.push(...r.notes.filter(() => name === 'http.headers'));
          checks.push({ name, status: ds.length ? 'diff' : 'pass' });
          break;
        }
        case 'json.body': {
          if (baseline.body === undefined && baseline.bodyText === undefined) {
            checks.push({ name, status: 'missing', note: '원본 본문 없음' });
            break;
          }
          if (candidate.body === undefined && candidate.bodyText === undefined) {
            checks.push({ name, status: 'missing', note: '대상 본문 없음' });
            break;
          }
          const r = compareJson(toNode(baseline.body, baseline.bodyText), toNode(candidate.body, candidate.bodyText), opts, active);
          raw.push(...r.raw);
          remaining.push(...r.remaining);
          r.usedExceptions.forEach((x) => used.add(x));
          warnings.push(...r.warnings);
          checks.push({ name, status: r.remaining.length ? 'diff' : 'pass' });
          break;
        }
        case 'text.body':
        case 'xml.body': {
          if (baseline.text === undefined || candidate.text === undefined) {
            checks.push({ name, status: 'missing' });
            break;
          }
          const ds = compareText(baseline.text, candidate.text, name === 'xml.body' ? 'xml' : 'text');
          add(ds);
          checks.push({ name, status: ds.length ? 'diff' : 'pass' });
          break;
        }
        case 'db.rows': {
          if (!baseline.rows || !candidate.rows) {
            checks.push({ name, status: 'missing', note: '행 결과 없음' });
            break;
          }
          const r = compareRows(baseline.rows, candidate.rows, opts);
          add(r.diffs.filter((d) => d.kind !== 'page-missing'));
          raw.push(...r.diffs.filter((d) => d.kind === 'page-missing'));
          incomplete.push(...r.incomplete);
          checks.push({ name, status: r.incomplete.length ? 'error' : r.diffs.length ? 'diff' : 'pass', note: r.incomplete.join('; ') || undefined });
          break;
        }
        case 'side-effects': {
          const ds = compareSideEffects(baseline.sideEffects ?? [], candidate.sideEffects ?? [], opts);
          add(ds);
          checks.push({ name, status: ds.length ? 'diff' : 'pass' });
          break;
        }
        case 'references': {
          const ds = [...compareReferences(baseline, opts.references, '원본'), ...compareReferences(candidate, opts.references, '대상')];
          add(ds);
          checks.push({ name, status: ds.length ? 'diff' : 'pass' });
          break;
        }
      }
    } catch (e) {
      const msg = e instanceof JsonSyntaxError ? `JSON 파싱 오류: ${e.message}` : (e as Error).message;
      checks.push({ name, status: 'error', note: msg });
      executionError ??= msg;
    }
  }

  // 양쪽 서버 오류: 기대 오류로 승인된 경우에만 통과
  let bothServerError = false;
  if (baseline && candidate && isServerError(baseline.status) && isServerError(candidate.status)) {
    if (!(tc.expectedError && tc.expectedError.status === baseline.status && tc.expectedError.status === candidate.status && tc.expectedError.approvedBy)) bothServerError = true;
  }

  let status: CaseStatus;
  let reason: string | undefined;
  if (!baseline && !tc.baseline) {
    status = 'BLOCKED';
    reason = '원본 기준 미확정 — 기대값이 없으면 실행·판정하지 않음';
  } else if (executionError) {
    status = 'ERROR';
    reason = executionError;
  } else if (bothServerError) {
    status = 'ERROR';
    reason = '원본·대상 모두 서버 오류(5xx) — 기대 오류로 승인되지 않았으므로 PASS 금지';
  } else if (incomplete.length) {
    status = 'ERROR';
    reason = `부분 자료로 전체 검증 불가: ${incomplete.join('; ')}`;
  } else if (checks.some((c) => c.status === 'missing' || c.status === 'error')) {
    status = 'ERROR';
    reason = `필수 검증 누락: ${checks.filter((c) => c.status === 'missing' || c.status === 'error').map((c) => `${c.name}${c.note ? `(${c.note})` : ''}`).join(', ')}`;
  } else if (remaining.length) {
    status = 'DIFF';
  } else if (expectedSource === 'estimated') {
    status = 'BLOCKED';
    reason = '기대값이 자동 추정뿐 — 검증 완료로 처리하지 않음 (회귀 기준 부족)';
  } else {
    status = 'PASS';
  }

  let n = 0;
  const withId = (d: Omit<Difference, 'id'>): Difference => ({ id: `D${++n}`, ...d });
  const rawWithIds = raw.map(withId);
  const remainingIds = remaining.map((d) => rawWithIds[raw.indexOf(d)]).filter(Boolean);
  return {
    caseId: tc.caseId,
    status,
    passedWithException: status === 'PASS' && used.size > 0 ? true : undefined,
    differences: remainingIds,
    rawDifferences: rawWithIds,
    checks,
    reason,
    targetRequests: o.targetRequests ?? 0,
    expectedSource,
    warnings,
    links: tc.links,
    finishedAt: now.toISOString(),
  };
}

export function blockedResult(tc: TestCase, reason: string, status: CaseStatus = 'BLOCKED', now = new Date()): CaseResult {
  return { caseId: tc.caseId, status, differences: [], rawDifferences: [], checks: [], reason, targetRequests: 0, expectedSource: tc.expectedSource ?? 'estimated', warnings: [], links: tc.links, finishedAt: now.toISOString() };
}

export interface RunSummary {
  total: number;
  counts: Record<CaseStatus, number>;
  passedWithException: number;
  /** PASS / 계획 전체 */
  fullPassRate: string;
  /** PASS / (PASS + DIFF) */
  compareMatchRate: string;
  excluded: string[];
}

export function summarize(results: CaseResult[], planned: number, excluded: string[] = []): RunSummary {
  const counts = { PASS: 0, DIFF: 0, ERROR: 0, BLOCKED: 0, NOT_RUN: 0, CANCELLED: 0 } as Record<CaseStatus, number>;
  for (const r of results) counts[r.status]++;
  const sum = Object.values(counts).reduce((a, b) => a + b, 0);
  if (sum !== planned) counts.NOT_RUN += planned - sum; // 계획했지만 결과가 없는 케이스
  const ratio = (num: number, den: number) => (den === 0 ? '산정 불가' : `${num}/${den} (${((num / den) * 100).toFixed(1)}%)`);
  return {
    total: planned,
    counts,
    passedWithException: results.filter((r) => r.passedWithException).length,
    fullPassRate: ratio(counts.PASS, planned),
    compareMatchRate: ratio(counts.PASS, counts.PASS + counts.DIFF),
    excluded,
  };
}
