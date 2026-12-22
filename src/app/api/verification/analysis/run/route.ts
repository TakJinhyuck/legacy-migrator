import { loadEffectiveSettings } from '@/lib/settings/store';
import { recordUsage } from '@/lib/settings/usage';
import { parseRunBody, runAnalysis } from '@/lib/verification/ai';
import { guardMutation, readJson } from '../../../_guard';
import { fail, ok, requireProject } from '../../_util';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** [사내 AI 분석 실행] — 확인한 실행권과 requestId 만. 유일한 Phase 7 AI 실행 경로 (최대 1회, 자동 재전송 0회) */
export async function POST(req: Request) {
  const blocked = guardMutation(req);
  if (blocked) return blocked;
  const b = await readJson<Record<string, unknown>>(req);
  try {
    const input = parseRunBody(b);
    await requireProject(input.projectId);
    const settings = await loadEffectiveSettings();
    const r = await runAnalysis(input, { settings });
    if (!r.cached && !r.deduplicated && r.record.analysisPosts > 0) {
      await recordUsage({ provider: settings.llmProvider, unitId: `verification:${input.projectId}`, status: r.record.status === 'failed' ? 'failed' : 'success', ...(r.record.errorCode ? { reason: r.record.errorCode } : {}) }).catch(() => undefined);
    }
    return ok(r);
  } catch (e) {
    return fail(e, 'AI 분석');
  }
}
