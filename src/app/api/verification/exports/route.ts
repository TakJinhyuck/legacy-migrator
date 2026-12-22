import path from 'node:path';
import { countAnalyses } from '@/lib/verification/ai';
import { runOverview } from '@/lib/verification/center';
import { EXPORT_FORMATS, writeExport, type ExportFormat } from '@/lib/verification/export';
import { isSampleProject, sampleDir } from '@/lib/verification/sample';
import { assertSafeId, loadSuite, NotFoundError, VerificationInputError } from '@/lib/verification/store';
import { guardMutation, readJson } from '../../_guard';
import { fail, ok, requireProject } from '../_util';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** 실행 ID + 허용 형식 → 로컬 산출물 (사용자 데이터 홈 exports/) + ZIP */
export async function POST(req: Request) {
  const blocked = guardMutation(req);
  if (blocked) return blocked;
  const b = await readJson<{ projectId?: unknown; runId?: unknown; formats?: unknown }>(req);
  try {
    const projectId = await requireProject(b.projectId);
    const formats = (Array.isArray(b.formats) ? b.formats : ['markdown', 'csv', 'html', 'junit']).filter((f): f is ExportFormat => EXPORT_FORMATS.includes(f as ExportFormat));
    if (!formats.length) throw new VerificationInputError(`형식은 ${EXPORT_FORMATS.join(', ')} 중에서 고릅니다.`);
    const ov = await runOverview(projectId, assertSafeId(b.runId, 'runId'));
    const suite = await loadSuite(projectId, ov.manifest.suiteId, ov.manifest.suiteRevision);
    if (!suite) throw new NotFoundError('묶음을 찾을 수 없습니다.');
    const targetRoot = (await isSampleProject(projectId)) ? path.resolve(sampleDir(), '../../migration/member-cloud') : null;
    const out = await writeExport({ manifest: ov.manifest, suite, results: ov.results, summary: ov.manifest.summary ?? ov.effectiveSummary, aiAnalyses: await countAnalyses(projectId) }, formats, { targetRoot });
    return ok({ exportId: out.exportId, dir: out.dir, files: out.files, junit: out.junit ? { stages: out.junit.stages, regressionBasis: out.junit.regressionBasis, template: out.junit.build.template } : null, zipBase64: out.zip.toString('base64') });
  } catch (e) {
    return fail(e, '내보내기');
  }
}
