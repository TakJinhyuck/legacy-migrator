import { NextResponse } from 'next/server';
import { errorResponse } from '@/lib/migration/http/errors';
import { finishJob, startJob } from '@/lib/migration/jobs';
import { loadRun } from '@/lib/migration/pipeline';
import { guardMutation, readJson } from '../../../_guard';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** 함수·개발 패턴 분석 결과: { runId } → 공통 함수 후보·반례·패턴 관찰·위험·미지원 목록 */
export async function POST(req: Request) {
  const blocked = guardMutation(req);
  if (blocked) return blocked;
  const body = await readJson<{ runId?: unknown }>(req);
  const job = await startJob('patterns');
  try {
    const run = typeof body.runId === 'string' ? await loadRun(body.runId) : null;
    if (!run) return NextResponse.json({ error: '실행 결과를 찾을 수 없습니다. 먼저 [전체 분석]을 실행해 주세요.' }, { status: 404 });
    await finishJob(job, { status: 'done', runId: run.runId });
    const { functions, patterns } = run;
    return NextResponse.json({ data: { jobId: job.jobId, functions: { ...functions, functions: functions.functions.map(({ body: _b, ...f }) => (void _b, f)) }, patterns, profile: run.profile } });
  } catch (e) {
    await finishJob(job, { status: 'failed', error: (e as Error).message });
    const r = errorResponse(e, '패턴 분석');
    return NextResponse.json(r.body, { status: r.status });
  }
}
