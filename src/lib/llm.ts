/**
 * AI 연결 분기: none(정적 분석 전용) / mcp(사내 MCP: mock|live) / agent(사내 Agent API, REST).
 * none 상태에서도 1단계 정적 분석과 프롬프트 복사는 이 모듈 없이 100% 동작한다.
 */
import { createAgentBackend, type AgentBackend } from './agent/client';
import { createLiveBackend } from './mcp/client';
import { loadMcpConfig, type McpConfig } from './mcp/config';
import { diagnoseError, failure, McpFailure } from './mcp/diagnose';
import { createMockBackend } from './mcp/mock';
import type { GenerateOutput, LlmBackend, McpBackend, McpToolInfo } from './mcp/types';
import type { EffectiveSettings } from './settings/store';

export { McpFailure } from './mcp/diagnose';

export interface LlmGenerateOptions {
  signal?: AbortSignal;
  maxTokens?: number;
  mcpConfig?: McpConfig;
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

export function backendFor(s: EffectiveSettings, cfg: McpConfig): McpBackend {
  return s.mcpMode === 'live' ? createLiveBackend({ mcpUrl: s.mcpUrl, mcpToken: s.mcpToken, mcpUserId: s.mcpUserId }, cfg) : createMockBackend();
}

/** 호출 기록(usage.json)에 남길 연결 방식 이름 */
export function providerLabel(s: Pick<EffectiveSettings, 'llmProvider' | 'mcpMode'>): string {
  return s.llmProvider === 'agent' ? 'agent' : `mcp-${s.mcpMode}`;
}

export async function generate(prompt: string, s: EffectiveSettings, opts: LlmGenerateOptions = {}): Promise<GenerateOutput> {
  if (s.llmProvider === 'none') {
    throw new McpFailure('unknown', 'AI 가 연결되어 있지 않습니다.', '[설정]에서 사내 MCP 또는 사내 Agent API 를 연결하거나, [분석 프롬프트 복사]로 사내 AI 채팅을 이용해 주세요.');
  }
  // 사내 Agent API 는 출력 길이 인자가 없다 → maxTokens 는 무시된다
  const backend = opts.backend ?? (s.llmProvider === 'agent' ? agentBackendFor(s) : backendFor(s, opts.mcpConfig ?? loadMcpConfig()));
  return backend.generate(prompt, { signal: opts.signal, maxTokens: opts.maxTokens });
}

export interface ConnectionTestResult {
  ok: boolean;
  /** 한국어 결과 문구 */
  message: string;
  hint?: string;
  code?: string;
  mode?: 'mock' | 'live' | 'agent';
  tools?: McpToolInfo[];
  hasGenerateTool?: boolean;
  elapsedMs: number;
}

export async function testConnection(
  s: EffectiveSettings,
  opts: { signal?: AbortSignal; mcpConfig?: McpConfig; backend?: McpBackend; agentBackend?: AgentBackend } = {},
): Promise<ConnectionTestResult> {
  const started = Date.now();
  const done = (r: Omit<ConnectionTestResult, 'elapsedMs'>): ConnectionTestResult => ({ ...r, elapsedMs: Date.now() - started });
  try {
    if (s.llmProvider === 'none') {
      return done({ ok: false, message: '연결 방식이 "연결 안 함(정적 분석 전용)"으로 설정되어 있습니다.', hint: '연결 방식을 사내 MCP 또는 사내 Agent API 로 바꾼 뒤 테스트해 주세요.' });
    }
    if (s.llmProvider === 'agent') {
      const agent = opts.agentBackend ?? agentBackendFor(s);
      await agent.checkAuth(opts.signal);
      return done({
        ok: true,
        mode: 'agent',
        message: '사내 Agent API 인증 성공 — 토큰을 발급받았습니다.',
        hint: '연결 테스트는 AI 를 호출하지 않습니다. Agent 호출 경로는 첫 설계서 생성 때 확인됩니다.',
      });
    }
    const cfg = opts.mcpConfig ?? loadMcpConfig();
    const backend = opts.backend ?? backendFor(s, cfg);
    const tools = await backend.listTools(opts.signal);
    const needTool = cfg.roles.llm_generate.tool;
    const has = tools.some((t) => t.name === needTool);
    if (!has) {
      const f = failure('no_tool', `필요한 도구: ${needTool}, 서버 도구: ${tools.map((t) => t.name).join(', ') || '없음'}`);
      return done({ ok: false, code: f.code, message: f.message, hint: f.hint, mode: backend.mode, tools, hasGenerateTool: false });
    }
    return done({
      ok: true,
      mode: backend.mode,
      message: backend.mode === 'mock' ? `Mock 연결 성공 — 도구 ${tools.length}개 (사내망에는 접속하지 않았습니다)` : `사내 MCP 연결 성공 — 도구 ${tools.length}개, ${needTool} 사용 가능`,
      tools,
      hasGenerateTool: true,
    });
  } catch (e) {
    const f = e instanceof McpFailure ? e : diagnoseError(e, [s.mcpToken, s.agentClientSecret], opts.signal);
    return done({ ok: false, code: f.code, message: f.message, hint: f.hint });
  }
}
