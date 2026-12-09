# MCP 연동 소스 정보

## 1. 요약
- 소스 시스템 이름/용도: `@devx/code-helper-mcp` (`package.json:2`) — Confluence 페이지를 가져와 Markdown 파일로 저장하는 **MCP 서버**(Claude 등 MCP 클라이언트에 stdio로 도구 노출). HTML→Markdown 변환 시 내부적으로 DevX Hub의 Agent Chat REST API를 호출한다.
- 이 시스템에서 MCP 를 호출하는 핵심 파일: `src/index.ts` (전체, 특히 71-208줄), 보조로 `node_modules/@devx/mcp-sdk/src/DevXMCPServer.ts`, `node_modules/@devx/mcp-sdk/src/DevXSDK.ts`
- 한 줄 요약: **이 시스템은 "사내 MCP 서버"에 MCP 프로토콜로 접속하지 않는다.** OAuth2 Client Credentials로 발급받은 Bearer 토큰을 들고 `POST {DEVX_API_BASE_URL}/api/v1/agent/chat` 라는 **순수 REST API**(DevX Hub Agent Chat API)를 직접 호출해 텍스트 응답을 받는다. `@modelcontextprotocol/sdk`는 이 프로젝트가 **자신을 MCP 서버로 노출할 때만**(`StdioServerTransport`) 쓰이고, 외부 LLM 호출 쪽에는 `StreamableHTTPClientTransport`/`Client`/`callTool` 중 어떤 것도 쓰이지 않는다(`src/index.ts` 전체에 해당 import 없음).

## 2. 연결
```json
{
  "transport": "other",
  "url": null,
  "stdioCommand": null,
  "protocolVersion": null,
  "tlsNotes": null
}
```
- 근거:
  - `transport: "other"` — 이 시스템이 실제 LLM을 호출하는 경로는 MCP 프로토콜(Streamable HTTP/SSE/stdio/websocket)이 아니라 Node 내장 `fetch()`를 이용한 일반 REST HTTP 호출이다. `chatWithAgent()` 함수 전체가 `fetch(...)`만 사용한다 (`src/index.ts:186-195`).
  - `url: null` — 엔드포인트는 `${DEVX_API_BASE_URL}/api/v1/agent/chat` 형태로 조립되는데(`src/index.ts:187`), `DEVX_API_BASE_URL`의 실제 값은 `src/.env`에 있고 이 파일은 비밀값 보호를 위해 읽기가 거부되어 **확인 필요**.
  - `stdioCommand: null` — 이 시스템 자신은 `node dist/index.js`로 stdio MCP 서버가 되지만(`package.json:7,14`, `src/index.ts:380-381`), 질문이 의미하는 "legacy-migrator가 붙으려는 대상"은 이 stdio 서버가 아니라 그 내부에서 호출하는 REST API이므로 여기서는 해당 없음(null).
  - `protocolVersion: null` — REST 호출이라 MCP `protocolVersion` 개념 자체가 코드에 존재하지 않음.
  - `tlsNotes: null` — 사내 인증서/프록시 관련 코드(HTTP_PROXY, NODE_EXTRA_CA_CERTS, https.Agent 커스터마이징 등)가 `src/index.ts`에 전혀 없음 — **확인 필요**(프로덕션에서 사내망 경유 시 별도 처리가 있는지는 `src/.env`나 배포 환경 설정에 있을 수 있으나 이 리포지토리 코드만으로는 알 수 없음).

