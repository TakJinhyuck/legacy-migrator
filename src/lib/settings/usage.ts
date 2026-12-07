/**
 * 로컬 사용량 원장 (usage.json, 사용자 데이터 홈).
 * 프롬프트 원문과 토큰 비밀값은 절대 기록하지 않는다 — 일시·대상 ID·토큰 수·결과만 남긴다.
 */
import path from 'node:path';
import { getUserDataDir } from '../paths';
import { readJsonOrNull, writeJsonAtomic } from '../store/json';
import { levelFor, type MonthlySummary } from './budget';

export { estimateCall, estimateTokens, DEFAULT_MAX_OUTPUT_TOKENS } from './tokenEstimate';
export { levelFor, projectBudget, type BudgetLevel, type MonthlySummary } from './budget';

export type UsageStatus = 'success' | 'aborted' | 'failed';

export interface UsageEntry {
  /** ISO 시각 */
  at: string;
  /** 대상 API/SQL 단위 ID (예: api.OrderController.orderList) */
  unitId: string;
  inputTokens: number;
  outputTokens: number;
  /** true 면 응답 usage 가 아닌 길이 기반 추정치 */
  estimated: boolean;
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

export function usageFile(dataDir: string = getUserDataDir()): string {
  return path.join(dataDir, 'usage.json');
}

export function monthKey(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

export async function loadUsage(dataDir?: string): Promise<UsageEntry[]> {
  const f = await readJsonOrNull<UsageFile>(usageFile(dataDir));
  return Array.isArray(f?.entries) ? f!.entries : [];
}

// 같은 프로세스 내 동시 기록 직렬화
let queue: Promise<unknown> = Promise.resolve();

export function recordUsage(entry: Omit<UsageEntry, 'at'> & { at?: string }, dataDir?: string): Promise<UsageEntry> {
  const full: UsageEntry = {
    at: entry.at ?? new Date().toISOString(),
    unitId: entry.unitId,
    inputTokens: Math.max(0, Math.round(entry.inputTokens)),
    outputTokens: Math.max(0, Math.round(entry.outputTokens)),
    estimated: entry.estimated,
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

export function summarizeMonth(entries: UsageEntry[], budget: number | null, now: Date = new Date()): MonthlySummary {
  const key = monthKey(now);
  const mine = entries.filter((e) => monthKey(new Date(e.at)) === key);
  const s: MonthlySummary = {
    month: key,
    calls: mine.length,
    success: mine.filter((e) => e.status === 'success').length,
    aborted: mine.filter((e) => e.status === 'aborted').length,
    failed: mine.filter((e) => e.status === 'failed').length,
    inputTokens: mine.reduce((a, e) => a + e.inputTokens, 0),
    outputTokens: mine.reduce((a, e) => a + e.outputTokens, 0),
    totalTokens: 0,
    budget,
    percent: null,
    level: 'none',
  };
  s.totalTokens = s.inputTokens + s.outputTokens;
  if (budget && budget > 0) s.percent = Math.round((s.totalTokens / budget) * 1000) / 10;
  s.level = levelFor(s.percent);
  return s;
}

export async function loadMonthlySummary(budget: number | null, dataDir?: string, now?: Date): Promise<MonthlySummary> {
  return summarizeMonth(await loadUsage(dataDir), budget, now);
}
