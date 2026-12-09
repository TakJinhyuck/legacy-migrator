# 사내 MCP 연동 스펙 — legacy-migrator

이 문서는 `legacy-migrator` 프로젝트가 사내 MCP(Model Context Protocol) 생태계와 연결되는 방식을 다른 프로젝트에 그대로 이식할 수 있도록, **요약이 아닌 원문 코드/설정 발췌** 중심으로 정리한 것이다. 모든 경로는 리포지토리 루트(`D:\ai\legacy-migrator`) 기준이며, 줄 번호는 조사 시점 기준이다.

확인하지 못한 부분은 각 섹션에 **"확인 필요"** 로 명시했다.

> **이후 변경 (2026-12-09) — 아래 발췌보다 이 내용이 우선한다.**
> - (당시) AI 연결 방식은 `none`(정적 분석 전용) / `mcp`(사내 MCP: mock·live) 두 가지였다 — 현재는 아래 마지막 항목 참고. Ollama 분기와 `OLLAMA_URL`·`OLLAMA_MODEL` 은 삭제되었다.
> - 토큰 사용량 추정·기록을 없앴다. 사내 MCP 응답의 usage 를 읽던 `extractUsage()` 와 `src/lib/settings/tokenEstimate.ts` 는 삭제되었고, `usage.json` 에는 일시·대상 ID·연결 방식·결과만 남는다(호출 횟수 기준).
> - 월 토큰 예산(`monthlyTokenBudget`, `MONTHLY_TOKEN_BUDGET`)과 예산 확인 흐름을 없앴다. `generate_report` 에는 `confirmOverBudget` 인자가 없고, `/api/generate` 는 더 이상 409(confirm) 를 돌려주지 않는다. `src/lib/settings/budget.ts` 는 삭제되었다.
> - `maxTokens` 인자 전달(`mcp.config.json` 의 `maxTokensArg`)은 사내 MCP 요청 파라미터였으며, 아래 사내 MCP 삭제와 함께 없어졌다.
> - **stdio MCP 서버(Claude Desktop·Claude Code 연동)는 삭제되었다.** `scripts/mcp-server.ts`, `src/lib/mcp-server/{env,server,api,tools}.ts`, `tests/mcp-server.test.ts`, `npm run mcp:server` 가 없다. 이 문서의 서버 역할·도구(§3.2, §4, §6.1) 발췌는 기록용이다.
> - OAuth 토큰 캐시는 사내 Agent API 연결에서 계속 쓰이며 `src/lib/agent/token.ts` 로 옮겼다(테스트: `tests/agent-token.test.ts`). `joinUrl` 은 `src/lib/agent/client.ts` 에 있다.
> - **사내 MCP 연결 방식(`mcp`, Mock/Live)도 삭제되었다.** `src/lib/mcp/{client,config}.ts`, `mcp.config.json`, `@modelcontextprotocol/sdk` 의존성이 없다. 연결 방식은 `none` / `agent`(사내 Agent API) / `mock`(시연용) 세 가지이며, 공통 오류 진단과 Mock 은 `src/lib/ai/` 로 옮겼다(`McpFailure` → `AiFailure`). 이 문서의 사내 MCP 클라이언트 발췌는 기록용이다.

---

## 0. 요약 다이어그램

이 프로젝트는 **MCP 서버 역할**과 **MCP 클라이언트 역할**을 동시에 가진 이중 구조다.

```
[Claude Desktop / Claude Code]  --(stdio)-->  [이 프로젝트: MCP 서버]  --(HTTP /api/*)-->  [Next.js 로컬 앱]
                                                                                                  |
                                                                                                  |  (Streamable HTTP, Bearer 토큰)
                                                                                                  v
                                                                                          [사내 MCP 서버]
                                                                                       (https://mcp.example.internal/mcp)
```

- **서버 측**(`scripts/mcp-server.ts` + `src/lib/mcp-server/*`): Claude 같은 MCP 클라이언트에게 `stdio`로 도구(tools)를 노출. 내부적으로는 로컬 Next.js 앱의 `/api/*` 를 호출하는 **프록시**에 가깝다.
- **클라이언트 측**(`src/lib/mcp/client.ts` + `src/lib/mcp/config.ts`): Next.js 앱이 사내 MCP 서버(LLM 제공)에 `Streamable HTTP`로 접속해 `llm_generate` 도구를 호출.

---

## 1. 연결 구조

### 1.1 서버 vs 클라이언트

**서버 역할** — `scripts/mcp-server.ts:7-20`

```typescript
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
```

**클라이언트 역할** — `src/lib/mcp/client.ts:6-7`

```typescript
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
```

### 1.2 전송 방식

| 역할 | 전송 방식 | 근거 |
|---|---|---|
| MCP 서버 (Claude → 이 프로젝트) | **stdio** | `scripts/mcp-server.ts:7,19` `StdioServerTransport` |
| MCP 클라이언트 (이 프로젝트 → 사내 MCP) | **Streamable HTTP** | `src/lib/mcp/client.ts:7,66` `StreamableHTTPClientTransport` |

> ⚠️ **중요 주의사항** (`scripts/mcp-server.ts:5`):
> ```
> * stdout 은 MCP 프로토콜 전용 — 로그는 반드시 console.error(stderr) 로만 남긴다.
> ```
> stdio 전송에서는 stdout이 JSON-RPC 프로토콜 채널이므로, 로깅/디버그 출력은 반드시 stderr로 보내야 한다. 이 때문에 `npm run mcp:server` 실행 시 `--silent` 플래그가 필수다 (`scripts/mcp-server.ts:3`).

### 1.3 엔드포인트 URL 형식

**사내 MCP 서버 (클라이언트가 접속하는 쪽)** — `mcp.config.json:2`

```json
"defaultUrl": "https://mcp.example.internal/mcp"
```

URL 검증 로직 — `src/lib/mcp/client.ts:51-61`

```typescript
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
```

**로컬 백엔드 API (stdio 서버가 호출하는 쪽)** — `src/lib/mcp-server/env.ts:10-11`

```typescript
export const DEFAULT_API_BASE_URL = 'http://127.0.0.1:3456';
export const DEFAULT_TOKEN_PATH = '/api/v1/auth/token';
```

### 1.4 SDK 버전

`package.json:22`

```json
"@modelcontextprotocol/sdk": "^1.32.2"
```

`package.json:9-19` (관련 스크립트)

```json
"scripts": {
    "dev": "next dev -H 127.0.0.1 -p 3456",
    "build": "next build",
    "start": "next start -H 127.0.0.1 -p 3456",
    "typecheck": "tsc --noEmit",
    "test": "tsx --test \"tests/**/*.test.ts\"",
    "scan": "tsx scripts/scan-cli.ts",
    "mcp:server": "tsx scripts/mcp-server.ts",
    "dist:portable": "tsx scripts/build-portable.ts",
    "dist:verify": "tsx scripts/verify-dist.ts",
    "dist:smoke": "tsx scripts/smoke-portable.ts"
  },
```

---

## 2. 인증

### 2.1 인증 방식

**OAuth2 Client Credentials** (stdio MCP 서버 → 백엔드 API, **선택적**) + **정적 Bearer 토큰** (Next.js 앱 → 사내 MCP 서버, 사용자가 발급받은 개인 토큰).

#### (A) stdio MCP 서버 → 백엔드 API: OAuth2 Client Credentials

설정 해석 로직 — `src/lib/mcp-server/env.ts:107-124`

