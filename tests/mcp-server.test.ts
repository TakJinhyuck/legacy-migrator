import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createApiClient } from '../src/lib/mcp-server/api';
import { ConfigError, joinUrl, loadEnvFile, parseEnv, readServerConfig } from '../src/lib/mcp-server/env';
import { createMcpServer } from '../src/lib/mcp-server/server';
import { createTokenProvider, TokenError } from '../src/lib/mcp-server/token';

const SECRET = 'super-secret-value-9876';

describe('.env 로더', () => {
  it('주석·따옴표·export·인라인 주석을 처리한다', () => {
    const env = parseEnv('﻿# c\nexport A=1\nB = "x # y"\nC=\'z\'\nD=plain # comment\nE="l1\\nl2"\n\nbad line\n');
    assert.deepEqual(env, { A: '1', B: 'x # y', C: 'z', D: 'plain', E: 'l1\nl2' });
  });
  it('ENV_PATH 경로를 읽고, 이미 있는 환경변수는 덮어쓰지 않는다', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'lm-env-'));
    writeFileSync(path.join(dir, 'custom.env'), 'API_BASE_URL=http://x:1\nCLIENT_ID=from-file\n');
    const env: Record<string, string | undefined> = { ENV_PATH: 'custom.env', CLIENT_ID: 'from-client' };
    const r = loadEnvFile({ env, cwd: dir });
    assert.equal(r.loaded, true);
    assert.deepEqual(r.applied, ['API_BASE_URL']);
    assert.equal(env.CLIENT_ID, 'from-client');
    assert.equal(env.API_BASE_URL, 'http://x:1');
  });
  it('기본 경로(./.env)가 없으면 loaded=false', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'lm-env-'));
    assert.equal(loadEnvFile({ env: {}, cwd: dir }).loaded, false);
  });
  it('설정 해석: 기본값, TOKEN_PATH 결합, CLIENT_ID/SECRET 짝 검사', () => {
    const c = readServerConfig({});
    assert.equal(c.apiBaseUrl, 'http://127.0.0.1:3456');
    assert.equal(c.authEnabled, false);
    const c2 = readServerConfig({ API_BASE_URL: 'https://h/api/', CLIENT_ID: 'a', CLIENT_SECRET: 'b' });
    assert.equal(c2.tokenUrl, 'https://h/api/api/v1/auth/token');
    assert.equal(c2.authEnabled, true);
    assert.equal(readServerConfig({ TOKEN_PATH: 'https://auth/t' }).tokenUrl, 'https://auth/t');
    assert.throws(() => readServerConfig({ CLIENT_ID: 'a' }), ConfigError);
    assert.throws(() => readServerConfig({ API_BASE_URL: 'ftp://x' }), ConfigError);
    assert.equal(joinUrl('http://a/', '/b'), 'http://a/b');
  });
});

/** 토큰 서버 + 보호된 API 를 흉내 내는 가짜 fetch */
function fakeBackend(opts: { ttl?: number; failToken?: number; rejectFirstApiCall?: boolean } = {}) {
  let issued = 0;
  let revoked = new Set<string>();
  const tokenBodies: string[] = [];
  const apiAuth: (string | null)[] = [];
  let apiCalls = 0;
  const f = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    if (url.endsWith('/api/v1/auth/token')) {
      tokenBodies.push(String(init?.body));
      if (opts.failToken) return new Response(JSON.stringify({ error: 'invalid_client', error_description: SECRET }), { status: opts.failToken });
      await new Promise((r) => setTimeout(r, 10));
      issued++;
      return Response.json({ access_token: `tok-${issued}`, expires_in: opts.ttl ?? 3600 });
    }
    apiCalls++;
    const auth = new Headers(init?.headers).get('authorization');
    apiAuth.push(auth);
    if (opts.rejectFirstApiCall && apiCalls === 1 && auth) revoked.add(auth.replace('Bearer ', ''));
    if (!auth || revoked.has(auth.replace('Bearer ', ''))) return new Response('{"error":"unauthorized"}', { status: 401 });
    if (url.endsWith('/api/status')) return Response.json({ status: { label: 'Mock', canGenerate: true }, usage: { calls: 1, totalTokens: 10, budget: null, percent: null } });
    return new Response('{}', { status: 404 });
  }) as typeof fetch;
  return { fetch: f, get issued() { return issued; }, tokenBodies, apiAuth, reset() { revoked = new Set(); } };
}