## 3. 인증
```json
{
  "type": "oauth_client_credentials",
  "headers": { "Authorization": "Bearer <ACCESS_TOKEN>", "Content-Type": "application/json" },
  "oauth": {
    "tokenUrl": "<DEVX_API_BASE_URL><DEVX_TOKEN_PATH>",
    "grantType": "client_credentials",
    "scope": null,
    "clientAuthMethod": "body",
    "expiresInSec": null
  },
  "tokenSource": "사용자가 토큰을 직접 발급받아 입력하는 방식이 아니다. 코드가 DEVX_CLIENT_ID/DEVX_CLIENT_SECRET(.env) 를 이용해 OAuth2 client_credentials grant로 토큰 서버에서 access_token을 자동 발급받고 메모리에 캐싱한다."
}
```
- 각 헤더 값의 출처 (사용자 입력 / 환경변수 / 코드 고정값):
  - `Authorization: Bearer <ACCESS_TOKEN>` — **환경변수 기반 자동 발급값**. `DEVX_CLIENT_ID`, `DEVX_CLIENT_SECRET`(둘 다 `.env`, `src/index.ts:73-74`)으로 토큰 서버에서 발급받은 `access_token`을 `cachedToken`에 캐싱 후 사용(`src/index.ts:91,128-129,190`). 사용자가 직접 입력하는 토큰이 아님.
  - `Content-Type: application/json` — 코드 고정값 (`src/index.ts:191`).
  - `X-User-Id` 류의 사용자 식별 헤더는 **없음**. 대신 사용자 식별값은 HTTP 헤더가 아니라 **요청 바디의 `user` 필드**로 전달된다(`src/index.ts:183`, `resolveDefaultUser()`: `DEVX_USER` 환경변수 또는 OS 사용자명, `src/index.ts:77-86`).
- 근거:
  - 토큰 발급 요청 전문 — `src/index.ts:104-113`:
    ```typescript
    const response = await fetch(`${DEVX_API_BASE_URL}${DEVX_TOKEN_PATH}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'client_credentials',
        client_id: DEVX_CLIENT_ID,
        client_secret: DEVX_CLIENT_SECRET,
      }).toString(),
      signal: AbortSignal.timeout(30_000),
    });
    ```
  - `DEVX_TOKEN_PATH` 기본값 `/api/v1/auth/token` — `src/index.ts:72`.
  - 토큰 응답 파싱(`access_token` 필수, `expires_in` 없으면 300초 가정) — `src/index.ts:120-129`.
  - `clientAuthMethod: "body"` 근거 — client_id/client_secret이 Basic 인증 헤더가 아니라 `URLSearchParams` 바디에 들어감(`src/index.ts:107-111`).
  - `scope` 파라미터는 코드 어디에도 없음 — **확인 필요**(사내 OAuth 서버가 scope를 요구하면 추가 구현 필요).
  - 참고(별개 인증 경로, 혼동 주의): `@devx/mcp-sdk`의 `DevXSDK`는 **hit tracking(사용 횟수 집계) 전용**으로 별도의 `DEVX_API_KEY`/`hubUrl`(기본 `http://localhost:8915`)을 사용한다(`node_modules/@devx/mcp-sdk/src/DevXSDK.ts:74-104,118-156`, `devx-mcp.yaml:16`). 이 인증은 실제 LLM 호출(`chatWithAgent`)과 **무관**하다.

## 4. LLM 도구
```json
{
  "toolName": null,
  "promptArg": "query",
  "maxTokensArg": null,
  "extraArgs": { "user": "<DEFAULT_USER> (문자열, 선택) — 비우면 OS 사용자명 또는 'doc-helper-mcp'로 자동 대체" },
  "inputSchema": null,
  "timeoutMs": 120000
}
```
- 여러 LLM 도구가 있다면 전부 나열하고, 긴 문서 생성에 가장 적합한 것을 하나 추천해:
  이 코드베이스에는 **MCP 도구로 노출된 "LLM 생성" 도구가 없다.** `toolName: null`인 이유는, LLM 호출이 `callTool({name, arguments})` 형태가 아니라 내부 TypeScript 함수 `chatWithAgent(options: AgentChatOptions)`(`src/index.ts:180`)가 `POST /api/v1/agent/chat`을 직접 호출하는 구조이기 때문이다. 따라서 `inputSchema`도 JSON Schema로 정의되어 있지 않고(`inputSchema: null`), 대신 TypeScript 인터페이스로만 존재한다:
  ```typescript
  interface AgentChatOptions {
    query: string;
    user?: string;
  }
  ```
  이 함수 하나가 "긴 문서 생성용 LLM 호출"에 해당하는 유일한 경로이며, 다른 대안은 코드에 없다. (참고: 이 서버가 Claude 쪽에 노출하는 MCP 도구는 `fetch-confluence` 하나뿐이며 — `src/index.ts:232` — 이것은 "LLM 도구"가 아니라 "Confluence 가져오기+변환" 도구이고, 그 내부에서 `chatWithAgent`를 호출한다.)
