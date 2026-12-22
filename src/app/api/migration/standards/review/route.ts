import { NextResponse } from 'next/server';
import { loadDiscovery } from '@/lib/migration/http/discoveries';
import { errorResponse } from '@/lib/migration/http/errors';
import { InputError } from '@/lib/migration/http/validate';
import { finishJob, startJob } from '@/lib/migration/jobs';
import { effectiveApprovals, latestRevision, listRevisions, loadRevision, restoreRevision, reviewCandidate } from '@/lib/migration/standards';
import { guardMutation, readJson } from '../../../_guard';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * 표준 검토: { profileId, expectedRevision, standardId, candidateId, decision, scope, approver, reason }
 * 또는 복원: { action: 'restore', profileId, revision, expectedRevision }. 기대 개정이 최신과 다르면 409.
 */
export async function POST(req: Request) {
  const blocked = guardMutation(req);
  if (blocked) return blocked;
  const b = await readJson<Record<string, unknown>>(req);
  const job = await startJob('standards-review');
  try {
    if (typeof b.profileId !== 'string' || typeof b.expectedRevision !== 'number') throw new InputError('profileId·expectedRevision 이 필요합니다.');
    let rev;
    if (b.action === 'restore') {
      if (typeof b.revision !== 'number') throw new InputError('복원할 revision 이 필요합니다.');
      rev = await restoreRevision(b.profileId, b.revision, b.expectedRevision);
    } else {
      if (typeof b.standardId !== 'string' || typeof b.candidateId !== 'string') throw new InputError('standardId·candidateId 가 필요합니다.');
      if (!['approve', 'exception', 'reject'].includes(String(b.decision))) throw new InputError('decision 은 approve·exception·reject 중 하나입니다.');
      const d = await loadDiscovery(b.standardId);
      const candidate = d?.candidates.find((c) => c.candidateId === b.candidateId);
      if (!candidate) throw new InputError('후보를 찾을 수 없습니다. 표준을 다시 관찰해 주세요.');
      rev = await reviewCandidate({
        profileId: b.profileId,
        expectedRevision: b.expectedRevision,
        candidate,
        decision: b.decision as 'approve' | 'exception' | 'reject',
        scope: Array.isArray(b.scope) ? b.scope.filter((x): x is string => typeof x === 'string').slice(0, 20) : ['*'],
        approver: typeof b.approver === 'string' ? b.approver.slice(0, 80) : null,
        reason: typeof b.reason === 'string' ? b.reason : '',
      });
    }
    await finishJob(job, { status: 'done' });
    return NextResponse.json({ data: { revision: rev, effective: effectiveApprovals(rev) } });
  } catch (e) {
    await finishJob(job, { status: 'failed', error: (e as Error).message });
    const r = errorResponse(e, '표준 검토');
    if (r.status === 500 && e instanceof Error) return NextResponse.json({ error: e.message }, { status: 400 });
    return NextResponse.json(r.body, { status: r.status });
  }
}

/** 개정 목록·최신 개정: ?profileId=...&revision=n */
export async function GET(req: Request) {
  const url = new URL(req.url);
  const profileId = url.searchParams.get('profileId') ?? '';
  const revs = await listRevisions(profileId);
  const n = Number(url.searchParams.get('revision'));
  const rev = Number.isInteger(n) && n > 0 ? await loadRevision(profileId, n) : await latestRevision(profileId);
  return NextResponse.json({ data: { profileId, revisions: revs, current: rev, effective: effectiveApprovals(rev) } });
}