const tokenOpts = (f: typeof fetch, now?: () => number) => ({ tokenUrl: 'http://h/api/v1/auth/token', clientId: 'cid', clientSecret: SECRET, fetch: f, now });

describe('OAuth Client Credentials 토큰', () => {
  it('client_credentials 폼으로 발급하고 만료 전까지 캐시한다', async () => {
    const b = fakeBackend({ ttl: 300 });
    let t = 0;
    const p = createTokenProvider(tokenOpts(b.fetch, () => t));
    assert.equal(await p.getAccessToken(), 'tok-1');
    const form = new URLSearchParams(b.tokenBodies[0]);
    assert.equal(form.get('grant_type'), 'client_credentials');
    assert.equal(form.get('client_id'), 'cid');
    t = 239_000; // 300초 - 60초 여유 직전
    assert.equal(await p.getAccessToken(), 'tok-1');
    t = 240_000;
    assert.equal(await p.getAccessToken(), 'tok-2');
  });
  it('동시 호출은 발급 요청 1회로 합친다', async () => {
    const b = fakeBackend();
    const p = createTokenProvider(tokenOpts(b.fetch));
    const all = await Promise.all([p.getAccessToken(), p.getAccessToken(), p.getAccessToken()]);
    assert.deepEqual(all, ['tok-1', 'tok-1', 'tok-1']);
    assert.equal(b.issued, 1);
  });
  it('forceRefresh: 거부된 토큰이 이미 교체됐으면 재발급하지 않는다', async () => {
    const b = fakeBackend();
    const p = createTokenProvider(tokenOpts(b.fetch));
    await p.getAccessToken();
    assert.equal(await p.getAccessToken(true, 'tok-1'), 'tok-2');
    assert.equal(await p.getAccessToken(true, 'tok-1'), 'tok-2');
    assert.equal(b.issued, 2);
  });
  it('수명이 60초보다 짧아도 매번 재발급하지 않는다', async () => {
    const b = fakeBackend({ ttl: 30 });
    let t = 0;
    const p = createTokenProvider(tokenOpts(b.fetch, () => t));
    await p.getAccessToken();
    t = 10_000;
    await p.getAccessToken();
    assert.equal(b.issued, 1);
  });
  it('발급 실패: 상태·OAuth 오류 코드만 노출, 시크릿은 노출하지 않는다', async () => {
    const p = createTokenProvider(tokenOpts(fakeBackend({ failToken: 401 }).fetch));
    await assert.rejects(p.getAccessToken(), (e: unknown) => {
      assert.ok(e instanceof TokenError);
      assert.match(e.message, /토큰 발급 실패 \(401, invalid_client\)/);
      assert.doesNotMatch(`${e.message}${e.hint}`, new RegExp(SECRET));
      return true;
    });
  });
});

describe('백엔드 API 클라이언트', () => {
  it('Bearer 토큰을 싣고, 401 이면 강제 재발급 후 1회 재시도한다', async () => {
    const b = fakeBackend({ rejectFirstApiCall: true });
    const api = createApiClient({ baseUrl: 'http://h', tokens: createTokenProvider(tokenOpts(b.fetch)), timeoutMs: 5000, fetch: b.fetch });
    const r = await api.request('GET', '/api/status');
    assert.equal(r.status, 200);
    assert.deepEqual(b.apiAuth, ['Bearer tok-1', 'Bearer tok-2']);
  });
  it('인증 비활성이면 Authorization 헤더를 보내지 않는다', async () => {
    const seen: (string | null)[] = [];
    const f = (async (_: unknown, init?: RequestInit) => {
      seen.push(new Headers(init?.headers).get('authorization'));
      return Response.json({ ok: 1 });
    }) as typeof fetch;
    await createApiClient({ baseUrl: 'http://h', tokens: null, timeoutMs: 5000, fetch: f }).request('GET', '/api/status');
    assert.deepEqual(seen, [null]);
  });
});

