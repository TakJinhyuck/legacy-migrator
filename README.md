# legacy-migrator

Java 1.6 + Oracle + MyBatis 3.0 레거시를 로컬에서 정적 분석해 **Spring Boot + MySQL 전환 설계서**를 만드는 초경량 로컬 웹 도구입니다.

## 개발 실행

```bash
npm install
npm run dev        # http://127.0.0.1:3456
npm test           # 단위 테스트 (node:test + tsx)
npm run scan       # CLI로 스캔 요약 출력 (기본: ./fixtures/sample-legacy)
npm run build      # Next.js standalone 빌드
```

## 진행 현황

| 단계 | 내용 | 상태 |
|---|---|---|
| Phase 1 | 정적 분석기 MVP (Java 1.6 / MyBatis 3.0 / `FC_*` / Oracle 문법), 대시보드·상세 화면, 프롬프트 복사 | ✅ |
| Phase 2 | 개인 MCP 설정 · AI 전환 설계서 생성 (mock/live, 연결 테스트, 호출 횟수 기록, 캐시) | ✅ |
| Phase 3 | 무설치 포터블 배포 패키지 (`npm run dist:portable`, 실행.bat/실행.command, 비밀값 미포함 검증) | ✅ |

## 포터블 배포판 만들기

```bash
npm run dist:portable   # 빌드 → dist/legacy-migrator/ 생성 → 비밀값 미포함 자동 검증 (실패 시 출력 폴더 삭제)
npm run dist:verify     # 만들어 둔 배포판을 다시 검증
npm run dist:smoke      # 배포판을 임시 폴더로 복사해 실제 기동·포트 충돌·데이터 분리까지 확인
```

- 배포 폴더에는 standalone 서버 + `.next/static` + `public` + `fixtures/sample-legacy` + `mcp.config.json`/`scanner.config.json` + `실행.bat`/`실행.command`/`launcher.cjs` + `README-배포가이드.md` 만 들어갑니다.
- 선택: `runtime/` 폴더에 포터블 Node(`node.exe` 또는 `node`)를 넣으면 Node 미설치 PC 에서도 실행됩니다.
- 검증기는 `.env*`, `settings.json`, `usage.json`, `workspace/`, 원본 소스, 빌드 PC 사용자의 실제 토큰 값, 고정된 Bearer/헤더 값이 있으면 빌드를 실패시킵니다.

## 구조

```
src/lib/            Next.js 비의존 순수 모듈 (npm test 로 직접 검증)
  paths.ts          사용자 데이터 홈(getUserDataDir), 스캔 경로 정규화
  scanner/          xml.ts(경량 XML 파서) · sql.ts(Oracle 규칙/FC_*/테이블 CRUD) · java.ts · mybatis.ts · linker.ts(호출 체인) · difficulty.ts
  analyzer/         분석 단위 조회, 프롬프트 빌더(5개 고정 섹션)
  store/            스캔 캐시 (사용자 데이터 홈 workspace/scans), 원자적 JSON 쓰기
  settings/         개인 설정(store.ts, 0600) · AI 호출 기록(usage.ts) · 연결 상태(status.ts)
  mcp/              mcp.config.json 로더 · Streamable HTTP 라이브 클라이언트 · Mock · 한국어 오류 진단
  mcp-server/       stdio MCP 서버: .env 로더 · OAuth Client Credentials 토큰 캐시 · 백엔드 API 클라이언트 · 도구
  llm.ts            none(정적 분석 전용) / mcp(mock|live) 분기, 연결 테스트
  security/         로컬 API 보호 (Host/Origin 검사: CSRF·DNS 리바인딩 방어)
scripts/            build-portable.ts · verify-dist.ts · smoke-portable.ts · portable/(launcher.cjs, 실행.bat, 실행.command, 가이드, 검증기)
src/app/            / (대시보드), /units/[id] (상세), /settings, /api/scan
fixtures/sample-legacy/   가상 레거시 샘플 (실제 사내 소스 아님)
```

## 개인 MCP 연동 (/settings)

- 설정 우선순위: **개인 설정(`settings.json`) > 환경변수(`MCP_URL`·`MCP_TOKEN`·`MCP_USER_ID`·`LLM_PROVIDER`·`MCP_MODE`) > 배포판 `mcp.config.json`**. 화면에 어느 출처가 적용 중인지 표시됩니다.
- 토큰은 사용자 데이터 홈의 `settings.json`(0600)에만 저장하며, 브라우저에는 `hasToken` 과 `****1234` 마스킹 값만 내려갑니다.
- AI 연결 방식은 **정적 분석 전용(`none`)**, **사내 MCP(`mcp`, Mock/Live)**, **사내 Agent API(`agent`)** 세 가지입니다. 이전 버전의 `ollama` 설정은 무시되어 정적 분석 전용으로 동작합니다.

### 사내 Agent API 연동 (`agent`)

DevX Hub Agent Chat REST API 를 직접 호출합니다 (MCP 프로토콜 아님, 연동 근거: [docs/mcp-integration-source.md](docs/mcp-integration-source.md)).

