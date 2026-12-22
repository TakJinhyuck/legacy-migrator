import { NextResponse } from 'next/server';
import { toDashboardData } from '@/lib/analyzer/dashboard';
import { safeJpaView } from '@/lib/migration/jpa/fromScan';
import { PathInputError, resolveScanRoot } from '@/lib/paths';
import { scanProject, ScanError } from '@/lib/scanner';
import { loadLatestScan, saveScan } from '@/lib/store/scanStore';
import { guardMutation } from '../_guard';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** 마지막 스캔 결과 */
export async function GET() {
  const scan = await loadLatestScan();
  return NextResponse.json({ data: scan ? toDashboardData(scan, await safeJpaView(scan)) : null });
}

/** 스캔 실행: { root: string } */
export async function POST(req: Request) {
  const blocked = guardMutation(req);
  if (blocked) return blocked;
  let body: { root?: string } = {};
  try {
    body = await req.json();
  } catch {
    /* 빈 본문 허용 */
  }
  try {
    const root = resolveScanRoot(body.root ?? './fixtures/sample-legacy');
    const result = await scanProject(root);
    await saveScan(result);
    return NextResponse.json({ data: toDashboardData(result, await safeJpaView(result)) });
  } catch (e) {
    if (e instanceof PathInputError || e instanceof ScanError) {
      return NextResponse.json({ error: e.message }, { status: 400 });
    }
    console.error('[scan] 실패', e);
    return NextResponse.json({ error: `스캔 중 오류가 발생했습니다: ${(e as Error).message}` }, { status: 500 });
  }
}
