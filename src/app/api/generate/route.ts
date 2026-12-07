import { NextResponse } from 'next/server';
import { generateReport, UnitNotFoundError } from '@/lib/analyzer/generate';
import { McpFailure } from '@/lib/mcp/diagnose';
import { loadEffectiveSettings } from '@/lib/settings/store';
import { loadMonthlySummary } from '@/lib/settings/usage';
import { loadLatestScan } from '@/lib/store/scanStore';
import { guardMutation, readJson } from '../_guard';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 300;

interface Body {
  unitId?: string;
  include?: string[];
  regenerate?: boolean;
  confirmOverBudget?: boolean;
}

/**
 * AI 전환 설계서 생성. 클라이언트 연결이 끊기거나 [중단]을 누르면 req.signal 이 MCP 호출까지 전파된다.
 * 캐시가 있으면(regenerate=false) 토큰을 쓰지 않고 캐시를 돌려준다.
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
      confirmOverBudget: body.confirmOverBudget === true,
      settings,
      signal: req.signal,
    });
    const usage = await loadMonthlySummary(settings.monthlyTokenBudget);
    if (out.kind === 'confirm') return NextResponse.json({ ...out, usage }, { status: 409 });
    return NextResponse.json({ ...out, usage });
  } catch (e) {
    if (e instanceof UnitNotFoundError) return NextResponse.json({ error: e.message }, { status: 404 });
    if (e instanceof McpFailure) {
      const status = e.code === 'aborted' ? 499 : 502;
      return NextResponse.json({ error: e.message, hint: e.hint, code: e.code, usage: await loadMonthlySummary(settings.monthlyTokenBudget) }, { status });
    }
    console.error('[generate] 실패', (e as Error).name);
    return NextResponse.json({ error: '설계서 생성 중 예기치 않은 오류가 발생했습니다.' }, { status: 500 });
  }
}
