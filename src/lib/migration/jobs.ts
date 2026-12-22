/**
 * 이관 작업 기록 (GET /api/migration/jobs/{id}). 작업은 요청 안에서 동기로 끝나며, 상태와 결과 ID 만 남긴다.
 */
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { getUserDataDir } from '../paths';
import { readJsonOrNull, writeJsonAtomic } from '../store/json';

export interface JobRecord {
  jobId: string;
  kind: 'inventory' | 'plan' | 'preview' | 'verify' | 'export' | 'standards-discover' | 'standards-review' | 'patterns';
  status: 'running' | 'done' | 'failed';
  startedAt: string;
  finishedAt: string | null;
  runId: string | null;
  error: string | null;
  aiCalls: 0;
}

const dir = (dataDir?: string) => path.join(dataDir ?? getUserDataDir(), 'workspace', 'migration', 'jobs');

export async function startJob(kind: JobRecord['kind'], dataDir?: string): Promise<JobRecord> {
  const job: JobRecord = { jobId: randomUUID(), kind, status: 'running', startedAt: new Date().toISOString(), finishedAt: null, runId: null, error: null, aiCalls: 0 };
  await writeJsonAtomic(path.join(dir(dataDir), `${job.jobId}.json`), job);
  return job;
}

export async function finishJob(job: JobRecord, patch: Partial<Pick<JobRecord, 'status' | 'runId' | 'error'>>, dataDir?: string): Promise<JobRecord> {
  const done: JobRecord = { ...job, status: patch.status ?? 'done', runId: patch.runId ?? job.runId, error: patch.error ?? null, finishedAt: new Date().toISOString() };
  await writeJsonAtomic(path.join(dir(dataDir), `${job.jobId}.json`), done);
  return done;
}

export async function loadJob(jobId: string, dataDir?: string): Promise<JobRecord | null> {
  if (!/^[0-9a-f-]{36}$/.test(jobId)) return null;
  return readJsonOrNull<JobRecord>(path.join(dir(dataDir), `${jobId}.json`));
}
