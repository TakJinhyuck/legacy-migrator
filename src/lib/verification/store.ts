/**
 * 검증 저장소 — 사용자 데이터 홈 workspace/projects/{projectId}/verification/ 아래 프로젝트별 보관.
 * 기존 설계서 캐시와 분리한다. 파일명에는 서버가 발급한 안전한 식별자만 쓴다.
 */
import { createHash, randomUUID } from 'node:crypto';
import { open, readdir } from 'node:fs/promises';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { getUserDataDir } from '../paths';
import { readJsonOrNull, writeJsonAtomic } from '../store/json';
import { maskDeep } from './mask';
import type { RunSummary } from './engine';
import type { CaseResult, CaseStatus, RunMode, TestCase } from './types';

export class VerificationInputError extends Error {
  readonly status = 422;
  constructor(message: string) {
    super(message);
    this.name = 'VerificationInputError';
  }
}
export class NotFoundError extends Error {
  readonly status = 404;
  constructor(message: string) {
    super(message);
    this.name = 'NotFoundError';
  }
}
export class ConflictError extends Error {
  readonly status = 409;
  constructor(
    message: string,
    public code = 'CONFLICT',
  ) {
    super(message);
    this.name = 'ConflictError';
  }
}
export class ForbiddenError extends Error {
  readonly status = 403;
  constructor(message: string) {
    super(message);
    this.name = 'ForbiddenError';
  }
}

const SAFE_ID = /^[A-Za-z0-9_-]{1,80}$/;

export function assertSafeId(id: unknown, label: string): string {
  if (typeof id !== 'string' || !SAFE_ID.test(id)) throw new VerificationInputError(`${label} 형식이 올바르지 않습니다.`);
  return id;
}

/** caseId → 안전한 파일명 */
export function caseFileKey(caseId: string): string {
  return /^[A-Za-z0-9._-]{1,80}$/.test(caseId) && !caseId.startsWith('.') ? caseId : `c-${createHash('sha256').update(caseId).digest('hex').slice(0, 24)}`;
}

export const sha = (s: string) => createHash('sha256').update(s).digest('hex');

export function verificationDir(projectId: string, dataDir?: string): string {
  return path.join(dataDir ?? getUserDataDir(), 'workspace', 'projects', assertSafeId(projectId, 'projectId'), 'verification');
}

async function writeOnce(file: string, data: unknown): Promise<boolean> {
  await mkdir(path.dirname(file), { recursive: true });
  try {
    const h = await open(file, 'wx');
    await h.writeFile(JSON.stringify(data, null, 2), 'utf8');
    await h.close();
    return true;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'EEXIST') return false;
    throw e;
  }
}

// ── 묶음(suite) ─────────────────────────────────────
export interface Suite {
  suiteId: string;
  projectId: string;
  revision: number;
  name: string;
  mode: RunMode;
  fixtureVersion: string;
  /** 기준선 (있으면 케이스 기준 응답은 기준선 버전에서 읽음) */
  baseline?: { baselineId: string; version: number };
  cases: TestCase[];
  /** 원본·대상 별칭 (예: legacy@A) */
  sourceAlias: string;
  targetAlias: string;
  createdAt: string;
  hash: string;
}

export async function saveSuite(s: Omit<Suite, 'revision' | 'hash' | 'createdAt'> & { createdAt?: string }, dataDir?: string): Promise<Suite> {
  assertSafeId(s.suiteId, 'suiteId');
  const dir = path.join(verificationDir(s.projectId, dataDir), 'suites', s.suiteId);
  for (let attempt = 0; attempt < 50; attempt++) {
    const revs = await listNumbered(dir, /^v(\d+)\.json$/);
    const revision = (revs.at(-1) ?? 0) + 1;
    const body = { ...s, revision, createdAt: s.createdAt ?? new Date().toISOString() };
    const suite: Suite = { ...body, cases: maskDeep(body.cases), hash: sha(JSON.stringify({ cases: body.cases, baseline: body.baseline, mode: body.mode })) };
    if (await writeOnce(path.join(dir, `v${revision}.json`), suite)) return suite;
  }
  throw new ConflictError('묶음 버전 기록이 동시에 경합했습니다. 다시 시도해 주세요.');
}

export async function loadSuite(projectId: string, suiteId: string, revision?: number, dataDir?: string): Promise<Suite | null> {
  const dir = path.join(verificationDir(projectId, dataDir), 'suites', assertSafeId(suiteId, 'suiteId'));
  const rev = revision ?? (await listNumbered(dir, /^v(\d+)\.json$/)).at(-1);
  if (!rev) return null;
  return readJsonOrNull<Suite>(path.join(dir, `v${rev}.json`));
}

