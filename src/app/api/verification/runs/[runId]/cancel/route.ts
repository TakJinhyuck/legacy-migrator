import { cancelRun } from '@/lib/verification/center';
import { assertSafeId } from '@/lib/verification/store';
import { guardMutation, readJson } from '../../../../_guard';
import { fail, ok, requireProject } from '../../../_util';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** 실행 중지 — 중복 요청에도 같은 결과 */
export async function POST(req: Request, ctx: { params: Promise<{ runId: string }> }) {
  const blocked = guardMutation(req);
  if (blocked) return blocked;
  const b = await readJson<{ projectId?: unknown }>(req);
  try {
    const { runId } = await ctx.params;
    const projectId = await requireProject(b.projectId);
    return ok(await cancelRun(projectId, assertSafeId(runId, 'runId')));
  } catch (e) {
    return fail(e, '중지');
  }
}