```typescript
export function readServerConfig(env: EnvVars = process.env): ServerConfig {
  const apiBaseUrl = validHttpUrl(env.API_BASE_URL?.trim() || DEFAULT_API_BASE_URL, 'API_BASE_URL');
  const clientId = env.CLIENT_ID?.trim() ?? '';
  const clientSecret = env.CLIENT_SECRET?.trim() ?? '';
  if (Boolean(clientId) !== Boolean(clientSecret)) {
    throw new ConfigError('CLIENT_ID 와 CLIENT_SECRET 은 함께 설정해야 합니다. (인증 없이 로컬 앱에 붙으려면 둘 다 비워 두세요)');
  }
  const tokenUrl = validHttpUrl(joinUrl(apiBaseUrl, env.TOKEN_PATH?.trim() || DEFAULT_TOKEN_PATH), 'TOKEN_PATH');
  return {
    apiBaseUrl,
    tokenUrl,
    clientId,
    clientSecret,
    authEnabled: Boolean(clientId && clientSecret),
    requestTimeoutMs: positiveInt(env.REQUEST_TIMEOUT_MS, DEFAULT_REQUEST_TIMEOUT_MS, 'REQUEST_TIMEOUT_MS'),
    generateTimeoutMs: positiveInt(env.GENERATE_TIMEOUT_MS, DEFAULT_GENERATE_TIMEOUT_MS, 'GENERATE_TIMEOUT_MS'),
  };
}
```

> `CLIENT_ID`/`CLIENT_SECRET`이 둘 다 비어 있으면 인증 없이 로컬 앱에 직접 연결(`authEnabled: false`). 둘 중 하나만 설정하면 `ConfigError` 발생 (짝 검사).

#### 토큰 발급 요청 — `src/lib/mcp-server/token.ts:58-66`

```typescript
async function requestNewToken(): Promise<string> {
    let res: Response;
    try {
      res = await doFetch(o.tokenUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
        body: new URLSearchParams({ grant_type: 'client_credentials', client_id: o.clientId, client_secret: o.clientSecret }),
        signal: AbortSignal.timeout(timeoutMs),
      });
```

- **엔드포인트**: `API_BASE_URL + TOKEN_PATH` (기본 `TOKEN_PATH=/api/v1/auth/token`, 절대 URL 지정 시 그대로 사용 — `src/lib/mcp-server/env.ts:72-75`)
- **Content-Type**: `application/x-www-form-urlencoded`
- **파라미터**: `grant_type=client_credentials`, `client_id`, `client_secret`
- **scope 파라미터**: 코드에 존재하지 않음 — **확인 필요** (사내 OAuth 서버가 scope를 요구한다면 추가 구현 필요)

#### 토큰 응답 파싱 및 오류 처리 — `src/lib/mcp-server/token.ts:73-103`

```typescript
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
```

- **응답 필드**: `access_token` (필수), `expires_in` (초 단위, 없으면 기본 300초 가정)

#### 헤더 형식 (API 호출 시) — `src/lib/mcp-server/api.ts:58-61`

```typescript
const send = async (token: string | undefined): Promise<Response> => {
        const headers: Record<string, string> = { Accept: 'application/json' };
        if (body !== undefined) headers['Content-Type'] = 'application/json';
        if (token) headers.Authorization = `Bearer ${token}`;
```

#### 401 처리 및 재시도 — `src/lib/mcp-server/api.ts:77-90`

```typescript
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
```

#### (B) Next.js 앱 → 사내 MCP 서버: 개인 Bearer 토큰 + 헤더 템플릿

사내 MCP 서버 인증은 OAuth가 아니라, **사용자가 사내 포털에서 개인적으로 발급받은 토큰**을 설정 화면(`/settings`)에 입력해 사용하는 방식이다. 헤더는 `mcp.config.json`의 템플릿을 런타임에 치환해서 만든다.

헤더 템플릿 정의 — `mcp.config.json:3-6`

```json
"headers": {
    "Authorization": "Bearer ${MCP_TOKEN}",
    "X-User-Id": "${MCP_USER_ID}"
  },
```

템플릿 치환 로직 — `src/lib/mcp/config.ts:57-69`

```typescript
export function renderHeaders(template: Record<string, string>, vars: { MCP_TOKEN: string; MCP_USER_ID: string }): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(template)) {
    let missing = false;
    const rendered = v.replace(/\$\{(MCP_TOKEN|MCP_USER_ID)\}/g, (_, name: 'MCP_TOKEN' | 'MCP_USER_ID') => {
      const val = vars[name];
      if (!val) missing = true;
      return val;
    });
    if (!missing) out[k] = rendered;
  }
  return out;
}
```

> 값이 없는 변수가 포함된 헤더는 **아예 보내지 않는다** (예: 사번이 비어 있으면 `X-User-Id` 생략). "Bearer " 만 보내는 사고 방지 목적 (`src/lib/mcp/config.ts:54-55` 주석).

클라이언트 연결 시 헤더 적용 — `src/lib/mcp/client.ts:63-70`

```typescript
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
```

### 2.2 토큰 발급 URL / 파라미터 / scope / 헤더 — 요약표

| 항목 | 값 | 근거 |
|---|---|---|
| 발급 URL | `{API_BASE_URL}{TOKEN_PATH}` (기본 `http://127.0.0.1:3456/api/v1/auth/token`) | `src/lib/mcp-server/env.ts:10-11,114` |
| grant_type | `client_credentials` | `src/lib/mcp-server/token.ts:64` |
| 요청 Content-Type | `application/x-www-form-urlencoded` | `src/lib/mcp-server/token.ts:63` |
| 요청 파라미터 | `grant_type`, `client_id`, `client_secret` | `src/lib/mcp-server/token.ts:64` |
| scope | 코드에 없음 | **확인 필요** |
| 응답 필드 | `access_token`, `expires_in`(초) | `src/lib/mcp-server/token.ts:91,99` |
| API 호출 헤더 | `Authorization: Bearer {access_token}` | `src/lib/mcp-server/api.ts:61` |
| 사내 MCP 호출 헤더 | `Authorization: Bearer ${MCP_TOKEN}`, `X-User-Id: ${MCP_USER_ID}` (템플릿, `mcp.config.json`에서 조정 가능) | `mcp.config.json:3-6` |

### 2.3 토큰 캐싱·갱신 로직 (전체 코드)

`src/lib/mcp-server/token.ts:1-127` 전체

```typescript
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
```

**동작 특성**:
- 만료 60초 전(또는 TTL의 절반 중 더 이른 시점)부터 자동 갱신
- 동시 호출 시 발급 요청 **단일화**(single-flight, `tokenPromise` 공유)
- 401 수신 시 `getAccessToken(true, 거부된토큰)`으로 강제 재발급. 이미 다른 호출이 교체해둔 토큰이 있으면 재사용(중복 발급 방지)
- 오류 메시지에 `client_secret`이 절대 노출되지 않도록 `redact()` 적용 (`src/lib/mcp-server/token.ts:70`)

### 2.4 환경변수 목록 (값 제외, 이름과 용도만)

#### stdio MCP 서버용 (`src/lib/mcp-server/env.ts`, README.md "stdio MCP 서버" 섹션)

