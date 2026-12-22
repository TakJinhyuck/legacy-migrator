import { NextResponse } from 'next/server';
import { resolveRoot } from '@/lib/migration/http/roots';
import { errorResponse } from '@/lib/migration/http/errors';
import { buildInventory } from '@/lib/migration/inventory';
import { buildLedger } from '@/lib/migration/ledger';
import { finishJob, startJob } from '@/lib/migration/jobs';
import { guardMutation, readJson } from '../../_guard';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** 전체 인벤토리와 첫 대조: { legacyRoot, targetRoot? } — 읽기 전용, AI 호출 0회 */
export async function POST(req: Request) {
  const blocked = guardMutation(req);
  if (blocked) return blocked;
  const body = await readJson<{ legacyRoot?: unknown; targetRoot?: unknown }>(req);
  const job = await startJob('inventory');
  try {
    const legacy = await resolveRoot(body.legacyRoot, 'legacy');
    const target = body.targetRoot ? await resolveRoot(body.targetRoot, 'target') : null;
    const inv = await buildInventory(legacy.root, { role: 'legacy' });
    const tgt = target ? await buildInventory(target.root, { role: 'target' }) : null;
    const ledger = buildLedger(inv, tgt);
    const { scan: _s, ...invOut } = inv;
    void _s;
    await finishJob(job, { status: 'done' });
    return NextResponse.json({ data: { jobId: job.jobId, projectId: legacy.projectId, targetProjectId: target?.projectId ?? null, inventory: invOut, targetCounts: tgt?.counts ?? null, ledger } });
  } catch (e) {
    await finishJob(job, { status: 'failed', error: (e as Error).message });
    const r = errorResponse(e, '인벤토리');
    return NextResponse.json(r.body, { status: r.status });
  }
}
