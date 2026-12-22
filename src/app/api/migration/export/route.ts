import { NextResponse } from 'next/server';
import { errorResponse } from '@/lib/migration/http/errors';
import { finishJob, startJob } from '@/lib/migration/jobs';
import { exportRun, loadRun } from '@/lib/migration/pipeline';
import { guardMutation, readJson } from '../../_guard';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** 내보내기: { runId, inputHash } → 사용자 데이터 홈 migration-runs/{runId}/ + ZIP. 입력이 바뀌었으면 409 */
export async function POST(req: Request) {
  const blocked = guardMutation(req);
  if (blocked) return blocked;
  const body = await readJson<{ runId?: unknown; inputHash?: unknown }>(req);
  const job = await startJob('export');
  try {
    const run = typeof body.runId === 'string' ? await loadRun(body.runId) : null;
    if (!run) return NextResponse.json({ error: '실행 결과를 찾을 수 없습니다.' }, { status: 404 });
    if (typeof body.inputHash === 'string' && body.inputHash !== run.inputHash) return NextResponse.json({ error: '화면의 결과가 저장된 실행과 다릅니다. 다시 분석해 주세요.', code: 'STALE_PLAN' }, { status: 409 });
    const out = await exportRun(run);
    await finishJob(job, { status: 'done', runId: run.runId });
    return NextResponse.json({ data: { jobId: job.jobId, dir: out.dir, files: out.files, invariance: out.invariance, zipBase64: out.zip.toString('base64') } });
  } catch (e) {
    await finishJob(job, { status: 'failed', error: (e as Error).message });
    const r = errorResponse(e, '내보내기');
    return NextResponse.json(r.body, { status: r.status });
  }
}