| 변수명 | 용도 | 기본값 | 근거 |
|---|---|---|---|
| `ENV_PATH` | `.env` 파일 경로 지정 | `./.env` | `src/lib/mcp-server/env.ts:58` |
| `API_BASE_URL` | 로컬 Next.js 앱 루트 주소 | `http://127.0.0.1:3456` | `src/lib/mcp-server/env.ts:10,108` |
| `CLIENT_ID` | OAuth 클라이언트 ID (둘 다 비우면 인증 없음) | (없음) | `src/lib/mcp-server/env.ts:109` |
| `CLIENT_SECRET` | OAuth 클라이언트 시크릿 | (없음) | `src/lib/mcp-server/env.ts:110` |
| `TOKEN_PATH` | 토큰 발급 경로 (절대 URL도 가능) | `/api/v1/auth/token` | `src/lib/mcp-server/env.ts:11,114` |
| `REQUEST_TIMEOUT_MS` | 일반 API 요청 타임아웃(ms) | `30000` | `src/lib/mcp-server/env.ts:12,121` |
| `GENERATE_TIMEOUT_MS` | 설계서 생성(LLM 호출) 타임아웃(ms) | `310000` | `src/lib/mcp-server/env.ts:14,122` |

#### Next.js 앱 개인 설정용 (`src/lib/settings/store.ts:108-116`)

| 변수명 | 용도 | 기본값 | 근거 |
|---|---|---|---|
| `LLM_PROVIDER` | 연결 방식 (`none`/`mcp`/`ollama`) | `none` | `src/lib/settings/store.ts:108,111` |
| `MCP_MODE` | MCP 모드 (`mock`/`live`) | `mock` | `src/lib/settings/store.ts:109,112` |
| `MCP_URL` | 사내 MCP 서버 URL | `mcp.config.json`의 `defaultUrl` | `src/lib/settings/store.ts:113` |
| `MCP_USER_ID` | 사용자 식별자(사번 등, `X-User-Id` 헤더용) | `''` | `src/lib/settings/store.ts:114` |
| `MCP_TOKEN` | 사내 MCP 개인 토큰 (**비밀값**) | `''` | `src/lib/settings/store.ts:115` |
| `MONTHLY_TOKEN_BUDGET` | 월간 토큰 사용 예산 | `null` | `src/lib/settings/store.ts:110,116` |
| `OLLAMA_URL` | (대안 백엔드) Ollama 서버 주소 | `http://127.0.0.1:11434` | `src/lib/settings/store.ts:124` |
| `OLLAMA_MODEL` | (대안 백엔드) Ollama 모델명 | `llama3.1` | `src/lib/settings/store.ts:125` |

> 설정 우선순위 (`src/lib/settings/store.ts:3`): **개인 설정(`settings.json`) > 환경변수 > 배포판 `mcp.config.json` 기본값 > 내장 기본값**

> `.env.example` 파일은 **코드베이스에 존재하지 않음** — 확인 필요 (신규 프로젝트에 이식 시 직접 작성 권장).

---

## 3. 설정 파일

### 3.1 `mcp.config.json` (배포판 공통 설정, 전체 원문)

```json
{
  "defaultUrl": "https://mcp.example.internal/mcp",
  "headers": {
    "Authorization": "Bearer ${MCP_TOKEN}",
    "X-User-Id": "${MCP_USER_ID}"
  },
  "roles": {
    "llm_generate": {
      "tool": "llm_generate",
      "promptArg": "prompt",
      "maxTokensArg": "maxTokens",
      "timeoutMs": 120000
    }
  }
}
```

> 이 파일에는 **개인 토큰/계정을 절대 넣지 않는다** — `${MCP_TOKEN}`, `${MCP_USER_ID}` 자리표시자만 사용 (`src/lib/mcp/config.ts:3` 주석).

로더 + 기본값 병합 — `src/lib/mcp/config.ts:18-51`

```typescript
export interface McpRoleConfig {
  /** 호출할 MCP 도구 이름 */
  tool: string;
  /** 프롬프트를 넘길 인자 이름 */
  promptArg: string;
  /** 최대 출력 토큰 인자 이름(선택) */
  maxTokensArg?: string;
  timeoutMs: number;
}

export interface McpConfig {
  defaultUrl: string;
  headers: Record<string, string>;
  roles: { llm_generate: McpRoleConfig };
}

export const DEFAULT_TIMEOUT_MS = 120000;

export const DEFAULT_MCP_CONFIG: McpConfig = {
  defaultUrl: 'https://mcp.example.internal/mcp',
  headers: { Authorization: 'Bearer ${MCP_TOKEN}' },
  roles: { llm_generate: { tool: 'llm_generate', promptArg: 'prompt', maxTokensArg: 'maxTokens', timeoutMs: DEFAULT_TIMEOUT_MS } },
};

export function mergeMcpConfig(partial: Partial<McpConfig> | undefined): McpConfig {
  const p = partial ?? {};
  const role = { ...DEFAULT_MCP_CONFIG.roles.llm_generate, ...(p.roles?.llm_generate ?? {}) };
  if (!Number.isFinite(role.timeoutMs) || role.timeoutMs <= 0) role.timeoutMs = DEFAULT_TIMEOUT_MS;
  return {
    defaultUrl: typeof p.defaultUrl === 'string' && p.defaultUrl.trim() ? p.defaultUrl.trim() : DEFAULT_MCP_CONFIG.defaultUrl,
    headers: p.headers && typeof p.headers === 'object' ? { ...p.headers } : { ...DEFAULT_MCP_CONFIG.headers },
    roles: { llm_generate: role },
  };
}

export function loadMcpConfig(baseDir: string = process.cwd()): McpConfig {
  const file = path.join(baseDir, 'mcp.config.json');
  if (!existsSync(file)) return mergeMcpConfig(undefined);
  try {
    return mergeMcpConfig(JSON.parse(readFileSync(file, 'utf8')));
  } catch {
    return mergeMcpConfig(undefined);
  }
}
```

### 3.2 Claude Desktop / Claude Code 등록 설정 (`README.md` 발췌, 비밀값 `<REDACTED>` 처리)

README.md의 "stdio MCP 서버" 섹션 원문:

```json
{
  "mcpServers": {
    "legacy-migrator": {
      "command": "node",
      "args": ["D:/ai/legacy-migrator/node_modules/tsx/dist/cli.mjs", "D:/ai/legacy-migrator/scripts/mcp-server.ts"],
      "env": { "ENV_PATH": "D:/ai/legacy-migrator/.env" }
    }
  }
}
```

> stdout 오염을 막기 위해 `npm` 대신 `node`로 직접 `tsx` CLI를 실행한다. (README.md 주석)
> 비밀값(`CLIENT_ID`/`CLIENT_SECRET`)을 `env` 블록에 직접 넣는 대신 `ENV_PATH`로 `.env` 파일을 가리키는 방식을 택했다 — 설정 파일(버전관리 대상이 될 수 있는 JSON)에 비밀값이 평문으로 남지 않도록 하는 설계.

이 프로젝트에는 `.mcp.json` / `claude_desktop_config.json` 자체가 리포지토리에 커밋되어 있지 않음 (사용자 로컬 환경에 개별 생성) — **정상**. 다른 프로젝트에 이식 시 위 템플릿을 그대로 사용하되 `args` 경로만 교체하면 된다.

### 3.3 `.claude/settings.json` (Claude Code 권한 제어, 전체 원문)

```json
{
  "permissions": {
    "deny": [
      "Read(./.env)",
      "Read(./.env.local)",
      "Read(./.env.*)",
      "Read(./workspace/**)",
      "Edit(./.env)",
      "Edit(./.env.local)",
      "Edit(./workspace/**)",
      "Grep(./workspace/**)",
      "Glob(./workspace/**)",
      "Bash(cat .env*)",
      "Bash(cat ./workspace/*)"
    ]
  }
}
```

