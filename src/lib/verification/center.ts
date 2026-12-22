/**
 * 실행센터 — 실행·중지·부분 재실행(부모-자식)·서버 재시작 복구·버전별 비교·영향 재검증.
 * 실행 완료(state)와 시험 통과(status)는 다른 값이다. 실행 경로에는 AI 파라미터가 없다.
 */
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { writeJsonAtomic, readJsonOrNull } from '../store/json';
import type { ScanResult } from '../scanner/types';
import { loadBaseline } from './baseline';
import { blockedResult, ENGINE_VERSION, summarize, type SafetyEnv } from './engine';
import { executeCase, type FakeSender, type TargetDefinition } from './runner';
import {
  assertSafeId,
  claimRequest,
  ConflictError,
  FAILING,
  loadManifest,
  loadResult,
  loadResults,
  loadSuite,
  NotFoundError,
  newId,
  runDir,
  saveManifest,
  saveResult,
  sha,
  VerificationInputError,
  listRuns,
  type RunManifest,
} from './store';
import type { CaseResult, CaseStatus, RunMode, TestCase } from './types';

/** 이 서버 프로세스 식별 — 재시작 후 남은 RUNNING 실행을 미확정으로 분류 */
export const BOOT_ID = randomUUID();

const active = new Map<string, AbortController>();
const pendingRequests = new Map<string, Promise<StartedRun>>();
const finished = new Map<string, Promise<RunManifest>>();

export interface StartRunRequest {
  projectId: string;
  suiteId: string;
  revision?: number;
  caseIds?: string[];
  mode?: RunMode;
  requestId: string;
  parentRunId?: string | null;
  /** 부모 실행의 실패(DIFF·ERROR)만 재실행 */
  onlyFailed?: boolean;
  /** 쓰기 케이스를 담당자가 별도로 선택 */
  includeWrites?: boolean;
}

export interface CenterDeps {
  dataDir?: string;
  targets?: TargetDefinition[];
  sender?: FakeSender;
  env?: SafetyEnv;
  sourceHash?: string;
  targetHash?: string;
  now?: () => Date;
  /** 케이스 사이 대기(시험용) */
  delayMs?: number;
}

export interface StartedRun {
  runId: string;
  deduplicated: boolean;
  done: Promise<RunManifest>;
}

const FORBIDDEN_RUN_KEYS = ['ai', 'analysis', 'prompt', 'provider', 'model', 'agent'];

export function assertNoAiParams(body: Record<string, unknown>): void {
  const bad = Object.keys(body).filter((k) => FORBIDDEN_RUN_KEYS.includes(k.toLowerCase()));
  if (bad.length) throw new VerificationInputError(`실행 요청에는 AI 실행 파라미터를 넣을 수 없습니다: ${bad.join(', ')}`);
}

export async function startRun(req: StartRunRequest, deps: CenterDeps = {}): Promise<StartedRun> {
  assertSafeId(req.projectId, 'projectId');
  if (typeof req.requestId !== 'string' || !/^[A-Za-z0-9_-]{8,80}$/.test(req.requestId)) throw new VerificationInputError('requestId(8~80자 영숫자)가 필요합니다.');
  const key = `${deps.dataDir ?? ''}|${req.projectId}|${req.requestId}`;
  const existing = pendingRequests.get(key);
  if (existing) return existing.then((r) => ({ ...r, deduplicated: true }));
  const p = startRunInner(req, deps);
  pendingRequests.set(key, p);
  p.catch(() => pendingRequests.delete(key));
  return p;
}