- 근거: `src/index.ts:148-151`(`AgentChatOptions`), `src/index.ts:180-208`(`chatWithAgent` 전체), `src/index.ts:194`(`AGENT_TIMEOUT_MS` 기본 120000 → `src/index.ts:75`), `src/index.ts:300-315`(실제 호출 예: `query`에 긴 변환 지시 프롬프트, `user: '****'` 고정값 전달 — 원문은 마스킹되어 있지 않은 하드코딩 문자열이었으나 이 문서에서는 비밀값 여부가 불명확하여 가림).

## 5. 응답 형식
```json
{
  "contentType": "other",
  "textPath": "JSON 응답이면 응답본문.answer 또는 응답본문.data.answer; SSE 응답이면 각 'data: ' 라인의 JSON에서 .answer 또는 .data.answer 조각을 순서대로 이어붙인 문자열",
  "errorSignal": "HTTP res.ok === false (상태코드 기반). MCP의 isError 필드는 사용하지 않음 — 이 호출 자체가 MCP 프로토콜이 아니기 때문"
}
```
- 실제 요청/응답 예시 (값은 가려서):
  요청:
  ```json
  { "query": "다음 HTML 내용을 깔끔한 Markdown 형식으로 변환해주세요. ...", "user": "<USER>" }
  ```
  응답(JSON 형태 예):
  ```json
  { "answer": "# 변환된 제목\n\n본문..." }
  ```
  응답(SSE 형태 예, 줄 단위):
  ```
  data: {"answer": "# 변환"}
  data: {"answer": "된 제목"}
  data: [DONE]
  ```
- 근거: `extractAnswer()` 전체 — `src/index.ts:153-178`.
  ```typescript
  function extractAnswer(raw: string): string {
    const trimmed = raw.trim();
    if (!trimmed) return '';
    try {
      const json: any = JSON.parse(trimmed);
      return json?.answer ?? json?.data?.answer ?? '';
    } catch {
      // JSON이 아니면 SSE로 간주
    }
    let result = '';
    for (const line of trimmed.split(/\r?\n/)) {
      if (!line.startsWith('data:')) continue;
      const payload = line.slice(5).trim();
      if (!payload || payload === '[DONE]') continue;
      try {
        const evt: any = JSON.parse(payload);
        const piece = evt?.answer ?? evt?.data?.answer;
        if (typeof piece === 'string') result += piece;
      } catch {
        // 파싱 불가한 라인은 무시
      }
    }
    return result;
  }
  ```
  에러 판별 — `src/index.ts:197-205`:
  ```typescript
  let res = await request(await getAccessToken());
  if (res.status === 401) {
    res = await request(await getAccessToken(true));
  }
  const text = await res.text().catch(() => '');
  if (!res.ok) {
    throw new Error(`Agent API 호출 실패 (${res.status}): ${text}`);
  }
  ```

## 6. 호출 흐름과 제약
- 연결/세션 처리 방식 (매번 연결 vs 세션 재사용, 세션 ID 헤더 등): 매 호출마다 `fetch()` 단발 요청 — MCP의 connect/close 같은 세션 생명주기 자체가 없음(REST이므로). 단, **OAuth 액세스 토�큰은 모듈 전역 변수(`cachedToken`)에 캐싱되어 여러 호출 간 재사용**된다(`src/index.ts:91-95,128-129,134-136`). 동시 발급 요청은 `tokenPromise`로 단일화(single-flight)된다(`src/index.ts:92,137-142`). 세션 ID 헤더는 없음.
- 호출 제한(rate limit), 최대 입력 길이, 권장 타임아웃: rate limit과 최대 입력 길이는 코드에 명시되어 있지 않음 — **확인 필요**. 타임아웃은 두 가지로 분리되어 있음: 토큰 발급 30초 고정(`AbortSignal.timeout(30_000)`, `src/index.ts:112`), Agent 호출은 `AGENT_TIMEOUT_MS` 환경변수(기본 120000ms, `src/index.ts:75,194`).
- 재시도/토큰 갱신 로직: 토큰은 만료 60초 전(또는 TTL의 20% 지점 중 더 이른 시점, `src/index.ts:126`) 전에는 캐시를 그대로 재사용하고, 만료 임박 시 새로 발급한다(`src/index.ts:133-143`). Agent 호출이 401을 받으면 `getAccessToken(true)`로 토큰을 강제로 재발급한 뒤 **딱 1회만** 재요청한다(`src/index.ts:197-200`). 그 외 네트워크 오류에 대한 재시도 로직은 없음.

