import { loadAnalysis } from '@/lib/verification/ai';
import { NotFoundError } from '@/lib/verification/store';
import { fail, ok, requireProject } from '../../_util';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** 저장 결과만 읽는다 — 신청·발급·재호출 없음 */
export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await ctx.params;
    const projectId = await requireProject(new URL(req.url).searchParams.get('projectId'));
    const r = await loadAnalysis(projectId, id);
    if (!r) throw new NotFoundError('분석 결과가 없습니다.');
    return ok(r);
  } catch (e) {
    return fail(e, 'AI 분석 조회');
  }
}
