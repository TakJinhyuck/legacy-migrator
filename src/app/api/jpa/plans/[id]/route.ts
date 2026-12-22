import { NextResponse } from 'next/server';
import { loadPlan } from '@/lib/migration/jpa/analyze';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** 저장된 계획 조회 — 생성 파일별 코드·원본 근거·보류 사유 (AI 호출 없음) */
export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const stored = await loadPlan(id);
  if (!stored) return NextResponse.json({ error: '계획을 찾을 수 없습니다.' }, { status: 404 });
  return NextResponse.json({ data: stored });
}
