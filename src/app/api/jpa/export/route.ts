import { NextResponse } from 'next/server';
import { exportPlan, loadLatestAnalysis, loadPlan, StalePlanError } from '@/lib/migration/jpa/analyze';
import type { JpaPlanInput } from '@/lib/migration/jpa/planner';
import { guardMutation, readJson } from '../../_guard';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * 내보내기: { planId, inputHash, fileIds? }. 최신 분석 입력과 계획 입력 해시가 다르면 409.
 * 결과는 사용자 데이터 홈 generated/{runId}/ 와 jpa-export.zip 에만 쓴다.
 */
export async function POST(req: Request) {
  const blocked = guardMutation(req);
  if (blocked) return blocked;
  const body = await readJson<{ planId?: string; inputHash?: string; fileIds?: unknown }>(req);
  if (typeof body.planId !== 'string') return NextResponse.json({ error: 'planId 가 필요합니다.' }, { status: 400 });
  const stored = await loadPlan(body.planId);
  if (!stored) return NextResponse.json({ error: '계획을 찾을 수 없습니다.' }, { status: 404 });
  if (body.inputHash && body.inputHash !== stored.plan.inputHash) return NextResponse.json({ error: '화면의 계획 버전이 저장된 계획과 다릅니다. 다시 계획해 주세요.', code: 'STALE_PLAN' }, { status: 409 });
  const latest = await loadLatestAnalysis();
  if (!latest) return NextResponse.json({ error: '현재 분석 입력을 찾을 수 없습니다. 다시 분석해 주세요.' }, { status: 409 });
  const current: JpaPlanInput = { ...latest.input, target: { basePackage: stored.plan.target.basePackage, jpaPackage: stored.plan.target.jpaPackage, repositoryExposure: stored.plan.target.repositoryExposure }, ...(stored.manualMappings?.length ? { manualMappings: stored.manualMappings } : {}) };
  const ids = Array.isArray(body.fileIds) ? body.fileIds.filter((x): x is string => typeof x === 'string') : null;
  try {
    const out = await exportPlan(stored, current, ids);
    return NextResponse.json({ data: { runId: out.runId, dir: out.dir, files: out.files, zipBase64: out.zip.toString('base64') } });
  } catch (e) {
    if (e instanceof StalePlanError) return NextResponse.json({ error: e.message, code: 'STALE_PLAN' }, { status: 409 });
    console.error('[jpa/export] 실패', (e as Error).name);
    return NextResponse.json({ error: '내보내기 중 오류가 발생했습니다.' }, { status: 500 });
  }
}
