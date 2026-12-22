import { countAnalyses } from '@/lib/verification/ai';
import { recoverRuns, runOverview } from '@/lib/verification/center';
import { assertSafeId } from '@/lib/verification/store';
import { fail, ok, requireProject } from '../../_util';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** 상태·진행률·결과 요약 (저장 결과만 읽음, AI 호출 없음) */
export async function GET(req: Request, ctx: { params: Promise<{ runId: string }> }) {
  try {
    const { runId } = await ctx.params;
    const projectId = await requireProject(new URL(req.url).searchParams.get('projectId'));
    await recoverRuns(projectId);
    const ov = await runOverview(projectId, assertSafeId(runId, 'runId'));
    return ok({ ...ov, aiAnalyses: await countAnalyses(projectId) });
  } catch (e) {
    return fail(e, '실행 조회');
  }
}
