import { NextResponse } from 'next/server';
import { resolveRoot } from '@/lib/migration/http/roots';
import { errorResponse, UnprocessableError } from '@/lib/migration/http/errors';
import { runSummary } from '@/lib/migration/http/summary';
import { InputError } from '@/lib/migration/http/validate';
import { loadDiscovery } from '@/lib/migration/http/discoveries';
import { finishJob, startJob } from '@/lib/migration/jobs';
import type { DecisionRecord } from '@/lib/migration/ledger';
import { runMigration, saveRun } from '@/lib/migration/pipeline';
import { BASELINE_PROFILE, FIXTURE_PROFILE, validateProfile } from '@/lib/migration/profile';
import { latestRevision, loadRevision, profileFromRevision } from '@/lib/migration/standards';
import { guardMutation, readJson } from '../../_guard';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 300;

const DECISIONS = ['undecided', 'migrate', 'reuse-target', 'temporary-keep', 'approved-exclude'];

/**
 * 전체 분석·계획: { legacyRoot, targetRoot?, profile?: object | 'baseline' | 'fixture', standardProfileId?, standardRevision?, decisions? }
 * 결과는 runId 로 저장된다. 원본·대상에는 쓰지 않는다. AI 호출 0회.
 */
export async function POST(req: Request) {
  const blocked = guardMutation(req);
  if (blocked) return blocked;
  const body = await readJson<{ legacyRoot?: unknown; targetRoot?: unknown; profile?: unknown; standardProfileId?: unknown; standardRevision?: unknown; decisions?: unknown }>(req);
  const job = await startJob('plan');
  try {
    const legacy = await resolveRoot(body.legacyRoot, 'legacy');
    const target = body.targetRoot ? await resolveRoot(body.targetRoot, 'target') : null;
    let profile = body.profile === 'fixture' ? FIXTURE_PROFILE : body.profile === undefined || body.profile === 'baseline' ? BASELINE_PROFILE : null;
    if (!profile) {
      const v = validateProfile(body.profile);
      if (v.impossible) throw new UnprocessableError(v.issues.filter((i) => i.severity === 'error').map((i) => i.message).join(' / '));
      if (!v.ok || !v.profile) throw new InputError(v.issues.filter((i) => i.severity === 'error').map((i) => `${i.path}: ${i.message}`).join(' / '));
      profile = v.profile;
    }
    let standard = null;
    if (typeof body.standardProfileId === 'string' && body.standardProfileId) {
      standard = typeof body.standardRevision === 'number' ? await loadRevision(body.standardProfileId, body.standardRevision) : await latestRevision(body.standardProfileId);
      if (!standard) throw new InputError('표준 프로필 개정을 찾을 수 없습니다.');
      profile = profileFromRevision(profile, standard);
    }
    const decisions: Record<string, DecisionRecord> = {};
    if (body.decisions && typeof body.decisions === 'object') {
      for (const [id, d] of Object.entries(body.decisions as Record<string, Record<string, unknown>>)) {
        if (typeof d?.decision === 'string' && DECISIONS.includes(d.decision) && typeof d.reviewer === 'string' && d.reviewer.trim()) decisions[id] = { decision: d.decision as DecisionRecord['decision'], reviewer: d.reviewer.slice(0, 80), reason: String(d.reason ?? '').slice(0, 300) };
      }
    }
    // 승인된 표준의 폴더를 불변 확인 대상에 포함 (읽기만 함)
    const standardRoots: string[] = [];
    if (standard) {
      for (const id of new Set(standard.approvals.map((a) => a.standardId))) {
        const d = await loadDiscovery(id);
        if (d?.root && !standardRoots.includes(d.root)) standardRoots.push(d.root);
      }
    }
    const run = await runMigration({ legacyRoot: legacy.root, targetRoot: target?.root ?? null, standardRoots, profile, standard, decisions });
    await saveRun(run);
    await finishJob(job, { status: 'done', runId: run.runId });
    return NextResponse.json({ data: { jobId: job.jobId, run: runSummary(run) } });
  } catch (e) {
    await finishJob(job, { status: 'failed', error: (e as Error).message });
    const r = errorResponse(e, '전체 분석');
    return NextResponse.json(r.body, { status: r.status });
  }
}