async function startRunInner(req: StartRunRequest, deps: CenterDeps): Promise<StartedRun> {
  const now = deps.now ?? (() => new Date());
  const suite = await loadSuite(req.projectId, req.suiteId, req.revision, deps.dataDir);
  if (!suite) throw new NotFoundError('테스트 묶음을 찾을 수 없습니다.');
  let parent: RunManifest | null = null;
  if (req.parentRunId) {
    parent = await loadManifest(req.projectId, req.parentRunId, deps.dataDir);
    if (!parent) throw new NotFoundError('부모 실행을 찾을 수 없습니다.');
  }
  let caseIds = req.caseIds?.length ? req.caseIds : suite.cases.map((c) => c.caseId);
  if (req.onlyFailed) {
    if (!parent) throw new VerificationInputError('실패만 재실행하려면 parentRunId 가 필요합니다.');
    const prs = await loadResults(req.projectId, parent.runId, deps.dataDir);
    caseIds = prs.filter((r) => FAILING.includes(r.status)).map((r) => r.caseId);
  }
  const unknown = caseIds.filter((c) => !suite.cases.some((x) => x.caseId === c));
  if (unknown.length) throw new VerificationInputError(`묶음에 없는 케이스: ${unknown.join(', ')}`);

  const runId = newId();
  const claimed = await claimRequest(req.projectId, req.requestId, runId, deps.dataDir);
  if (claimed !== runId) {
    // 다른 프로세스·이전 요청이 이미 같은 requestId 로 시작함
    const done = finished.get(claimed) ?? waitFor(req.projectId, claimed, deps.dataDir);
    return { runId: claimed, deduplicated: true, done };
  }
  const baseline = suite.baseline ? await loadBaseline(req.projectId, suite.baseline.baselineId, suite.baseline.version, deps.dataDir) : null;
  if (suite.baseline && !baseline) throw new NotFoundError('묶음이 참조하는 기준선 버전을 찾을 수 없습니다.');
  const manifest: RunManifest & { ownerBoot: string } = {
    runId,
    projectId: req.projectId,
    suiteId: suite.suiteId,
    suiteRevision: suite.revision,
    suiteHash: suite.hash,
    parentRunId: parent?.runId ?? null,
    requestId: req.requestId,
    mode: req.mode ?? suite.mode,
    caseIds,
    state: 'QUEUED',
    cancelRequested: false,
    hashes: { source: deps.sourceHash ?? sha(`source:${suite.sourceAlias}:${suite.hash}`), target: deps.targetHash ?? sha(`target:${suite.targetAlias}:${suite.hash}`), baseline: baseline ? `${baseline.baselineId}@v${baseline.version}` : null, fixtureVersion: suite.fixtureVersion },
    environment: { sourceAlias: suite.sourceAlias, targetAlias: suite.targetAlias },
    ruleVersion: ENGINE_VERSION,
    createdAt: now().toISOString(),
    startedAt: null,
    finishedAt: null,
    progress: { done: 0, total: caseIds.length },
    summary: null,
    targetRequests: 0,
    aiRequests: 0,
    ownerBoot: BOOT_ID,
  };
  await saveManifest(manifest, deps.dataDir);
  const ac = new AbortController();
  active.set(runId, ac);
  const cases = caseIds.map((id) => suite.cases.find((c) => c.caseId === id)!).map((tc): TestCase => {
    if (!baseline) return tc;
    const exp = baseline.expected[tc.caseId];
    return { ...tc, baseline: exp ?? tc.baseline, expectedSource: exp ? baseline.source : tc.expectedSource, compare: { ...tc.compare, exceptions: [...(tc.compare?.exceptions ?? []), ...baseline.exceptions] } };
  });
  const done = execute(manifest, cases, ac, deps);
  finished.set(runId, done);
  return { runId, deduplicated: false, done };
}

async function waitFor(projectId: string, runId: string, dataDir?: string): Promise<RunManifest> {
  for (let i = 0; i < 600; i++) {
    const m = await loadManifest(projectId, runId, dataDir);
    if (m && !['QUEUED', 'RUNNING'].includes(m.state)) return m;
    await new Promise((r) => setTimeout(r, 50));
  }
  const m = await loadManifest(projectId, runId, dataDir);
  if (!m) throw new NotFoundError('실행을 찾을 수 없습니다.');
  return m;
}

