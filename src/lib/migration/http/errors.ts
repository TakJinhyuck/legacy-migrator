/** 이관 API 오류 → HTTP 상태 (409 스냅샷·개정 충돌, 422 불가능한 설정, 400 입력 오류) */
import { ScanError } from '../../scanner';
import { StalePlanError } from '../jpa/analyze';
import { StaleRunError } from '../pipeline';
import { RevisionConflictError } from '../standards';
import { InputError } from './validate';

export class UnprocessableError extends Error {
  readonly status = 422;
}

export function errorResponse(e: unknown, where: string): { status: number; body: Record<string, unknown> } {
  if (e instanceof InputError || e instanceof ScanError) return { status: 400, body: { error: e.message } };
  if (e instanceof UnprocessableError) return { status: 422, body: { error: e.message } };
  if (e instanceof StaleRunError) return { status: 409, body: { error: e.message, code: e.code, changed: e.changed, hint: '[전체 분석]을 다시 실행해 주세요.' } };
  if (e instanceof StalePlanError) return { status: 409, body: { error: e.message, code: 'STALE_PLAN' } };
  if (e instanceof RevisionConflictError) return { status: 409, body: { error: e.message, code: e.code } };
  console.error(`[${where}] 실패`, (e as Error)?.name);
  return { status: 500, body: { error: `${where} 중 오류가 발생했습니다: ${(e as Error)?.message ?? ''}`.slice(0, 300) } };
}
