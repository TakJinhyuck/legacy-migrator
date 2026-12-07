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
| Phase 2 | 개인 MCP 설정 · 토큰 가드 · AI 전환 설계서 생성 | ⏳ |
| Phase 3 | 무설치 포터블 배포 패키지 | ⏳ |

## 구조

```
src/lib/            Next.js 비의존 순수 모듈 (npm test 로 직접 검증)
  paths.ts          사용자 데이터 홈(getUserDataDir), 스캔 경로 정규화
  scanner/          xml.ts(경량 XML 파서) · sql.ts(Oracle 규칙/FC_*/테이블 CRUD) · java.ts · mybatis.ts · linker.ts(호출 체인) · difficulty.ts
  analyzer/         분석 단위 조회, 프롬프트 빌더(5개 고정 섹션)
  store/            스캔 캐시 (사용자 데이터 홈 workspace/scans)
src/app/            / (대시보드), /units/[id] (상세), /settings, /api/scan
fixtures/sample-legacy/   가상 레거시 샘플 (실제 사내 소스 아님)
```

## 데이터 분리 원칙

- 레거시 폴더는 **읽기 전용**으로만 스캔합니다 (테스트로 검증).
- 개인 데이터는 배포 폴더가 아닌 사용자 데이터 홈에 저장합니다.
  - Windows: `%APPDATA%\legacy-migrator` / macOS·Linux: `~/.legacy-migrator`
  - `LEGACY_MIGRATOR_HOME` 환경변수로 변경 가능
- 사용자 정의 함수 접두사(`FC_` 외 `FN_`, `SF_`, `PKG_*.*` 등)와 난이도 가중치는 `scanner.config.json` 에서 조정합니다.
