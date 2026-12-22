import { NextResponse } from 'next/server';
import { lookupReports } from '@/lib/analyzer/reportScope';
import { missingSections } from '@/lib/analyzer/reportStore';
import { providerLabel } from '@/lib/llm';
import { loadEffectiveSettings } from '@/lib/settings/store';
import { loadLatestScan } from '@/lib/store/scanStore';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * 저장된 설계서 조회 (AI 호출 없음).
 * data = 현재 프로젝트·원본·조건과 정확히 일치하는 설계서만. 과거 결과(history)와 구형 출처 미확인 파일(legacy)은 별도로 알려 주고 자동 재사용하지 않는다.
 */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const unitId = decodeURIComponent(id);
  const scan = await loadLatestScan();
  if (!scan) return NextResponse.json({ data: null, history: [], legacy: null });
  const settings = await loadEffectiveSettings();
  const r = await lookupReports(scan, unitId, providerLabel(settings));
  return NextResponse.json({
    data: r.current ? { ...r.current, missing: missingSections(r.current.markdown) } : null,
    history: r.history.map((h) => ({ revision: h.revision, updatedAt: h.updatedAt, provider: h.manifest?.provider, mode: h.manifest?.mode })),
    legacy: r.legacy ? { updatedAt: r.legacy.updatedAt } : null,
    blocked: r.blocked ?? null,
  });
}
