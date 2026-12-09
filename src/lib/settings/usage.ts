/**
 * 로컬 AI 호출 기록 (usage.json, 사용자 데이터 홈).
 * 사내 MCP 의 실제 과금 단위를 알 수 없으므로 토큰 수는 기록하지 않는다 — 일시·대상 ID·결과·연결 방식만 남긴다.
 * 프롬프트 원문과 인증 정보는 절대 기록하지 않는다.
 */
import path from 'node:path';
import { getUserDataDir } from '../paths';
import { readJsonOrNull, writeJsonAtomic } from '../store/json';

export type UsageStatus = 'success' | 'aborted' | 'failed';

/** 이번 달 AI 호출 요약 */
export interface MonthlySummary {
  /** YYYY-MM (로컬 시간) */
  month: string;
  /** AI 호출 시도 횟수 (성공·중단·실패 포함) */
  calls: number;
  success: number;
  aborted: number;
  failed: number;
}

export interface UsageEntry {
  /** ISO 시각 */
  at: string;
  /** 대상 API/SQL 단위 ID (예: api.OrderController.orderList) */
  unitId: string;
  status: UsageStatus;
  provider: string;
  /** 실패 사유 코드(비밀값 아님). 예: auth, timeout */
  reason?: string;
}

interface UsageFile {
  version: 1;
  entries: UsageEntry[];
}

const MAX_ENTRIES = 5000;
const STATUSES: readonly UsageStatus[] = ['success', 'aborted', 'failed'];

export function usageFile(dataDir: string = getUserDataDir()): string {
  return path.join(dataDir, 'usage.json');
}

export function monthKey(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

/** 알려진 필드만 남긴다 (이전 버전이 남긴 토큰 수 등은 버린다). */
function toEntry(raw: unknown): UsageEntry | null {
  const r = raw as Partial<UsageEntry> | null;
  if (!r || typeof r.at !== 'string' || typeof r.unitId !== 'string' || !STATUSES.includes(r.status as UsageStatus)) return null;
  return {
    at: r.at,
    unitId: r.unitId,
    status: r.status as UsageStatus,
    provider: typeof r.provider === 'string' ? r.provider : '',
    ...(typeof r.reason === 'string' && r.reason ? { reason: r.reason } : {}),
  };
}

export async function loadUsage(dataDir?: string): Promise<UsageEntry[]> {
  const f = await readJsonOrNull<UsageFile>(usageFile(dataDir));
  if (!Array.isArray(f?.entries)) return [];
  return f!.entries.map(toEntry).filter((e): e is UsageEntry => e !== null);
}

// 같은 프로세스 내 동시 기록 직렬화
let queue: Promise<unknown> = Promise.resolve();

export function recordUsage(entry: Omit<UsageEntry, 'at'> & { at?: string }, dataDir?: string): Promise<UsageEntry> {
  const full: UsageEntry = {
    at: entry.at ?? new Date().toISOString(),
    unitId: entry.unitId,
    status: entry.status,
    provider: entry.provider,
    ...(entry.reason ? { reason: entry.reason } : {}),
  };
  const run = queue.then(async () => {
    const entries = await loadUsage(dataDir);
    entries.push(full);
    const trimmed = entries.length > MAX_ENTRIES ? entries.slice(-MAX_ENTRIES) : entries;
    await writeJsonAtomic(usageFile(dataDir), { version: 1, entries: trimmed } satisfies UsageFile);
    return full;
  });
  queue = run.catch(() => undefined);
  return run;
}

export async function resetUsage(dataDir?: string): Promise<void> {
  await writeJsonAtomic(usageFile(dataDir), { version: 1, entries: [] } satisfies UsageFile);
}

export function summarizeMonth(entries: UsageEntry[], now: Date = new Date()): MonthlySummary {
  const key = monthKey(now);
  const mine = entries.filter((e) => monthKey(new Date(e.at)) === key);
  return {
    month: key,
    calls: mine.length,
    success: mine.filter((e) => e.status === 'success').length,
    aborted: mine.filter((e) => e.status === 'aborted').length,
    failed: mine.filter((e) => e.status === 'failed').length,
  };
}

export async function loadMonthlySummary(dataDir?: string, now?: Date): Promise<MonthlySummary> {
  return summarizeMonth(await loadUsage(dataDir), now);
}
