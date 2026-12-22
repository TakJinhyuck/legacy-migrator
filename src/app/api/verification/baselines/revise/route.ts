import { reviseBaseline } from '@/lib/verification/baseline';
import { validateCase } from '@/lib/verification/schema';
import type { ApprovedException, ExpectedSource, Observation } from '@/lib/verification/types';
import { assertSafeId } from '@/lib/verification/store';
import { guardMutation, readJson } from '../../../_guard';
import { fail, ok, requireProject } from '../../_util';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** [기준 개정] — 승인 사유·이전 버전 검사, 기존 기준 덮어쓰기 금지 (새 버전만) */
export async function POST(req: Request) {
  const blocked = guardMutation(req);
  if (blocked) return blocked;
  const b = await readJson<Record<string, unknown>>(req);
  try {
    const projectId = await requireProject(b.projectId);
    const changes: Record<string, Observation> = {};
    for (const [caseId, obs] of Object.entries((b.changes ?? {}) as Record<string, unknown>)) changes[caseId] = validateCase({ caseId, baseline: obs }, 0).baseline!;
    const rev = await reviseBaseline({
      projectId,
      baselineId: assertSafeId(b.baselineId, 'baselineId'),
      expectedVersion: Number(b.expectedVersion ?? -1),
      changes,
      exceptions: Array.isArray(b.exceptions) ? (b.exceptions as ApprovedException[]) : undefined,
      source: (b.source ?? 'reviewed-baseline') as ExpectedSource,
      inputVersion: String(b.inputVersion ?? 'unversioned'),
      approver: String(b.approver ?? ''),
      role: b.role === 'approver' ? 'approver' : 'viewer',
      reason: String(b.reason ?? ''),
    });
    return ok({ baselineId: rev.baselineId, version: rev.version, approvedAt: rev.approvedAt });
  } catch (e) {
    return fail(e, '기준 개정');
  }
}
