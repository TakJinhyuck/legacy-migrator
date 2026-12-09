/**
 * legacy-migrator 백엔드 API 클라이언트 (stdio MCP 서버 → Next.js /api/*).
 * - 매 요청에 OAuth 토큰을 Authorization: Bearer 로 싣는다 (인증 비활성 시 생략).
 * - 401 이면 토큰을 강제 재발급해 한 번만 재시도한다.
 * - MCP 클라이언트의 취소 신호(signal)와 요청별 타임아웃이 fetch 까지 전파된다.
 */
import { redact } from '../mcp/diagnose';
import { joinUrl } from './env';
import { TokenError, type TokenProvider } from './token';

export interface ApiClientOptions {
  baseUrl: string;
  /** null 이면 인증 없이 호출 (로컬 앱 직접 연결) */
  tokens: TokenProvider | null;
  timeoutMs: number;
  fetch?: typeof fetch;
}

export interface ApiRequestOptions {
  body?: unknown;
  signal?: AbortSignal;
  timeoutMs?: number;
}

export interface ApiResponse<T = unknown> {
  status: number;
  ok: boolean;
  /** JSON 본문 (JSON 이 아니면 undefined) */
  data: T | undefined;
}

export class ApiError extends Error {
  constructor(
    message: string,
    public status?: number,
    public hint?: string,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

export interface ApiClient {
  request<T = unknown>(method: 'GET' | 'POST' | 'PUT' | 'DELETE', path: string, opts?: ApiRequestOptions): Promise<ApiResponse<T>>;
}

export function createApiClient(o: ApiClientOptions): ApiClient {
  const doFetch = o.fetch ?? fetch;

  return {
    async request<T>(method: 'GET' | 'POST' | 'PUT' | 'DELETE', path: string, opts: ApiRequestOptions = {}): Promise<ApiResponse<T>> {
      const url = joinUrl(o.baseUrl, path);
      const timeoutMs = opts.timeoutMs ?? o.timeoutMs;
      const timeout = AbortSignal.timeout(timeoutMs);
      const signal = opts.signal ? AbortSignal.any([opts.signal, timeout]) : timeout;
      const body = opts.body === undefined ? undefined : JSON.stringify(opts.body);

      const send = async (token: string | undefined): Promise<Response> => {
        const headers: Record<string, string> = { Accept: 'application/json' };
        if (body !== undefined) headers['Content-Type'] = 'application/json';
        if (token) headers.Authorization = `Bearer ${token}`;
        try {
          return await doFetch(url, { method, headers, body, signal });
        } catch (e) {
          const err = e as { name?: string; message?: string; cause?: { code?: string } };
          if (opts.signal?.aborted) throw new ApiError('요청이 취소되었습니다.');
          if (err?.name === 'TimeoutError' || timeout.aborted) throw new ApiError(`백엔드 응답 시간이 초과되었습니다 (${Math.round(timeoutMs / 1000)}초).`, undefined, '네트워크 상태를 확인하거나 잠시 후 다시 시도해 주세요.');
          const code = err?.cause?.code ? ` ${err.cause.code}` : '';
          throw new ApiError(
            `백엔드 API 에 연결할 수 없습니다.${code} (${redact(String(err?.message ?? e), token ? [token] : []).slice(0, 120)})`,
            undefined,
            `legacy-migrator 앱이 실행 중인지, API_BASE_URL(${o.baseUrl}) 이 맞는지 확인해 주세요.`,
          );
        }
      };

      let token = o.tokens ? await o.tokens.getAccessToken() : undefined;
      let res = await send(token);
      if (res.status === 401 && o.tokens) {
        await res.body?.cancel().catch(() => undefined);
        token = await o.tokens.getAccessToken(true, token);
        res = await send(token);
      }

      if (res.status === 401) {
        await res.body?.cancel().catch(() => undefined);
        throw o.tokens
          ? new ApiError('인증에 실패했습니다 (401). 새로 발급한 토큰도 거부되었습니다.', 401, '이 클라이언트(CLIENT_ID)에 백엔드 API 사용 권한이 있는지 확인해 주세요.')
          : new ApiError('백엔드가 인증을 요구합니다 (401).', 401, '.env 에 CLIENT_ID / CLIENT_SECRET 을 설정해 OAuth 인증을 켜 주세요.');
      }

      let data: T | undefined;
      const text = await res.text();
      if (text) {
        try {
          data = JSON.parse(text) as T;
        } catch {
          data = undefined;
        }
      }
      return { status: res.status, ok: res.ok, data };
    },
  };
}

/** 도구 결과 문구로 쓸 수 있게 오류를 정리한다. */
export function describeError(e: unknown): string {
  if (e instanceof ApiError || e instanceof TokenError) return e.hint ? `${e.message}\n조치: ${e.hint}` : e.message;
  return `예기치 않은 오류: ${e instanceof Error ? e.message : String(e)}`;
}
