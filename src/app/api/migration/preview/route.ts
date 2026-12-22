import { NextResponse } from 'next/server';
import { errorResponse } from '@/lib/migration/http/errors';
import { assertRunFresh, loadRun } from '@/lib/migration/pipeline';
import { guardMutation, readJson } from '../../_guard';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** 변경 미리보기: { runId, group?, file? } → diff·호출자·사라지는 조건, 생성 파일 내용. 입력 트리가 바뀌었으면 409 */
export async function POST(req: Request) {
  const blocked = guardMutation(req);
  if (blocked) return blocked;
  const body = await readJson<{ runId?: unknown; group?: unknown; file?: unknown }>(req);
  try {
    const run = typeof body.runId === 'string' ? await loadRun(body.runId) : null;
    if (!run) return NextResponse.json({ error: '실행 결과를 찾을 수 없습니다. 다시 분석해 주세요.' }, { status: 404 });
    await assertRunFresh(run);
    const patches = run.recipes.patches.filter((p) => (typeof body.group !== 'string' || p.group === body.group) && (typeof body.file !== 'string' || p.file === body.file));
    const records = run.recipes.records.filter((r) => (typeof body.group !== 'string' || r.group === body.group) && (typeof body.file !== 'string' || r.file === body.file));
    const generated = [...run.gradle.files.map((f) => ({ path: `target-preview/${f.path}`, content: f.content })), ...run.jpa.files.map((f) => ({ path: f.path.endsWith('.java') ? `target-preview/${f.path}` : `jpa/${f.path}`, content: f.content }))];
    return NextResponse.json({ data: { runId: run.runId, inputHash: run.inputHash, patches, records, generated } });
  } catch (e) {
    const r = errorResponse(e, '미리보기');
    return NextResponse.json(r.body, { status: r.status });
  }
}