## 7. legacy-migrator 적용안
### 7.1 설정만으로 가능한가
- 결론: `코드 변경 필요`
- 이유 (위 "legacy-migrator 의 현재 MCP 클라이언트 동작"과 다른 점을 항목별로):
  | 항목 | legacy-migrator 현재 동작 | 이 시스템의 실제 동작 | 영향 |
  |---|---|---|---|
  | Transport | `StreamableHTTPClientTransport`로 MCP 서버에 connect | MCP 프로토콜 전혀 안 씀, 순수 `fetch()` REST 호출 | `@modelcontextprotocol/sdk`의 `Client`/`StreamableHTTPClientTransport`로는 애초에 연결 대상이 없음 — **치명적 불일치** |
  | 인증 | 설정 파일의 고정 헤더만 보냄, 토큰 발급/갱신 로직 없음 | OAuth2 Client Credentials로 토큰을 **코드가 직접 발급·캐싱·갱신·401 재시도**함 | 고정 헤더만으로는 토큰을 얻을 방법이 없음 — 코드 추가 필수 |
  | 도구 호출 | `callTool({ name, arguments: { prompt, maxTokens } })` | `fetch(url, { method:'POST', body: JSON.stringify({ query, user }) })` | `callTool` 자체가 호출될 대상이 없음(MCP 서버가 아니므로) |
  | 응답 파싱 | `content[]`의 `type:"text"` 이어붙임, `isError` 체크 | JSON(`.answer`/`.data.answer`) 또는 SSE(`data:` 라인) 파싱, HTTP status로 에러 판별 | 응답 파서 전체를 새로 작성해야 함 |
  | 최대 토큰 인자 | `maxTokensArg`로 전달 | 해당 파라미터 자체가 없음(`AgentChatOptions`에 없음) | 요구사항에서 빠짐 — 길이 제한 방법이 다를 수 있음(확인 필요) |

### 7.2 제안 mcp.config.json
> 주의: 아래는 양식을 맞추기 위한 **참고용 매핑**이며, 실제로는 이 포맷만으로 연결이 불가능하다(OAuth 토큰 발급/캐싱/갱신은 설정 파일이 표현할 수 없는 "동작"이기 때문). 자세한 내용은 7.4 참고.
```json
{
  "defaultUrl": "<DEVX_API_BASE_URL>/api/v1/agent/chat",
  "headers": { "Authorization": "Bearer <ACCESS_TOKEN>", "Content-Type": "application/json" },
  "roles": { "llm_generate": { "tool": "agent_chat", "promptArg": "query", "maxTokensArg": null, "timeoutMs": 120000 } }
}
```

### 7.3 사용자가 설정 화면에 입력할 값
| 항목 | 넣을 값 (설명) |
|---|---|
| MCP_URL | 사용하지 않음(REST 엔드포인트이므로). 대신 `<DEVX_API_BASE_URL>` 값(사내 DevX Hub Agent API 루트 주소)을 새 환경변수로 입력해야 함 — 실제 값은 `src/.env`에 있으나 비밀값 보호로 열람하지 않았음, **확인 필요** |
| MCP_TOKEN | 사용하지 않음. 대신 `<DEVX_CLIENT_ID>` / `<DEVX_CLIENT_SECRET>` 두 값을 입력해야 함(코드가 OAuth2로 토큰을 자동 발급하므로 사용자가 고정 토큰을 직접 입력하는 방식이 아님) |
| MCP_USER_ID | `<DEVX_USER>` 값(선택) — 비우면 OS 사용자명 또는 `'doc-helper-mcp'`로 자동 대체됨(`src/index.ts:77-86`). MCP 헤더가 아니라 REST 바디의 `user` 필드로 전달됨 |

