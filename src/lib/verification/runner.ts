/**
 * 실행기 — 파일 비교 / 기준 응답 재생(가짜 대상 송신기) / 개발 환경 어댑터(미설정 시 비활성).
 * 절대 주소를 요청에서 받지 않는다. 관리자가 등록한 대상 ID 와 허용 경로만 쓴다. 리디렉션은 따라가지 않는다.
 */
import { blockedResult, evaluateCase, gateCase, type SafetyEnv } from './engine';
import type { CaseResult, Observation, TestCase } from './types';

export type TargetKind = 'fake' | 'http';

export interface TargetDefinition {
  targetId: string;
  kind: TargetKind;
  /** fake | dev | test | prod | unknown — 운영·구분 불가면 실행 보류 */
  environment: 'fake' | 'dev' | 'test' | 'prod' | 'unknown';
  /** 허용 경로 접두사 */
  allowedPaths: string[];
  timeoutMs: number;
}

export interface TargetRequest {
  method: string;
  path: string;
  body?: unknown;
}

/** 가짜 대상 송신기 — 테스트·샘플에서 주입한다. signal 이 끊기면 중단해야 한다 */
export type FakeSender = (targetId: string, req: TargetRequest, signal: AbortSignal) => Promise<Observation>;

export class TargetUnavailableError extends Error {
  readonly status = 503;
  constructor(message: string) {
    super(message);
    this.name = 'TargetUnavailableError';
  }
}

export interface ExecuteDeps {
  targets: TargetDefinition[];
  sender?: FakeSender;
  env?: SafetyEnv;
  signal?: AbortSignal;
  now?: () => Date;
  version?: string;
}

function validatePath(t: TargetDefinition, p: string): string | null {
  if (/^[a-z][a-z0-9+.-]*:/i.test(p) || p.startsWith('//')) return '절대 주소는 받지 않습니다 — 등록된 대상 ID 와 경로만 사용';
  if (!p.startsWith('/') || p.includes('..') || /[\r\n]/.test(p)) return '경로 형식이 올바르지 않습니다';
  if (!t.allowedPaths.some((a) => p === a || p.startsWith(a.endsWith('/') ? a : `${a}/`) || p.startsWith(`${a}?`))) return `허용되지 않은 경로: ${p}`;
  return null;
}

/** 한 케이스 실행 + 판정. 대상 요청 수를 정확히 센다. */
export async function executeCase(tc: TestCase, deps: ExecuteDeps): Promise<CaseResult> {
  const now = deps.now ?? (() => new Date());
  if (deps.signal?.aborted) return blockedResult(tc, '실행 중지 — 이 케이스는 시작하지 않음', 'CANCELLED', now());
  const target = tc.target ? deps.targets.find((t) => t.targetId === tc.target!.targetId) : undefined;
  if (tc.target && !target) return blockedResult(tc, `등록되지 않은 대상 ID: ${tc.target.targetId}`);
  const gate = gateCase(tc, deps.env, target?.environment);
  if (!gate.allowed) return blockedResult(tc, gate.reason!);

  if (!tc.target) {
    // 파일 비교·샘플: 저장된 양쪽 응답
    return evaluateCase(tc, tc.baseline, tc.candidate, { now: now(), version: deps.version });
  }
  const bad = validatePath(target!, tc.target.request.path);
  if (bad) return blockedResult(tc, bad);
  if (target!.kind !== 'fake') return blockedResult(tc, '개발 환경 HTTP 어댑터는 사내 승인 연결이 설정되지 않아 비활성 (503)');
  if (!deps.sender) return blockedResult(tc, '가짜 송신기가 주입되지 않음');

  // AbortSignal.timeout 은 타이머가 unref 되어 프로세스 종료를 막지 못하므로 직접 관리한다
  const timeoutCtl = new AbortController();
  const timer = setTimeout(() => timeoutCtl.abort(new Error('timeout')), target!.timeoutMs);
  const timeout = timeoutCtl.signal;
  const signal = deps.signal ? AbortSignal.any([deps.signal, timeout]) : timeout;
  let candidate: Observation;
  let sent = 0;
  try {
    sent++;
    candidate = await Promise.race([
      deps.sender(target!.targetId, tc.target.request, signal),
      new Promise<never>((_, rej) => signal.addEventListener('abort', () => rej(signal.reason), { once: true })),
    ]);
    candidate = { ...candidate, origin: 'fake-http' };
    if (candidate.status !== undefined && candidate.status >= 300 && candidate.status < 400) {
      // 리디렉션은 따라가지 않고 Location 비교 대상으로만 둔다
    }
  } catch {
    clearTimeout(timer);
    if (deps.signal?.aborted) {
      const r = blockedResult(tc, '실행 중지 — 이미 보낸 요청의 실제 결과는 미확정', 'CANCELLED', now());
      return { ...r, targetRequests: sent };
    }
    candidate = { error: timeout.aborted ? { kind: 'timeout', message: `대상 응답 시간 초과 (${target!.timeoutMs}ms)` } : { kind: 'connection', message: '대상 연결 실패' }, origin: 'fake-http' };
  }
  clearTimeout(timer);
  return evaluateCase(tc, tc.baseline, candidate, { now: now(), version: deps.version, targetRequests: sent });
}
