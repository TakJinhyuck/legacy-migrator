import { NextResponse } from 'next/server';
import { loadEffectiveSettings } from '@/lib/settings/store';
import { connectionStatus } from '@/lib/settings/status';
import { loadMonthlySummary } from '@/lib/settings/usage';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** 상단 바용: 연결 상태 + 이번 달 사용량 요약 (비밀값 없음) */
export async function GET() {
  const eff = await loadEffectiveSettings();
  return NextResponse.json({ status: connectionStatus(eff), usage: await loadMonthlySummary(eff.monthlyTokenBudget) });
}
