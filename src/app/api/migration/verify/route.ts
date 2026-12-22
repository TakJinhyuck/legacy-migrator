import { NextResponse } from 'next/server';
import { errorResponse } from '@/lib/migration/http/errors';
import { InputError } from '@/lib/migration/http/validate';
import { finishJob, startJob } from '@/lib/migration/jobs';
import { loadRun, saveRun } from '@/lib/migration/pipeline';
import { findForbiddenContent } from '@/lib/migration/profile';
import { checkJavaShape } from '@/lib/migration/jpa/render';
import { probeTools, runVerification, type Observation } from '@/lib/migration/verify';
import { guardMutation, readJson } from '../../_guard';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * 검증: { runId, kind: 'observations', observations: { baseline, target, normalization?, intended? } }
 * 허용된 검증 종류는 '관측값 비교'뿐이다. 빌드·셸 명령을 받거나 실행하지 않는다 — 빌드는 승인된 작업 사본에서 따로 실행한다.
 */
export async function POST(req: Request) {
  const blocked = guardMutation(req);
  if (blocked) return blocked;
  const body = await readJson<{ runId?: unknown; kind?: unknown; observations?: Record<string, unknown> }>(req);
  const job = await startJob('verify');
  try {
    if (body.kind !== undefined && body.kind !== 'observations') throw new InputError('허용된 검증 종류는 observations(관측값 비교)뿐입니다.');
    const run = typeof body.runId === 'string' ? await loadRun(body.runId) : null;
    if (!run) return NextResponse.json({ error: '실행 결과를 찾을 수 없습니다.' }, { status: 404 });
    const o = body.observations ?? {};
    const bad = findForbiddenContent(o);
    if (bad.length) throw new InputError(`관측값에 실행 지시·URL 로 보이는 값이 있습니다: ${bad[0].path}`);
    const arr = (v: unknown) => (Array.isArray(v) ? (v.filter((x) => x && typeof x === 'object' && typeof (x as Observation).caseId === 'string') as Observation[]) : []);
    const staticIssues = [...run.jpa.files, ...run.gradle.files].filter((f) => f.path.endsWith('.java')).flatMap((f) => checkJavaShape(f.content).map((m) => `${f.path}: ${m}`));
    const report = runVerification({ staticIssues, baseline: arr(o.baseline), target: arr(o.target), normalization: Array.isArray(o.normalization) ? (o.normalization as never) : [], intended: Array.isArray(o.intended) ? (o.intended as never) : [], tools: probeTools() });
    run.verification = report;
    await saveRun(run);
    await finishJob(job, { status: 'done', runId: run.runId });
    return NextResponse.json({ data: { jobId: job.jobId, report } });
  } catch (e) {
    await finishJob(job, { status: 'failed', error: (e as Error).message });
    const r = errorResponse(e, '검증');
    return NextResponse.json(r.body, { status: r.status });
  }
}