- 흐름: `POST {주소}/api/v1/auth/token` (OAuth2 Client Credentials, form-urlencoded) → `POST {주소}/api/v1/agent/chat` 에 `{ query, user }` 전송 → JSON(`answer` / `data.answer`) 또는 SSE(`data:` 라인) 응답에서 본문 추출.
- 토큰은 메모리에 캐싱(만료 60초 전 갱신, 동시 발급 1회로 병합)하고, 401 이면 재발급 후 1회 재시도합니다.
- [설정]에서 Agent API 주소 · Client ID · Client Secret · 사용자(선택)를 입력합니다. 연동 샘플과 같은 이름의 환경변수도 읽습니다:

```dotenv
LLM_PROVIDER=agent
DEVX_API_BASE_URL=https://...        # Agent API 루트 주소
DEVX_CLIENT_ID=
DEVX_CLIENT_SECRET=
DEVX_USER=                           # 선택. 비우면 OS 사용자 이름
# DEVX_TOKEN_PATH=/api/v1/auth/token  DEVX_AGENT_CHAT_PATH=/api/v1/agent/chat  AGENT_TIMEOUT_MS=120000
```

- [연결 테스트]는 토큰 발급만 확인하고 AI 는 호출하지 않습니다. 이 API 에는 출력 길이 인자가 없어 `maxTokens` 는 보내지 않습니다.
- Client Secret 은 `settings.json`(0600)에만 저장되며 화면에는 `****1234` 형태로만 표시됩니다.
- 설계서는 `workspace/reports/{unitId}.md` 에 저장되고, 있으면 재호출 없이 캐시를 표시합니다(`[다시 생성]` 시에만 AI 호출).
- 사내 MCP 의 실제 과금 단위(토큰 등)는 알 수 없으므로 **호출 횟수만** 셉니다. `usage.json` 에는 일시·대상 ID·연결 방식·결과만 기록합니다(프롬프트 원문·인증 토큰 없음).

## stdio MCP 서버 (Claude Desktop · Claude Code 등에서 사용)

legacy-migrator 기능을 MCP 도구로 노출합니다. 도구는 실행 중인 앱의 `/api/*` 를 호출하므로 **앱(`npm run dev` 또는 포터블 `실행.bat`)이 먼저 떠 있어야** 합니다. 캐시 우선·호출 기록은 앱 로직을 그대로 따릅니다.

| 도구 | 호출 API | 설명 |
|---|---|---|
| `get_status` | `GET /api/status` | AI 연결 상태 · 이번 달 AI 호출 횟수 |
| `scan_project` | `POST /api/scan` | 레거시 폴더 스캔 (`root` 생략 시 샘플) |
| `list_units` | `GET /api/scan` | 분석 단위 목록 (난이도·종류·키워드 필터) |
| `get_report` | `GET /api/reports/{id}` | 저장된 설계서 조회 (토큰 미사용) |
| `generate_report` | `POST /api/generate` | 설계서 생성 (저장본이 있으면 재사용, `regenerate=true` 일 때만 다시 생성) |

설정은 `ENV_PATH` 또는 `./.env` 에서 읽습니다 (MCP 클라이언트의 `env` 블록 값이 우선):

```dotenv
API_BASE_URL=http://127.0.0.1:3456   # 앱 루트 주소 (그 아래 /api/... 호출)
CLIENT_ID=                           # 둘 다 비우면 인증 없이 로컬 앱에 직접 연결
CLIENT_SECRET=
TOKEN_PATH=/api/v1/auth/token        # 선택. API_BASE_URL 뒤에 붙음 (https://... 절대 URL도 가능)
# REQUEST_TIMEOUT_MS=30000  GENERATE_TIMEOUT_MS=310000
```

- `CLIENT_ID`/`CLIENT_SECRET` 을 설정하면 OAuth2 Client Credentials 로 토큰을 발급·캐싱(만료 60초 전 갱신, 동시 발급 1회로 병합)하고 모든 API 호출에 `Authorization: Bearer` 로 싣습니다. 401 이면 강제 재발급 후 1회 재시도합니다.
- 클라이언트 등록 예시 (stdout 오염을 막기 위해 npm 대신 node 로 직접 실행):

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

터미널에서 직접 띄울 때는 `npm run --silent mcp:server` 를 사용하세요.

## 데이터 분리 원칙

- 레거시 폴더는 **읽기 전용**으로만 스캔합니다 (테스트로 검증).
- 개인 데이터는 배포 폴더가 아닌 사용자 데이터 홈에 저장합니다.
  - Windows: `%APPDATA%\legacy-migrator` / macOS·Linux: `~/.legacy-migrator`
  - `LEGACY_MIGRATOR_HOME` 환경변수로 변경 가능
- 사용자 정의 함수 접두사(`FC_` 외 `FN_`, `SF_`, `PKG_*.*` 등)와 난이도 가중치는 `scanner.config.json` 에서 조정합니다.