### 7.4 코드 변경이 필요하다면
- 필요한 변경 목록:
  1. OAuth2 Client Credentials 토큰 자동 발급·캐싱·갱신·single-flight 로직을 legacy-migrator 클라이언트 모듈에 신규 추가(현재는 "고정 헤더만 보냄"이므로 전무).
  2. `StreamableHTTPClientTransport` + `Client.callTool()` 호출부를 제거하고, 순수 `fetch()` 기반 REST POST 호출로 교체.
  3. 응답 파싱을 `content[].text` 추출 방식에서 `extractAnswer()`(JSON `.answer`/`.data.answer` 또는 SSE `data:` 라인 파싱) 방식으로 교체.
  4. `isError` 필드 체크 로직 제거, 대신 `res.ok`/HTTP status 기반 에러 처리 + 401 시 토큰 강제 재발급 후 1회 재시도 로직 추가.
  5. `maxTokensArg`에 대응하는 파라미터가 없으므로, 출력 길이 제어가 필요하면 별도 확인 후 프롬프트(`query`) 내에 지시문으로 녹이거나 사내 API 담당자에게 파라미터 존재 여부 문의.
- 이 시스템에서 해당 처리를 하는 코드 원문 발췌 (비밀값은 가려서, 파일 경로·줄 번호 포함):

  **토큰 발급/캐싱** — `src/index.ts:91-143`:
  ```typescript
  let cachedToken: { value: string; expiresAt: number } | null = null;
  let tokenPromise: Promise<string> | null = null;

  const TOKEN_EXPIRY_MARGIN_MS = 60_000;
  const DEFAULT_TOKEN_TTL_SEC = 300;

  async function requestNewToken(): Promise<string> {
    if (!DEVX_API_BASE_URL || !DEVX_CLIENT_ID || !DEVX_CLIENT_SECRET) {
      throw new Error(
        '인증 설정이 없습니다. DEVX_API_BASE_URL, DEVX_CLIENT_ID, DEVX_CLIENT_SECRET을 확인해주세요.'
      );
    }

    const response = await fetch(`${DEVX_API_BASE_URL}${DEVX_TOKEN_PATH}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'client_credentials',
        client_id: DEVX_CLIENT_ID,
        client_secret: DEVX_CLIENT_SECRET,
      }).toString(),
      signal: AbortSignal.timeout(30_000),
    });

    if (!response.ok) {
      const errText = await response.text().catch(() => '');
      throw new Error(`토큰 발급 실패 (${response.status}): ${errText}`);
    }

    const data: any = await response.json();
    if (!data?.access_token) {
      throw new Error('토큰 발급 응답에 access_token이 없습니다.');
    }

    const ttlSec = Number(data.expires_in) || DEFAULT_TOKEN_TTL_SEC;
    const marginMs = Math.min(TOKEN_EXPIRY_MARGIN_MS, ttlSec * 1000 * 0.2);

    const token: string = data.access_token;
    cachedToken = { value: token, expiresAt: Date.now() + ttlSec * 1000 - marginMs };
    return token;
  }

  async function getAccessToken(forceRefresh = false): Promise<string> {
    if (!forceRefresh && cachedToken && Date.now() < cachedToken.expiresAt) {
      return cachedToken.value;
    }
    if (!tokenPromise) {
      tokenPromise = requestNewToken().finally(() => {
        tokenPromise = null;
      });
    }
    return tokenPromise;
  }
  ```

  **Agent 호출 + 401 재시도** — `src/index.ts:180-208`:
  ```typescript
  async function chatWithAgent(options: AgentChatOptions): Promise<string> {
    const body: Record<string, unknown> = {
      query: options.query,
      user: options.user ?? DEFAULT_USER,
    };

    const request = (token: string) =>
      fetch(`${DEVX_API_BASE_URL}/api/v1/agent/chat`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(AGENT_TIMEOUT_MS),
      });

    let res = await request(await getAccessToken());
    if (res.status === 401) {
      res = await request(await getAccessToken(true));
    }

    const text = await res.text().catch(() => '');
    if (!res.ok) {
      throw new Error(`Agent API 호출 실패 (${res.status}): ${text}`);
    }

    return extractAnswer(text);
  }
  ```

  **응답 파싱(JSON/SSE 겸용)** — `src/index.ts:153-178` (전문은 §5 참조).

## 8. 연결 확인 방법
- listTools 로 확인할 내용: 이 시스템 자체를 Claude 등에 MCP 서버로 등록했을 때는 `fetch-confluence` 도구 1개만 노출되는지 확인한다(`src/index.ts:228-260`). 다만 legacy-migrator가 재사용하려는 대상은 이 stdio MCP 서버가 아니라 내부에서 호출하는 REST API이므로, **MCP `listTools`로는 이 통합을 검증할 수 없다.** 대신 아래 REST 호출로 직접 확인해야 한다.
- 테스트 호출 예시 인자:
  1) 토큰 발급 테스트:
     ```
     curl -X POST "<DEVX_API_BASE_URL><DEVX_TOKEN_PATH>" \
       -H "Content-Type: application/x-www-form-urlencoded" \
       -d "grant_type=client_credentials&client_id=<DEVX_CLIENT_ID>&client_secret=<DEVX_CLIENT_SECRET>"
     ```
  2) Agent 호출 테스트:
     ```
     curl -X POST "<DEVX_API_BASE_URL>/api/v1/agent/chat" \
       -H "Authorization: Bearer <ACCESS_TOKEN>" \
       -H "Content-Type: application/json" \
       -d '{"query":"안녕하세요, 테스트 질문입니다.","user":"<DEVX_USER>"}'
     ```
- 흔한 오류와 원인 (401/403/404/타임아웃/인증서 등):
  - 401: `DEVX_CLIENT_ID`/`DEVX_CLIENT_SECRET`이 틀렸거나 토큰이 만료됨 — 코드가 1회 자동 재발급·재시도함(`src/index.ts:197-200`), 그래도 실패하면 자격 증명 자체를 점검.
  - 403: 코드에 별도 처리 없음 — 사내 API 쪽 권한 문제로 추정, **확인 필요**.
  - 404: `DEVX_TOKEN_PATH`(기본 `/api/v1/auth/token`) 또는 `/api/v1/agent/chat` 경로가 실제 사내 API와 다를 가능성.
  - 타임아웃: 토큰 발급은 30초 고정(`src/index.ts:112`), Agent 호출은 `AGENT_TIMEOUT_MS`(기본 120000ms, `src/index.ts:75,194`) 초과 시 `AbortSignal` 발동.
  - 인증서/프록시 오류: 코드에 명시적 처리가 없어 Node 기본 TLS 검증에 전적으로 의존 — 사내 자체서명 인증서가 있다면 OS 인증서 스토어 또는 `NODE_EXTRA_CA_CERTS` 설정이 필요할 수 있음(**확인 필요**, 코드상 추정일 뿐).

## 9. 확인 필요 목록
- `DEVX_API_BASE_URL`의 실제 값 — `src/.env` 읽기가 비밀값 보호로 거부되어 미확인.
- `DEVX_CLIENT_ID`/`DEVX_CLIENT_SECRET`이 실제로 설정되어 있는지(인증 활성 여부) — 같은 이유로 미확인.
- OAuth `scope` 파라미터 요구 여부 — 코드(`src/index.ts:104-113`)에 없음, 사내 토큰 서버 스펙 확인 필요.
- `tlsNotes`(사내 인증서/프록시 처리 필요 여부) — 코드에 `HTTP_PROXY`, `NODE_EXTRA_CA_CERTS`, 커스텀 `https.Agent` 등 관련 처리가 전혀 없음.
- rate limit(호출 제한)과 `query`의 최대 입력 길이 — 코드/설정 어디에도 명시 없음.
- `/api/v1/agent/chat`이 스트리밍(SSE)과 비스트리밍(JSON) 중 무엇으로 응답할지 호출자가 선택할 수 있는 파라미터가 있는지(`extractAnswer()`는 둘 다 방어적으로 처리하지만, 요청 시점에 모드를 지정하는 옵션은 `AgentChatOptions`에 없음) — `src/index.ts:148-151,153-178`.
- `maxTokens`류 출력 길이 제어 파라미터가 사내 API에 실제로 존재하는지(이 클라이언트 코드에는 구현되어 있지 않음).
- `DEVX_USER`/사용자 식별 정책이 실제 운영 환경에서 사번 등 고유 식별자와 매핑되는지, 아니면 단순 로깅용인지.
- `@devx/mcp-sdk`의 hit tracking(`DEVX_API_KEY`, `hubUrl` 기본 `http://localhost:8915`)이 legacy-migrator 적용 범위에 포함되어야 하는지, 아니면 이 리포지토리에만 국한된 별개 기능인지.
- `node_modules/@devx/mcp-sdk`의 `@modelcontextprotocol/sdk` 의존 버전이 `^1.20.0`(이 프로젝트 `package.json:29`도 동일)으로, legacy-migrator가 쓰는 `^1.32`와 다른데, 두 버전 간 `Client`/`Server` API 호환성 문제가 있는지.
