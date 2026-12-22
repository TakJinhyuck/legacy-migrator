import { NextResponse } from 'next/server';
import { loadAnalysis, makePlan, savePlan } from '@/lib/migration/jpa/analyze';
import { InputError, parseManualMappings, parseTarget } from '@/lib/migration/http/validate';
import { guardMutation, readJson } from '../../_guard';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** 계획 생성: { analysisId, target, manualMappings? } → planId, 판정, 미리보기 (AI 호출 0회) */
export async function POST(req: Request) {
  const blocked = guardMutation(req);
  if (blocked) return blocked;
  const body = await readJson<{ analysisId?: string; target?: unknown; manualMappings?: unknown }>(req);
  try {
    if (typeof body.analysisId !== 'string') return NextResponse.json({ error: 'analysisId 가 필요합니다.' }, { status: 400 });
    const analysis = await loadAnalysis(body.analysisId);
    if (!analysis) return NextResponse.json({ error: '분석 결과를 찾을 수 없습니다. 다시 분석해 주세요.' }, { status: 404 });
    const stored = makePlan(analysis, parseTarget(body.target), parseManualMappings(body.manualMappings));
    await savePlan(stored);
    return NextResponse.json({ data: stored });
  } catch (e) {
    if (e instanceof InputError) return NextResponse.json({ error: e.message }, { status: 400 });
    console.error('[jpa/plan] 실패', (e as Error).name);
    return NextResponse.json({ error: '계획 생성 중 오류가 발생했습니다.' }, { status: 500 });
  }
}
