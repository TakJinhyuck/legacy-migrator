import { loadEffectiveSettings } from '@/lib/settings/store';
import { previewAnalysis } from '@/lib/verification/ai';
import { guardMutation, readJson } from '../../../_guard';
import { fail, ok, requireProject } from '../../_util';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** [전송 내용 확인] — 단일 결과의 마스킹 미리보기 + 만료 실행권. AI·토큰 0회 */
export async function POST(req: Request) {
  const blocked = guardMutation(req);
  if (blocked) return blocked;
  const b = await readJson<{ projectId?: unknown; runId?: unknown; caseId?: unknown; selectedDiffIds?: unknown }>(req);
  try {
    const projectId = await requireProject(b.projectId);
    const s = await loadEffectiveSettings();
    const p = await previewAnalysis({ projectId, runId: String(b.runId ?? ''), caseId: String(b.caseId ?? ''), selectedDiffIds: Array.isArray(b.selectedDiffIds) ? b.selectedDiffIds.filter((x): x is string => typeof x === 'string') : undefined }, s);
    return ok(p);
  } catch (e) {
    return fail(e, '전송 내용 확인');
  }
}