export async function listSuites(projectId: string, dataDir?: string): Promise<{ suiteId: string; revisions: number[] }[]> {
  const dir = path.join(verificationDir(projectId, dataDir), 'suites');
  const names = await readdir(dir).catch(() => [] as string[]);
  return Promise.all(names.filter((n) => SAFE_ID.test(n)).map(async (n) => ({ suiteId: n, revisions: await listNumbered(path.join(dir, n), /^v(\d+)\.json$/) })));
}

async function listNumbered(dir: string, re: RegExp): Promise<number[]> {
  const names = await readdir(dir).catch(() => [] as string[]);
  return names
    .map((n) => re.exec(n)?.[1])
    .filter((x): x is string => !!x)
    .map(Number)
    .sort((a, b) => a - b);
}

// ── 실행(run) ───────────────────────────────────────
export type RunState = 'QUEUED' | 'RUNNING' | 'FINISHED' | 'CANCELLED' | 'FAILED' | 'UNCERTAIN';

export interface RunManifest {
  runId: string;
  projectId: string;
  suiteId: string;
  suiteRevision: number;
  suiteHash: string;
  parentRunId: string | null;
  requestId: string;
  mode: RunMode;
  caseIds: string[];
  state: RunState;
  cancelRequested: boolean;
  hashes: { source: string; target: string; baseline: string | null; fixtureVersion: string };
  environment: { sourceAlias: string; targetAlias: string };
  ruleVersion: string;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  progress: { done: number; total: number };
  summary: RunSummary | null;
  /** 이 실행에서 테스트 대상 요청 수 (AI 호출과 별도 계수) */
  targetRequests: number;
  /** AI 분석 요청 수 — 실행 경로에서는 항상 0 */
  aiRequests: 0;
  note?: string;
}

export const runDir = (projectId: string, runId: string, dataDir?: string) => path.join(verificationDir(projectId, dataDir), 'runs', assertSafeId(runId, 'runId'));

export async function saveManifest(m: RunManifest, dataDir?: string): Promise<void> {
  await writeJsonAtomic(path.join(runDir(m.projectId, m.runId, dataDir), 'manifest.json'), m);
}

export async function loadManifest(projectId: string, runId: string, dataDir?: string): Promise<RunManifest | null> {
  return readJsonOrNull<RunManifest>(path.join(runDir(projectId, runId, dataDir), 'manifest.json'));
}

export async function listRuns(projectId: string, dataDir?: string): Promise<RunManifest[]> {
  const dir = path.join(verificationDir(projectId, dataDir), 'runs');
  const names = await readdir(dir).catch(() => [] as string[]);
  const ms = await Promise.all(names.filter((n) => SAFE_ID.test(n)).map((n) => loadManifest(projectId, n, dataDir)));
  return ms.filter((m): m is RunManifest => !!m).sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
}

/** 결과는 마스킹 후 저장. 같은 실행의 같은 케이스는 한 번만 기록(불변). */
export async function saveResult(projectId: string, runId: string, r: CaseResult, dataDir?: string): Promise<CaseResult> {
  const masked = maskDeep(r);
  await writeOnce(path.join(runDir(projectId, runId, dataDir), 'results', `${caseFileKey(r.caseId)}.json`), masked);
  return masked;
}

export async function loadResult(projectId: string, runId: string, caseId: string, dataDir?: string): Promise<CaseResult | null> {
  return readJsonOrNull<CaseResult>(path.join(runDir(projectId, runId, dataDir), 'results', `${caseFileKey(caseId)}.json`));
}

export async function loadResults(projectId: string, runId: string, dataDir?: string): Promise<CaseResult[]> {
  const m = await loadManifest(projectId, runId, dataDir);
  if (!m) return [];
  const rs = await Promise.all(m.caseIds.map((c) => loadResult(projectId, runId, c, dataDir)));
  return rs.filter((r): r is CaseResult => !!r);
}

// ── requestId 멱등 ──────────────────────────────────
export async function claimRequest(projectId: string, requestId: string, runId: string, dataDir?: string): Promise<string> {
  const file = path.join(verificationDir(projectId, dataDir), 'requests', `${sha(requestId).slice(0, 32)}.json`);
  if (await writeOnce(file, { runId, at: new Date().toISOString() })) return runId;
  const prev = await readJsonOrNull<{ runId: string }>(file);
  return prev?.runId ?? runId;
}

export function newId(): string {
  return randomUUID().replace(/-/g, '').slice(0, 20);
}

export const FAILING: CaseStatus[] = ['DIFF', 'ERROR'];
