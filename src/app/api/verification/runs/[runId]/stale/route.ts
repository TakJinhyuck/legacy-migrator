import { markStale, type ChangeSet } from '@/lib/verification/center';
import { loadLatestScan } from '@/lib/store/scanStore';
import { assertSafeId } from '@/lib/verification/store';
import { guardMutation, readJson } from '../../../../_guard';
import { fail, ok, requireProject } from '../../../_util';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const list = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string').slice(0, 200) : undefined);

/** 변경 내역 → 영향받은 결과에 ‘재검증 필요’ 표시 (결과 자체는 그대로) */
export async function POST(req: Request, ctx: { params: Promise<{ runId: string }> }) {
  const blocked = guardMutation(req);
  if (blocked) return blocked;
  const b = await readJson<Record<string, unknown>>(req);
  try {
    const { runId } = await ctx.params;
    const projectId = await requireProject(b.projectId);
    const change: ChangeSet = { sqlKeys: list(b.sqlKeys), fragments: list(b.fragments), symbols: list(b.symbols), files: list(b.files), inputVersion: b.inputVersion === true, ruleVersion: b.ruleVersion === true, environment: b.environment === true };
    return ok(await markStale(projectId, assertSafeId(runId, 'runId'), change, await loadLatestScan()));
  } catch (e) {
    return fail(e, '재검증 표시');
  }
}