> 목적: Claude Code 에이전트가 환경변수 파일과 사용자 데이터(`workspace/`)에 직접 접근하지 못하도록 차단. 다른 프로젝트에 이식 시 그대로 재사용 가능한 패턴.

---

## 4. 도구(Tools)/리소스/프롬프트

### 4.1 노출하는 MCP 도구 전체 정의 (inputSchema 포함, 전체 원문)

`src/lib/mcp-server/tools.ts:21-72`

```typescript
export const TOOL_DEFINITIONS: Tool[] = [
  {
    name: 'get_status',
    description: 'legacy-migrator 의 AI 연결 상태(정적 분석 전용 / MCP mock·live / Ollama)와 이번 달 토큰 사용량·예산을 조회합니다.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'scan_project',
    description:
      'Java 1.6 + Oracle + MyBatis 3.0 레거시 소스 폴더를 읽기 전용으로 정적 분석(스캔)하고 결과를 저장합니다. 요약 통계와 분석 단위 수를 돌려줍니다. 경로를 생략하면 내장 샘플(./fixtures/sample-legacy)을 스캔합니다.',
    inputSchema: {
      type: 'object',
      properties: { root: { type: 'string', description: '스캔할 레거시 프로젝트 폴더 경로 (앱이 실행 중인 PC 기준)' } },
    },
  },
  {
    name: 'list_units',
    description: '마지막 스캔 결과의 분석 단위(API 체인 / 미연결 SQL) 목록을 조회합니다. 난이도·종류·키워드로 거를 수 있습니다. 여기서 얻은 id 를 get_report / generate_report 에 사용합니다.',
    inputSchema: {
      type: 'object',
      properties: {
        difficulty: { type: 'string', enum: ['상', '중', '하'], description: '전환 난이도' },
        kind: { type: 'string', enum: ['api', 'sql'], description: 'api: 컨트롤러 체인, sql: 미연결 SQL' },
        query: { type: 'string', description: '제목·URL·쿼리 ID·FC 함수 이름에 포함된 키워드' },
        limit: { type: 'number', description: '최대 개수 (기본 50, 최대 500)' },
      },
    },
  },
  {
    name: 'get_report',
    description: '저장된 Spring Boot + MySQL 전환 설계서(Markdown)를 조회합니다. 토큰을 사용하지 않습니다.',
    inputSchema: {
      type: 'object',
      properties: { unitId: { type: 'string', description: 'list_units 로 얻은 분석 단위 id' } },
      required: ['unitId'],
    },
  },
  {
    name: 'generate_report',
    description:
      'AI 로 전환 설계서를 생성합니다. 이미 생성된 설계서가 있으면 토큰을 쓰지 않고 캐시를 돌려줍니다(regenerate=true 일 때만 다시 생성). 월 예산 80% 이상이 예상되면 생성하지 않고 확인을 요청하므로, 사용자 동의를 받은 뒤 confirmOverBudget=true 로 다시 호출하세요.',
    inputSchema: {
      type: 'object',
      properties: {
        unitId: { type: 'string', description: 'list_units 로 얻은 분석 단위 id' },
        regenerate: { type: 'boolean', description: '캐시를 무시하고 다시 생성 (토큰 사용)' },
        confirmOverBudget: { type: 'boolean', description: '예산 경고를 사용자가 확인한 경우 true' },
      },
      required: ['unitId'],
    },
  },
];
```

### 4.2 서버 등록 (`capabilities`, `instructions`) — `src/lib/mcp-server/server.ts:24-39`

```typescript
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
```

### 4.3 tool 응답 형식 (content 구조)

응답 빌더 — `src/lib/mcp-server/tools.ts:74-75`

```typescript
const text = (t: string, isError = false): CallToolResult => ({ content: [{ type: 'text', text: t }], ...(isError ? { isError: true } : {}) });
const json = (v: unknown) => JSON.stringify(v, null, 2);
```

→ 모든 응답은 `{ content: [{ type: 'text', text: '...' }], isError?: true }` 형태. 이 프로젝트는 `text` 타입만 사용하며, `resource`/`image` 등 다른 content 타입은 사용하지 않음.

### 4.4 에러 처리 코드

핸들러 최상위 try/catch — `src/lib/mcp-server/tools.ts:200-222`

```typescript
export async function callTool(name: string, args: Record<string, unknown> | undefined, ctx: ToolContext): Promise<CallToolResult> {
  const a = args ?? {};
  try {
    switch (name) {
      case 'get_status':
        return await getStatus(ctx);
      case 'scan_project':
        return await scanProject(a, ctx);
      case 'list_units':
        return await listUnits(a, ctx);
      case 'get_report':
        return await getReport(a, ctx);
      case 'generate_report':
        return await generateReport(a, ctx);
      default:
        throw new McpError(ErrorCode.InvalidParams, `Unknown tool: ${name}`);
    }
  } catch (e) {
    if (e instanceof McpError) throw e;
    return text(describeError(e), true);
  }
}
```

**오류 처리 2단계 구분**:
1. 알 수 없는 도구명 / 잘못된 인자 → `McpError`(프로토콜 레벨 오류)로 throw — `src/lib/mcp-server/tools.ts:80,86,144,216`
2. 백엔드 API 실패 → `isError: true`인 정상 `CallToolResult`로 반환 (프로토콜 자체는 성공) — `apiFailure()` 함수

백엔드 실패 → 도구 오류 변환 — `src/lib/mcp-server/tools.ts:93-97`

```typescript
function apiFailure(res: ApiResponse, fallback: string): CallToolResult {
  const d = (res.data ?? {}) as { error?: unknown; hint?: unknown };
  const msg = typeof d.error === 'string' ? d.error : `${fallback} (HTTP ${res.status})`;
  return text(typeof d.hint === 'string' ? `${msg}\n조치: ${d.hint}` : msg, true);
}
```

예외 → 사람이 읽을 메시지 변환 — `src/lib/mcp-server/api.ts:107-110`

```typescript
export function describeError(e: unknown): string {
  if (e instanceof ApiError || e instanceof TokenError) return e.hint ? `${e.message}\n조치: ${e.hint}` : e.message;
  return `예기치 않은 오류: ${e instanceof Error ? e.message : String(e)}`;
}
```

### 4.5 호출 예시와 응답 예시

#### 예시 1 — `get_status` 호출/응답

핸들러 코드 (`src/lib/mcp-server/tools.ts:111-116`):

```typescript
async function getStatus(ctx: ToolContext): Promise<CallToolResult> {
  const res = await ctx.api.request<{ status: ConnectionStatus; usage: MonthlySummary }>('GET', '/api/status', { signal: ctx.signal });
  if (!res.ok || !res.data) return apiFailure(res, '상태를 조회하지 못했습니다.');
  const { status, usage } = res.data;
  return text([`연결 상태: ${status.label} (설계서 생성 ${status.canGenerate ? '가능' : '불가'})`, status.reason ? `사유: ${status.reason}` : '', usageLine(usage), '', json(res.data)].filter(Boolean).join('\n'));
}
```

요청: `{ "name": "get_status", "arguments": {} }`

응답 예시(형태):
```
연결 상태: Mock (설계서 생성 가능)
이번 달 사용량: 1회, 약 10 토큰

{
  "status": { "label": "Mock", "canGenerate": true },
  "usage": { "calls": 1, "totalTokens": 10, "budget": null, "percent": null }
}
```
(테스트 픽스처 `tests/mcp-server.test.ts:71` 응답 형태 기반)

