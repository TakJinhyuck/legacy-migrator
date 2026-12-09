/**
 * AI 연결 분기: none(정적 분석 전용) / agent(사내 Agent API, REST) / mock(시연용 예시 설계서).
 * none 상태에서도 1단계 정적 분석과 프롬프트 복사는 이 모듈 없이 100% 동작한다.
 */
import { createAgentBackend, type AgentBackend } from './agent/client';
import { AiFailure, diagnoseError } from './ai/diagnose';
import { createMockBackend, type MockBackend } from './ai/mock';
import type { GenerateOutput, LlmBackend } from './ai/types';
import type { EffectiveSettings } from './settings/store';

export { AiFailure } from './ai/diagnose';

export interface LlmGenerateOptions {
  signal?: AbortSignal;
  /** 테스트용 백엔드 주입 */
  backend?: LlmBackend;
}

export function isConfigured(s: Pick<EffectiveSettings, 'llmProvider'>): boolean {
  return s.llmProvider !== 'none';
}

export function agentBackendFor(s: EffectiveSettings, opts: { fetch?: typeof fetch } = {}): AgentBackend {
  return createAgentBackend(
    {
      baseUrl: s.agentUrl,
      clientId: s.agentClientId,
      clientSecret: s.agentClientSecret,
      user: s.agentUser,
      tokenPath: s.agentTokenPath || undefined,
      chatPath: s.agentChatPath || undefined,
      timeoutMs: s.agentTimeoutMs,
    },
    opts,
  );
}

/** 연결 방식별 프롬프트 최대 글자 수 (0 = 제한 없음) */
export function promptLimitFor(s: Pick<EffectiveSettings, 'llmProvider' | 'agentMaxPromptChars'>): number {
  return s.llmProvider === 'agent' ? s.agentMaxPromptChars : 0;
}

/** 호출 기록(usage.json)에 남길 연결 방식 이름 */
export function providerLabel(s: Pick<EffectiveSettings, 'llmProvider'>): string {
  return s.llmProvider;
}

export async function generate(prompt: string, s: EffectiveSettings, opts: LlmGenerateOptions = {}): Promise<GenerateOutput> {
  if (s.llmProvider === 'none') {
    throw new AiFailure('unknown', 'AI 가 연결되어 있지 않습니다.', '[설정]에서 사내 Agent API 를 연결하거나, [분석 프롬프트 복사]로 사내 AI 채팅을 이용해 주세요.');
  }
  const backend = opts.backend ?? (s.llmProvider === 'agent' ? agentBackendFor(s) : createMockBackend());
  return backend.generate(prompt, { signal: opts.signal });
}

export interface ConnectionTestResult {
  ok: boolean;
  /** 한국어 결과 문구 */
  message: string;
  hint?: string;
  code?: string;
  mode?: 'mock' | 'agent';
  elapsedMs: number;
}

export async function testConnection(
  s: EffectiveSettings,
  opts: { signal?: AbortSignal; agentBackend?: AgentBackend; mockBackend?: MockBackend } = {},
): Promise<ConnectionTestResult> {
  const started = Date.now();
  const done = (r: Omit<ConnectionTestResult, 'elapsedMs'>): ConnectionTestResult => ({ ...r, elapsedMs: Date.now() - started });
  try {
    if (s.llmProvider === 'none') {
      return done({ ok: false, message: '연결 방식이 "연결 안 함(정적 분석 전용)"으로 설정되어 있습니다.', hint: '연결 방식을 사내 Agent API 로 바꾼 뒤 테스트해 주세요.' });
    }
    if (s.llmProvider === 'mock') {
      await (opts.mockBackend ?? createMockBackend()).ping(opts.signal);
      return done({ ok: true, mode: 'mock', message: 'Mock 연결 성공 (사내망에는 접속하지 않았습니다)', hint: 'Mock 은 AI 분석이 아니라 정적 분석 결과로 만든 예시 설계서를 돌려줍니다.' });
    }
    const agent = opts.agentBackend ?? agentBackendFor(s);
    await agent.checkAuth(opts.signal);
    return done({
      ok: true,
      mode: 'agent',
      message: '사내 Agent API 인증 성공 — 토큰을 발급받았습니다.',
      hint: '연결 테스트는 AI 를 호출하지 않습니다. Agent 호출 경로는 첫 설계서 생성 때 확인됩니다.',
    });
  } catch (e) {
    const f = e instanceof AiFailure ? e : diagnoseError(e, [s.agentClientSecret], opts.signal);
    return done({ ok: false, code: f.code, message: f.message, hint: f.hint });
  }
}
