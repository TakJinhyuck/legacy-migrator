/**
 * 배포판 mcp.config.json (사내 공통 기본값) 로더와 헤더 템플릿 치환.
 * 개인 토큰/계정은 이 파일에 절대 넣지 않는다 — ${MCP_TOKEN}, ${MCP_USER_ID} 자리표시자만 사용.
 */
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

export interface McpRoleConfig {
  /** 호출할 MCP 도구 이름 */
  tool: string;
  /** 프롬프트를 넘길 인자 이름 */
  promptArg: string;
  /** 최대 출력 토큰 인자 이름(선택) */
  maxTokensArg?: string;
  timeoutMs: number;
}

export interface McpConfig {
  defaultUrl: string;
  headers: Record<string, string>;
  roles: { llm_generate: McpRoleConfig };
}

export const DEFAULT_TIMEOUT_MS = 120000;

export const DEFAULT_MCP_CONFIG: McpConfig = {
  defaultUrl: 'https://mcp.example.internal/mcp',
  headers: { Authorization: 'Bearer ${MCP_TOKEN}' },
  roles: { llm_generate: { tool: 'llm_generate', promptArg: 'prompt', maxTokensArg: 'maxTokens', timeoutMs: DEFAULT_TIMEOUT_MS } },
};

export function mergeMcpConfig(partial: Partial<McpConfig> | undefined): McpConfig {
  const p = partial ?? {};
  const role = { ...DEFAULT_MCP_CONFIG.roles.llm_generate, ...(p.roles?.llm_generate ?? {}) };
  if (!Number.isFinite(role.timeoutMs) || role.timeoutMs <= 0) role.timeoutMs = DEFAULT_TIMEOUT_MS;
  return {
    defaultUrl: typeof p.defaultUrl === 'string' && p.defaultUrl.trim() ? p.defaultUrl.trim() : DEFAULT_MCP_CONFIG.defaultUrl,
    headers: p.headers && typeof p.headers === 'object' ? { ...p.headers } : { ...DEFAULT_MCP_CONFIG.headers },
    roles: { llm_generate: role },
  };
}

export function loadMcpConfig(baseDir: string = process.cwd()): McpConfig {
  const file = path.join(baseDir, 'mcp.config.json');
  if (!existsSync(file)) return mergeMcpConfig(undefined);
  try {
    return mergeMcpConfig(JSON.parse(readFileSync(file, 'utf8')));
  } catch {
    return mergeMcpConfig(undefined);
  }
}

/**
 * 헤더 템플릿 치환. 값이 없어 치환할 수 없는 변수가 들어 있는 헤더는 아예 보내지 않는다
 * (예: 사번이 비어 있으면 X-User-Id 헤더 생략, "Bearer " 만 보내는 사고 방지).
 */
export function renderHeaders(template: Record<string, string>, vars: { MCP_TOKEN: string; MCP_USER_ID: string }): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(template)) {
    let missing = false;
    const rendered = v.replace(/\$\{(MCP_TOKEN|MCP_USER_ID)\}/g, (_, name: 'MCP_TOKEN' | 'MCP_USER_ID') => {
      const val = vars[name];
      if (!val) missing = true;
      return val;
    });
    if (!missing) out[k] = rendered;
  }
  return out;
}
