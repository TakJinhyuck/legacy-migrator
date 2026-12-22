import { NextResponse } from 'next/server';
import { analyzeScan, analyzeUploads, saveAnalysis } from '@/lib/migration/jpa/analyze';
import { InputError, parseUploads } from '@/lib/migration/http/validate';
import { loadLatestScan } from '@/lib/store/scanStore';
import { guardMutation, readJson } from '../../_guard';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * Mapper XML·DDL·Java 분석 (로컬 코드, AI 호출 0회).
 * 본문: { files: [{name, content, encoding?, role?}] } 또는 { fromScan: true, files: [DDL·Entity] }
 */
export async function POST(req: Request) {
  const blocked = guardMutation(req);
  if (blocked) return blocked;
  const body = await readJson<{ files?: unknown; fromScan?: boolean }>(req);
  try {
    const files = parseUploads(body.files);
    let analysis;
    if (body.fromScan === true) {
      const scan = await loadLatestScan();
      if (!scan) return NextResponse.json({ error: '스캔 결과가 없습니다. 대시보드에서 먼저 스캔해 주세요.' }, { status: 400 });
      analysis = analyzeScan(scan, files);
    } else {
      if (!files.length) return NextResponse.json({ error: 'Mapper XML 파일을 하나 이상 추가해 주세요.' }, { status: 400 });
      analysis = analyzeUploads(files);
    }
    await saveAnalysis(analysis);
    return NextResponse.json({
      data: {
        analysisId: analysis.analysisId,
        files: analysis.files,
        warnings: analysis.warnings,
        statements: analysis.input.statements.length,
        tables: { target: analysis.input.targetDdl.map((t) => t.name), source: analysis.input.sourceDdl.map((t) => t.name) },
        existingEntities: (analysis.input.existingEntities ?? []).map((e) => e.className),
      },
    });
  } catch (e) {
    if (e instanceof InputError) return NextResponse.json({ error: e.message }, { status: 400 });
    console.error('[jpa/analyze] 실패', (e as Error).name);
    return NextResponse.json({ error: '분석 중 오류가 발생했습니다.' }, { status: 500 });
  }
}
