import { applySampleFix, isSampleProject } from '@/lib/verification/sample';
import { ForbiddenError } from '@/lib/verification/store';
import { guardMutation, readJson } from '../../../_guard';
import { fail, ok, requireProject } from '../../_util';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** 시연: 수정된 합성 응답을 새 묶음 버전으로 기록 (과거 버전·결과 보존) */
export async function POST(req: Request) {
  const blocked = guardMutation(req);
  if (blocked) return blocked;
  const b = await readJson<{ projectId?: unknown; suiteId?: unknown }>(req);
  try {
    const projectId = await requireProject(b.projectId);
    if (!(await isSampleProject(projectId))) throw new ForbiddenError('샘플 프로젝트에서만 사용할 수 있습니다.');
    return ok(await applySampleFix(projectId, typeof b.suiteId === 'string' ? b.suiteId : 'member-demo'));
  } catch (e) {
    return fail(e, '수정 응답 적용');
  }
}