#### 예시 2 — `generate_report` 호출/응답 (예산 확인 분기 포함)

핸들러 코드 (`src/lib/mcp-server/tools.ts:177-198`):

```typescript
async function generateReport(args: Record<string, unknown>, ctx: ToolContext): Promise<CallToolResult> {
  const unitId = reqString(args, 'unitId');
  const res = await ctx.api.request<GenerateResponse>('POST', '/api/generate', {
    body: { unitId, regenerate: optBool(args, 'regenerate'), confirmOverBudget: optBool(args, 'confirmOverBudget') },
    signal: ctx.signal,
    timeoutMs: ctx.generateTimeoutMs,
  });
  const d = res.data;
  if (res.status === 409 && d?.kind === 'confirm') {
    return text(
      [
        `예산 확인 필요 — 이번 호출(예상 약 ${d.estimate.totalTokens.toLocaleString('ko-KR')} 토큰) 후 월 예산의 ${d.percent}% 에 도달합니다 (${d.level === 'over' ? '초과' : '80% 이상'}).`,
        `현재 사용 ${d.used.toLocaleString('ko-KR')} / 예산 ${d.budget.toLocaleString('ko-KR')} 토큰`,
        '설계서는 생성하지 않았습니다. 사용자에게 확인을 받은 뒤 confirmOverBudget=true 로 다시 호출하세요.',
      ].join('\n'),
    );
  }
  if (!res.ok || !d || d.kind === 'confirm') return apiFailure(res, '설계서 생성에 실패했습니다.');
  const head = d.kind === 'cached' ? '저장된 설계서(캐시)를 돌려줍니다 — 토큰 사용 없음. 새로 만들려면 regenerate=true.' : '설계서를 새로 생성해 저장했습니다.';
  const missing = d.missing.length ? `\n⚠ 누락된 섹션: ${d.missing.join(', ')}` : '';
  return text([`<!-- ${head} ${usageLine(d.usage)} -->${missing}`, '', d.report.markdown].join('\n'));
}
```

요청: `{ "name": "generate_report", "arguments": { "unitId": "api.OrderController.orderList" } }`

예산 초과 시 응답(409 분기):
```
예산 확인 필요 — 이번 호출(예상 약 1,500 토큰) 후 월 예산의 85% 에 도달합니다 (80% 이상).
현재 사용 8,000 / 예산 10,000 토큰
설계서는 생성하지 않았습니다. 사용자에게 확인을 받은 뒤 confirmOverBudget=true 로 다시 호출하세요.
```

정상 생성 시 응답:
```
<!-- 설계서를 새로 생성해 저장했습니다. 이번 달 사용량: 2회, 약 1,801 토큰 -->

## 1. 전환 개요
...(markdown 설계서 본문)
```

#### 클라이언트 측 — 사내 MCP `llm_generate` 호출 예시

`src/lib/mcp/client.ts:90-102`:

```typescript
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
```

테스트에서 확인된 실제 호출/응답 쌍 (`tests/mcp.test.ts:99-105`, `tests/helpers/mcpServer.ts:61-65`):

```typescript
// 호출
const out = await live(s.url).generate('안녕하세요 프롬프트', { maxTokens: 777 });
// 기대 결과
assert.match(out.text, /서버 응답/);
assert.deepEqual(out.usage, { inputTokens: 1234, outputTokens: 567 });
assert.deepEqual(s.calls.at(-1), { name: 'llm_generate', args: { prompt: '안녕하세요 프롬프트', maxTokens: 777 } });
```

테스트 서버의 실제 응답 형태 (`tests/helpers/mcpServer.ts:61-65`):
```typescript
if (opts.generateIsError) return { isError: true, content: [{ type: 'text' as const, text: '모델 쿼터 초과' }] };
return {
  content: [{ type: 'text' as const, text: '## 1. 응답\n\n서버 응답입니다.' }],
  ...(opts.withUsage ? { _meta: { usage: { input_tokens: 1234, output_tokens: 567 } } } : {}),
};
```

usage 추출 로직 (여러 표기법을 관대하게 처리) — `src/lib/mcp/client.ts:24-36`:

```typescript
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
```

---

## 5. 사내 특화 규칙

### 5.1 프록시 / 사내 CA / 네트워크 제약

**코드베이스에 전용 프록시 설정(HTTP_PROXY/NO_PROXY 처리) 또는 사내 CA 로딩 코드는 없음 — 확인 필요.**

다만 오류 진단 메시지에서 프록시/VPN/인증서를 언급하며 사용자에게 외부 확인을 요청하는 패턴이 존재한다:

`src/lib/mcp/diagnose.ts:48-49`
```typescript
network: { message: '서버에 연결할 수 없습니다.', hint: 'VPN 연결, URL 의 호스트·포트, 사내 프록시 설정을 확인해 주세요.' },
tls: { message: '보안 연결(HTTPS 인증서) 검증에 실패했습니다.', hint: '사내 인증서가 이 PC 에 등록되어 있는지 IT 담당자에게 문의해 주세요.' },
```

TLS 오류 감지 — `src/lib/mcp/diagnose.ts:92`
```typescript
if (c && /CERT|SSL|TLS|SELF_SIGNED|UNABLE_TO_VERIFY/i.test(c)) return failure('tls', c);
```

> 즉, 이 프로젝트는 Node.js 기본 `fetch`/undici에 의존하며, 사내 CA 인증서 신뢰는 **OS 레벨 인증서 스토어 또는 `NODE_EXTRA_CA_CERTS` 환경변수**에 맡기는 것으로 추정된다 (코드상 명시적 설정 없음). 프록시도 Node.js의 `undici`가 `HTTP_PROXY`/`HTTPS_PROXY` 환경변수를 인식하는지는 Node 버전에 따라 다르므로 **확인 필요**.

### 5.2 사용량 제한 / 토큰 가드

#### 로컬 요청 보호 가드 (CSRF/DNS 리바인딩 방어, 전체 코드)

`src/lib/security/guard.ts` 전체:

```typescript
/**
 * 로컬 API 보호: 로컬 도구가 웹페이지의 교차 출처 요청(CSRF)이나 DNS 리바인딩으로 악용되지 않도록
 * 변경 요청의 Host/Origin 을 검사한다. (토큰·설정 변경, 호출 비용 발생 API 에 적용)
 */
const LOCAL_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]', '::1']);

function hostnameOf(hostHeader: string): string {
  // "127.0.0.1:3456", "[::1]:3456"
  if (hostHeader.startsWith('[')) return hostHeader.slice(0, hostHeader.indexOf(']') + 1);
  return hostHeader.split(':')[0];
}

export interface GuardResult {
  ok: boolean;
  message?: string;
}

export function checkLocalRequest(req: Pick<Request, 'headers'>, extraAllowedHosts: string[] = []): GuardResult {
  const host = req.headers.get('host') ?? '';
  const hn = hostnameOf(host).toLowerCase();
  if (!LOCAL_HOSTS.has(hn) && !extraAllowedHosts.map((h) => h.toLowerCase()).includes(hn)) {
    return { ok: false, message: '허용되지 않은 호스트로 접근했습니다. 이 도구는 127.0.0.1 에서만 사용할 수 있습니다.' };
  }
  const origin = req.headers.get('origin');
  if (origin && origin !== 'null') {
    let o: URL;
    try {
      o = new URL(origin);
    } catch {
      return { ok: false, message: '잘못된 Origin 입니다.' };
    }
    if (o.host.toLowerCase() !== host.toLowerCase()) return { ok: false, message: '다른 출처에서 온 요청은 허용되지 않습니다.' };
  } else if (origin === 'null') {
    return { ok: false, message: '출처를 확인할 수 없는 요청은 허용되지 않습니다.' };
  }
  const site = req.headers.get('sec-fetch-site');
  if (site && site !== 'same-origin' && site !== 'none') return { ok: false, message: '다른 사이트에서 온 요청은 허용되지 않습니다.' };
  return { ok: true };
}
```

