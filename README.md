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
| Phase 2 | 개인 MCP 설정 · 토큰 가드 · AI 전환 설계서 생성 (mock/live, 연결 테스트, 사용량 원장, 캐시) | ✅ |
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
  settings/         개인 설정(store.ts, 0600) · 토큰 추정기 · 사용량 원장(usage.ts) · 예산 계산
  mcp/              mcp.config.json 로더 · Streamable HTTP 라이브 클라이언트 · Mock · 한국어 오류 진단
  llm.ts            none / mcp(mock|live) / ollama 분기, 연결 테스트
  security/         로컬 API 보호 (Host/Origin 검사: CSRF·DNS 리바인딩 방어)
scripts/            build-portable.ts · verify-dist.ts · smoke-portable.ts · portable/(launcher.cjs, 실행.bat, 실행.command, 가이드, 검증기)
src/app/            / (대시보드), /units/[id] (상세), /settings, /api/scan
fixtures/sample-legacy/   가상 레거시 샘플 (실제 사내 소스 아님)
```

## 개인 MCP 연동 (/settings)

- 설정 우선순위: **개인 설정(`settings.json`) > 환경변수(`MCP_URL`·`MCP_TOKEN`·`MCP_USER_ID`·`LLM_PROVIDER`·`MCP_MODE`·`MONTHLY_TOKEN_BUDGET`) > 배포판 `mcp.config.json`**. 화면에 어느 출처가 적용 중인지 표시됩니다.
- 토큰은 사용자 데이터 홈의 `settings.json`(0600)에만 저장하며, 브라우저에는 `hasToken` 과 `****1234` 마스킹 값만 내려갑니다.
- 설계서는 `workspace/reports/{unitId}.md` 에 저장되고, 있으면 재호출 없이 캐시를 표시합니다(`[다시 생성]` 시에만 토큰 사용).
- 사용량 원장 `usage.json` 에는 일시·대상 ID·토큰 수·결과만 기록합니다(프롬프트 원문·토큰 없음).

## 데이터 분리 원칙

- 레거시 폴더는 **읽기 전용**으로만 스캔합니다 (테스트로 검증).
- 개인 데이터는 배포 폴더가 아닌 사용자 데이터 홈에 저장합니다.
  - Windows: `%APPDATA%\legacy-migrator` / macOS·Linux: `~/.legacy-migrator`
  - `LEGACY_MIGRATOR_HOME` 환경변수로 변경 가능
- 사용자 정의 함수 접두사(`FC_` 외 `FN_`, `SF_`, `PKG_*.*` 등)와 난이도 가중치는 `scanner.config.json` 에서 조정합니다.
