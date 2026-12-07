import assert from 'node:assert/strict';
import { after, describe, it } from 'node:test';
import { testConnection } from '../src/lib/llm';
import { createLiveBackend } from '../src/lib/mcp/client';
import { mergeMcpConfig, renderHeaders } from '../src/lib/mcp/config';
import { McpFailure, redact } from '../src/lib/mcp/diagnose';
import { resolveSettings } from '../src/lib/settings/store';
import { GOOD_TOKEN, startTestServer, unusedPort, type TestServer } from './helpers/mcpServer';

const cfg = mergeMcpConfig({
  defaultUrl: 'http://127.0.0.1:1/mcp',
  headers: { Authorization: 'Bearer ${MCP_TOKEN}', 'X-User-Id': '${MCP_USER_ID}' },
  roles: { llm_generate: { tool: 'llm_generate', promptArg: 'prompt', maxTokensArg: 'maxTokens', timeoutMs: 5000 } },
});

const live = (url: string, token = GOOD_TOKEN, userId = '') => createLiveBackend({ mcpUrl: url, mcpToken: token, mcpUserId: userId }, cfg);
const settings = (url: string, token = GOOD_TOKEN, userId = '') => resolveSettings({ llmProvider: 'mcp', mcpMode: 'live', mcpUrl: url, mcpToken: token, mcpUserId: userId }, { env: {}, mcpConfig: cfg });

describe('헤더 템플릿', () => {
  it('${MCP_TOKEN}/${MCP_USER_ID} 를 치환하고, 값이 없는 변수의 헤더는 보내지 않는다', () => {
    assert.deepEqual(renderHeaders(cfg.headers, { MCP_TOKEN: 'tok', MCP_USER_ID: 'e123' }), { Authorization: 'Bearer tok', 'X-User-Id': 'e123' });
    assert.deepEqual(renderHeaders(cfg.headers, { MCP_TOKEN: 'tok', MCP_USER_ID: '' }), { Authorization: 'Bearer tok' });
    assert.deepEqual(renderHeaders(cfg.headers, { MCP_TOKEN: '', MCP_USER_ID: '' }), {});
  });
  it('redact 는 토큰과 Bearer 값을 가린다', () => {
    assert.equal(redact('fail Bearer abcdefghijkl1234 and secret-xyz-9999', ['secret-xyz-9999']), 'fail Bearer **** and ****');
  });
});