#### 토큰 사용량 원장 (audit, 전체 코드)

`src/lib/settings/usage.ts` 전체:

```typescript
/**
 * 로컬 사용량 원장 (usage.json, 사용자 데이터 홈).
 * 프롬프트 원문과 토큰 비밀값은 절대 기록하지 않는다 — 일시·대상 ID·토큰 수·결과만 남긴다.
 */
import path from 'node:path';
import { getUserDataDir } from '../paths';
import { readJsonOrNull, writeJsonAtomic } from '../store/json';
import { levelFor, type MonthlySummary } from './budget';

export { estimateCall, estimateTokens, DEFAULT_MAX_OUTPUT_TOKENS } from './tokenEstimate';
export { levelFor, projectBudget, type BudgetLevel, type MonthlySummary } from './budget';

export type UsageStatus = 'success' | 'aborted' | 'failed';

export interface UsageEntry {
  /** ISO 시각 */
  at: string;
  /** 대상 API/SQL 단위 ID (예: api.OrderController.orderList) */
  unitId: string;
  inputTokens: number;
  outputTokens: number;
  /** true 면 응답 usage 가 아닌 길이 기반 추정치 */
  estimated: boolean;
  status: UsageStatus;
  provider: string;
  /** 실패 사유 코드(비밀값 아님). 예: auth, timeout */
  reason?: string;
}

interface UsageFile {
  version: 1;
  entries: UsageEntry[];
}

const MAX_ENTRIES = 5000;

export function usageFile(dataDir: string = getUserDataDir()): string {
  return path.join(dataDir, 'usage.json');
}

export function monthKey(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

export async function loadUsage(dataDir?: string): Promise<UsageEntry[]> {
  const f = await readJsonOrNull<UsageFile>(usageFile(dataDir));
  return Array.isArray(f?.entries) ? f!.entries : [];
}

// 같은 프로세스 내 동시 기록 직렬화
let queue: Promise<unknown> = Promise.resolve();

export function recordUsage(entry: Omit<UsageEntry, 'at'> & { at?: string }, dataDir?: string): Promise<UsageEntry> {
  const full: UsageEntry = {
    at: entry.at ?? new Date().toISOString(),
    unitId: entry.unitId,
    inputTokens: Math.max(0, Math.round(entry.inputTokens)),
    outputTokens: Math.max(0, Math.round(entry.outputTokens)),
    estimated: entry.estimated,
    status: entry.status,
    provider: entry.provider,
    ...(entry.reason ? { reason: entry.reason } : {}),
  };
  const run = queue.then(async () => {
    const entries = await loadUsage(dataDir);
    entries.push(full);
    const trimmed = entries.length > MAX_ENTRIES ? entries.slice(-MAX_ENTRIES) : entries;
    await writeJsonAtomic(usageFile(dataDir), { version: 1, entries: trimmed } satisfies UsageFile);
    return full;
  });
  queue = run.catch(() => undefined);
  return run;
}

export async function resetUsage(dataDir?: string): Promise<void> {
  await writeJsonAtomic(usageFile(dataDir), { version: 1, entries: [] } satisfies UsageFile);
}

export function summarizeMonth(entries: UsageEntry[], budget: number | null, now: Date = new Date()): MonthlySummary {
  const key = monthKey(now);
  const mine = entries.filter((e) => monthKey(new Date(e.at)) === key);
  const s: MonthlySummary = {
    month: key,
    calls: mine.length,
    success: mine.filter((e) => e.status === 'success').length,
    aborted: mine.filter((e) => e.status === 'aborted').length,
    failed: mine.filter((e) => e.status === 'failed').length,
    inputTokens: mine.reduce((a, e) => a + e.inputTokens, 0),
    outputTokens: mine.reduce((a, e) => a + e.outputTokens, 0),
    totalTokens: 0,
    budget,
    percent: null,
    level: 'none',
  };
  s.totalTokens = s.inputTokens + s.outputTokens;
  if (budget && budget > 0) s.percent = Math.round((s.totalTokens / budget) * 1000) / 10;
  s.level = levelFor(s.percent);
  return s;
}

export async function loadMonthlySummary(budget: number | null, dataDir?: string, now?: Date): Promise<MonthlySummary> {
  return summarizeMonth(await loadUsage(dataDir), budget, now);
}
```

> 예산(`monthlyTokenBudget`) 초과 시 `generate_report`가 409로 차단하고 사용자 확인(`confirmOverBudget=true`)을 요구하는 흐름은 `src/lib/mcp-server/tools.ts:185-193` 참조(§4.5 예시 2).

### 5.3 로깅/감사 규칙

#### 토큰/비밀값 마스킹 공통 유틸 — `src/lib/mcp/diagnose.ts:34-39`

```typescript
/** 문자열에서 비밀값을 지운다. */
export function redact(text: string, secrets: string[]): string {
  let out = text;
  for (const s of secrets) if (s && s.length >= 4) out = out.split(s).join('****');
  return out.replace(/(Bearer\s+)[A-Za-z0-9._~+/=-]{8,}/gi, '$1****');
}
```

> `token.ts`(`src/lib/mcp-server/token.ts:9,70`), `api.ts`(`src/lib/mcp-server/api.ts:7,70`), `client.ts`(`src/lib/mcp/client.ts:48,72`) 전부 이 `redact()`를 공통으로 사용해 오류 메시지에 비밀값이 섞이지 않도록 한다 — **이 프로젝트의 핵심 공통 유틸.**

#### 설정 저장 시 토큰 마스킹 — `src/lib/settings/store.ts:70-73`

```typescript
export function maskToken(token: string): string {
  if (!token) return '';
  return token.length <= 4 ? '****' : `****${token.slice(-4)}`;
}
```

→ 브라우저에는 `hasToken: boolean` + `tokenMasked` 문자열만 내려가고 토큰 원문은 절대 내려주지 않는다 (`src/lib/settings/store.ts:142-143`).

#### 오류 분류/진단 공통 유틸 (전체 코드)

`src/lib/mcp/diagnose.ts` 전체:

