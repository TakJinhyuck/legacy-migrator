import { NextResponse } from 'next/server';
import { runSummary } from '@/lib/migration/http/summary';
import { loadRun } from '@/lib/migration/pipeline';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** 저장된 실행 요약 조회 (AI 호출 없음) */
export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const run = await loadRun(id);
  if (!run) return NextResponse.json({ error: '실행 결과를 찾을 수 없습니다.' }, { status: 404 });
  return NextResponse.json({ data: runSummary(run) });
}