async function execute(m: RunManifest, cases: TestCase[], ac: AbortController, deps: CenterDeps): Promise<RunManifest> {
  const now = deps.now ?? (() => new Date());
  m.state = 'RUNNING';
  m.startedAt = now().toISOString();
  await saveManifest(m, deps.dataDir);
  const results: CaseResult[] = [];
  try {
    for (const tc of cases) {
      let r: CaseResult;
      if (ac.signal.aborted) r = blockedResult(tc, '실행 중지 — 시작하지 않음', 'CANCELLED', now());
      else {
        r = await executeCase(tc, {
          targets: deps.targets ?? [],
          sender: deps.sender,
          env: deps.env,
          signal: ac.signal,
          now,
          version: m.hashes.fixtureVersion,
        });
        if (deps.delayMs) await new Promise((res) => setTimeout(res, deps.delayMs));
      }
      results.push(await saveResult(m.projectId, m.runId, r, deps.dataDir));
      m.targetRequests += r.targetRequests;
      m.progress.done++;
      await saveManifest(m, deps.dataDir);
    }
    m.state = ac.signal.aborted ? 'CANCELLED' : 'FINISHED';
  } catch (e) {
    m.state = 'FAILED';
    m.note = (e as Error).message.slice(0, 300);
  } finally {
    active.delete(m.runId);
  }
  m.finishedAt = now().toISOString();
  m.summary = summarize(results, m.caseIds.length);
  await saveManifest(m, deps.dataDir);
  return m;
}

/** 중지 — 신규 요청을 막는다. 중복 요청에도 같은 결과. 이미 보낸 요청은 결과 확인 전 롤백으로 표시하지 않는다. */
export async function cancelRun(projectId: string, runId: string, dataDir?: string): Promise<RunManifest> {
  const m = await loadManifest(projectId, runId, dataDir);
  if (!m) throw new NotFoundError('실행을 찾을 수 없습니다.');
  const ac = active.get(runId);
  if (ac && !ac.signal.aborted) {
    ac.abort(new Error('cancelled'));
    m.cancelRequested = true;
    await saveManifest(m, dataDir);
    const done = finished.get(runId);
    if (done) return done;
  }
  if (['QUEUED', 'RUNNING'].includes(m.state) && !ac) return (await recoverRuns(projectId, dataDir)).find((x) => x.runId === runId) ?? m;
  return (await loadManifest(projectId, runId, dataDir)) ?? m;
}

/** 서버 재시작 후: 종료되지 않은 실행은 미확정(UNCERTAIN). 자동 재개·재전송 없음. */
export async function recoverRuns(projectId: string, dataDir?: string): Promise<RunManifest[]> {
  const out: RunManifest[] = [];
  for (const m of await listRuns(projectId, dataDir)) {
    const owner = (m as RunManifest & { ownerBoot?: string }).ownerBoot;
    if (!['QUEUED', 'RUNNING'].includes(m.state) || (owner === BOOT_ID && active.has(m.runId))) continue;
    m.state = 'UNCERTAIN';
    m.note = '서버 재시작 등으로 중단 — 이미 보낸 요청의 결과는 미확정이며 자동 재개·재전송하지 않습니다.';
    const results: CaseResult[] = [];
    for (const c of m.caseIds) {
      const r = await loadResult(projectId, m.runId, c, dataDir);
      if (r) results.push(r);
      else results.push(await saveResult(projectId, m.runId, { caseId: c, status: 'NOT_RUN', differences: [], rawDifferences: [], checks: [], reason: '실행 미확정 (서버 재시작) — 자동 재실행 안 함', targetRequests: 0, expectedSource: 'estimated', warnings: [], finishedAt: new Date().toISOString() }, dataDir));
    }
    m.summary = summarize(results, m.caseIds.length);
    await saveManifest(m, dataDir);
    out.push(m);
  }
  return out;
}

// ── 버전별 비교 ────────────────────────────────────
export type Trend = '최초 실패' | '지속 실패' | '신규 실패' | '해결' | '이번 미실행' | '계속 통과' | '최초 통과' | '보류';

