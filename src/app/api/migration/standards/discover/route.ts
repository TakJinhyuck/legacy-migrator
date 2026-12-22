import { NextResponse } from 'next/server';
import { saveDiscovery } from '@/lib/migration/http/discoveries';
import { errorResponse } from '@/lib/migration/http/errors';
import { resolveStandard } from '@/lib/migration/http/roots';
import { finishJob, startJob } from '@/lib/migration/jobs';
import { loadRun } from '@/lib/migration/pipeline';
import { discoverStandard, fixtureStandards } from '@/lib/migration/standards';
import { guardMutation, readJson } from '../../../_guard';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** 표준 관찰: { standardId (가상 표준 ID) | root (등록할 표준 폴더), runId } → 후보·근거·반례 (미승인) */
export async function POST(req: Request) {
  const blocked = guardMutation(req);
  if (blocked) return blocked;
  const body = await readJson<{ standardId?: unknown; root?: unknown; runId?: unknown }>(req);
  const job = await startJob('standards-discover');
  try {
    const run = typeof body.runId === 'string' ? await loadRun(body.runId) : null;
    if (!run) return NextResponse.json({ error: '먼저 [전체 분석]을 실행해 레거시 함수 계약을 만든 뒤 표준을 관찰해 주세요.' }, { status: 404 });
    const src = await resolveStandard(body);
    const d = await discoverStandard(src, run.functions.contractGroups);
    d.root = src.root;
    await saveDiscovery(d);
    await finishJob(job, { status: 'done', runId: run.runId });
    return NextResponse.json({ data: { jobId: job.jobId, discovery: d } });
  } catch (e) {
    await finishJob(job, { status: 'failed', error: (e as Error).message });
    const r = errorResponse(e, '표준 관찰');
    return NextResponse.json(r.body, { status: r.status });
  }
}

/** 등록 가능한 가상 표준 목록 */
export async function GET() {
  return NextResponse.json({ data: fixtureStandards().map((s) => ({ standardId: s.standardId, label: s.label })) });
}
