import { NextResponse } from 'next/server';
import { findProject } from '@/lib/migration/projects';
import { NotFoundError } from '@/lib/verification/store';
import { isSampleProject, loadSampleTargets, sampleSender } from '@/lib/verification/sample';
import type { CenterDeps } from '@/lib/verification/center';

/** 오류 → 상태: 입력 422, 위험 작업 거부 403, 다른 프로젝트 객체 404, 기준 변경 409, 실제 연결 미설정 503 */
export function fail(e: unknown, label: string): NextResponse {
  const err = e as Error & { status?: number; code?: string };
  const status = typeof err.status === 'number' && [400, 403, 404, 409, 422, 503].includes(err.status) ? err.status : 500;
  if (status === 500) console.error(`[verification/${label}] 실패`, err.name);
  return NextResponse.json({ error: status === 500 ? `${label} 중 오류가 발생했습니다.` : err.message, code: err.code }, { status });
}

export async function requireProject(projectId: unknown): Promise<string> {
  if (typeof projectId !== 'string' || !(await findProject(projectId))) throw new NotFoundError('프로젝트를 찾을 수 없습니다.');
  return projectId;
}

/** 실행 의존성 — 샘플 프로젝트만 가짜 송신기. 그 외 HTTP 대상은 사내 승인 연결 미설정(비활성) */
export async function runDepsFor(projectId: string): Promise<CenterDeps> {
  if (await isSampleProject(projectId)) return { targets: loadSampleTargets(), sender: sampleSender };
  return { targets: [] };
}

export const ok = (data: unknown, status = 200) => NextResponse.json({ data }, { status });
