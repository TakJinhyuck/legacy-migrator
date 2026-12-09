import assert from 'node:assert/strict';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import { createAgentBackend, extractAnswer } from '../src/lib/agent/client';
import { generate, providerLabel, testConnection } from '../src/lib/llm';
import { mergeMcpConfig } from '../src/lib/mcp/config';
import { McpFailure } from '../src/lib/mcp/diagnose';
import { connectionStatus } from '../src/lib/settings/status';
import { loadEffectiveSettings, resolveSettings, saveSettings, SettingsError, settingsFile, toPublicSettings } from '../src/lib/settings/store';

const CLIENT_ID = 'client-abc';
const CLIENT_SECRET = 'super-secret-value-777';
const cfg = mergeMcpConfig({});

interface AgentServer {
  url: string;
  tokenCalls: number;
  chatCalls: { auth?: string; body: { query?: string; user?: string } }[];
  close(): Promise<void>;
}

interface AgentServerOptions {
  /** 채팅 응답 방식 */
  reply?: 'json' | 'data-json' | 'sse' | 'empty';
  /** 첫 채팅 호출에 401 을 돌려준다 (토큰 만료 흉내) */
  firstChat401?: boolean;
  chatStatus?: number;
  chatDelayMs?: number;
  expiresIn?: number;
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve) => {
    let b = '';
    req.on('data', (c) => (b += c));
    req.on('end', () => resolve(b));
  });
}

async function startAgentServer(o: AgentServerOptions = {}): Promise<AgentServer> {
  let issued = 0;
  const state: AgentServer = { url: '', tokenCalls: 0, chatCalls: [], close: async () => undefined };
  const server: Server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
    const body = await readBody(req);
    if (req.method === 'POST' && req.url === '/api/v1/auth/token') {
      state.tokenCalls++;
      const f = new URLSearchParams(body);
      if (req.headers['content-type'] !== 'application/x-www-form-urlencoded' || f.get('grant_type') !== 'client_credentials' || f.get('client_id') !== CLIENT_ID || f.get('client_secret') !== CLIENT_SECRET) {
        res.writeHead(401, { 'content-type': 'application/json' }).end(JSON.stringify({ error: 'invalid_client', echo: CLIENT_SECRET }));
        return;
      }
      issued++;
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ access_token: `tok-${issued}`, expires_in: o.expiresIn ?? 3600 }));
      return;
    }
    if (req.method === 'POST' && req.url === '/api/v1/agent/chat') {
      const parsed = JSON.parse(body || '{}');
      state.chatCalls.push({ auth: req.headers.authorization, body: parsed });
      if (o.chatDelayMs) await new Promise((r) => setTimeout(r, o.chatDelayMs));
      if (o.firstChat401 && state.chatCalls.length === 1) return void res.writeHead(401).end();
      if (req.headers.authorization !== `Bearer tok-${issued}`) return void res.writeHead(401).end();
      if (o.chatStatus) return void res.writeHead(o.chatStatus, { 'content-type': 'text/plain' }).end(`boom ${req.headers.authorization}`);
      const reply = o.reply ?? 'json';
      if (reply === 'sse') {
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        res.end('data: {"answer": "# 설계"}\n\ndata: {"answer": "서 본문"}\n\ndata: [DONE]\n\n');
      } else if (reply === 'data-json') {
        res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ data: { answer: `받음:${parsed.query}` } }));
      } else if (reply === 'empty') {
        res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ answer: '' }));
      } else {
        res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ answer: `받음:${parsed.query}` }));
      }
      return;
    }
    res.writeHead(404).end();
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  state.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  state.close = () => new Promise<void>((r) => server.close(() => r()));
  return state;
}

const agent = (url: string, over: Partial<Parameters<typeof createAgentBackend>[0]> = {}) =>
  createAgentBackend({ baseUrl: url, clientId: CLIENT_ID, clientSecret: CLIENT_SECRET, user: 'E123', timeoutMs: 5000, ...over }, { fetch });

const agentSettings = (url: string, extra: Record<string, unknown> = {}) =>
  resolveSettings({ llmProvider: 'agent', agentUrl: url, agentClientId: CLIENT_ID, agentClientSecret: CLIENT_SECRET, agentUser: 'E123', ...extra }, { env: {}, mcpConfig: cfg });

function assertNoSecret(e: unknown) {
  const all = JSON.stringify({ m: (e as Error).message, h: (e as McpFailure).hint });
  assert.ok(!all.includes(CLIENT_SECRET), `오류 문구에 시크릿이 있으면 안 된다: ${all}`);
  assert.ok(!/tok-\d/.test(all), `오류 문구에 토큰이 있으면 안 된다: ${all}`);
}

