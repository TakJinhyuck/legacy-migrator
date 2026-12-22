import { openSample } from '@/lib/verification/sample';
import { guardMutation } from '../../_guard';
import { fail, ok } from '../_util';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** [샘플 프로젝트 열기] — 합성 응답 쌍 6개. Java·DB·사내망·Agent 불필요, AI 0회 */
export async function POST(req: Request) {
  const blocked = guardMutation(req);
  if (blocked) return blocked;
  try {
    const s = await openSample();
    return ok({ projectId: s.projectId, suite: s.suite, evidence: s.evidence, targets: s.targets.map((t) => ({ targetId: t.targetId, environment: t.environment })) });
  } catch (e) {
    return fail(e, '샘플 열기');
  }
}
