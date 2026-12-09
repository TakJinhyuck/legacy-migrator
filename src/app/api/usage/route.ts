import { NextResponse } from 'next/server';
import { loadMonthlySummary, loadUsage, monthKey, resetUsage } from '@/lib/settings/usage';
import { guardMutation } from '../_guard';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET() {
  const entries = await loadUsage();
  const key = monthKey(new Date());
  const recent = entries.filter((e) => monthKey(new Date(e.at)) === key).slice(-30).reverse();
  return NextResponse.json({ summary: await loadMonthlySummary(), recent });
}

/** [호출 기록 초기화] */
export async function DELETE(req: Request) {
  const blocked = guardMutation(req);
  if (blocked) return blocked;
  await resetUsage();
  return NextResponse.json({ summary: await loadMonthlySummary(), recent: [] });
}