describe('라이브 MCP 클라이언트 (로컬 테스트 서버)', () => {
  const servers: TestServer[] = [];
  const start = async (o?: Parameters<typeof startTestServer>[0]) => {
    const s = await startTestServer(o);
    servers.push(s);
    return s;
  };
  after(async () => {
    await Promise.all(servers.map((s) => s.close()));
  });

  it('연결 테스트 성공: 핸드셰이크 + 도구 목록, 개인 토큰·사번이 헤더로 전달된다', async () => {
    const s = await start();
    const r = await testConnection(settings(s.url, GOOD_TOKEN, 'E12345'), { mcpConfig: cfg });
    assert.equal(r.ok, true, r.message);
    assert.equal(r.mode, 'live');
    assert.deepEqual(r.tools?.map((t) => t.name).sort(), ['echo', 'llm_generate']);
    assert.equal(r.hasGenerateTool, true);
    assert.match(r.message, /사내 MCP 연결 성공/);
    const h = s.headers.at(-1)!;
    assert.equal(h.authorization, `Bearer ${GOOD_TOKEN}`);
    assert.equal(h['x-user-id'], 'E12345');
  });

  it('사번이 비어 있으면 X-User-Id 헤더를 보내지 않는다', async () => {
    const s = await start();
    await testConnection(settings(s.url), { mcpConfig: cfg });
    assert.equal(s.headers.at(-1)!['x-user-id'], undefined);
  });

  it('401: 토큰 만료 안내 — 메시지에 토큰 값이 들어가지 않는다', async () => {
    const s = await start();
    const bad = 'expired-token-ZZZZ9999';
    const r = await testConnection(settings(s.url, bad), { mcpConfig: cfg });
    assert.equal(r.ok, false);
    assert.equal(r.code, 'auth');
    assert.match(r.message, /401/);
    assert.match(r.hint ?? '', /재발급/);
    assert.ok(!JSON.stringify(r).includes(bad));
  });

  it('토큰 미등록은 서버에 접속하기 전에 안내한다', async () => {
    const s = await start();
    const before = s.headers.length;
    const r = await testConnection(settings(s.url, ''), { mcpConfig: cfg });
    assert.equal(r.code, 'no_token');
    assert.equal(s.headers.length, before);
  });

  it('URL 경로 오류(404), 형식 오류, 연결 거부를 구분한다', async () => {
    const s = await start();
    const wrongPath = await testConnection(settings(s.url.replace('/mcp', '/nope')), { mcpConfig: cfg });
    assert.equal(wrongPath.code, 'not_found');
    const badUrl = await testConnection(settings('not a url'), { mcpConfig: cfg });
    assert.equal(badUrl.code, 'bad_url');
    const port = await unusedPort();
    const refused = await testConnection(settings(`http://127.0.0.1:${port}/mcp`), { mcpConfig: cfg });
    assert.equal(refused.code, 'network');
    assert.match(refused.hint ?? '', /VPN/);
  });

  it('필요한 도구가 없으면 no_tool', async () => {
    const s = await start({ tools: ['echo'] });
    const r = await testConnection(settings(s.url), { mcpConfig: cfg });
    assert.equal(r.ok, false);
    assert.equal(r.code, 'no_tool');
    assert.match(r.message, /llm_generate/);
  });

  it('generate: 프롬프트·maxTokens 인자를 전달하고 응답 usage 를 읽는다', async () => {
    const s = await start({ withUsage: true });
    const out = await live(s.url).generate('안녕하세요 프롬프트', { maxTokens: 777 });
    assert.match(out.text, /서버 응답/);
    assert.deepEqual(out.usage, { inputTokens: 1234, outputTokens: 567 });
    assert.deepEqual(s.calls.at(-1), { name: 'llm_generate', args: { prompt: '안녕하세요 프롬프트', maxTokens: 777 } });
  });

  it('generate: usage 가 없으면 undefined (호출 측에서 추정)', async () => {
    const s = await start();
    assert.equal((await live(s.url).generate('x')).usage, undefined);
  });

  it('generate: 도구가 isError 를 돌려주면 tool_error', async () => {
    const s = await start({ generateIsError: true });
    await assert.rejects(live(s.url).generate('x'), (e: unknown) => e instanceof McpFailure && e.code === 'tool_error' && /쿼터/.test(e.message));
  });

  it('AbortSignal 이 서버 호출까지 전파되어 즉시 중단된다', async () => {
    const s = await start({ generateDelayMs: 10000 });
    const ac = new AbortController();
    const started = Date.now();
    const p = live(s.url).generate('x', { signal: ac.signal });
    setTimeout(() => ac.abort(), 300);
    await assert.rejects(p, (e: unknown) => e instanceof McpFailure && e.code === 'aborted');
    assert.ok(Date.now() - started < 5000, '중단 후 오래 대기하면 안 된다');
  });

  it('역할별 timeoutMs 초과는 timeout', async () => {
    const s = await start({ generateDelayMs: 5000 });
    const fast = mergeMcpConfig({ ...cfg, roles: { llm_generate: { ...cfg.roles.llm_generate, timeoutMs: 400 } } });
    const backend = createLiveBackend({ mcpUrl: s.url, mcpToken: GOOD_TOKEN, mcpUserId: '' }, fast);
    await assert.rejects(backend.generate('x'), (e: unknown) => e instanceof McpFailure && e.code === 'timeout');
  });
});
