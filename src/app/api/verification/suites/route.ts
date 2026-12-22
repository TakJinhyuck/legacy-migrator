import { validateCases } from '@/lib/verification/schema';
import { assertSafeId, listSuites, loadSuite, NotFoundError, saveSuite, VerificationInputError } from '@/lib/verification/store';
import type { RunMode } from '@/lib/verification/types';
import { guardMutation, readJson } from '../../_guard';
import { fail, ok, requireProject } from '../_util';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const MODES: RunMode[] = ['sample', 'file_pair', 'baseline_replay', 'both', 'isolated'];

/** 선택 케이스·비교 설정 검증 → 버전이 있는 suiteId */
export async function POST(req: Request) {
  const blocked = guardMutation(req);
  if (blocked) return blocked;
  const b = await readJson<Record<string, unknown>>(req);
  try {
    const projectId = await requireProject(b.projectId);
    const suiteId = assertSafeId(b.suiteId, 'suiteId');
    const mode = (b.mode ?? 'file_pair') as RunMode;
    if (!MODES.includes(mode)) throw new VerificationInputError('mode 가 올바르지 않습니다.');
    if (mode === 'both' || mode === 'isolated') throw new VerificationInputError('양쪽 실행·격리 통합 모드는 사내 승인 연결이 준비될 때만 활성화됩니다.');
    const cases = validateCases(b.cases);
    const baseline = b.baseline && typeof b.baseline === 'object' ? { baselineId: assertSafeId((b.baseline as { baselineId?: unknown }).baselineId, 'baselineId'), version: Number((b.baseline as { version?: unknown }).version) } : undefined;
    const suite = await saveSuite({ suiteId, projectId, name: String(b.name ?? suiteId).slice(0, 80), mode, fixtureVersion: String(b.fixtureVersion ?? 'unversioned').slice(0, 60), cases, sourceAlias: String(b.sourceAlias ?? 'legacy').slice(0, 40), targetAlias: String(b.targetAlias ?? 'cloud').slice(0, 40), baseline });
    return ok({ suiteId: suite.suiteId, revision: suite.revision, hash: suite.hash, cases: suite.cases.length });
  } catch (e) {
    return fail(e, '묶음 저장');
  }
}

export async function GET(req: Request) {
  const u = new URL(req.url);
  try {
    const projectId = await requireProject(u.searchParams.get('projectId'));
    const suiteId = u.searchParams.get('suiteId');
    if (!suiteId) return ok(await listSuites(projectId));
    const rev = Number(u.searchParams.get('revision')) || undefined;
    const suite = await loadSuite(projectId, assertSafeId(suiteId, 'suiteId'), rev);
    if (!suite) throw new NotFoundError('묶음을 찾을 수 없습니다.');
    return ok(suite);
  } catch (e) {
    return fail(e, '묶음 조회');
  }
}