describe('extractAnswer (JSON / SSE 응답 파싱)', () => {
  it('JSON 의 answer / data.answer 를 읽는다', () => {
    assert.equal(extractAnswer('{"answer":"a"}'), 'a');
    assert.equal(extractAnswer('{"data":{"answer":"b"}}'), 'b');
    assert.equal(extractAnswer('{"other":1}'), '');
    assert.equal(extractAnswer('   '), '');
  });
  it('SSE data: 라인의 조각을 순서대로 잇고 [DONE]·깨진 줄은 무시한다', () => {
    assert.equal(extractAnswer('data: {"answer":"가"}\r\ndata: {"data":{"answer":"나"}}\ndata: not-json\ndata: [DONE]\n'), '가나');
  });
});

describe('사내 Agent API 백엔드 (로컬 테스트 서버)', () => {
  const servers: AgentServer[] = [];
  const start = async (o?: AgentServerOptions) => {
    const s = await startAgentServer(o);
    servers.push(s);
    return s;
  };
  after(async () => {
    await Promise.all(servers.map((s) => s.close()));
  });

  it('토큰 발급 → Bearer 로 { query, user } 전송 → answer 반환, 토큰은 재사용', async () => {
    const srv = await start();
    const b = agent(srv.url);
    assert.equal((await b.generate('첫 질문')).text, '받음:첫 질문');
    assert.equal((await b.generate('두 번째')).text, '받음:두 번째');
    assert.equal(srv.tokenCalls, 1, '유효한 토큰은 캐시해서 재사용한다');
    assert.deepEqual(srv.chatCalls.map((c) => c.auth), ['Bearer tok-1', 'Bearer tok-1']);
    assert.deepEqual(srv.chatCalls[0].body, { query: '첫 질문', user: 'E123' });
  });

  it('SSE 응답과 data.answer 응답도 읽는다', async () => {
    assert.equal((await agent((await start({ reply: 'sse' })).url).generate('x')).text, '# 설계서 본문');
    assert.equal((await agent((await start({ reply: 'data-json' })).url).generate('y')).text, '받음:y');
  });

  it('user 를 비우면 OS 사용자 이름을 보낸다', async () => {
    const srv = await start();
    await agent(srv.url, { user: '' }).generate('q');
    assert.ok(srv.chatCalls[0].body.user && srv.chatCalls[0].body.user.length > 0);
  });

  it('채팅이 401 이면 토큰을 새로 받아 한 번만 재시도한다', async () => {
    const srv = await start({ firstChat401: true });
    assert.equal((await agent(srv.url).generate('재시도')).text, '받음:재시도');
    assert.equal(srv.tokenCalls, 2);
    assert.deepEqual(srv.chatCalls.map((c) => c.auth), ['Bearer tok-1', 'Bearer tok-2']);
  });

  it('잘못된 Client Secret → auth 오류, 문구에 시크릿 없음', async () => {
    const srv = await start();
    await assert.rejects(agent(srv.url, { clientSecret: 'wrong-secret-0000' }).generate('q'), (e: unknown) => {
      assert.ok(e instanceof McpFailure);
      assert.equal(e.code, 'auth');
      assert.match(e.message, /401/);
      assertNoSecret(e);
      return true;
    });
  });

  it('404 / 5xx / 그 밖의 상태 / 빈 응답을 각각 분류한다', async () => {
    const notFound = await start();
    await assert.rejects(agent(notFound.url, { chatPath: '/nope' }).generate('q'), (e: unknown) => e instanceof McpFailure && e.code === 'not_found');
    await assert.rejects(agent((await start({ chatStatus: 503 })).url).generate('q'), (e: unknown) => e instanceof McpFailure && e.code === 'server');
    await assert.rejects(agent((await start({ chatStatus: 400 })).url).generate('q'), (e: unknown) => {
      assert.ok(e instanceof McpFailure && e.code === 'tool_error');
      assertNoSecret(e); // 응답 본문에 섞인 토큰도 가린다
      return true;
    });
    await assert.rejects(agent((await start({ reply: 'empty' })).url).generate('q'), (e: unknown) => e instanceof McpFailure && e.code === 'empty');
  });

  it('토큰 경로가 틀리면 not_found', async () => {
    const srv = await start();
    await assert.rejects(agent(srv.url, { tokenPath: '/wrong/token' }).generate('q'), (e: unknown) => e instanceof McpFailure && e.code === 'not_found');
  });

  it('설정 누락·잘못된 주소·연결 불가를 구분한다', async () => {
    await assert.rejects(agent('').generate('q'), (e: unknown) => e instanceof McpFailure && e.code === 'bad_url');
    await assert.rejects(agent('ftp://x').generate('q'), (e: unknown) => e instanceof McpFailure && e.code === 'bad_url');
    await assert.rejects(agent('http://127.0.0.1:1', { clientSecret: '' }).generate('q'), (e: unknown) => e instanceof McpFailure && e.code === 'no_token');
    await assert.rejects(agent('http://127.0.0.1:1').generate('q'), (e: unknown) => e instanceof McpFailure && e.code === 'network');
  });

  it('사용자 중단과 타임아웃을 구분한다', async () => {
    const slow = await start({ chatDelayMs: 1500 });
    const ac = new AbortController();
    const p = agent(slow.url).generate('q', { signal: ac.signal });
    setTimeout(() => ac.abort(), 100);
    await assert.rejects(p, (e: unknown) => e instanceof McpFailure && e.code === 'aborted');
    await assert.rejects(agent(slow.url, { timeoutMs: 200 }).generate('q'), (e: unknown) => e instanceof McpFailure && e.code === 'timeout');
  });

  it('llm.generate / testConnection 이 agent 연결 방식으로 분기한다', async () => {
    const srv = await start();
    const s = agentSettings(srv.url);
    assert.equal(providerLabel(s), 'agent');
    assert.equal((await generate('통합', s)).text, '받음:통합');

    const ok = await testConnection(s);
    assert.equal(ok.ok, true);
    assert.equal(ok.mode, 'agent');
    const chatsBefore = srv.chatCalls.length;
    await testConnection(s);
    assert.equal(srv.chatCalls.length, chatsBefore, '연결 테스트는 AI 를 호출하지 않는다');

    const bad = await testConnection(agentSettings(srv.url, { agentClientSecret: 'wrong-secret-0000' }));
    assert.equal(bad.ok, false);
    assert.equal(bad.code, 'auth');
    assert.ok(!JSON.stringify(bad).includes(CLIENT_SECRET));
  });
});