```typescript
/**
 * MCP/LLM 호출 실패를 한국어 운영자 언어로 바꿔 주는 진단기.
 * 사용자에게 보이는 문구에는 토큰·헤더 값을 절대 넣지 않는다.
 */

export type McpFailureCode =
  | 'no_token'
  | 'bad_url'
  | 'auth'
  | 'forbidden'
  | 'not_found'
  | 'timeout'
  | 'network'
  | 'tls'
  | 'aborted'
  | 'no_tool'
  | 'tool_error'
  | 'empty'
  | 'server'
  | 'unknown';

export class McpFailure extends Error {
  constructor(
    public code: McpFailureCode,
    message: string,
    /** 사용자에게 보여줄 조치 안내 */
    public hint?: string,
  ) {
    super(message);
    this.name = 'McpFailure';
  }
}

/** 문자열에서 비밀값을 지운다. */
export function redact(text: string, secrets: string[]): string {
  let out = text;
  for (const s of secrets) if (s && s.length >= 4) out = out.split(s).join('****');
  return out.replace(/(Bearer\s+)[A-Za-z0-9._~+/=-]{8,}/gi, '$1****');
}

const MESSAGES: Record<McpFailureCode, { message: string; hint?: string }> = {
  no_token: { message: '개인 토큰이 등록되어 있지 않습니다.', hint: '[설정]에서 본인의 사내 MCP 토큰을 입력하고 저장한 뒤 다시 시도해 주세요.' },
  bad_url: { message: '사내 MCP URL 형식이 올바르지 않습니다.', hint: 'http:// 또는 https:// 로 시작하는 전체 주소를 입력해 주세요.' },
  auth: { message: '인증에 실패했습니다 (401). 토큰이 만료되었거나 잘못되었습니다.', hint: '사내 포털에서 개인 토큰을 재발급한 뒤 [설정]에 다시 저장해 주세요.' },
  forbidden: { message: '접근 권한이 없습니다 (403). 이 토큰에는 해당 도구를 사용할 권한이 없습니다.', hint: '토큰 발급 범위(scope)를 확인하거나 MCP 담당자에게 권한을 요청해 주세요.' },
  not_found: { message: 'MCP 서버 주소를 찾을 수 없습니다 (404).', hint: 'URL 경로(예: /mcp)가 맞는지 확인해 주세요.' },
  timeout: { message: '응답 시간이 초과되었습니다.', hint: '사내망/VPN 연결 상태를 확인하거나, 소스 조각을 줄여 다시 시도해 주세요.' },
  network: { message: '서버에 연결할 수 없습니다.', hint: 'VPN 연결, URL 의 호스트·포트, 사내 프록시 설정을 확인해 주세요.' },
  tls: { message: '보안 연결(HTTPS 인증서) 검증에 실패했습니다.', hint: '사내 인증서가 이 PC 에 등록되어 있는지 IT 담당자에게 문의해 주세요.' },
  aborted: { message: '사용자가 요청을 중단했습니다.' },
  no_tool: { message: '사내 MCP 서버에 필요한 도구가 없습니다.', hint: 'mcp.config.json 의 llm_generate.tool 이름이 서버의 도구 목록과 일치하는지 확인해 주세요.' },
  tool_error: { message: 'MCP 도구가 오류를 반환했습니다.' },
  empty: { message: 'MCP 도구가 빈 응답을 반환했습니다.', hint: '잠시 후 다시 시도하고, 반복되면 MCP 담당자에게 문의해 주세요.' },
  server: { message: 'MCP 서버 내부 오류가 발생했습니다.', hint: '잠시 후 다시 시도해 주세요.' },
  unknown: { message: '알 수 없는 오류가 발생했습니다.' },
};

export function failure(code: McpFailureCode, detail?: string): McpFailure {
  const m = MESSAGES[code];
  return new McpFailure(code, detail ? `${m.message} (${detail})` : m.message, m.hint);
}

function errCode(e: unknown): string | undefined {
  const x = e as { code?: unknown; cause?: { code?: unknown } } | undefined;
  const c = x?.cause?.code ?? x?.code;
  return typeof c === 'string' ? c : undefined;
}

/** 임의의 예외를 McpFailure 로 분류한다. secrets 는 상세 문구에서 가려진다. */
export function diagnoseError(e: unknown, secrets: string[] = [], signal?: AbortSignal): McpFailure {
  if (e instanceof McpFailure) return e;
  const err = e as { name?: string; message?: string; code?: unknown };
  const raw = redact(String(err?.message ?? e ?? ''), secrets);
  const detail = raw.length > 160 ? raw.slice(0, 157) + '...' : raw;

  if (signal?.aborted || err?.name === 'AbortError') return failure('aborted');
  if (err?.name === 'TimeoutError') return failure('timeout');

  const status = typeof err?.code === 'number' ? err.code : undefined;
  if (err?.name === 'UnauthorizedError' || status === 401 || /\b401\b|unauthori[sz]ed/i.test(raw)) return failure('auth');
  if (status === 403 || /\b403\b|forbidden/i.test(raw)) return failure('forbidden');
  if (status === 404 || /\b404\b/.test(raw)) return failure('not_found');
  if (status !== undefined && status >= 500 && status < 600) return failure('server', `HTTP ${status}`);
  if (/\b5\d\d\b/.test(raw) && /HTTP|status|error POSTing|Streamable/i.test(raw)) return failure('server', detail);
  // MCP 요청 타임아웃(-32001)
  if (status === -32001 || /timed out|timeout|request timed out/i.test(raw)) return failure('timeout');

  const c = errCode(e);
  if (c && /^(ENOTFOUND|EAI_AGAIN)$/.test(c)) return failure('network', '호스트 이름을 찾을 수 없음');
  if (c && /^(ECONNREFUSED|ECONNRESET|EHOSTUNREACH|ENETUNREACH|EPIPE)$/.test(c)) return failure('network', c);
  if (c === 'ETIMEDOUT' || c === 'UND_ERR_CONNECT_TIMEOUT' || c === 'UND_ERR_HEADERS_TIMEOUT') return failure('timeout');
  if (c && /CERT|SSL|TLS|SELF_SIGNED|UNABLE_TO_VERIFY/i.test(c)) return failure('tls', c);
  if (/Invalid URL/i.test(raw)) return failure('bad_url');
  if (/fetch failed/i.test(raw)) return failure('network');
  return failure('unknown', detail);
}
```

→ 이 모듈이 **사내 MCP 연동의 핵심 공통 래퍼**다. 네트워크/인증/타임아웃/서버 오류를 Node.js 에러 코드(`ENOTFOUND`, `ECONNREFUSED`, `ETIMEDOUT`, `CERT/SSL/TLS` 등)와 HTTP 상태코드 패턴 매칭으로 분류하고, 한국어 메시지 + 조치 힌트로 통일한다.

#### 배포판 비밀값 유출 방지 검증 (README.md 발췌)

```
검증기는 .env*, settings.json, usage.json, workspace/, 원본 소스, 빌드 PC 사용자의 실제 토큰 값,
고정된 Bearer/헤더 값이 있으면 빌드를 실패시킵니다.
```

(`scripts/verify-dist.ts` 존재 — 상세 구현은 조사 범위 밖, 필요 시 추가 확인)

### 5.4 공통 래퍼/유틸 종합

| 유틸 | 파일:줄 | 역할 |
|---|---|---|
| `redact()` | `src/lib/mcp/diagnose.ts:35-39` | 문자열에서 비밀값/Bearer 토큰 마스킹 |
| `diagnoseError()` | `src/lib/mcp/diagnose.ts:70-96` | 임의 예외 → 표준 `McpFailure` 코드/메시지로 분류 |
| `createTokenProvider()` | `src/lib/mcp-server/token.ts:47-127` | OAuth2 토큰 캐싱/갱신/single-flight |
| `createApiClient()` | `src/lib/mcp-server/api.ts:47-104` | 백엔드 API 호출 + 401 재시도 + 타임아웃/취소 전파 |
| `createLiveBackend()` | `src/lib/mcp/client.ts:47-104` | 사내 MCP Streamable HTTP 클라이언트 래퍼 |
| `renderHeaders()` | `src/lib/mcp/config.ts:57-69` | 헤더 템플릿(`${MCP_TOKEN}` 등) 치환 |
| `checkLocalRequest()` | `src/lib/security/guard.ts:18-39` | 로컬 전용 API의 CSRF/DNS 리바인딩 방어 |
| `maskToken()` | `src/lib/settings/store.ts:70-73` | 설정 UI 노출용 토큰 마스킹 |
| `recordUsage()` | `src/lib/settings/usage.ts:53-73` | 호출 단위 사용량 원장 기록(비밀값 제외) |

