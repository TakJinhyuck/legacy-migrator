import { assertNoAiParams, recoverRuns, startRun } from '@/lib/verification/center';
import { listRuns } from '@/lib/verification/store';
import type { RunMode } from '@/lib/verification/types';
import { guardMutation, readJson } from '../../_guard';
import { fail, ok, requireProject, runDepsFor } from '../_util';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** suiteId·revision·caseIds·mode·requestId → runId. AI 실행 파라미터 금지. 같은 requestId 는 같은 실행 */
export async function POST(req: Request) {
  const blocked = guardMutation(req);
  if (blocked) return blocked;
  const b = await readJson<Record<string, unknown>>(req);
  try {
    assertNoAiParams(b);
    const projectId = await requireProject(b.projectId);
    const r = await startRun(
      {
        projectId,
        suiteId: String(b.suiteId ?? ''),
        revision: typeof b.revision === 'number' ? b.revision : undefined,
        caseIds: Array.isArray(b.caseIds) ? b.caseIds.filter((x): x is string => typeof x === 'string') : undefined,
        mode: typeof b.mode === 'string' ? (b.mode as RunMode) : undefined,
        requestId: String(b.requestId ?? ''),
        parentRunId: typeof b.parentRunId === 'string' ? b.parentRunId : null,
        onlyFailed: b.onlyFailed === true,
        includeWrites: false,
      },
      await runDepsFor(projectId),
    );
    r.done.catch(() => undefined);
    return ok({ runId: r.runId, deduplicated: r.deduplicated }, 202);
  } catch (e) {
    return fail(e, '실행');
  }
}

export async function GET(req: Request) {
  try {
    const projectId = await requireProject(new URL(req.url).searchParams.get('projectId'));
    await recoverRuns(projectId);
    return ok((await listRuns(projectId)).map((m) => ({ runId: m.runId, suiteId: m.suiteId, suiteRevision: m.suiteRevision, parentRunId: m.parentRunId, state: m.state, createdAt: m.createdAt, summary: m.summary, progress: m.progress })));
  } catch (e) {
    return fail(e, '실행 목록');
  }
}
