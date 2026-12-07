import { NextResponse } from 'next/server';
import { loadReport, missingSections } from '@/lib/analyzer/reportStore';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** 저장된 설계서 조회 (없으면 data: null) */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const report = await loadReport(decodeURIComponent(id));
  return NextResponse.json({ data: report ? { ...report, missing: missingSections(report.markdown) } : null });
}
