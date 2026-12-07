/**
 * LLM 연결 분기: none / mcp(mock|live) / ollama.
 * none 상태에서도 1단계 정적 분석과 프롬프트 복사는 이 모듈 없이 100% 동작한다.
 */
import { createLiveBackend } from './mcp/client';
import { loadMcpConfig, type McpConfig } from './mcp/config';
import { diagnoseError, failure, McpFailure } from './mcp/diagnose';
import { createMockBackend } from './mcp/mock';
import type { GenerateOutput, McpBackend, McpToolInfo } from './mcp/types';
import type { EffectiveSettings } from './settings/store';

export { McpFailure } from './mcp/diagnose';

export interface LlmGenerateOptions {
  signal?: AbortSignal;
  maxTokens?: number;
  mcpConfig?: McpConfig;
  /** 테스트용 백엔드 주입 */
  backend?: McpBackend;
}

export function isConfigured(s: Pick<EffectiveSettings, 'llmProvider'>): boolean {
  return s.llmProvider !== 'none';
}

export function backendFor(s: EffectiveSettings, cfg: McpConfig): McpBackend {
  return s.mcpMode === 'live' ? createLiveBackend({ mcpUrl: s.mcpUrl, mcpToken: s.mcpToken, mcpUserId: s.mcpUserId }, cfg) : createMockBackend();
}

async function ollamaFetch(s: EffectiveSettings, path: string, init: RequestInit, signal?: AbortSignal, timeoutMs = 120000): Promise<Response> {
  let base: URL;
  try {
    base = new URL(s.ollamaUrl);
  } catch {
    throw failure('bad_url');
  }
  const timeout = AbortSignal.timeout(timeoutMs);
  const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
  try {
    return await fetch(new URL(path, base), { ...init, signal: combined });
  } catch (e) {
    throw diagnoseError(e, [], signal);
  }
}

export async function generate(prompt: string, s: EffectiveSettings, opts: LlmGenerateOptions = {}): Promise<GenerateOutput> {
  if (s.llmProvider === 'none') {
    throw new McpFailure('unknown', 'AI 가 연결되어 있지 않습니다.', '[설정]에서 연결 방식을 선택하거나, [분석 프롬프트 복사]로 사내 AI 채팅을 이용해 주세요.');
  }
  if (s.llmProvider === 'ollama') {
    const res = await ollamaFetch(
      s,
      '/api/generate',
      { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ model: s.ollamaModel, prompt, stream: false, ...(opts.maxTokens ? { options: { num_predict: opts.maxTokens } } : {}) }) },
      opts.signal,
    );
    if (!res.ok) throw diagnoseError({ code: res.status, message: `HTTP ${res.status}` }, [], opts.signal);
    const json = (await res.json()) as { response?: string; prompt_eval_count?: number; eval_count?: number };
    if (!json.response?.trim()) throw failure('empty');
    const usage = typeof json.prompt_eval_count === 'number' && typeof json.eval_count === 'number' ? { inputTokens: json.prompt_eval_count, outputTokens: json.eval_count } : undefined;
    return { text: json.response.trim(), usage };
  }
  const cfg = opts.mcpConfig ?? loadMcpConfig();
  const backend = opts.backend ?? backendFor(s, cfg);
  return backend.generate(prompt, { signal: opts.signal, maxTokens: opts.maxTokens });
}

export interface ConnectionTestResult {
  ok: boolean;
  /** 한국어 결과 문구 */
  message: string;
  hint?: string;
  code?: string;
  mode?: 'mock' | 'live' | 'ollama';
  tools?: McpToolInfo[];
  hasGenerateTool?: boolean;
  elapsedMs: number;
}

export async function testConnection(s: EffectiveSettings, opts: { signal?: AbortSignal; mcpConfig?: McpConfig; backend?: McpBackend } = {}): Promise<ConnectionTestResult> {
  const started = Date.now();
  const done = (r: Omit<ConnectionTestResult, 'elapsedMs'>): ConnectionTestResult => ({ ...r, elapsedMs: Date.now() - started });
  try {
    if (s.llmProvider === 'none') {
      return done({ ok: false, message: '연결 방식이 "연결 안 함(정적 분석 전용)"으로 설정되어 있습니다.', hint: '연결 방식을 MCP 또는 Ollama 로 바꾼 뒤 테스트해 주세요.' });
    }
    if (s.llmProvider === 'ollama') {
      const res = await ollamaFetch(s, '/api/tags', { method: 'GET' }, opts.signal, 10000);
      if (!res.ok) throw diagnoseError({ code: res.status, message: `HTTP ${res.status}` }, [], opts.signal);
      const json = (await res.json()) as { models?: { name: string }[] };
      const names = (json.models ?? []).map((m) => m.name);
      const has = names.some((n) => n === s.ollamaModel || n.startsWith(`${s.ollamaModel}:`));
      return done({
        ok: has,
        mode: 'ollama',
        message: has ? `Ollama 연결 성공 — 모델 ${s.ollamaModel} 사용 가능` : `Ollama 에는 연결되었지만 모델 "${s.ollamaModel}" 이(가) 없습니다.`,
        hint: has ? undefined : `설치된 모델: ${names.join(', ') || '없음'}. 모델 이름을 바꾸거나 ollama pull 로 내려받아 주세요.`,
        tools: names.map((name) => ({ name })),
        hasGenerateTool: has,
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
    const f = e instanceof McpFailure ? e : diagnoseError(e, [s.mcpToken], opts.signal);
    return done({ ok: false, code: f.code, message: f.message, hint: f.hint });
  }
}