describe('사내 Agent API 설정', () => {
  let dir: string;
  after(async () => {
    if (dir) await rm(dir, { recursive: true, force: true });
  });

  it('환경변수 이름은 연동 샘플과 같다 (DEVX_*, AGENT_TIMEOUT_MS)', () => {
    const env = {
      LLM_PROVIDER: 'agent',
      DEVX_API_BASE_URL: 'https://devx.example',
      DEVX_CLIENT_ID: 'id-1',
      DEVX_CLIENT_SECRET: 'sec-1',
      DEVX_USER: 'E9',
      DEVX_TOKEN_PATH: '/oauth/token',
      AGENT_TIMEOUT_MS: '9000',
    };
    const e = resolveSettings({}, { env, mcpConfig: cfg });
    assert.deepEqual(
      [e.llmProvider, e.agentUrl, e.agentClientId, e.agentClientSecret, e.agentUser, e.agentTokenPath, e.agentTimeoutMs],
      ['agent', 'https://devx.example', 'id-1', 'sec-1', 'E9', '/oauth/token', 9000],
    );
    assert.equal(e.sources.agentClientSecret, 'env');
    assert.equal(resolveSettings({ agentUrl: 'https://mine.example/' }, { env, mcpConfig: cfg }).agentUrl, 'https://mine.example/');
    assert.equal(resolveSettings({}, { env: { AGENT_TIMEOUT_MS: 'abc' }, mcpConfig: cfg }).agentTimeoutMs, 120000);
  });

  it('저장·마스킹·유지·삭제 — 공개 설정에는 Client Secret 원문이 없다', async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), 'lm-agent-'));
    await saveSettings({ llmProvider: 'agent', agentUrl: 'https://devx.example', agentClientId: ' id-1 ', agentClientSecret: 'secret-agent-4321', agentUser: 'E1' }, dir);
    assert.match(await readFile(settingsFile(dir), 'utf8'), /secret-agent-4321/);
    const pub = toPublicSettings(await loadEffectiveSettings(dir, { env: {}, mcpConfig: cfg }), { mcpConfig: cfg });
    assert.equal(pub.llmProvider, 'agent');
    assert.equal(pub.agentClientId, 'id-1');
    assert.equal(pub.hasAgentSecret, true);
    assert.equal(pub.agentSecretMasked, '****4321');
    assert.ok(!JSON.stringify(pub).includes('secret-agent'));

    await saveSettings({ agentClientSecret: '  ' }, dir);
    assert.equal((await loadEffectiveSettings(dir, { env: {}, mcpConfig: cfg })).agentClientSecret, 'secret-agent-4321');
    await saveSettings({ clearAgentSecret: true }, dir);
    assert.equal((await loadEffectiveSettings(dir, { env: {}, mcpConfig: cfg })).agentClientSecret, '');

    await assert.rejects(saveSettings({ agentUrl: 'ftp://x' }, dir), SettingsError);
    await assert.rejects(saveSettings({ agentClientSecret: 'a b' }, dir), /공백/);
  });

  it('연결 상태 배지', () => {
    const base = { llmProvider: 'agent' as const, mcpMode: 'mock' as const, mcpToken: '' };
    assert.equal(connectionStatus({ ...base, agentUrl: 'https://x', agentClientId: 'a', agentClientSecret: 'b' }).label, '사내 Agent API 연결됨');
    const warn = connectionStatus({ ...base, agentUrl: 'https://x', agentClientId: 'a', agentClientSecret: '' });
    assert.equal(warn.tone, 'warn');
    assert.equal(warn.provider, 'agent');
  });
});
