import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { joinUrl } from '../src/lib/agent/client';
import { createTokenProvider, TokenError } from '../src/lib/agent/token';

const SECRET = 'super-secret-value-9876';

/** 토큰 서버를 흉내 내는 가짜 fetch */
function fakeBackend(opts: { ttl?: number; failToken?: number } = {}) {
  let issued = 0;
  const tokenBodies: string[] = [];
  const f = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    if (url.endsWith('/api/v1/auth/token')) {
      tokenBodies.push(String(init?.body));
      if (opts.failToken) return new Response(JSON.stringify({ error: 'invalid_client', error_description: SECRET }), { status: opts.failToken });
      await new Promise((r) => setTimeout(r, 10));
      issued++;
      return Response.json({ access_token: `tok-${issued}`, expires_in: opts.ttl ?? 3600 });
    }
    return new Response('{}', { status: 404 });
  }) as typeof fetch;
  return { fetch: f, get issued() { return issued; }, tokenBodies };
}

const tokenOpts = (f: typeof fetch, now?: () => number) => ({ tokenUrl: 'http://h/api/v1/auth/token', clientId: 'cid', clientSecret: SECRET, fetch: f, now });

describe('joinUrl', () => {
  it('슬래시 중복 없이 잇고, 절대 URL 은 그대로 쓴다', () => {
    assert.equal(joinUrl('http://a/', '/b'), 'http://a/b');
    assert.equal(joinUrl('http://a', 'b'), 'http://a/b');
    assert.equal(joinUrl('http://a/x', 'https://other/token'), 'https://other/token');
  });
});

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

