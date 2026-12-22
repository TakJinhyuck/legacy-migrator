import { maskDeep } from '@/lib/verification/mask';
import { isSampleProject, sampleEvidence } from '@/lib/verification/sample';
import { assertSafeId, loadManifest, loadResult, loadSuite, NotFoundError } from '@/lib/verification/store';
import { fail, ok, requireProject } from '../../../../_util';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** 차이·근거·연결 소스 (마스킹). AS-IS/TO-BE 는 저장된 마스킹 사본 */
export async function GET(req: Request, ctx: { params: Promise<{ runId: string; caseId: string }> }) {
  try {
    const { runId, caseId } = await ctx.params;
    const projectId = await requireProject(new URL(req.url).searchParams.get('projectId'));
    const m = await loadManifest(projectId, assertSafeId(runId, 'runId'));
    if (!m) throw new NotFoundError('실행을 찾을 수 없습니다.');
    const id = decodeURIComponent(caseId);
    const result = await loadResult(projectId, runId, id);
    if (!result) throw new NotFoundError('케이스 결과를 찾을 수 없습니다.');
    const suite = await loadSuite(projectId, m.suiteId, m.suiteRevision);
    const tc = suite?.cases.find((c) => c.caseId === id);
    const evidence = tc && (await isSampleProject(projectId)) ? ((await sampleEvidence())[tc.mappingId] ?? null) : null;
    return ok({ result, case: tc ? maskDeep(tc) : null, evidence });
  } catch (e) {
    return fail(e, '케이스 조회');
  }
}