---

## 6. 흐름 요약 (기동 → 인증 → tool 호출 → 응답)

### 6.1 stdio MCP 서버 기동 흐름 (Claude ↔ 이 프로젝트)

1. Claude Desktop/Code가 `mcpServers` 설정의 `command`/`args`로 `node .../tsx/dist/cli.mjs scripts/mcp-server.ts` 프로세스를 stdio로 기동 (§3.2).
2. `scripts/mcp-server.ts:12-13` — `loadEnvFile()`로 `ENV_PATH`(또는 `./.env`) 로드. 이미 설정된 환경변수는 덮어쓰지 않음(dotenv 규칙, `src/lib/mcp-server/env.ts:4`).
3. `scripts/mcp-server.ts:15-16` — `readServerConfig()`로 `API_BASE_URL`, `CLIENT_ID/SECRET`, `TOKEN_PATH` 등을 해석. `CLIENT_ID`/`CLIENT_SECRET` 짝이 맞지 않으면 `ConfigError`로 즉시 종료(`src/lib/mcp-server/env.ts:111-113`).
4. `scripts/mcp-server.ts:18` → `src/lib/mcp-server/server.ts:24-26` — `createMcpServer(cfg)`가 (a) `authEnabled`면 `TokenProvider` 생성, (b) `ApiClient` 생성, (c) `Server` 인스턴스에 `ListTools`/`CallTool` 핸들러 등록.
5. `scripts/mcp-server.ts:19-21` — `StdioServerTransport`로 `server.connect()`, stderr에 가동 로그 출력.
6. Claude가 `tools/list` 요청 → `TOOL_DEFINITIONS` 5종 반환 (§4.1).
7. Claude가 `tools/call`(예: `scan_project`) 요청 → `callTool()` 디스패치(`src/lib/mcp-server/server.ts:36-39`) → 해당 핸들러가 `ctx.api.request()`로 로컬 Next.js `/api/*` 호출.
8. **인증 단계(옵션)**: `authEnabled`가 true면 `ApiClient.request()`가 `tokens.getAccessToken()` 호출 → 캐시 유효하면 즉시 반환, 없으면 OAuth2 `client_credentials`로 신규 발급(§2.3) → `Authorization: Bearer {token}` 헤더로 `/api/*` 호출.
9. 401 응답 시 `getAccessToken(true, oldToken)`으로 1회 강제 재발급 후 재시도(§2.1 (A)). 그래도 401이면 `ApiError`로 실패 처리.
10. 백엔드 응답을 받아 핸들러가 `CallToolResult`(`{ content: [{ type: 'text', text }], isError? }`)로 변환해 Claude에 반환(§4.3).

### 6.2 Next.js 앱 → 사내 MCP(`live` 모드) 호출 흐름

1. 사용자가 `/settings` 화면에서 `mcpUrl`, `mcpToken`, `mcpUserId`를 입력 → `saveSettings()`가 `settings.json`(0600)에 저장(`src/lib/settings/store.ts:175-220`). 토큰에 공백/줄바꿈이 있으면 거부(`src/lib/settings/store.ts:206`).
2. 설정 조회 시 `resolveSettings()`가 **개인 설정 > 환경변수 > `mcp.config.json` 기본값** 순으로 병합(`src/lib/settings/store.ts:100-128`).
3. `llmProvider === 'mcp'`이고 `mcpMode === 'live'`이면 `backendFor()`가 `createLiveBackend()`를 생성(`src/lib/llm.ts:26-28`).
4. 도구 호출(`generate`/`listTools`) 시 `withClient()`가:
   a. `checkReady()`로 URL 형식과 토큰 존재 여부 검사(§1.2, §2.1 (B))
   b. `renderHeaders(cfg.headers, { MCP_TOKEN, MCP_USER_ID })`로 헤더 조립 — 값 없는 변수가 든 헤더는 생략
   c. `StreamableHTTPClientTransport(url, { requestInit: { headers } })`로 전송 생성
   d. `Client(CLIENT_INFO).connect(transport, { signal, timeout: role.timeoutMs })`로 핸드셰이크
5. `generate()`는 `cfg.roles.llm_generate`(`tool: 'llm_generate'`, `promptArg: 'prompt'`, `maxTokensArg: 'maxTokens'`)에 따라 `c.callTool({ name, arguments })` 호출(§4.5).
6. 응답에서 `extractText()`로 텍스트, `extractUsage()`로 토큰 사용량을 관대하게 파싱(§4.5).
7. `isError`면 `tool_error`로, 응답이 비어 있으면 `empty`로 분류(`src/lib/mcp/client.ts:96-99`).
8. 모든 예외는 `diagnoseError(e, secrets, signal)`를 거쳐 `McpFailure`(code + 한국어 message + hint)로 통일(§5.3).
9. 호출 결과(성공/실패 무관)는 `recordUsage()`로 `usage.json`에 프롬프트 원문 없이 기록(§5.2).
10. `finally` 블록에서 `client.close()`로 연결 정리(`src/lib/mcp/client.ts:73-79`) — 매 호출마다 connect/close (connection pooling 없음).

### 6.3 로컬 API 자체 보호

- 설정 변경/생성 요청 처리 라우트(Next.js `/api/*`, 상세 라우트 코드는 조사 범위 밖 — **확인 필요**)에서 `checkLocalRequest()`(§5.2)를 호출해 Host/Origin/Sec-Fetch-Site를 검사, 127.0.0.1 외 접근과 교차 출처 요청을 차단하는 것으로 추정됨.

---

## 이식 시 체크리스트 (다른 프로젝트에 동일 구조 적용 시)

1. `@modelcontextprotocol/sdk` 설치 (`^1.32.2` 이상 권장)
2. 서버 역할이 필요하면: `scripts/mcp-server.ts`, `src/lib/mcp-server/{env,server,token,api,tools}.ts` 패턴을 포팅. 도구 정의(`TOOL_DEFINITIONS`)와 호출 대상 API만 프로젝트에 맞게 교체.
3. 클라이언트 역할이 필요하면: `mcp.config.json` + `src/lib/mcp/{config,client,diagnose}.ts` 패턴을 포팅. `defaultUrl`, `headers` 템플릿, `roles.llm_generate`(도구명/인자명)를 사내 MCP 서버 스펙에 맞게 교체.
4. `redact()`/`diagnoseError()` 공통 유틸은 그대로 재사용 가능 (프로젝트 비의존적).
5. `.claude/settings.json`의 `.env`/`workspace` 접근 차단 패턴을 그대로 적용.
6. 사내 OAuth 서버가 `scope` 파라미터를 요구하는지 **반드시 확인** (이 프로젝트는 미구현).
7. 프록시/사내 CA 처리가 필요하면 `NODE_EXTRA_CA_CERTS`, `HTTP_PROXY`/`HTTPS_PROXY` 환경변수 지원 여부를 Node.js 런타임 버전 기준으로 **별도 검증 필요** (이 프로젝트에 명시적 코드 없음).
8. `.env.example` 파일을 새로 작성할 것 (이 프로젝트에는 없었음).
</content>
