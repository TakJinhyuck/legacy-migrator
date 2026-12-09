/**
 * legacy-migrator stdio MCP 서버 진입점.
 *   npm run --silent mcp:server        (npm 배너가 stdout 을 오염시키지 않도록 --silent 필수)
 *   node node_modules/tsx/dist/cli.mjs scripts/mcp-server.ts
 * stdout 은 MCP 프로토콜 전용 — 로그는 반드시 console.error(stderr) 로만 남긴다.
 */
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { ConfigError, loadEnvFile, readServerConfig } from '../src/lib/mcp-server/env';
import { createMcpServer } from '../src/lib/mcp-server/server';

async function main() {
  const env = loadEnvFile();
  console.error(env.loaded ? `[mcp] .env 로드: ${env.path} (${env.applied.length}개 적용)` : `[mcp] .env 없음: ${env.path} — 환경변수만 사용`);

  const cfg = readServerConfig();
  console.error(`[mcp] API: ${cfg.apiBaseUrl} · 인증: ${cfg.authEnabled ? `OAuth Client Credentials (${cfg.tokenUrl})` : '없음 (로컬 직접 연결)'}`);

  const server = createMcpServer(cfg);
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error('[mcp] legacy-migrator MCP server running on stdio');

  const shutdown = () => {
    void server.close().finally(() => process.exit(0));
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((e) => {
  console.error(e instanceof ConfigError ? `[mcp] 설정 오류: ${e.message}` : e);
  process.exit(1);
});
