/**
 * 기준선 — 기준 출처·입력 버전·마스킹한 기대값·승인자. 개정은 새 버전으로만 기록하고 과거는 불변.
 */
import { readdir } from 'node:fs/promises';
import { open, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { readJsonOrNull } from '../store/json';
import { maskDeep } from './mask';
import { assertSafeId, ConflictError, ForbiddenError, VerificationInputError, verificationDir } from './store';
import type { ApprovedException, ExpectedSource, Observation } from './types';

export interface Baseline {
  baselineId: string;
  projectId: string;
  version: number;
  source: ExpectedSource;
  inputVersion: string;
  /** caseId → 마스킹한 기대 관측 */
  expected: Record<string, Observation>;
  exceptions: ApprovedException[];
  approver: string;
  approvedAt: string;
  reason: string;
  basedOn: number | null;
}

const dirOf = (projectId: string, baselineId: string, dataDir?: string) => path.join(verificationDir(projectId, dataDir), 'baselines', assertSafeId(baselineId, 'baselineId'));

async function versions(dir: string): Promise<number[]> {
  return (await readdir(dir).catch(() => [] as string[]))
    .map((n) => /^v(\d+)\.json$/.exec(n)?.[1])
    .filter((x): x is string => !!x)
    .map(Number)
    .sort((a, b) => a - b);
}

export async function loadBaseline(projectId: string, baselineId: string, version?: number, dataDir?: string): Promise<Baseline | null> {
  const dir = dirOf(projectId, baselineId, dataDir);
  const v = version ?? (await versions(dir)).at(-1);
  return v ? readJsonOrNull<Baseline>(path.join(dir, `v${v}.json`)) : null;
}

export async function listBaselineVersions(projectId: string, baselineId: string, dataDir?: string): Promise<number[]> {
  return versions(dirOf(projectId, baselineId, dataDir));
}

export interface ReviseRequest {
  projectId: string;
  baselineId: string;
  /** 현재 최신 버전 (처음이면 0) — 다르면 409 */
  expectedVersion: number;
  /** 바꿀 케이스 기대값 (부분) */
  changes?: Record<string, Observation>;
  exceptions?: ApprovedException[];
  source: ExpectedSource;
  inputVersion: string;
  approver: string;
  /** 기준 개정 권한 */
  role: 'approver' | 'viewer';
  reason: string;
  now?: Date;
}

/** 기존 기준 덮어쓰기 금지 — 새 버전 파일만 만든다 */
export async function reviseBaseline(r: ReviseRequest, dataDir?: string): Promise<Baseline> {
  if (r.role !== 'approver') throw new ForbiddenError('기준 개정 권한이 없습니다.');
  if (!r.approver?.trim() || !r.reason?.trim()) throw new VerificationInputError('승인자와 업무 사유가 필요합니다.');
  if (r.source === 'estimated') throw new VerificationInputError('자동 추정값은 기준으로 승격할 수 없습니다.');
  const dir = dirOf(r.projectId, r.baselineId, dataDir);
  const vs = await versions(dir);
  const current = vs.at(-1) ?? 0;
  if (current !== r.expectedVersion) throw new ConflictError(`기준이 그 사이 바뀌었습니다 (기대 ${r.expectedVersion}, 현재 ${current}). 차이를 다시 확인해 주세요.`, 'BASELINE_CHANGED');
  const prev = current ? await loadBaseline(r.projectId, r.baselineId, current, dataDir) : null;
  const next: Baseline = {
    baselineId: r.baselineId,
    projectId: r.projectId,
    version: current + 1,
    source: r.source,
    inputVersion: r.inputVersion,
    expected: { ...(prev?.expected ?? {}), ...maskDeep(r.changes ?? {}) },
    exceptions: r.exceptions ?? prev?.exceptions ?? [],
    approver: r.approver.slice(0, 80),
    approvedAt: (r.now ?? new Date()).toISOString(),
    reason: r.reason.slice(0, 500),
    basedOn: current || null,
  };
  await mkdir(dir, { recursive: true });
  try {
    const h = await open(path.join(dir, `v${next.version}.json`), 'wx');
    await h.writeFile(JSON.stringify(next, null, 2), 'utf8');
    await h.close();
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'EEXIST') throw new ConflictError('다른 사용자가 먼저 기준을 개정했습니다.', 'BASELINE_CHANGED');
    throw e;
  }
  return next;
}
