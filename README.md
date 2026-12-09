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
| Phase 2 | 개인 AI 연결 설정 · AI 전환 설계서 생성 (사내 Agent API · 시연용 Mock, 연결 테스트, 호출 횟수 기록, 캐시) | ✅ |
| Phase 3 | 무설치 포터블 배포 패키지 (`npm run dist:portable`, 실행.bat/실행.command, 비밀값 미포함 검증) | ✅ |

## 포터블 배포판 만들기

```bash
npm run dist:portable   # 빌드 → dist/legacy-migrator/ 생성 → 비밀값 미포함 자동 검증 (실패 시 출력 폴더 삭제)
npm run dist:verify     # 만들어 둔 배포판을 다시 검증
npm run dist:smoke      # 배포판을 임시 폴더로 복사해 실제 기동·포트 충돌·데이터 분리까지 확인
```

- 배포 폴더에는 standalone 서버 + `.next/static` + `public` + `fixtures/sample-legacy` + `scanner.config.json` + `실행.bat`/`실행.command`/`launcher.cjs` + `README-배포가이드.md` 만 들어갑니다.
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
  ai/               공통 오류 진단(diagnose.ts) · 시연용 Mock 백엔드(mock.ts) · 백엔드 타입
  agent/            사내 Agent API 클라이언트 · OAuth Client Credentials 토큰 캐시(token.ts)
  llm.ts            none(정적 분석 전용) / agent / mock 분기, 연결 테스트
  security/         로컬 API 보호 (Host/Origin 검사: CSRF·DNS 리바인딩 방어)
scripts/            build-portable.ts · verify-dist.ts · smoke-portable.ts · portable/(launcher.cjs, 실행.bat, 실행.command, 가이드, 검증기)
src/app/            / (대시보드), /units/[id] (상세), /settings, /api/scan
fixtures/sample-legacy/   가상 레거시 샘플 (실제 사내 소스 아님)
```

## 개인 AI 연결 설정 (/settings)

- 설정 우선순위: **개인 설정(`settings.json`) > 환경변수(`LLM_PROVIDER`·`DEVX_*` 등) > 내장 기본값**. 화면에 어느 출처가 적용 중인지 표시됩니다.
- AI 연결 방식은 세 가지입니다.
  - **정적 분석 전용(`none`)**: AI 를 부르지 않습니다. [분석 프롬프트 복사]로 사내 AI 채팅을 씁니다.
  - **사내 Agent API(`agent`)**: 실제 설계서를 만듭니다.
  - **시연용 Mock(`mock`)**: 사내망 없이 정적 분석 팩트로 만든 예시 설계서를 돌려줍니다(AI 분석 아님).
- 사내 MCP 연결 방식은 삭제되었습니다. 이전 버전의 `mcp` + Mock 설정은 시연용 Mock 으로, `mcp` + Live 와 `ollama` 설정은 무시되어 정적 분석 전용으로 동작합니다. 남아 있던 MCP 토큰 등은 다음 저장 때 `settings.json` 에서 지워집니다.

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
# AGENT_MAX_PROMPT_CHARS=50000        # 프롬프트 최대 글자 수 (0 = 제한 없음)
```

- [연결 테스트]는 토큰 발급만 확인하고 AI 는 호출하지 않습니다. 이 API 에는 출력 길이 인자가 없어 `maxTokens` 는 보내지 않습니다.
- Client Secret 은 `settings.json`(0600)에만 저장되며 화면에는 `****1234` 형태로만 표시됩니다.

### 프롬프트 길이 제한

- Agent API 는 프롬프트를 **최대 50,000자**까지 받습니다(`AGENT_MAX_PROMPT_CHARS`, 0 = 제한 없음). Mock 은 제한이 없습니다.
- 소스 조각은 항상 공백을 정리해 보냅니다(줄 끝 공백 제거, 공통 들여쓰기 제거, 들여쓰기 절반 — 줄 수는 유지).
- 그래도 넘으면 생성 시 자동으로 맞춥니다: SQL(XML) → Mapper → DAO → Service → Controller 순으로 온전히 넣고, 안 들어가는 조각은 앞 70%·뒤 30%만 남기고 `중략` 표시, 그래도 안 되면 뺍니다. 프롬프트와 설계서 맨 위에 줄이거나 뺀 조각을 적습니다.
- 상세 화면은 `현재 글자 수 / 제한`과 자동 맞춤 결과(조각별 `앞뒤만`·`제외됨`)를 미리 보여 줍니다. 정적 분석 팩트만으로도 넘으면 AI 를 호출하지 않고 오류(`too_long`)를 냅니다.
- 설계서는 `workspace/reports/{unitId}.md` 에 저장되고, 있으면 재호출 없이 캐시를 표시합니다(`[다시 생성]` 시에만 AI 호출).
- 사내 AI 의 실제 과금 단위(토큰 등)는 알 수 없으므로 **호출 횟수만** 셉니다. `usage.json` 에는 일시·대상 ID·연결 방식·결과만 기록합니다(프롬프트 원문·인증 토큰 없음).

## 데이터 분리 원칙

- 레거시 폴더는 **읽기 전용**으로만 스캔합니다 (테스트로 검증).
- 개인 데이터는 배포 폴더가 아닌 사용자 데이터 홈에 저장합니다.
  - Windows: `%APPDATA%\legacy-migrator` / macOS·Linux: `~/.legacy-migrator`
  - `LEGACY_MIGRATOR_HOME` 환경변수로 변경 가능
- 사용자 정의 함수 접두사(`FC_` 외 `FN_`, `SF_`, `PKG_*.*` 등)와 난이도 가중치는 `scanner.config.json` 에서 조정합니다.
