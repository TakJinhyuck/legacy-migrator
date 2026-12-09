/**
 * stdio MCP 서버 조립 — 설정 → 토큰 공급자 → API 클라이언트 → Server(ListTools / CallTool).
 * Transport 연결은 진입점(scripts/mcp-server.ts)이 담당해 테스트에서는 InMemory 등으로 바꿔 끼울 수 있다.
 */
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { createApiClient } from './api';
import type { ServerConfig } from './env';
import { createTokenProvider, type TokenProvider } from './token';
import { callTool, TOOL_DEFINITIONS } from './tools';

export const SERVER_INFO = { name: 'legacy-migrator', version: '0.1.0' };

export interface CreateServerOptions {
  /** 테스트용 fetch 주입 (토큰 발급·API 호출 모두) */
  fetch?: typeof fetch;
}

export function createTokenProviderFor(cfg: ServerConfig, fetchImpl?: typeof fetch): TokenProvider | null {
  if (!cfg.authEnabled) return null;
  return createTokenProvider({ tokenUrl: cfg.tokenUrl, clientId: cfg.clientId, clientSecret: cfg.clientSecret, fetch: fetchImpl });
}

export function createMcpServer(cfg: ServerConfig, opts: CreateServerOptions = {}): Server {
  const tokens = createTokenProviderFor(cfg, opts.fetch);
  const api = createApiClient({ baseUrl: cfg.apiBaseUrl, tokens, timeoutMs: cfg.requestTimeoutMs, fetch: opts.fetch });

  const server = new Server(SERVER_INFO, {
    capabilities: { tools: {} },
    instructions:
      'legacy-migrator: Java 1.6 + Oracle + MyBatis 레거시를 정적 분석해 Spring Boot + MySQL 전환 설계서를 만듭니다. 순서: scan_project → list_units → get_report(무료) / generate_report(토큰 사용, 캐시 우선).',
  });

  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: TOOL_DEFINITIONS }));

  server.setRequestHandler(CallToolRequestSchema, async (request, extra) => {
    const { name, arguments: args } = request.params;
    return callTool(name, args, { api, signal: extra.signal, generateTimeoutMs: cfg.generateTimeoutMs });
  });

  return server;
}
