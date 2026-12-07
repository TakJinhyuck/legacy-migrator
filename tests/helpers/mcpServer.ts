/**
 * 테스트용 로컬 MCP 서버 (Streamable HTTP, stateless).
 * 받은 헤더를 기록해 개인 토큰/사번 치환이 올바른지 검증하는 데 쓴다.
 */
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';

export const GOOD_TOKEN = 'good-token-ABCD1234';

export interface TestServerOptions {
  tools?: string[];
  /** llm_generate 호출 시 지연(ms). 서버는 취소 신호를 받으면 즉시 끝낸다. */
  generateDelayMs?: number;
  generateIsError?: boolean;
  /** 응답 _meta 에 usage 포함 */
  withUsage?: boolean;
}

export interface TestServer {
  url: string;
  port: number;
  headers: http.IncomingHttpHeaders[];
  calls: { name: string; args: Record<string, unknown> }[];
  close(): Promise<void>;
}

export async function startTestServer(opts: TestServerOptions = {}): Promise<TestServer> {
  const tools = opts.tools ?? ['llm_generate', 'echo'];
  const seen: http.IncomingHttpHeaders[] = [];
  const calls: TestServer['calls'] = [];

  const httpServer = http.createServer(async (req, res) => {
    if (req.url !== '/mcp') {
      res.writeHead(404, { 'content-type': 'text/plain' }).end('not found');
      return;
    }
    seen.push(req.headers);
    if (req.headers.authorization !== `Bearer ${GOOD_TOKEN}`) {
      res.writeHead(401, { 'content-type': 'application/json' }).end(JSON.stringify({ error: 'unauthorized' }));
      return;
    }
    const server = new Server({ name: 'test-mcp', version: '1.0.0' }, { capabilities: { tools: {} } });
    server.setRequestHandler(ListToolsRequestSchema, async () => ({
      tools: tools.map((name) => ({ name, description: `${name} 도구`, inputSchema: { type: 'object' as const, properties: {} } })),
    }));
    server.setRequestHandler(CallToolRequestSchema, async (request, extra) => {
      calls.push({ name: request.params.name, args: (request.params.arguments ?? {}) as Record<string, unknown> });
      const delay = opts.generateDelayMs ?? 0;
      if (delay > 0) {
        await new Promise<void>((resolve) => {
          const t = setTimeout(resolve, delay);
          extra.signal.addEventListener('abort', () => {
            clearTimeout(t);
            resolve();
          });
        });
      }
      if (opts.generateIsError) return { isError: true, content: [{ type: 'text' as const, text: '모델 쿼터 초과' }] };
      return {
        content: [{ type: 'text' as const, text: '## 1. 응답\n\n서버 응답입니다.' }],
        ...(opts.withUsage ? { _meta: { usage: { input_tokens: 1234, output_tokens: 567 } } } : {}),
      };
    });
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    res.on('close', () => {
      void transport.close();
      void server.close();
    });
    await server.connect(transport);
    await transport.handleRequest(req, res);
  });

  await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
  const port = (httpServer.address() as AddressInfo).port;
  return {
    url: `http://127.0.0.1:${port}/mcp`,
    port,
    headers: seen,
    calls,
    close: () =>
      new Promise<void>((resolve) => {
        httpServer.closeAllConnections?.();
        httpServer.close(() => resolve());
      }),
  };
}

/** 아무도 듣지 않는 포트 (연결 거부 테스트용) */
export async function unusedPort(): Promise<number> {
  const s = http.createServer();
  await new Promise<void>((r) => s.listen(0, '127.0.0.1', r));
  const port = (s.address() as AddressInfo).port;
  await new Promise<void>((r) => s.close(() => r()));
  return port;
}
