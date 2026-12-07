/**
 * 사내 MCP 라이브 클라이언트 — @modelcontextprotocol/sdk Streamable HTTP.
 * - 헤더는 mcp.config.json 템플릿(${MCP_TOKEN}/${MCP_USER_ID})을 개인 설정으로 치환해 만든다.
 * - AbortSignal 이 connect/listTools/callTool 에 모두 전파된다.
 */
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { renderHeaders, type McpConfig } from './config';
import { diagnoseError, failure } from './diagnose';
import type { GenerateOptions, GenerateOutput, McpBackend, McpToolInfo, TokenUsage } from './types';

export interface LiveSettings {
  mcpUrl: string;
  mcpToken: string;
  mcpUserId: string;
}

const CLIENT_INFO = { name: 'legacy-migrator', version: '0.1.0' };

export function requiresToken(cfg: McpConfig): boolean {
  return Object.values(cfg.headers).some((v) => v.includes('${MCP_TOKEN}'));
}

/** 응답에서 usage 를 최대한 관대하게 추출한다 (structuredContent / _meta 의 여러 표기). */
export function extractUsage(result: unknown): TokenUsage | undefined {
  const r = result as { structuredContent?: Record<string, unknown>; _meta?: Record<string, unknown> } | undefined;
  const candidates = [r?.structuredContent?.usage, r?._meta?.usage, r?._meta, r?.structuredContent];
  for (const c of candidates) {
    if (!c || typeof c !== 'object') continue;
    const o = c as Record<string, unknown>;
    const inp = o.inputTokens ?? o.input_tokens ?? o.promptTokens ?? o.prompt_tokens;
    const out = o.outputTokens ?? o.output_tokens ?? o.completionTokens ?? o.completion_tokens;
    if (typeof inp === 'number' && typeof out === 'number') return { inputTokens: inp, outputTokens: out };
  }
  return undefined;
}

export function extractText(result: { content?: unknown }): string {
  const parts = Array.isArray(result.content) ? (result.content as { type?: string; text?: string }[]) : [];
  return parts
    .filter((p) => p?.type === 'text' && typeof p.text === 'string')
    .map((p) => p.text as string)
    .join('\n')
    .trim();
}

export function createLiveBackend(settings: LiveSettings, cfg: McpConfig): McpBackend {
  const secrets = [settings.mcpToken];
  const role = cfg.roles.llm_generate;

  function checkReady(): URL {
    let url: URL;
    try {
      url = new URL(settings.mcpUrl);
      if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error('protocol');
    } catch {
      throw failure('bad_url');
    }
    if (!settings.mcpToken && requiresToken(cfg)) throw failure('no_token');
    return url;
  }

  async function withClient<T>(signal: AbortSignal | undefined, fn: (c: Client) => Promise<T>): Promise<T> {
    const url = checkReady();
    const headers = renderHeaders(cfg.headers, { MCP_TOKEN: settings.mcpToken, MCP_USER_ID: settings.mcpUserId });
    const transport = new StreamableHTTPClientTransport(url, { requestInit: { headers } });
    const client = new Client(CLIENT_INFO);
    try {
      await client.connect(transport, { signal, timeout: role.timeoutMs });
      return await fn(client);
    } catch (e) {
      throw diagnoseError(e, secrets, signal);
    } finally {
      try {
        await client.close();
      } catch {
        /* 종료 중 오류는 무시 */
      }
    }
  }

  return {
    mode: 'live',
    async listTools(signal) {
      return withClient(signal, async (c) => {
        const res = await c.listTools(undefined, { signal, timeout: role.timeoutMs });
        return res.tools.map((t): McpToolInfo => ({ name: t.name, description: t.description }));
      });
    },
    async generate(prompt: string, opts: GenerateOptions = {}): Promise<GenerateOutput> {
      return withClient(opts.signal, async (c) => {
        const args: Record<string, unknown> = { [role.promptArg]: prompt };
        if (opts.maxTokens && role.maxTokensArg) args[role.maxTokensArg] = opts.maxTokens;
        const res = await c.callTool({ name: role.tool, arguments: args }, undefined, { signal: opts.signal, timeout: role.timeoutMs });
        const text = extractText(res as { content?: unknown });
        if ((res as { isError?: boolean }).isError) {
          throw failure('tool_error', text ? text.slice(0, 160) : undefined);
        }
        if (!text) throw failure('empty');
        return { text, usage: extractUsage(res) };
      });
    },
  };
}
