import { NextResponse } from 'next/server';
import { loadEffectiveSettings } from '@/lib/settings/store';
import { loadMonthlySummary, loadUsage, monthKey, resetUsage } from '@/lib/settings/usage';
import { guardMutation } from '../_guard';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET() {
  const eff = await loadEffectiveSettings();
  const entries = await loadUsage();
  const key = monthKey(new Date());
  const recent = entries.filter((e) => monthKey(new Date(e.at)) === key).slice(-30).reverse();
  return NextResponse.json({ summary: await loadMonthlySummary(eff.monthlyTokenBudget), recent });
}

/** [사용 기록 초기화] */
export async function DELETE(req: Request) {
  const blocked = guardMutation(req);
  if (blocked) return blocked;
  await resetUsage();
  const eff = await loadEffectiveSettings();
  return NextResponse.json({ summary: await loadMonthlySummary(eff.monthlyTokenBudget), recent: [] });
}