describe('MCP 서버 (ListTools / CallTool) → 실제 HTTP 백엔드', () => {
  let server: http.Server;
  const requests: { method: string; url: string; auth?: string; body: string }[] = [];
  let tokenIssued = 0;

  after(() => new Promise<void>((r) => server.close(() => r())));

  async function connect() {
    server = http.createServer(async (req, res) => {
      let body = '';
      for await (const c of req) body += c;
      if (req.url === '/api/v1/auth/token') {
        tokenIssued++;
        return res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ access_token: `T${tokenIssued}`, expires_in: 3600 }));
      }
      requests.push({ method: req.method!, url: req.url!, auth: req.headers.authorization, body });
      if (req.headers.authorization !== `Bearer T${tokenIssued}`) return res.writeHead(401).end();
      const send = (status: number, v: unknown) => res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(v));
      if (req.url === '/api/scan' && req.method === 'GET') {
        return send(200, {
          data: {
            root: '/legacy',
            scannedAt: '2026-12-08T00:00:00Z',
            durationMs: 5,
            summary: {},
            skipped: [],
            functions: [],
            units: [
              { id: 'api:OrderController.list', kind: 'api', title: 'GET /order/list', url: '/order/list', statements: ['order.selectList'], functionNames: ['FC_GET_NAME'], difficulty: '상', difficultyScore: 9, recommendations: ['QueryDSL'], statementCount: 1 },
              { id: 'sql:code.select', kind: 'sql', title: 'code.select', statements: ['code.select'], functionNames: [], difficulty: '하', difficultyScore: 1, recommendations: ['JPA'], statementCount: 1 },
            ],
          },
        });
      }
      if (req.url === '/api/generate') {
        const b = JSON.parse(body);
        if (b.unitId === 'missing') return send(404, { error: '분석 대상을 찾을 수 없습니다: missing' });
        if (!b.confirmOverBudget) return send(409, { kind: 'confirm', level: 'warn', percent: 85, estimate: { inputTokens: 1, outputTokens: 1, totalTokens: 5000 }, used: 80000, budget: 100000 });
        return send(200, { kind: 'generated', report: { unitId: b.unitId, markdown: '## 1. 개요', updatedAt: 'x', file: 'f' }, missing: [], usage: { calls: 2, totalTokens: 9000, budget: 100000, percent: 9 } });
      }
      if (req.url?.startsWith('/api/reports/')) return send(200, { data: null });
      send(404, { error: 'nf' });
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const port = (server.address() as AddressInfo).port;
    const cfg = readServerConfig({ API_BASE_URL: `http://127.0.0.1:${port}`, CLIENT_ID: 'cid', CLIENT_SECRET: SECRET });
    const mcp = createMcpServer(cfg);
    const [a, b] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: 't', version: '1' });
    await Promise.all([mcp.connect(a), client.connect(b)]);
    return client;
  }

  it('도구 목록 → list_units / generate_report(409 확인 → 재호출) / get_report / 오류 처리', async () => {
    const client = await connect();
    const tools = await client.listTools();
    assert.deepEqual(tools.tools.map((t) => t.name), ['get_status', 'scan_project', 'list_units', 'get_report', 'generate_report']);

    const list = await client.callTool({ name: 'list_units', arguments: { difficulty: '상' } });
    const listText = (list.content as { text: string }[])[0].text;
    assert.match(listText, /단위 1개/);
    assert.match(listText, /api:OrderController\.list/);
    assert.equal(requests[0].auth, 'Bearer T1');

    const confirm = await client.callTool({ name: 'generate_report', arguments: { unitId: 'api:OrderController.list' } });
    assert.equal(confirm.isError, undefined);
    assert.match((confirm.content as { text: string }[])[0].text, /예산 확인 필요.*85%/);

    const gen = await client.callTool({ name: 'generate_report', arguments: { unitId: 'api:OrderController.list', confirmOverBudget: true } });
    assert.match((gen.content as { text: string }[])[0].text, /새로 생성.*## 1\. 개요/s);
    assert.deepEqual(JSON.parse(requests.at(-1)!.body), { unitId: 'api:OrderController.list', regenerate: false, confirmOverBudget: true });

    const nf = await client.callTool({ name: 'generate_report', arguments: { unitId: 'missing' } });
    assert.equal(nf.isError, true);
    assert.match((nf.content as { text: string }[])[0].text, /찾을 수 없습니다/);

    const rep = await client.callTool({ name: 'get_report', arguments: { unitId: 'a/b c' } });
    assert.match((rep.content as { text: string }[])[0].text, /저장된 설계서가 없습니다/);
    assert.equal(requests.at(-1)!.url, '/api/reports/a%2Fb%20c');

    assert.equal(tokenIssued, 1, '토큰은 캐시되어 한 번만 발급된다');

    await assert.rejects(client.callTool({ name: 'nope', arguments: {} }), /Unknown tool: nope/);
    await assert.rejects(client.callTool({ name: 'get_report', arguments: {} }), /unitId 가 필요합니다/);
    await client.close();
  });
});