export interface RunComparison {
  comparable: boolean;
  reason?: string;
  cases: { caseId: string; trend: Trend; before?: CaseStatus; after?: CaseStatus; resolvedDiffs: string[]; newDiffs: string[] }[];
}

const diffKey = (d: { path: string; kind: string }) => `${d.path}#${d.kind}`;

export function compareRuns(prev: { manifest: RunManifest; results: CaseResult[] } | null, cur: { manifest: RunManifest; results: CaseResult[] }): RunComparison {
  let comparable = true;
  let reason: string | undefined;
  if (prev) {
    const a = prev.manifest;
    const b = cur.manifest;
    const changed = [a.hashes.source !== b.hashes.source && '원본', a.hashes.target !== b.hashes.target && '대상', a.hashes.baseline !== b.hashes.baseline && '기준', a.hashes.fixtureVersion !== b.hashes.fixtureVersion && '데이터 버전', a.ruleVersion !== b.ruleVersion && '비교 규칙'].filter(Boolean);
    if (changed.length) {
      comparable = false;
      reason = `${changed.join('·')} 버전이 달라 결과를 합치지 않음`;
    }
  }
  const prevMap = new Map((prev?.results ?? []).map((r) => [r.caseId, r]));
  const curMap = new Map(cur.results.map((r) => [r.caseId, r]));
  const ids = [...new Set([...prevMap.keys(), ...curMap.keys()])];
  const fail = (s?: CaseStatus) => !!s && FAILING.includes(s);
  return {
    comparable,
    reason,
    cases: ids.map((caseId) => {
      const p = prevMap.get(caseId);
      const c = curMap.get(caseId);
      let trend: Trend;
      if (!c || c.status === 'NOT_RUN' || c.status === 'CANCELLED') trend = '이번 미실행';
      else if (c.status === 'BLOCKED') trend = '보류';
      else if (fail(c.status)) trend = !p ? '최초 실패' : fail(p.status) ? '지속 실패' : p.status === 'PASS' ? '신규 실패' : '최초 실패';
      else trend = p && fail(p.status) ? '해결' : p?.status === 'PASS' ? '계속 통과' : '최초 통과';
      const pd = new Set((p?.differences ?? []).map(diffKey));
      const cd = new Set((c?.differences ?? []).map(diffKey));
      return { caseId, trend, before: p?.status, after: c?.status, resolvedDiffs: c ? [...pd].filter((k) => !cd.has(k)) : [], newDiffs: [...cd].filter((k) => !pd.has(k)) };
    }),
  };
}

/** 실행 개요 — 자식 실행은 비교 가능할 때만 부모 결과와 겹쳐 현재 상태를 만든다 */
export async function runOverview(projectId: string, runId: string, dataDir?: string) {
  const manifest = await loadManifest(projectId, runId, dataDir);
  if (!manifest) throw new NotFoundError('실행을 찾을 수 없습니다.');
  const results = await loadResults(projectId, runId, dataDir);
  let comparison: RunComparison | null = null;
  let effective: CaseResult[] = results;
  if (manifest.parentRunId) {
    const pm = await loadManifest(projectId, manifest.parentRunId, dataDir);
    if (pm) {
      const pr = await loadResults(projectId, pm.runId, dataDir);
      comparison = compareRuns({ manifest: pm, results: pr }, { manifest, results });
      if (comparison.comparable) {
        const map = new Map(pr.map((r) => [r.caseId, r]));
        for (const r of results) map.set(r.caseId, r);
        effective = [...map.values()];
      }
    }
  }
  const planned = manifest.parentRunId && comparison?.comparable ? effective.length : manifest.caseIds.length;
  return { manifest, results, comparison, effectiveSummary: summarize(effective, planned), effectiveNote: comparison && !comparison.comparable ? `부모 실행과 ${comparison.reason} — 이번 실행 결과만 표시` : undefined, stale: await loadStale(projectId, runId, dataDir) };
}

