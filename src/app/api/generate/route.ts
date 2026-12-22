import { NextResponse } from 'next/server';
import { generateReport, UnitNotFoundError } from '@/lib/analyzer/generate';
import { AiFailure } from '@/lib/ai/diagnose';
import { ScanOutdatedError, SourceChangedError } from '@/lib/analyzer/reportScope';
import { loadEffectiveSettings } from '@/lib/settings/store';
import { loadMonthlySummary } from '@/lib/settings/usage';
import { loadLatestScan } from '@/lib/store/scanStore';
import { guardMutation, readJson } from '../_guard';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
// 그룹 분석은 AI 를 여러 번 부르므로 넉넉히 잡는다
export const maxDuration = 900;

interface Body {
  unitId?: string;
  include?: string[];
  regenerate?: boolean;
  /** 길이 제한을 넘을 때: fit(줄여서 1번 호출) / group(그룹으로 나눠 여러 번 호출) */
  mode?: string;
}

/**
 * AI 전환 설계서 생성. 클라이언트 연결이 끊기거나 [중단]을 누르면 req.signal 이 AI 호출까지 전파된다.
 * 캐시가 있으면(regenerate=false) AI 를 호출하지 않고 캐시를 돌려준다.
 */
export async function POST(req: Request) {
  const blocked = guardMutation(req);
  if (blocked) return blocked;
  const body = await readJson<Body>(req);
  if (!body.unitId || typeof body.unitId !== 'string') return NextResponse.json({ error: '분석 대상(unitId)이 필요합니다.' }, { status: 400 });
  const scan = await loadLatestScan();
  if (!scan) return NextResponse.json({ error: '스캔 결과가 없습니다. 대시보드에서 먼저 스캔을 실행해 주세요.' }, { status: 400 });
  const settings = await loadEffectiveSettings();

  try {
    const out = await generateReport({
      scan,
      unitId: body.unitId,
      include: Array.isArray(body.include) ? body.include.filter((x) => typeof x === 'string') : undefined,
      regenerate: body.regenerate === true,
      mode: body.mode === 'group' ? 'group' : 'fit',
      settings,
      signal: req.signal,
    });
    return NextResponse.json({ ...out, usage: await loadMonthlySummary() });
  } catch (e) {
    if (e instanceof UnitNotFoundError) return NextResponse.json({ error: e.message }, { status: 404 });
    // 원본이 스캔 이후 바뀌었거나 구형 스캔이면 AI 로 보내지 않는다 (자동 재호출도 하지 않음)
    if (e instanceof SourceChangedError || e instanceof ScanOutdatedError) return NextResponse.json({ error: e.message, code: e.code, hint: '대시보드에서 다시 스캔한 뒤 [설계서 생성]을 눌러 주세요.' }, { status: 409 });
    if (e instanceof AiFailure) {
      const status = e.code === 'aborted' ? 499 : 502;
      return NextResponse.json({ error: e.message, hint: e.hint, code: e.code, usage: await loadMonthlySummary() }, { status });
    }
    console.error('[generate] 실패', (e as Error).name);
    return NextResponse.json({ error: '설계서 생성 중 예기치 않은 오류가 발생했습니다.' }, { status: 500 });
  }
}
