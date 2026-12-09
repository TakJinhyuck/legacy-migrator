/**
 * OAuth2 Client Credentials 토큰 발급 · 캐싱 · 만료 전 자동 갱신.
 * - 만료 60초 전(수명이 짧으면 수명의 절반 전)부터 새 토큰을 받는다.
 * - 동시에 여러 도구가 호출돼도 발급 요청은 한 번만 나간다(single-flight).
 * - 401 을 받은 호출은 getAccessToken(true, 거부된토큰) 으로 강제 재발급한다.
 *   다른 호출이 이미 새 토큰을 받아 왔다면 그 토큰을 재사용한다.
 * - 오류 문구에는 client_secret·토큰 값이 절대 들어가지 않는다.
 */
import { redact } from '../mcp/diagnose';

export interface TokenProviderOptions {
  tokenUrl: string;
  clientId: string;
  clientSecret: string;
  /** 발급 요청 타임아웃 (기본 30초) */
  timeoutMs?: number;
  /** 만료 몇 ms 전에 갱신할지 (기본 60초) */
  refreshSkewMs?: number;
  /** expires_in 이 없을 때 가정할 수명(초, 기본 300) */
  defaultTtlSec?: number;
  fetch?: typeof fetch;
  now?: () => number;
}

export interface TokenProvider {
  getAccessToken(forceRefresh?: boolean, staleToken?: string): Promise<string>;
  /** 캐시 비우기 */
  invalidate(): void;
}

export class TokenError extends Error {
  constructor(
    message: string,
    public status?: number,
    public hint?: string,
  ) {
    super(message);
    this.name = 'TokenError';
  }
}

interface CachedToken {
  value: string;
  expiresAt: number;
}

export function createTokenProvider(o: TokenProviderOptions): TokenProvider {
  const doFetch = o.fetch ?? fetch;
  const now = o.now ?? Date.now;
  const timeoutMs = o.timeoutMs ?? 30_000;
  const skewMs = o.refreshSkewMs ?? 60_000;
  const defaultTtlSec = o.defaultTtlSec ?? 300;
  const secrets = [o.clientSecret];

  let cachedToken: CachedToken | null = null;
  let tokenPromise: Promise<string> | null = null;

  async function requestNewToken(): Promise<string> {
    let res: Response;
    try {
      res = await doFetch(o.tokenUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
        body: new URLSearchParams({ grant_type: 'client_credentials', client_id: o.clientId, client_secret: o.clientSecret }),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (e) {
      const err = e as { name?: string; message?: string };
      if (err?.name === 'TimeoutError') throw new TokenError('토큰 발급 서버 응답 시간이 초과되었습니다.', undefined, '네트워크/VPN 상태와 TOKEN_PATH 를 확인해 주세요.');
      throw new TokenError(`토큰 발급 서버에 연결할 수 없습니다. (${redact(String(err?.message ?? e), secrets).slice(0, 120)})`, undefined, 'API_BASE_URL 과 TOKEN_PATH 가 올바른지 확인해 주세요.');
    }

    if (!res.ok) {
      // OAuth 표준 오류 코드(invalid_client 등)만 노출한다. 본문 전체는 비밀값이 섞일 수 있어 쓰지 않는다.
      let code = '';
      try {
        const body = (await res.json()) as { error?: unknown };
        if (typeof body?.error === 'string' && /^[a-z_]{1,64}$/i.test(body.error)) code = `, ${body.error}`;
      } catch {
        /* JSON 이 아니면 무시 */
      }
      const hint =
        res.status === 400 || res.status === 401
          ? 'CLIENT_ID / CLIENT_SECRET 이 올바른지, 클라이언트가 만료·비활성화되지 않았는지 확인해 주세요.'
          : res.status === 404
            ? 'TOKEN_PATH(토큰 발급 경로)가 올바른지 확인해 주세요.'
            : undefined;
      throw new TokenError(`토큰 발급 실패 (${res.status}${code})`, res.status, hint);
    }

    let data: { access_token?: unknown; expires_in?: unknown };
    try {
      data = (await res.json()) as typeof data;
    } catch {
      throw new TokenError('토큰 발급 응답이 JSON 이 아닙니다.');
    }
    if (typeof data.access_token !== 'string' || !data.access_token) throw new TokenError('토큰 발급 응답에 access_token 이 없습니다.');

    const ttlSec = Number(data.expires_in) > 0 ? Number(data.expires_in) : defaultTtlSec;
    const ttlMs = ttlSec * 1000;
    // 수명이 skew 보다 짧은 토큰도 매번 재발급되지 않도록 갱신 여유는 수명의 절반을 넘지 않게 한다
    cachedToken = { value: data.access_token, expiresAt: now() + ttlMs - Math.min(skewMs, ttlMs / 2) };
    return data.access_token;
  }

  async function getAccessToken(forceRefresh = false, staleToken?: string): Promise<string> {
    if (forceRefresh && staleToken && cachedToken && cachedToken.value !== staleToken && now() < cachedToken.expiresAt) {
      // 다른 호출이 이미 새 토큰으로 바꿔 두었다
      return cachedToken.value;
    }
    if (forceRefresh) cachedToken = null;
    else if (cachedToken && now() < cachedToken.expiresAt) return cachedToken.value;
    if (!tokenPromise) {
      tokenPromise = requestNewToken().finally(() => {
        tokenPromise = null;
      });
    }
    return tokenPromise;
  }

  return {
    getAccessToken,
    invalidate() {
      cachedToken = null;
    },
  };
}