// ── 영향 재검증 ────────────────────────────────────
export interface ChangeSet {
  sqlKeys?: string[];
  fragments?: string[];
  symbols?: string[];
  files?: string[];
  inputVersion?: boolean;
  ruleVersion?: boolean;
  environment?: boolean;
}

export interface StaleMark {
  at: string;
  caseIds: string[];
  reasons: Record<string, string>;
}

/** 원본 SQL·공통 include·DTO·대상 메서드·입력·규칙·환경 변경 → 영향 결과에 ‘재검증 필요’. 불확실하면 묶음 전체. */
export function impactedCases(cases: TestCase[], change: ChangeSet, scan?: ScanResult | null): Record<string, string> {
  const out: Record<string, string> = {};
  if (change.inputVersion || change.ruleVersion || change.environment) {
    const why = change.inputVersion ? '입력 데이터 변경' : change.ruleVersion ? '비교 규칙 변경' : '환경 설정 변경';
    for (const c of cases) out[c.caseId] = why;
    return out;
  }
  const sqlKeys = new Set(change.sqlKeys ?? []);
  let uncertain = false;
  for (const f of change.fragments ?? []) {
    if (!scan) {
      uncertain = true;
      continue;
    }
    const users = scan.statements.filter((s) => s.includes.some((i) => i === f || f.endsWith(`.${i}`) || i.endsWith(`.${f}`)));
    if (!users.length) uncertain = true;
    for (const s of users) sqlKeys.add(s.key);
  }
  for (const c of cases) {
    const l = c.links;
    if (!l || (!l.sqlKeys?.length && !l.symbols?.length && !l.files?.length && !l.fragments?.length)) {
      out[c.caseId] = '연결 근거 없음 — 보수적으로 재검증 대상';
      continue;
    }
    const hitSql = l.sqlKeys?.find((k) => sqlKeys.has(k));
    const hitFrag = l.fragments?.find((k) => change.fragments?.includes(k));
    const hitSym = l.symbols?.find((k) => change.symbols?.includes(k));
    const hitFile = l.files?.find((k) => change.files?.includes(k));
    if (hitSql || hitFrag) out[c.caseId] = `SQL ${hitSql ?? hitFrag} 변경`;
    else if (hitSym) out[c.caseId] = `${hitSym} 변경`;
    else if (hitFile) out[c.caseId] = `${hitFile} 변경`;
  }
  if (uncertain) for (const c of cases) out[c.caseId] ??= '영향 판단 불확실 (include 사용처 미확인) — 묶음 전체 재검증';
  return out;
}

export async function markStale(projectId: string, runId: string, change: ChangeSet, scan?: ScanResult | null, dataDir?: string): Promise<StaleMark> {
  const m = await loadManifest(projectId, runId, dataDir);
  if (!m) throw new NotFoundError('실행을 찾을 수 없습니다.');
  const suite = await loadSuite(projectId, m.suiteId, m.suiteRevision, dataDir);
  if (!suite) throw new NotFoundError('묶음을 찾을 수 없습니다.');
  const reasons = impactedCases(suite.cases.filter((c) => m.caseIds.includes(c.caseId)), change, scan);
  const prev = await loadStale(projectId, runId, dataDir);
  const mark: StaleMark = { at: new Date().toISOString(), caseIds: [...new Set([...(prev?.caseIds ?? []), ...Object.keys(reasons)])], reasons: { ...(prev?.reasons ?? {}), ...reasons } };
  await writeJsonAtomic(path.join(runDir(projectId, runId, dataDir), 'stale.json'), mark);
  return mark;
}

export async function loadStale(projectId: string, runId: string, dataDir?: string): Promise<StaleMark | null> {
  return readJsonOrNull<StaleMark>(path.join(runDir(projectId, runId, dataDir), 'stale.json'));
}

export function ensureNotConflicting(m: RunManifest, expectedSuiteHash?: string): void {
  if (expectedSuiteHash && m.suiteHash !== expectedSuiteHash) throw new ConflictError('묶음이 바뀌었습니다. 다시 불러와 주세요.');
}
