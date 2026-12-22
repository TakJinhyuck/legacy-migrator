import { loadLatestScan } from '@/lib/store/scanStore';
import { planFromScan } from '@/lib/verification/planner';
import { VerificationInputError } from '@/lib/verification/store';
import { guardMutation, readJson } from '../../../_guard';
import { fail, ok } from '../../_util';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** 실행 전 확인 목록: 최근 스캔 + unitIds → 케이스 후보 (기대값은 추정, 위험 등급 미분류) */
export async function POST(req: Request) {
  const blocked = guardMutation(req);
  if (blocked) return blocked;
  const b = await readJson<{ unitIds?: unknown }>(req);
  try {
    const scan = await loadLatestScan();
    if (!scan) throw new VerificationInputError('스캔 결과가 없습니다. 대시보드에서 먼저 스캔해 주세요.');
    if (scan.schemaVersion !== 2) throw new VerificationInputError('구형 스캔 결과입니다. 대시보드에서 다시 스캔한 뒤 테스트를 계획해 주세요.');
    const unitIds = Array.isArray(b.unitIds) ? b.unitIds.filter((x): x is string => typeof x === 'string').slice(0, 200) : undefined;
    return ok({ root: scan.root, scannedAt: scan.scannedAt, ...planFromScan(scan, { unitIds }) });
  } catch (e) {
    return fail(e, '테스트 계획');
  }
}
