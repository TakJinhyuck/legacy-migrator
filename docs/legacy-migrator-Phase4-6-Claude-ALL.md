# legacy-migrator 통합 개발 요청서

**Claude Code용 단일 문서 · GitHub 분석 보완 + Phase 4·5·6**  
기준 문서 작성일 2026-12-22 | 대상 프로젝트 legacy-migrator

## 0. Claude Code에 요청하는 작업

이 파일 전체를 구현 요구사항으로 사용하라. 기존 도구의 Phase 1~3을 보존하면서 GitHub 검토에서 발견한 문제 4개를 먼저 검증·수정하고 Phase 4, 5, 6을 통합 구현하라. 계획 작성 후 멈추지 말고 구현, 테스트, 실행 가능한 범위의 빌드와 최종 보고까지 진행하라. 추가 자료가 없는 항목은 아래 기본 방침으로 진행한다. 이 문서에는 회귀 테스트 원문까지 포함되어 있어 이전 MD, ZIP, 테스트 파일을 따로 받을 필요가 없다.

**작업 대상 구분** legacy-migrator 도구의 소스와 테스트는 수정한다. 도구가 입력받는 레거시·기존 클라우드·회사 표준 프로젝트는 읽기 전용이다. 생성 결과는 별도 작업 사본으로 내보낸다. 사용자 변경을 보존하고 실제 배포, 커밋, 푸시, 운영 DB 접속, 실서비스 호출은 하지 않는다.

### 문서 탐색

- [A · GitHub 기준 코드 분석과 선행 수정](#github-review)
- [B · Phase 4 / MyBatis XML, Entity, Repository](#phase4)
- [C · Phase 5 / Spring·JEUS 이관, Gradle, 동기화](#phase5)
- [D · Phase 6 / 공통 함수, 개발 패턴, 회사 표준](#phase6)
- [E · 바로 사용할 TypeScript 회귀 테스트 4개](#regression-tests)
- [F · 통합 인수 및 최종 보고](#acceptance)

### 통합 실행 순서

각 장의 세부 요구와 예시는 유지한다. 장별 작업 지시가 반복되면 아래 순서대로 한 번만 구현한다. 동일 기능은 공통 모듈과 테스트로 합친다. 각 단계에서 실패를 기록하고 수정 가능한 항목은 수정한다. 이후 단계에서 이미 끝난 단계를 처음부터 다시 시작하지 않는다.

| 순서 | 실행 범위 | 다음 단계로 넘길 결과 |
|---|---|---|
| 0 | 저장소의 AGENTS.md와 로컬 Next.js 가이드, 현재 브랜치·변경사항·테스트·기존 구현 확인 | 구현됨·부분 구현·미구현 표와 기준 테스트 결과. 원본 검토 당시 숫자를 현재 결과로 간주하지 않음 |
| 1 | E장 코드를 tests/migration-gaps.test.ts에 추가 또는 기존 동등 시험 확인. A장 G04 → G01·G02 → G03 순으로 검증 | 프로젝트 캐시 격리, 매퍼 선언 보존, DB 변형 구분, 오버로드별 정확한 호출 그래프 |
| 2 | C장 프로젝트 목록·안정적 식별자·스냅샷과 D장 기본 프로필을 공통 기반으로 구현 | 원본만 등록해도 누락과 미결정 사항이 보임. 대상·회사 표준은 선택 사항 |
| 3 | B장 XML 단독·복수 입력, DDL 확인, JPA 생성기와 D장 J01~J11 결정표 통합 | 정적 조회 하나가 Entity·Repository·호출부 대응표·테스트·ZIP까지 연결됨 |
| 4 | C장 Spring·JEUS 의존성, Gradle 생성, 원본과 대상 대조 및 증분 동기화 | 회원 조회 1건을 실제 샘플로 끝까지 시연. 배치 누락과 양쪽 수정 충돌이 드러남 |
| 5 | D장 공통 함수·패턴 추출, 최신 Java 변환, 표준 도입과 개정 리허설 | 기본 이관본과 간소화·표준 변경안을 각각 비교하고 독립적으로 되돌릴 수 있음 |
| 6 | A~D장의 통합 화면, 로컬 API, 내보내기, F장 검증 | 근거가 있는 인수표, 남은 차이, 도구와 생성된 Java 앱의 별도 검증 결과 |

### 중복과 충돌을 해결하는 기준

1. **회사 표준은 아직 없다.** 실제 회사 표준 없이 baseline으로 시작한다. 가상의 표준 A·B를 만들어 교체 과정을 시험한다. 예시 Java 21·Boot 3·MySQL·Groovy DSL을 운영 표준으로 확정하지 않는다. 정확한 목표 버전·DDL이 없으면 실제 배포용 코드 확정은 보류하고 합성 예제와 미리보기는 계속한다.
2. **공통 모델은 하나만 둔다.** 원본·대상·표준별 projectId와 snapshotId, 안정적인 기능 ID, 원본 출처, 변환 사유, 검증 결과를 공유한다. Phase 4 단독 XML 분석은 Phase 5 전체 이관기의 부분 실행으로 처리한다. 기존 API가 있다면 어댑터로 재사용한다.
3. **기능 보존부터 검증한다.** 원본 → 호환 이관본 → 최신 Java 간소화 → 승인된 회사 표준 적용 순서로 변경 근거와 비교 결과를 남긴다. 표준과 기존 동작이 다르면 차이를 기록하고 결정을 보류한다. 돌아가는 코드나 짧은 코드라는 이유로 동등성을 확정하지 않는다.
4. **JPA 자동 생성의 범위** Phase 4의 보수적인 기본값을 유지한다. 대상 스키마와 호출 계약이 확정된 안전한 정적 조회부터 시작한다. Phase 6의 쿼리 결정표는 추가 검증 조건이다. 쓰기·복잡한 쿼리·트랜잭션 변경은 근거가 부족하면 검토용 변경안으로만 남긴다. 최소 인터페이스를 기본 제안으로 쓰고 CrudRepository 예시는 상속 동작 확인용으로 사용한다.
5. **AI는 선택 기능** 스캔, 패턴 탐색, 코드 생성, 비교, 빌드 계획 및 내보내기에서는 자동 AI·토큰 발급 0회다. 기존 명시적 AI 검토 경로만 유지하며 group 모드의 예상 요청 수를 먼저 표시한다. 테스트는 합성 자료와 가짜 송신만 사용한다.
6. **기존 문서 해석** 아래의 ‘이전 문서’, ‘별도 파일’, ‘통합 ZIP’ 언급은 이 문서 안의 해당 장으로 대체한다. A장의 기준 커밋과 기존 테스트 수는 과거 분석 증거다. 원격 브랜치를 강제로 전환하거나 사용자 작업을 초기화하지 않는다.

---

<a id="github-review"></a>

# legacy-migrator · GitHub 코드 검토와 이관 설계 보완

**Claude Code 작업 명세** · 2026-12-22 · Phase 4·5의 선행 수정 및 통합 기준

## 1. 분석 기준과 결론

[GitHub main 기준 커밋](https://github.com/TakJinhyuck/legacy-migrator/tree/b72c84030635760c20e1026970325d2244856d3f) b72c84030635760c20e1026970325d2244856d3f. 원격 HEAD와 로컬 origin/main 전체 해시가 같은지 확인하고 해당 커밋을 별도 폴더로 추출했다. 열려 있던 로컬 브랜치 fix/mock-report-dto-name-checklist(865a746)는 이 기준과 mock.ts 및 mock-report.test.ts 두 파일이 달랐다. 현재 작업을 보존하고 실제 개발 시작 시 기준 커밋 이후 변경을 다시 대조한다.

- 기존 Node 테스트는 36개 묶음, 127개 통과, 실패·건너뜀 0개였다. 기존 설치 의존성을 사용했다. 별도 합성 회귀 테스트 4개는 현재 구현에서 각각 기대했던 결함으로 실패했다. 이 문서는 수정 전 상태의 관찰과 개발 요구를 구분한다.
- 정적 분석, Oracle 문법·함수, 미연결 SQL, Mapper 조각, resultMap, selectKey, 코드 조각 선택, AI 보고서와 포터블 빌드는 재사용 대상이다. 이 기준에는 Phase 4의 Java 생성·Phase 5의 양방향 변경 비교 및 실제 대상 검증이 완성돼 있지 않다.
- **첫 작업은 탐지 정확도와 캐시 격리다.** SQL 누락이나 잘못 연결한 메서드로 생성된 코드는 컴파일에 성공하더라도 이관 근거가 되지 못한다.
- 검증 한계는 실제 JEUS·Oracle과 클라우드 앱 미제공, Java 결과물 빌드·동등성 시험 미실행, 운영 Agent 미호출이다. 실제 고객 시스템 결함으로 확대 해석하지 않는다.

## 2. P0 · 가상 입력으로 재현한 네 가지 문제

회귀 파일은 tests/migration-gaps.test.ts다. 프로젝트 루트에서 npm exec --offline -- tsx --test tests/migration-gaps.test.ts로 실행한다. 기존 구현에 추가하면 처음에는 4개 실패가 정상이다. 정상 동작 조건을 약화시키거나 skip 처리하지 않는다. 내부 인터페이스가 바뀌면 호환 어댑터나 동등한 외부 관측으로 갱신한다.

| ID | 실제 재현 | 필수 변경과 완료 조건 |
|---|---|---|
| G01 | A.xml에 find, B.xml에 find와 findHistory를 두면 B 전체가 중복 처리되어 findHistory가 사라졌다. | 파일 단위 제외를 심볼 단위로 전환한다. findHistory는 1건 유지하고 find의 양쪽 출처를 보존한다. |
| G02 | 동일 namespace·id에 oracle과 mysql databaseId를 각각 지정하면 한 변형만 남았다. | 두 변형을 원시 목록에 모두 보존한다. 대상 DB의 적용본은 별도 선택하고 충돌은 보류한다. |
| G03 | find(String)→byName과 find(Long)→byId가 각각 다른 API인데 두 API 모두에 두 SQL이 연결됐다. | 각 선언에서 출발한 호출만 추적한다. URL별 1개씩 정확한 SQL을 반환해야 한다. |
| G04 | 프로젝트 A의 기존 설계서를 저장한 뒤 같은 SQL ID의 B를 조회하면 A의 본문 FROM_PROJECT_A가 cached로 반환됐다. | 프로젝트·내용·생성 조건이 다른 보고서는 자동 재사용하지 않는다. 구형 보고서도 명시적인 이전 절차 전에는 격리한다. |

### G01·G02 · Mapper를 보존한 뒤 실제 적용본 선택

근거는 [mybatis.ts의 dedupeMappers](https://github.com/TakJinhyuck/legacy-migrator/blob/b72c84030635760c20e1026970325d2244856d3f/src/lib/scanner/mybatis.ts#L367)와 [스캔 후 처리](https://github.com/TakJinhyuck/legacy-migrator/blob/b72c84030635760c20e1026970325d2244856d3f/src/lib/scanner/index.ts#L120)다. 하나의 키를 찾으면 해당 파일을 통째로 제외하고 이후 분석으로 보내지 않는다.

1. 원본 선언은 projectId, moduleId, mapper 설정 범위, 상대 파일, 선언 위치, namespace, 종류, id, databaseId, 구조 해시로 기록한다. statement뿐 아니라 sql 조각·resultMap·selectKey의 출처와 연결을 보존한다.
2. 완전히 동일한 산출물 사본은 논리적으로 합치되 모든 출처를 남긴다. 문자열 리터럴, 바인딩 속성, 동적 태그, XML 속성, 참조 대상이 다르면 단순 공백 제거만으로 같다고 보지 않는다.
3. 같은 실행 범위·키·DB에 본문이 다르면 CONFLICT다. 경로 정렬로 우승자를 고르지 않는다. 같은 ID라도 서로 다른 모듈이나 SqlSessionFactory 범위면 별개로 취급한다. 범위 자체가 불명확하면 검토 상태로 둔다.
4. 모든 변형 목록과 선택된 실행 뷰를 분리한다. 원본 Oracle과 목표 MySQL 각각에 대해 설정을 확인한다. DB 일치 변형, 공통 변형, 대상 미확정의 우선순위를 해당 MyBatis 버전 fixture로 검증한다. databaseId가 존재한다고 SQL 호환을 자동 확정하지 않는다.
5. 현재의 namespace.id 문자열 하나를 기준으로 하는 linker, 요약·단위 선택·결과 저장까지 새 ID를 전달한다. 기존 화면에는 친숙한 이름을 유지한다. 물리 선언 수·논리 변형 수·활성 SQL 수·충돌 수의 의미를 분리한다. 생성기는 검증된 활성 SQL만 받는다.

추가 시험은 같은 파일 안의 DB 변형, 동일 ID의 상충 본문, 부분 중복 파일에만 있는 include·resultMap, 두 모듈의 같은 namespace, 산출물 사본 중복이다.

### G03 · 호출 그래프의 신뢰도

[linker.ts](https://github.com/TakJinhyuck/legacy-migrator/blob/b72c84030635760c20e1026970325d2244856d3f/src/lib/scanner/linker.ts#L81)는 메서드명으로 선언을 모으고, [구현체 선택](https://github.com/TakJinhyuck/legacy-migrator/blob/b72c84030635760c20e1026970325d2244856d3f/src/lib/scanner/linker.ts#L143)은 첫 후보를 사용한다. 화면용 ~2 접미사와 줄 번호 보정은 선언 간 호출 혼합을 해결하지 못한다.

- Controller 진입점부터 정확한 JavaMethod 객체를 전달한다. 메서드 키는 모듈 + FQCN + 메서드명 + 정규화한 파라미터 타입이다. 순환 탐색과 역참조도 이 키를 쓴다. 이름이나 소스 순서만으로 연결하지 않는다.
- 호출 해석은 import·패키지, 주입 Bean 이름과 qualifier, XML ref·alias·활성 프로필, 인자 수·타입·상속 정보를 근거로 한다. 소스만으로 불충분하면 후보를 모두 주되 확정 간선과 분리한다.
- 간선 상태는 exact, ambiguous, unresolved, truncated로 분리한다. 미해결·깊이 제한을 ‘호출 없음’으로 계산하지 않는다. 각 후보에는 근거 파일·행과 이유가 있어야 한다.
- 현재 TypeScript 파서는 가벼운 1차 탐색에 유지한다. 정밀 해석기는 회사 JDK와 Java 6 문법을 지원하는지 fixture로 검증한 뒤 선택한다. 정밀 해석 불가 상태에서 위험한 코드 변경을 생성하지 않는다.

### G04 · 프로젝트별 분석 결과와 낡은 소스 격리

[generate.ts](https://github.com/TakJinhyuck/legacy-migrator/blob/b72c84030635760c20e1026970325d2244856d3f/src/lib/analyzer/generate.ts#L94)와 [reportStore.ts](https://github.com/TakJinhyuck/legacy-migrator/blob/b72c84030635760c20e1026970325d2244856d3f/src/lib/analyzer/reportStore.ts#L31)의 기존 조회는 unitId로 캐시 파일을 찾는다.

- 사용자 데이터 홈의 workspace/projects/{projectId}/reports/{stableUnitIdHash}/{revisionHash}/ 아래에 본문과 manifest를 함께 둔다. 프로젝트는 등록 UUID와 정규화된 실제 루트를 대조한다. 이동·복사 시 자동 승계하지 않는다.
- revisionHash는 분석에 영향을 주는 원본과 include·DDL·설정 등 전이 의존성, 선택한 소스 범위, 대상 프로필, 프롬프트·파서·템플릿 버전, provider·model·생성 모드의 정규화 입력에서 만든다. 인증값은 포함하지 않는다. 같은 프로젝트에서 본문이 바뀌면 과거 결과 배지와 비교만 허용한다.
- 모든 읽기·저장·목록·다운로드·재생성·동시 요청 경로가 동일한 키 체계를 사용해야 한다. 구형 workspace/reports는 읽기 전용 ‘출처 미확인’ 목록으로 보관한다. 출처가 매핑되지 않은 보고서는 자동 재사용하지 않는다.
- [promptBuilder.ts](https://github.com/TakJinhyuck/legacy-migrator/blob/b72c84030635760c20e1026970325d2244856d3f/src/lib/analyzer/promptBuilder.ts#L27)가 파일을 다시 읽으므로 스캔 이후 변경을 검출한다. 요청 직전 실제 사용한 버퍼의 해시가 맞지 않으면 SOURCE_CHANGED로 전송을 막는다. 생성 중 변경되면 응답을 이전 스냅샷에만 연결한다.
- 캐시 불일치는 자동 AI 재호출 사유가 아니다. 사용자에게 변경 사유를 보여주고 기존 버튼으로 다시 요청한다. 현재 fit과 group 모드는 호출 수가 다르다. 그룹 분석은 그룹 수+최종 합성 1회의 예상 요청을 표시하고 일괄 변환 과정에서 자동 실행하지 않는다.

## 3. P1 · 기존 Phase 5에서 구체화해야 할 누락 방지 장치

[스캔 대상](https://github.com/TakJinhyuck/legacy-migrator/blob/b72c84030635760c20e1026970325d2244856d3f/src/lib/scanner/index.ts#L47)은 Java·XML이다. 합성 입력에서 XML 3개가 집계됐지만 Spring applicationContext.xml은 Mapper 목록에 없고 build.gradle·schema.sql은 스캔 범위 밖이었다. ‘읽은 파일 수’와 ‘기능을 분석한 수’를 구분해야 한다.

### 수집과 합계

1. 워크스페이스에 legacyRoot, targetRoot?, referenceRoot?를 따로 등록한다. 표준 프로젝트는 패키지와 회사 규약을 확인하는 참고본이다. 그 기능을 기존 대상에 구현했다고 계산하지 않는다.
2. 탐색기는 파일별 manifest를 먼저 생성한다. 발견 파일 = 분석 완료 + 부분 분석 + 지원 외 + 승인 제외 + 읽기 실패다. 폴더 접근 실패는 내부 파일 수 자체가 미상이므로 별도 공백으로 표시한다. stat·read 예외를 파일 단위로 처리하고 진단 사유를 남긴다.
3. Java·Mapper 외에 web.xml, Spring XML, JEUS descriptor, Maven POM, Ant build.xml, Gradle Groovy/Kotlin DSL, 사내 JAR 목록, SQL DDL, 프로필 설정, JSP·정적 리소스, 배치·메시지 소비자를 분류한다. 알 수 없는 형식도 목록에 남긴다. 비밀 파일은 내용 대신 존재·제외 사유만 기록한다.
4. 스캔 결과에 schemaVersion, projectId, snapshotId, manifestHash, parserVersion을 추가한다. [scanStore.ts](https://github.com/TakJinhyuck/legacy-migrator/blob/b72c84030635760c20e1026970325d2244856d3f/src/lib/store/scanStore.ts)의 최근 결과와 이관 기준 스냅샷을 분리한다. 기준선 갱신은 사용자 선택으로만 한다. 오래된 v1 결과는 열람 가능하되 이관 전 재분석한다.

### Java·Gradle·JEUS 대상 설계

- 회사 표준 템플릿에서 실제 boot plugin, Gradle Wrapper, BOM, Java toolchain, 컴파일 release, javax/jakarta, 공통 오류·인증·응답 패턴을 읽는다. 사용자 선택과 충돌하면 버전별 근거를 표시한다. 회사 기준 미정이면 샘플만 빌드한다.
- 모듈 그래프에 EAR/WAR 경계, JEUS 제공 JAR, JNDI·트랜잭션 매니저 참조, 인증 필터 순서, URL 확장자, 배치 실행자를 포함한다. JTA/XA를 일반 로컬 트랜잭션으로 일괄 치환하지 않는다.
- 먼저 ‘호환 이관’ 패치를 만든다. URL·요청/응답·SQL 의미·예외·트랜잭션·외부 호출 순서를 유지한다. 다음에만 ‘간소화’ 패치를 분리한다. 컴파일이 되는 단위로 롤백 가능하게 관리한다.
- 공통 함수 추천에는 기존 회사 유틸의 FQCN, 시그니처, null·시간대·금액 반올림·가변성·예외 계약과 기존 호출처를 붙인다. 이름 유사도만으로 사용하지 않는다. 예를 들어 반환 리스트의 수정 가능성을 입증하지 못하면 Stream.toList로 자동 치환하지 않는다.
- JPA 계획기는 정규식으로 테이블 수만 세지 않는다. 원본 DB 적용 SQL과 대상 DDL, 키 생성, 타입, null 비교, 정렬·락, 영향 행 수를 확인한다. 대상 제약과 메서드 계약이 맞을 때만 자동 생성한다. 미지원 SQL은 구체적인 보류 사유와 기존 Mapper 유지 방안을 제공한다.

## 4. P2 · 실무에서 쓸 수 있는 첫 완성 단위

가상 모듈 member-web, member-core와 표준 프로젝트 한 개를 만든다. 기존 Java 6 API 두 개와 배치 한 개를 포함한다. 동일 명칭 오버로드, 공통 SQL 조각, DB별 변형, 기존 대상에만 있는 수동 수정과 누락된 배치를 함께 넣는다.

| 단계 | 개발자가 화면에서 확인할 내용 | 통과 조건 |
|---|---|---|
| 양쪽 스캔 | 파일별 처리 결과와 모듈 그래프 | 원본에만 있는 배치와 미해결 JAR 발견 |
| 원본 기능 선택 | URL → 정확한 Service → Mapper ID·DB → 테이블 → 대상 DDL | 다른 오버로드의 SQL 0건 |
| Gradle 프로젝트 생성 | 회사 표준과 다른 버전·누락 의존성·환경변수 목록 | 승인된 샘플 조합으로 컴파일과 기동 확인 |
| Entity·Repository 생성 | 소유자·PK 조건, 대상 타입, DTO 반환 계약 | 데이터 없음·정상·경계값·오류 응답 비교 |
| 재스캔 | 공통 include 변경과 기존 대상 수동 편집 | 영향받은 기능만 재검증, 충돌 보존 |
| 간소화 | 호환 이관본과 개선본의 별도 diff | 원본↔호환본, 호환본↔개선본 테스트 각각 통과 |

**검증 수준** L0 목록만, L1 정적 연결 확인, L2 대상 컴파일·기동, L3 승인된 계약 예시 대조, L4 격리된 원본과 대상의 동작 대조로 표시한다. L4도 실행한 입력·환경 범위 내의 증거다. 미실행 DB·인증·배치 시나리오는 개별 미확인이다. 테스트 원천은 baseline, golden fixture, generated 중 하나를 기록한다. generated만으로 원본 동등 판정을 금지한다.

**완료 화면** 전체 1개 퍼센트 대신 파일 분류, 진입점 추적, SQL 변형 대응, 대상 연결, 동작 검증을 분리한다. 분모와 제외 사유를 내려받을 수 있어야 한다. 미해결 경로, 구형 캐시, 충돌, 읽기 실패, 예외 승인이 없는 누락이 남으면 출시 준비 완료를 표시하지 않는다.

## 5. Claude Code에 전달할 지시문

> legacy-migrator에서 이 보완 문서를 우선 적용하고 함께 제공한 Phase 4·5 통합 설계서를 상세 요구사항으로 사용하라. AGENTS.md와 관련 로컬 Next.js 가이드를 확인하고 현재 브랜치의 미커밋 작업과 별도 Mock 수정사항을 보존하라. 실제 적용 브랜치가 기준 커밋과 다르면 이미 수정된 부분부터 대조하라. 실제 레거시와 회사 대상 폴더에는 쓰지 말고 합성 fixture와 별도 임시 디렉터리만 사용하라. 자동 AI 호출·외부 전송·실제 배포·커밋·푸시는 하지 않는다. 문서만 작성하고 끝내지 말고 단계별 구현과 검증을 진행하라.

1. **기준선** 기존 테스트와 신규 G01~G04를 나눠 실행한다. 통합 ZIP을 먼저 외부에 풀었다면 tests/migration-gaps.test.ts를 기존 파일과 충돌 없이 추가한다. 신규 실패 4건은 수정 전 예상 결과다.
2. **캐시 및 스냅샷** G04부터 해결한다. 서로 다른 루트, 같은 루트 변경, include만 변경, mock과 agent 전환, 구형 파일 격리, 변경 중인 원본을 시험한다.
3. **Mapper와 호출 그래프** G01~G03을 해결한다. 기존 중복 제거·미연결 SQL·보고서 테스트를 유지한다. 중복 본문 충돌, 다중 Bean, 오버로드 순서 변경을 추가한다.
4. **전체 목록과 세 프로젝트 대조** 3절을 구현한다. 미매핑·부분 분석·공통 의존성 변경과 수동 충돌부터 표시한다.
5. **한 기능 이관 완주** 4절의 샘플을 완성한다. Phase 4의 코드 생성과 Phase 5의 Gradle·JEUS 전환, 동작 대조, 최신 Java 간소화를 연결한다.
6. **인수** npm run typecheck, npm test, npm run scan, npm run build를 수행한다. 기존 배포물에 영향을 주지 않는 별도 환경에서 npm run dist:portable, npm run dist:verify, npm run dist:smoke를 확인한다. 생성 Java 빌드는 별도 결과로 보고한다. 변경 파일, G01~G04, 기존 테스트와 추가 회귀 결과, 미실행·차단 사유, 원본 해시 불변, 실제 검증 범위를 한국어로 기록한다.

## 6. 결정이 필요한 회사 기준

회사에서 승인한 Java·Boot·Gradle 조합, 공통 플랫폼 모듈 예제, 대상 DB, MyBatis 병행 허용 여부, JEUS 공유 라이브러리와 트랜잭션 대체 정책, 원본 실행 또는 비식별 기준 응답 확보 여부를 프로젝트 프로필로 받는다. 미결정 상태에서도 가상 프로젝트와 로컬 정적 분석 개발은 계속할 수 있다.

---

<a id="phase4"></a>

# MyBatis XML → JPA 변환과 엔티티 생성

**legacy-migrator · Phase 4 추가 설계서**　|　2026.12.22　|　Claude Code 구현용

> Mapper XML 파일을 넣으면 SQL별로 단일 테이블 여부를 판정한다. 테이블 구조가 확인되면 Entity를 한 번만 만들고, 변환 가능한 쿼리는 같은 Spring Data JPA Repository에 모은다. 기존 Java·XML 원본은 읽기 전용으로 유지한다.

## 01　사용자가 보는 결과

**[XML 파일 추가] → [분석] → [테이블 구조 확인] → [JPA 미리보기] → [선택한 Java 파일 내보내기]**

가상 입력은 CustomerMapper.xml 한 개와 MySQL 대상 DDL 한 개다. 아래 세 SQL 중 두 개를 자동 변환한다. 조인 SQL은 기존 전환 설계서에 검토 대상으로 남긴다.

| Mapper ID | SQL 구조 | 결과 | 생성 위치 |
|---|---|---|---|
| findCustomer | CUSTOMER 단건 PK 조회 | 자동 생성 | CustomerRepository.findById |
| listByStatus | CUSTOMER 상태 조건과 정렬 | 자동 생성 | CustomerRepository.findByStatusOrderByCustomerIdAsc |
| findWithOrders | CUSTOMER와 ORDERS 조인 | 수동 검토 | QueryDSL 또는 기존 매퍼 유지 후보 |

화면 상단에 **SQL 3개 · 자동 생성 2개 · 검토 1개 · 엔티티 1개 · 저장소 1개**를 표시한다. 상속받는 findById는 대응표에만 표시하고 중복 선언하지 않는다. SQL 건수와 새 메서드 수는 다를 수 있다.

- 왼쪽에는 파일명, namespace, statement ID와 행 번호를 표시한다. 가운데는 XML 원문과 포함 구문을 펼친 SQL, 오른쪽은 생성 코드와 판정 근거다.
- [테이블별 보기]에서 여러 XML이 참조하는 동일 테이블과 기존 Entity 후보를 함께 보여준다. [차이만 보기]는 누락 컬럼, 키, 타입, 반환형 충돌을 먼저 표시한다.
- XML만 올려도 단일 테이블 분석과 메서드 후보를 즉시 제공한다. 매핑 정보가 부족하면 필요한 필드만 입력할 수 있다. 안전한 항목만 선택해 부분 내보내기가 가능하다.
- [분석]과 [생성]은 로컬 코드로 실행하며 AI 호출은 0회다. 사용자가 기존 [설계서 생성]을 별도로 실행할 때만 기존 AI 연결 정책이 적용된다.

## 02　기존 시스템에 연결하는 위치

| 기존 기능 | Phase 4 확장 |
|---|---|
| 폴더 스캔과 Java → Mapper → SQL 추적 | XML 단독·복수 입력을 추가한다. 호출자가 없어도 기존 ‘미연결 SQL’로 분석한다. |
| Oracle 문법·함수·CRUD·난이도 판정 | SQL 구조와 매핑 준비 상태를 별도 축으로 표시한다. 난이도 ‘하’만으로 변환을 허용하지 않는다. |
| 사용자 데이터 홈과 단위별 MD 캐시 | 생성 결과를 별도 실행 디렉터리에 보관한다. 기존 단위 설계서 파일은 덮어쓰지 않는다. |
| 설계서 5개 섹션 | 3번에 SQL별 전환표, 4번에 Entity·Repository 경로와 시그니처, 5번에 미확정 항목을 연결한다. 기존 섹션 수는 유지한다. |
| Next.js standalone, Node 20 이상 | XML·SQL 파서와 템플릿을 배포물에 포함한다. 로컬 생성에 Java 설치나 운영 DB 연결을 요구하지 않는다. |

기존 프로젝트의 실제 내부 경로는 첨부 구조도에서 확인할 수 없다. 아래 모듈명과 API는 추가 제안이다. 실제 구현 전 기존 스캐너와 저장 계층을 확인하고 동일 기능을 재사용한다.

## 03　입력과 판정 절차

### 파일 입력

1. 기존 폴더 분석과 브라우저 다중 파일 선택·끌어놓기를 지원한다. 필수 입력은 MyBatis mapper XML이다. 선택 입력은 관련 Mapper 인터페이스, VO·DTO, 공통 SQL XML, Oracle 원본 DDL, MySQL 대상 DDL, 기존 Entity다. 원본·대상 DDL은 업로드 시 구분한다.
2. XML 선언과 BOM을 검사한다. UTF-8을 우선하고 MS949/EUC-KR은 디코딩 결과를 확인한 뒤 진행한다. 깨진 텍스트를 임의 보정하지 않는다. 일반 MyBatis DOCTYPE은 외부 DTD를 읽지 않고 처리한다. 외부 엔티티·네트워크·로컬 파일 참조는 차단한다.
3. XML 구조 파서로 namespace, select·insert·update·delete, resultMap, sql 조각, include, selectKey, databaseId, CDATA와 원본 위치를 수집한다. 동일 완전 식별자와 다른 본문이 충돌하면 선택을 요구한다.
4. include는 namespace 범위와 참조 순서에 맞춰 펼친다. 누락·순환·과도한 깊이는 해당 SQL만 보류한다. selectKey는 본문과 분리해 키 생성 조건으로 분석한다. 사용자 정의 함수와 Oracle 전용 구문은 기존 탐지 결과를 활용한다.

### 단일 테이블 판정

파일 전체가 아니라 **namespace + statement ID + 적용 databaseId**별로 판정한다. 주석·문자열의 FROM, 테이블 별칭, 바인딩 기호를 정규식만으로 처리하지 않는다. Oracle SQL을 지원하는 구문 트리 파서로 읽기·쓰기 대상과 쿼리 블록을 수집한다. MyBatis 바인딩은 원래 속성과 순서를 보존한 임시 파라미터로 치환한다.

| 구조 | 예시 | 판정 |
|---|---|---|
| 단순 단일 테이블 | SELECT c.* FROM APP.CUSTOMER c WHERE c.ID = #{id} | SIMPLE_SINGLE · JPA 후보 |
| 단일 테이블의 복잡한 조건 | 같은 테이블의 서브쿼리, 동적 조건, 그룹 집계 | COMPLEX_SINGLE · 검토 |
| 다중 참조 | JOIN, 쉼표 조인, 자기 자신과 조인, 다른 테이블 서브쿼리, INSERT SELECT | MULTI_SOURCE · 자동 메서드 제외 |
| 대상 불명 | 동적 테이블명, 해석 불가 뷰·동의어, DB 링크, 누락된 include | UNRESOLVED · 확인 요청 |
| 테이블 없음·기타 | DUAL 상수 조회, 프로시저, 다중 문장, MERGE | UNSUPPORTED · 기존 검토 경로 |

같은 테이블명이 한 번만 남아도 자기 조인은 두 번 참조한 것이다. UNION·CTE·분석 함수·중첩 쿼리는 초기 자동 변환에서 제외한다. 동적 if·choose·foreach·where·trim·set은 분기 구조를 보존해 모든 참조 대상을 확인할 수 있을 때만 후보로 표시한다. 임의의 한 분기 실행 결과를 전체 SQL처럼 사용하지 않는다. 런타임 문자열 치환 ${...}는 자동 변환을 차단한다.

**구조 판정과 코드 생성은 독립적이다.** 단일 테이블이면서 스키마가 확인되면 복잡한 SQL도 Entity를 먼저 생성할 수 있다. 반대로 단순 조회 한 건만 있어도 PK가 불명확하면 Entity 내보내기를 보류한다. 조인의 결과 DTO를 하나의 Entity로 만들지 않는다.

## 04　엔티티 생성기

### 스키마 확정

| 근거 | 사용 범위 |
|---|---|
| 대상 MySQL CREATE TABLE | 대상 물리 테이블명, 전체 컬럼, 타입·길이, PK 순서, NULL, 기본값, 자동 증가, 유일 제약의 기준 |
| Oracle DDL | 원본 정밀도·시간·키 생성 규칙과 누락 차이 확인. 대상 매핑이 확정돼야 생성 |
| 기존 Entity, resultMap, Java 타입 | 기존 클래스 재사용과 속성명·타입 후보. resultMap의 id가 DB PK임을 보증하지 않음 |
| SELECT·INSERT·UPDATE 컬럼 | 컬럼 후보 수집. 별칭·표현식·집계값은 실제 컬럼과 구분 |
| 수동 확인 | DDL이 없을 때 테이블 매핑표에 전체 컬럼과 키·생성 전략을 입력하고 확인 내역을 기록 |

상충하는 근거가 있으면 조용히 덮어쓰지 않는다. 필드마다 ‘근거 파일·행 / 추정·확정·충돌 / 변경 사유’를 보여준다. SELECT *만으로 컬럼을 만들거나 이름이 ID라는 이유로 PK를 정하지 않는다. 테이블 키는 대상 카탈로그와 물리 테이블명으로 관리한다. 원본 OWNER가 다르면 명시적인 대상 매핑 전에는 병합하지 않는다.

### 생성 전 필수 확인

- 대상 패키지, JPA 패키지(jakarta.persistence 또는 javax.persistence), 테이블명, 전체 컬럼 매핑, PK 구성, 키 할당 전략, 데이터 타입과 NULL 허용, 읽기·쓰기 가능 여부를 확정한다. 신규 예시는 Spring Boot 3과 Jakarta를 사용한다. 실제 타깃 빌드 설정이 우선이다.
- 단일 PK는 @Id를 사용한다. MySQL AUTO_INCREMENT가 확인된 경우에만 @GeneratedValue(strategy = GenerationType.IDENTITY)를 붙인다. Oracle 시퀀스, 트리거, selectKey는 대상 정책을 따로 확인한다.
- 복합 PK는 @Embeddable 키 클래스와 @EmbeddedId로 생성한다. 키 클래스에 Serializable, 기본 생성자, 모든 키 필드 기준 equals와 hashCode를 제공한다. Repository ID 타입도 동일 키 클래스다. 복합키 일부 자동 생성은 검토한다.
- PK가 없는 테이블은 Entity 생성을 차단한다. 식별자를 임의로 만들지 않는다. 컬럼 일부만 확인된 상태에서는 매핑표와 검토용 초안만 제공한다.
- @Entity, @Table, @Column, protected 기본 생성자와 getter를 기본으로 생성한다. 영속 필드에 명시적인 물리 이름을 쓴다. 엔티티 전용 Lombok 의존성, 양방향 관계, cascade, @Version, 연관관계 지연 로딩은 추정해 넣지 않는다.
- 기존 Entity가 있으면 매핑을 비교해 [재사용] 또는 [충돌 검토]를 선택한다. 기존 파일을 바꾸지 않는다. Java 예약어, 숫자 시작, 스네이크 표기 변환 후 이름 충돌은 매핑표에서 해결한다.

### 타입 전환 예시

| 원본 단서 | 대상 확인 후 Java 후보 | 주의 |
|---|---|---|
| VARCHAR2, CHAR | String | 대상 길이와 문자·바이트 단위, 공백 비교 확인 |
| NUMBER(p,0) | Integer, Long, BigInteger 또는 BigDecimal | 대상 정수 범위와 부호를 확인한다. NUMBER 전체를 Long으로 일괄 변환하지 않는다. |
| NUMBER(p,s) | BigDecimal | 대상 DECIMAL의 precision·scale를 보존한다. 미지정·음수 scale은 검토한다. |
| Oracle DATE | LocalDateTime 또는 LocalDate | 시분초가 있으면 날짜만 남기지 않는다. 대상 DATETIME과 DATE를 구분한다. |
| TIMESTAMP 계열 | LocalDateTime 등 | 시간대와 소수 초 손실을 검토한다. |
| CHAR(1), NUMBER(1) | String 또는 숫자 | Y/N이나 0/1만으로 Boolean을 추정하지 않는다. |
| CLOB, BLOB | String, byte[] 후보 | 대상 LOB 매핑과 조회 비용을 확인한다. |

## 05　SQL별 JPA 변환 기준

| 입력 형태 | 기본 결과 | 내보내기 조건 |
|---|---|---|
| PK 전체 일치 단건 | findById | 전체 Entity 조회, 추가 조건 없음, 기존 null 처리와 Optional 변환 위치 확인 |
| 단순 동등 조건·정렬 | 파생 메서드 findBy…OrderBy… | 컬럼과 Java 속성이 각각 대응하고 비교·정렬·NULL 의미가 같음 |
| 여러 정적 조건 | 파생 메서드 또는 JPQL @Query | 무손실로 옮길 수 있는 허용 구문만 사용. JPQL에는 Entity·속성명을 사용 |
| 일부 컬럼, 계산식, 별칭 | Projection 또는 DTO 후보 | 전체 Entity 반환으로 바꾸지 않는다. 반환 타입 미확인 시 검토 |
| COUNT(*) | countBy… 후보 | DISTINCT, GROUP BY, NULL 제외 COUNT와 구분 |
| 단순 INSERT | persist 또는 save 후보 | 신규 판단, 키 생성, DB 기본값, 반환 영향 행 수와 키 전달을 확인한 뒤 선택 |
| PK 기반 UPDATE | 트랜잭션 내 조회·변경 또는 @Modifying 후보 | 수정 컬럼, 버전, WHERE 보호 조건, 행 수, 갱신 시점 검토 |
| DELETE | 명시적 삭제 쿼리 또는 삭제 메서드 후보 | 논리 삭제·콜백·연쇄 삭제·행 수 차이 확인 |
| 동적 조건·조인·Oracle 함수 | QueryDSL, 수동 JPQL, 기존 MyBatis 유지 후보 | 기존 5개 섹션에서 전환 이유와 미해결 규칙을 기록 |

초기 릴리스는 검증된 정적 SELECT만 Repository 메서드로 자동 생성한다. 쓰기 SQL은 원본 조건과 예상 JPA 구현을 별도 검토 파일로 만든다. 단건 계약은 PK·유일 제약 또는 확인된 계약이 있어야 한다. 단순히 Mapper 반환형이 객체라는 이유로 findFirst를 만들지 않는다. null 인자가 원래 SQL과 다른 의미가 되는 경우, 빈 IN 목록, ROWNUM, 락, 정렬 없는 첫 행, Oracle 빈 문자열, 통화·시간대, 소프트 삭제와 테넌트 조건을 점검한다.

동일 SQL과 반환 계약은 한 메서드로 합치고 모든 사용처를 역참조한다. 같은 메서드명·파라미터인데 반환형이나 조건이 다르면 충돌을 표시한다. 기존 DAO와 서비스 호출부는 변경하지 않고 대응표에 적용 방법을 적는다.

## 06　변환 예시

가상 예시에서 대상 패키지는 com.example.customer다. 파라미터는 null이 아니며 두 번째 조회는 리스트를 반환한다고 확인한 경우다. 서버가 DDL을 실행하지 않고 구조만 읽는다.

### 입력 A · CustomerMapper.xml

~~~xml
<mapper namespace="legacy.CustomerMapper">
  <select id="findCustomer" resultType="legacy.CustomerVO">
    SELECT CUSTOMER_ID, STATUS FROM CUSTOMER WHERE CUSTOMER_ID = #{customerId}
  </select>
  <select id="listByStatus" resultType="legacy.CustomerVO">
    SELECT CUSTOMER_ID, STATUS FROM CUSTOMER
    WHERE STATUS = #{status} ORDER BY CUSTOMER_ID ASC
  </select>
  <select id="findWithOrders" resultType="map">
    SELECT c.CUSTOMER_ID, o.ORDER_ID FROM CUSTOMER c
    JOIN ORDERS o ON o.CUSTOMER_ID = c.CUSTOMER_ID
  </select>
</mapper>
~~~

### 입력 B · target.sql

~~~sql
CREATE TABLE CUSTOMER (
  CUSTOMER_ID BIGINT NOT NULL AUTO_INCREMENT,
  STATUS VARCHAR(20) NOT NULL,
  PRIMARY KEY (CUSTOMER_ID)
);
~~~

### 출력 A · Customer.java

~~~java
package com.example.customer;

import jakarta.persistence.*;

@Entity
@Table(name = "CUSTOMER")
public class Customer {
    @Id
    @GeneratedValue(strategy = GenerationType.IDENTITY)
    @Column(name = "CUSTOMER_ID", nullable = false)
    private Long customerId;

    @Column(name = "STATUS", nullable = false, length = 20)
    private String status;

    protected Customer() {}

    public Long getCustomerId() { return customerId; }
    public String getStatus() { return status; }
}
~~~

### 출력 B · CustomerRepository.java

~~~java
package com.example.customer;

import java.util.List;
import org.springframework.data.repository.CrudRepository;

public interface CustomerRepository extends CrudRepository<Customer, Long> {
    List<Customer> findByStatusOrderByCustomerIdAsc(String status);
}
~~~

위 예시는 CrudRepository의 findById를 재사용한다. 이 인터페이스는 쓰기 메서드도 상속하므로 조회 전용 정책이라면 Repository<Customer, Long>에 필요한 조회 시그니처만 선언한다. 원본 findCustomer가 null 반환 계약이면 호출부에서 findById(customerId).orElse(null)과 기존 VO 변환을 검토한다. 조인 건은 Entity나 잘못된 메서드를 추가하지 않고 별도 검토 목록에 남긴다.

## 07　구현 인터페이스와 내보내기

제안 모듈은 xml-resolver → sql-classifier → schema-catalog → jpa-planner → java-renderer → export 순으로 분리한다. 모듈 간에는 원본 위치와 판정 이유를 보존한다.

| 로컬 API 제안 | 역할 |
|---|---|
| POST /api/jpa/analyze | multipart 파일 또는 기존 scanId 수신. analysisId, SQL별 상태, 테이블 목록, 경고 반환 |
| POST /api/jpa/plan | analysisId, 입력 버전, 선택 항목, 확정된 매핑과 대상 설정을 받아 planId, 충돌과 미리보기 반환 |
| GET /api/jpa/plans/{planId} | 생성 파일별 코드, 원본 근거, 보류 사유 조회. AI 호출 없음 |
| POST /api/jpa/export | planId, 버전, 선택 파일 ID 수신. 의존 파일을 검증하고 결과 ZIP 생성 |

- 상태는 READY, NEEDS_SCHEMA, REVIEW, BLOCKED로 구분한다. Entity와 각 메서드의 상태를 따로 둔다. SQL 구조 분석 실패는 다른 파일의 성공을 취소하지 않는다.
- 사유 코드 예시는 MISSING_PK, TYPE_CONFLICT, INCLUDE_CYCLE, DYNAMIC_IDENTIFIER, PARTIAL_SELECT, UNSAFE_WRITE, METHOD_COLLISION이다. 오류 메시지에는 위치와 해결 방법을 함께 반환한다.
- 입력 해시에는 XML과 참조 조각, Java 계약, DDL, 사용자 확정값, 대상 패키지와 템플릿 버전을 포함한다. 입력 변경 후 낡은 planId로 내보내면 409를 반환한다. 같은 입력은 생성 시각을 제외한 동일한 소스와 대응표를 만들어야 한다.
- 기존 로컬 API의 Host·Origin 검사와 127.0.0.1 제한을 적용한다. 업로드명과 Java 패키지 경로를 검증하고 절대 경로·상위 이동·심볼릭 링크 탈출을 차단한다. 사용자 입력 XML·DDL·Java를 실행하지 않는다. 원문을 호출 기록에 남기지 않는다.
- 내보내기 경로는 사용자 데이터 홈 아래 별도 generated/{runId}/로 제한한다. 소스 폴더를 덮어쓰지 않는다. 선택한 Repository에 필요한 키 클래스나 Entity가 빠지면 자동 포함하거나 기존 클래스 참조를 확인한다.

~~~text
jpa-export.zip
  src/main/java/com/example/customer/Customer.java
  src/main/java/com/example/customer/CustomerRepository.java
  mapping.csv            원본 파일·행·SQL ID → 클래스와 메서드
  review.md              보류 사유와 사람이 확인할 항목
  manifest.json          원본 해시·규칙 버전·매핑 출처·검증 단계
~~~

검증 단계는 ‘코드 생성 / 구문 검사 / 대상 빌드 / DB 결과 대조’로 구분한다. 실제로 수행하지 않은 단계는 미실행으로 표시한다. 생성된 코드가 목표 프로젝트의 빌드·엔티티 스캔·데이터 검증을 통과하기 전까지 운영 적용 완료로 표시하지 않는다.

## 08　인수 테스트와 개발 순서

| 번호 | 가상 입력 | 기대 결과 |
|---|---|---|
| 01 | 6절 XML + 대상 DDL | Entity 1개, Repository 1개, 기존 메서드 대응 1건, 신규 메서드 1개, 조인 보류 1건 |
| 02 | XML 단독, SELECT * | 단일 테이블 후보만 표시하고 PK·컬럼 확인 요청 |
| 03 | resultMap id만 있고 DDL 없음 | PK 자동 확정 금지. 수동 매핑 완료 후 생성 가능 |
| 04 | 동일 테이블을 참조하는 XML 3개 | 같은 대상의 Entity 1개, SQL별 역참조 유지 |
| 05 | 자기 조인, 서브쿼리, UNION, INSERT SELECT | 단순 단일 조회로 생성되는 건수 0 |
| 06 | 공통 include, 순환 참조, 동적 테이블명 | 정상 참조만 확장하고 나머지 사유 분리 |
| 07 | 복합 PK와 PK 없는 테이블 | 키 클래스와 EmbeddedId 생성, 무키 Entity 차단 |
| 08 | NUMBER 정밀도 미확정, 시간 포함 DATE, Oracle 시퀀스 | 임의 타입 축소와 IDENTITY 자동 지정 금지 |
| 09 | 일부 컬럼, 집계, 추가 테넌트 조건 | 전체 Entity 오매핑과 무조건 findById 치환 금지 |
| 10 | UPDATE의 상태 조건, 논리 삭제, 영향 행 수 반환 | 검토 파일에 원본 제약 보존. 자동 save·delete 금지 |
| 11 | 기존 Entity 이름 충돌, DDL 변경 후 예전 계획 | 덮어쓰기 0건, 오래된 내보내기 거절 |
| 12 | 외부 엔티티, 경로 탈출, 깨진 XML과 정상 XML 혼합 | 외부 접근 0회, 정상 파일 개별 처리 |
| 13 | none·mock·agent 모드에서 분석·생성·ZIP 반복 | AI와 토큰 발급 요청 0회, 레거시 파일 해시 불변 |
| 14 | 별도 테스트 빌드와 샘플 DB | 생성 코드 컴파일, Repository 등록, 단건 없음·목록 정렬·경계값 대조. 미지원 환경에서는 미실행 명시 |

### Claude Code 전달문

> 기존 legacy-migrator 프로젝트의 스캐너, 단위 식별자, 사용자 데이터 홈, 로컬 API 보호와 배포 방식을 확인하고 Phase 4를 아래 순서로 구현한다. AI 없이 동작해야 한다. 원본 수정, DDL 실행, 실DB 접속, 자동 배포를 하지 않는다. 기존 테스트와 신규 가상 사례를 실행하고 변경 파일, 검증 결과, 미확정 매핑을 한국어로 보고한다.

1. **분석** — XML 단독·복수 입력과 기존 폴더 경로를 공통 처리한다. 구문 분류 및 위치 추적과 사례 02·05·06·12부터 구현한다.
2. **매핑** — DDL 해석, 수동 수정, 기존 Entity 대조, 복합키 템플릿과 사례 03·04·07·08을 구현한다.
3. **변환** — 정적 조회 메서드 생성, SQL별 대응표, 쓰기 검토 파일과 사례 01·09·10을 구현한다.
4. **통합** — 미리보기, ZIP, 캐시, 기존 5개 섹션 연계와 사례 11·13·14를 검증한다. 포터블 배포 후 독립 실행 환경에서도 파서와 템플릿을 확인한다.

### 구현 참고 문서

- [MyBatis Mapper XML](https://mybatis.org/mybatis-3/sqlmap-xml.html) — resultMap, include, selectKey와 SQL 바인딩
- [Jakarta Persistence Entity](https://jakarta.ee/specifications/persistence/3.2/apidocs/jakarta.persistence/jakarta/persistence/entity) — 엔티티 선언 기준
- [Spring Data JPA Query Methods](https://docs.spring.io/spring-data/jpa/reference/jpa/query-methods.html) — 파생 메서드와 선언 쿼리

---

<a id="phase5"></a>

# legacy-migrator Phase 5 · Spring·JEUS 프로젝트의 클라우드 이관과 동작 검증

Claude Code 개발 명세 · 2026-12-22 · Phase 1~3 확장 및 Phase 4 JPA 설계 통합

## 1. 사용자가 얻어야 하는 결과

기존 Spring·JEUS 프로젝트와 선택적인 클라우드 프로젝트를 지정하면, 기능별 원본 위치·변경할 파일·남은 의존성·검증 결과를 한 화면에서 확인한다. 대상이 없으면 새 Spring Boot·Gradle 프로젝트 초안을 만들고, 이미 이관 중이면 양쪽 변경을 비교한다. 최종 산출물은 별도 검토용 코드, 누락 목록, 전후 테스트와 검증 보고서다.

**완료 판정은 두 질문으로 나눈다.** 모든 원본 항목에 처리 결정이 있는가? 그중 옮긴 기능은 같은 입력으로 같은 관측 결과를 내는가? 정적 분석이나 빌드 성공만으로 기능 동일성을 보증하지 않는다. 발견하지 못한 런타임 경로와 미실행 검증을 명시한다.

### 시범 기준

- 기존 README의 Java 1.6·Oracle·MyBatis 3.0은 샘플 출발점이다. 실제 소스의 JDK, Spring, JEUS, 빌드 도구와 DB를 모듈별로 탐지한다. 설정과 문법이 다르면 충돌을 표시한다.
- 예시 목표는 Java 21, Spring Boot 3 계열, Gradle Groovy DSL, 실행형 JAR, MySQL이다. 실제 버전은 회사 표준 템플릿과 검증된 호환 조합으로 확정한다. 기존 DB 유지도 지원한다. 클라우드 사업자와 배포 방식은 미정이다.
- 소스 스캔·매핑·규칙 변환·차이 비교·로컬 검증 계획은 AI 없이 가능해야 한다. 사용자 원본 및 기존 클라우드 프로젝트에는 쓰지 않는다. 개발 대상은 이관 도구이고 실제 회사 애플리케이션 배포는 범위 밖이다.

## 2. 사용자 화면과 작업 순서

~~~text
프로젝트 이관    [원본 폴더] [기존 클라우드 폴더 또는 신규] [회사 표준 예제]
대상 환경       Java · Boot · Gradle · DB · 패키지 · 배포 방식   [호환성 검사]

① 전체 분석 → ② 누락·충돌 확인 → ③ 변경안 생성 → ④ 전후 검증 → ⑤ 코드 간소화 → ⑥ 내보내기

기능                        원본   대상      동작 검증      남은 일
회원 단건 조회              있음   연결됨    샘플 일치      실제 DB 경계값
가입 이력 조회              있음   후보 2개  보류           대상 메서드 선택
정기결제 배치               있음   없음      미실행         중복 실행 방지 결정
해지 처리                   있음   변경됨    불일치         예외 시 롤백 확인

[누락만] [직접 수정 충돌] [미검증] [새 Java 문법 후보] [사내 AI 검토]
~~~

행을 열면 왼쪽에 원본 코드·호출 경로, 가운데에 대상 파일과 줄 단위 차이, 오른쪽에 적용 이유·행동 변화 위험·테스트를 표시한다. ‘변환 가능’과 ‘검증 통과’를 분리한다. 새 프로젝트가 없어도 분석 결과와 작업 목록을 내보낼 수 있다.

## 3. 전체 프로젝트 자동 분석

기존 src/lib/scanner/index.ts, java.ts, xml.ts, mybatis.ts, sql.ts, linker.ts, types.ts와 src/lib/analyzer/units.ts를 먼저 살핀다. 기존 Controller 연결 단위와 난이도는 유지하고 프로젝트 전체 목록과 의존 관계 그래프를 추가한다. 단순 문자열 검색 결과만으로 코드 변경을 확정하지 않는다.

| 분류 | 발견 대상 | 대조할 계약 |
|---|---|---|
| 빌드·모듈 | Maven 부모·프로필, Ant, Gradle, EAR/WAR, WEB-INF/lib, 로컬 JAR, 코드 생성 | 모듈 순서, 제공 라이브러리, 컴파일 인코딩, 리소스, 런타임 의존성 |
| 웹 진입점 | web.xml, DispatcherServlet, XML URL 매핑, Controller, 필터·인터셉터·리스너 | context path 포함 경로, HTTP 메서드, 파라미터, 세션, 응답과 오류 |
| 비웹 진입점 | 배치, Quartz, 스케줄, JMS, 파일 수신, 이벤트, 시작·종료 처리 | 주기, 시간대, 중복 실행, 재시도, 순서, 실패 후 재개 |
| Spring 설정 | XML Bean, alias, import, component-scan, AOP, 트랜잭션 advice, 프로필 | 같은 구현체 선택 여부, 프록시 적용 여부, 초기화 순서와 예외 전파 |
| JEUS 의존성 | 배포 서술자, JNDI, JTA/XA, 공유 라이브러리, EJB, 컨테이너 인증 | 네이밍·리소스 범위·분산 원자성·권한·서버 제공 기능 |
| 영속성 | Mapper XML·인터페이스, DAO, JDBC, iBATIS 후보, DB 함수·시퀀스·트리거·프로시저 | 바인딩, 결과형, 변경 행 수, 생성 키, 락, 부작용 |
| 주변 기능 | JSP·태그, 메시지 번들, 템플릿, 파일·암호화 모듈, 외부 API, 리포트 | 한글·날짜·금액 형식, 파일 위치, 요청 규격, 시간 제한 |
| 불확실 경로 | reflection, 문자열 Bean 조회, 동적 SQL ID, 외부 설정, 공급되지 않은 JAR | 미해결 이유, 필요한 추가 자료, 검토 담당 |

1. 먼저 모든 파일의 상대 경로·종류·해시·처리 결과를 기록한다. 바이너리·산출물·무시 경로도 제외 사유와 개수를 남긴다. 읽기 실패·파싱 실패는 미분석이다. 심볼릭 링크로 허용 루트 밖을 탐색하지 않는다. 인증정보의 실제 값은 보관하지 않는다.
2. Java는 패키지·클래스·메서드·파라미터 타입, XML은 namespace·statement ID·databaseId, 배치는 작업 키를 기준으로 구분한다. 오버로드와 동일 이름 Bean을 합치지 않는다. 행 번호는 위치 표시만 담당한다.
3. Java 6 문법과 프로젝트 인코딩을 지원하는 파서로 구조를 읽는다. 타입 해석용 클래스패스가 없거나 해석에 실패하면 자동 치환을 보류한다. XML 외부 엔티티·원격 DTD 로딩을 차단한다. 스캔만으로 빌드 파일이나 서버 스크립트를 실행하지 않는다.
4. 컨트롤러와 연결되지 않은 SQL·Bean·배치도 각자 이관 항목으로 남긴다. 참조 0건을 삭제 근거로 쓰지 않는다. 허용된 샘플 실행 기록을 별도로 가져오면 정적 분석에 없던 경로를 추가한다.
5. 파일 수, 업무 진입점 수, SQL 수, 설정 의존성 수를 각각 집계한다. 원본 하나가 여러 대상으로 분리되거나 여러 원본이 한 공통 함수로 합쳐지는 관계를 지원한다.

## 4. 이관 대장과 증분 동기화

각 원본 항목에 stableId, kind, module, symbol, sourceHash, dependencies, targetRefs[], mappingReason, decision, conversion, verification, evidenceRefs[], reviewer를 기록한다. 별도 프로젝트에 매핑한 대상은 원본 루트와 상대 경로를 구분한다. 대상 결과물에 영향을 준 템플릿·정책·스키마 버전도 기록한다.

| 축 | 가능한 상태 |
|---|---|
| 처리 결정 | 미결정 / 이관 / 기존 대상 재사용 / 임시 유지 / 승인 제외 |
| 코드 | 미생성 / 변경안 준비 / 대상에 반영 확인 / 충돌 / 지원 불가 |
| 검증 | 미실행 / 부분 통과 / 통과 / 불일치 / 환경 차단 |

**첫 대조** 경로·시그니처·URL·SQL ID·호출 관계를 근거로 후보를 제시한다. 의미가 비슷한 이름만으로 매핑을 확정하지 않는다. 일대다 관계는 필요한 대상이 모두 존재해야 연결 완료다. 대상에만 있는 신규 기능은 독립 목록에 남긴다.

**재분석** 직전 확정 기준의 원본과 대상 해시, 이번 두 트리, 마지막 생성 결과를 비교한다.

| 감지 | 동작 |
|---|---|
| 양쪽 동일 | 결과 재사용. 도구·템플릿·스키마·전이 의존성이 바뀌면 관련 항목만 무효화 |
| 원본만 변경 | 변경안 재생성, 연결된 호출자·SQL·테스트에 재검증 표시 |
| 대상만 변경 | 개발자 수정으로 보존하고 기준 동작과 다시 대조 |
| 양쪽 변경 | 공통 기준을 확인할 수 있을 때 차이 3개를 제시. 겹치는 수정은 수동 결정 |
| 원본 삭제·이름 변경 | 삭제·이동 후보만 표시. 대상 자동 삭제 금지 |
| 대상 없음·중복 후보 | 미매핑 또는 모호로 표시. 담당자가 대상을 지정 |

예를 들어 공통 SQL 조각 한 개가 바뀌면 include를 사용하는 Mapper와 이를 호출하는 Service·API·배치까지 영향 목록에 포함한다. 재검증이 필요한 기존 통과 기록은 보관하되 현재 통과 수에서 뺀다. 원본과 대상이 서로 다른 언어 구조라면 텍스트 3방향 병합을 강제하지 않는다.

**지표** 원본 발견 100개 중 승인 제외 5개, 나머지 중 매핑 90개, 필수 검증 통과 72개라면 매핑률 90/95, 검증률 72/95다. 파일과 기능은 별도 분모로 계산한다. 미분석 파일, 미해결 동적 호출, 임시 유지, 승인 제외 사유를 함께 노출한다. 분모 0은 해당 없음이다. 미분석 항목이 남으면 ‘누락 없음’ 표시를 금지한다.

## 5. Spring Boot·JEUS 전환 계획

| 기존 구성 | 생성 후보 | 필수 확인 |
|---|---|---|
| web.xml·Spring XML | Boot 시작 클래스, 설정 클래스, 필요 시 XML 임시 유지 | 필터 순서·예외 매핑·세션·문자셋·URL 확장자 |
| JEUS JNDI DataSource | 외부 설정 참조, 명시적인 DataSource와 트랜잭션 매니저 | 여러 DB, 풀 설정, 장애 복구, 자격증명 주입 |
| JTA/XA | 기존 경계 유지 또는 승인된 대체 설계 | 두 자원 중 하나만 성공하는 상황. 단순 로컬 트랜잭션 자동 대체 금지 |
| XML transaction advice | 명시적 @Transactional 후보 | propagation, isolation, rollbackFor, readOnly, 프록시와 자기 호출 |
| 컨테이너 인증·SSO | 회사 표준 인증 연동 지점 | 역할, URL 보호, 세션 만료, 401·403, 로그아웃 |
| JSP·서블릿·EJB·JMS | 호환 배포 또는 별도 이관 작업 | 실행형 JAR 가능 여부, 컨테이너 전용 라이브러리와 재전송 |
| 로컬 디스크와 메모리 세션 | 승인된 공유 저장소와 세션 구조 | 다중 인스턴스에서 업로드·인증 유지, 파일 수명 |
| 스케줄·배치 | 기존 실행 주체와 단일 실행 보장 방안 | 인스턴스 2개, 재시작, 중복 결제·중복 발송 방지 |

기존 호환 설정을 우선 유지하고 준비된 범위만 Java 설정으로 전환한다. Jakarta 전환은 실제 대상 버전과 의존성에 맞춰 해당 API만 변경한다. javax.sql, javax.crypto 같은 Java SE 패키지를 일괄 치환하지 않는다. 인프라가 정해지기 전에는 특정 클라우드의 저장소·시크릿 서비스나 배포 YAML을 임의로 생성하지 않는다.

## 6. Gradle 및 프로젝트 생성기

1. 입력 우선순위는 사용자 승인값 → 회사 표준 프로젝트 → 원본 선언 → 검토 후보 순이다. 서로 다른 설정은 근거와 충돌을 보여준다. JDK·Boot·Gradle·플러그인·서버 조합은 회사가 승인한 버전표와 대조한다. Spring Boot 3이라는 이름만으로 최신 Gradle을 지정하지 않는다.
2. 실행 JDK, Java toolchain, 컴파일 release, 텍스트 인코딩을 구분한다. Java 6 원본 재현 환경과 새 빌드 환경을 분리한다. 원본 JDK가 없으면 기준 빌드를 ‘미실행’으로 남긴다.
3. 원본 모듈별로 의존 좌표, 원본 범위, 대상 범위, 확인 출처를 기록한다. Maven provided나 JEUS 공유 JAR를 일괄 compileOnly로 바꾸지 않는다. 런타임에 실제로 누가 제공하는지 검증한다. 사내 JAR 좌표가 불명확하면 차단 목록으로 보낸다.
4. settings.gradle, 루트·모듈별 build.gradle, application.yml의 환경변수 자리표시자, 시작 클래스, 테스트 디렉터리와 운영 준비 체크리스트를 생성한다. 기존 회사 프로젝트가 있으면 기존 DSL·플러그인·BOM·패키지 규약에 맞춘 차이만 제안한다.
5. Gradle Wrapper는 승인된 회사 템플릿 또는 검증된 설치본으로 준비한다. 임의 JAR 다운로드·복사와 비밀번호 저장은 하지 않는다. 누락된 경우 필요한 도구와 실행 절차를 표시한다.
6. [빌드 검증]은 [분석]과 분리한다. 사용자가 승인한 복사본에서만 실행한다. 빌드 스크립트, 플러그인과 annotation processor가 코드를 실행할 수 있으므로 격리 환경, 허용 저장소, 테스트 전용 설정을 사용한다. 기본은 네트워크 없는 모드다. 미보유 의존성은 실패 근거로 남긴다.

## 7. MyBatis XML → Entity·Repository

Phase 4 명세를 재사용한다. Phase 4 코드가 없으면 SQL 구조 분류 → 대상 스키마 확인 → Entity/키 생성 → 정적 조회 메서드 → 검토 파일 순으로 먼저 연결한다.

- XML 파일 내부의 SQL별로 단일 테이블, 복합 단일, 다중 참조, 미해결을 구분한다. 같은 물리 테이블은 단일 Entity로 관리하고 기존 대상 Entity·Repository가 있으면 충돌부터 검사한다.
- 대상 DDL과 PK·컬럼·키 생성 전략이 확정돼야 파일을 내보낸다. 복합키, DB 기본값, DATE의 시분초, NUMBER 정밀도, 문자셋, FK와 제약을 비교한다. 조회 결과 일부를 전체 Entity로 만들지 않는다.
- PK 단건은 추가 상태·회원·테넌트 조건이 없고 반환 계약을 보존할 수 있을 때만 findById를 사용한다. 단순 필터는 파생 메서드, 부분 컬럼은 DTO/Projection, 복잡한 조인은 JPQL·QueryDSL·기존 Mapper 유지 중 근거를 제시한다.
- 쓰기 SQL은 생성 키·영향 행 수·WHERE·락·flush 시점과 예외를 검증하기 전까지 자동 적용하지 않는다. JPA와 MyBatis 혼용은 트랜잭션 경계와 1차 캐시 정합성을 시험한다.
- Oracle → MySQL 변경이 있다면 SQL 전환과 JPA 변환을 별도 변경으로 추적한다. 빈 문자열과 NULL, NVL, DECODE, ROWNUM, 정렬·페이지 경계, 시퀀스, 저장 함수 부작용을 비교한다.
- 데이터 자체 이관은 별도 범위다. 원본 DB의 건수·잔액·체크섬 등 대사 자료가 없으면 ‘데이터 이관 검증 미실행’으로 표시한다.

## 8. 상위 Java API와 공통 함수 추천

**호환 이관본 A**와 **간소화 제안 B**를 별도 변경 묶음으로 만든다. 원본 ↔ A와 A ↔ B를 각각 검증한다. 화면에는 파일·메서드·변경 이유·필요 Java 버전·행동 변화 위험·반례·테스트를 표시한다.

| 발견 패턴 | 후보 | 자동 변경을 막는 조건 |
|---|---|---|
| null 비교 분기 | Objects.equals | 기존 null/null 결과, 배열, 참조 동일성, 사용자 정의 비교가 다름 |
| 반복문과 컬렉션 변환 | Stream의 filter/map 또는 명확한 도메인 함수 | 부작용, break, 반복 순서, 예외 위치, 변경 가능한 결과 필요 |
| Map 초기화 반복 | computeIfAbsent | null 매핑·동시성·추가 호출·외부 부작용 차이 |
| try/finally 자원 닫기 | try-with-resources | 닫기 순서, 예외 우선순위, 외부 소유 연결 |
| Date·Calendar·문자열 변환 | java.time과 명시적 Clock | 시간대, 월말, 영업일, 잘못된 입력 허용 방식 |
| 단순 전달 DTO | record 후보 | 직렬화 규약, 기본 생성자, setter, 상속, 동등성 요구. JPA Entity는 제외 |
| 반복되는 업무 계산 | 공통 도메인 함수 | 금액 반올림, 세금·정책·적용일이 다른 유사 로직 |
| 문자열 공백 검사 | isBlank 등 | trim의 기존 문자 범위와 다를 수 있음 |

예를 들어 아래 원본은 null과 빈 문자열이 서로 같지 않고 두 값이 모두 null이면 true인 경우에 한한다.

~~~java
// 원본의 두 인수는 부작용 없는 String 지역 변수
boolean same = left == null ? right == null : left.equals(right);
// 제안
boolean same = java.util.Objects.equals(left, right);
~~~

반대로 호출자가 반환 목록에 add를 한다면 Stream.toList()로 바꾸지 않는다. 코드 줄 수 감소를 정답으로 삼지 않는다. 공통 함수 추출은 같은 구현이 아니라 같은 업무 규칙인지 확인하고, 모든 호출자의 테스트와 연결한다. 병렬 스트림, 비동기 처리, 가상 스레드는 자동 전환하지 않는다.

## 9. 전후 동작 검증

원본에서 확보한 기대 결과를 대상 코드 실행 전에 보관한다. 원본 실행 환경이 없으면 승인된 비식별 입출력 샘플로 제한된 계약만 시험한다. 같은 생성기가 만든 코드와 기대값만으로 원본과 동일하다고 판정하지 않는다.

| 계층 | 비교 항목 | 예시 시험 |
|---|---|---|
| 빌드·기동 | 의존성 해석, 컴파일, 테스트, Boot 컨텍스트, 필수 Bean·설정 | 사내 JAR 누락, 중복 Bean, 프로필별 시작 |
| HTTP | 상태·헤더·문자셋·필드와 타입·null/누락·정렬·에러 본문 | 정상, 빈 결과, 잘못된 입력, 인증 만료, 권한 거부 |
| DB | 조회 행·순서·정밀도, 생성 키 관계, 영향 행 수, 전후 상태 | 경계 금액, 중복 요청, 실패 직후 롤백, 동시 수정 |
| 외부 연동 | 호출 횟수·순서·필수 인자·재시도와 타임아웃 | 지연 응답, 부분 성공, 중복 부작용 없음 |
| 배치 | 대상 선정, 제외 사유, 처리 건수·합계, 재처리와 중단 복구 | 기준 시각 직전·직후, 2개 인스턴스, 재시작 |
| 클라우드 | 포트·상태 점검, 종료 처리, 로그, 세션·파일 공유 | 인스턴스 교체 시 로그인·파일 유지, 종료 중 요청 처리 |

동일한 고정 시각·시간대·테스트 데이터로 양쪽을 독립 실행한다. DB 쓰기는 원본과 대상 각각 분리한 테스트 DB에서만 수행한다. 실결제·문자·메일·배포는 가짜 연동으로 대체한다. 생성 시각과 난수처럼 직접 비교할 수 없는 값은 필드별 승인된 정규화 규칙과 이유를 기록한다. 전체 응답 필드나 예외를 일괄 무시하지 않는다. 의도된 차이는 승인자·사유·영향과 별도 집계한다.

**검증 예시** 기존 조회가 ‘없으면 HTTP 200과 빈 배열’을 반환했는데 새 코드가 404를 반환하면 빌드 성공과 무관하게 불일치다. 동일 결제 요청이 두 번 발생하면 응답 JSON이 같아도 부작용 불일치다. 원본의 오류를 개선하려는 경우 기능 보존과 분리해 승인된 변경으로 관리한다.

## 10. 로컬 구현과 결과물

- 신규 모듈 제안은 src/lib/migration 아래 inventory, graph, profile, mapping, gradle, persistence, modernize, diff, verify, export다. 기존 src/lib/store/scanStore.ts, src/lib/paths.ts와 사용자 데이터 홈 규칙을 활용한다. 기존 단위별 설계서와 호출 횟수 기록을 보존한다.
- 포터블 Node 배포는 그대로 지원한다. JDK·Gradle·심볼 해석기가 없어도 목록과 미해결 항목을 출력한다. Java 도구가 필요한 고급 검증은 가능 여부와 실행 환경을 표시한다.
- 로컬 API 제안은 POST /api/migration/inventory, plan, preview, verify, export와 GET /api/migration/jobs/{id}다. 각 POST는 동일 prefix를 쓴다. 등록된 루트·스캔 ID와 허용된 검증 종류만 받고 사용자 지정 셸 명령은 받지 않는다. 기존 Host·Origin 검사와 localhost 바인딩을 유지한다.
- 로컬 정적 분석에는 AI·인증 요청이 없다. 기존 [설계서 생성] 경로를 재사용해 선택 기능의 미해결 판단만 사내 AI에 요청한다. 미리보기 후 명시적 버튼에서만 실행한다. AI가 생성한 코드와 명령을 자동 실행하지 않는다. 입력 원문·인증정보를 로그에 남기지 않는다.
- 기존 기능의 캐시는 유지한다. 신규 분석의 기준 해시는 원본·대상·적용 정책·실행 프로필·검증 규칙을 포함한다. 실행 전후 원본과 기존 대상 해시를 비교하고 파일 변경이 감지되면 오래된 결과의 반영을 막는다.

~~~text
migration-runs/{runId}/
  inventory.json            원본과 대상 항목, 분석 범위, 미해결 근거
  traceability.csv          항목별 매핑·결정·코드·검증·담당자
  target-preview/           신규 Gradle 프로젝트 또는 변경 파일
  patches/compatibility/    기능 보존 변경안
  patches/modernization/    간소화 후보별 독립 변경안
  verification/             기준 결과·차이·미실행 사유·실행 환경
  migration-report.md       누락·충돌·위험·검증과 다음 작업
~~~

결과 코드와 보고서는 별도 산출물로 구분한다. 배포판, 인증값, 기존 환경설정 원문과 실제 고객 자료를 ZIP에 혼입하지 않는다. 경로 충돌 시 새 실행 디렉터리를 만든다.

## 11. 인수 시험

| 번호 | 합성 프로젝트 조건 | 기대 결과 |
|---|---|---|
| 01 | XML 경로 매핑과 오버로드 | 정확한 후보 또는 모호 표시 |
| 02 | 미연결 SQL·야간 배치·JMS | 각자 독립 이관 항목으로 발견 |
| 03 | 누락 JAR·외부 Bean·파싱 실패 | 미분석 범위 노출, 완료 판정 차단 |
| 04 | Java EE와 Java SE javax 혼용 | 검증된 Jakarta 대상만 제안 |
| 05 | JNDI 2개와 XA | 단일 로컬 트랜잭션 자동 대체 금지 |
| 06 | Maven·Ant 혼합 및 사내 라이브러리 | 모듈·scope 대응표, 미확정 좌표 분리 |
| 07 | 대상 버전 미확정 또는 비호환 | 초안 표시, 빌드 가능 단정 금지 |
| 08 | Phase 4 단순 SELECT·복합키·조인 | 키 타입 일치, 조인 별도 검토 |
| 09 | 테넌트 조건·부분 컬럼 | 무조건 findById와 전체 Entity 반환 금지 |
| 10 | Oracle DATE와 빈 문자열 | 시간 손실·NULL 차이 비교 |
| 11 | 공통 include 수정 | 모든 관련 호출자와 배치 재검증 |
| 12 | 기존 대상만 수정·양쪽 동시 수정 | 수동 변경 보존과 충돌 표시 |
| 13 | 원본 삭제·이름 변경 | 대상 자동 삭제 0건 |
| 14 | 반환 목록에 add 호출 | 변경 불가 목록으로 자동 치환 금지 |
| 15 | 단건 없음 응답과 예외 롤백 차이 | 응답 또는 DB 결과 차이로 실패 |
| 16 | 응답 동일, 외부 결제 요청 중복 | 부작용 검증 실패 |
| 17 | 배치 다중 인스턴스·재시작 | 중복 실행과 중단 복구 결과 비교 |
| 18 | 원본 실행 불가 | 검증 미실행 또는 계약 일부 통과만 허용 |
| 19 | 스캔·미리보기·ZIP 내보내기 반복 | 레거시와 기존 대상 해시 불변, AI 0회 |
| 20 | 테스트 대상의 수동 변경 후 예전 계획 사용 | 재분석 안내, 낡은 변경안 적용 차단 |

## 12. Claude Code 통합 작업 요청

> legacy-migrator 프로젝트에서 AGENTS.md와 로컬 Next.js 가이드를 확인한다. 이 문서와 Phase 4 설계를 함께 읽고 기존 구현을 먼저 대조한다. 기존 Phase 1~3을 유지하고 미구현된 Phase 4 부분은 공통 분석기를 재사용해 구현한다. 실제 회사 자료와 인증정보를 사용하지 않는다. 승인된 합성 fixture에서만 빌드·실행 검증을 수행한다. 사용자 원본이나 기존 클라우드 트리를 수정하지 않는다. 운영 배포·푸시 없이 아래 순서로 도구를 구현한다.

1. **전체 목록과 대조 화면** — 가상 Spring XML·JEUS 설정·Mapper·배치를 포함한 원본과 일부만 옮긴 대상 fixture를 만든다. 가장 먼저 누락·충돌을 찾는 화면을 완성한다.
2. **세로로 한 기능 완주** — 회원 단건 조회 하나를 원본 URL → Service → Mapper → 확정 DDL → Gradle 프로젝트 → Entity·Repository → 기존 응답 유지 → 전후 결과 대조까지 연결한다. 이 단계에서 출력 파일을 실제로 열어 보고 다음 단계로 확장한다.
3. **다중 모듈과 설정** — JEUS 의존, 사내 라이브러리, 트랜잭션, 인증, 배치와 외부 계약의 미결정 목록을 추가한다.
4. **증분 동기화와 간소화** — 양쪽 해시와 의존성 기반 재검증, 함수별 독립 패치, 동작 차이 비교를 구현한다.
5. **회귀와 배포 검증** — npm run typecheck, npm test, npm run scan, npm run build를 실행한다. 기존 배포 파일을 보호한 별도 환경에서 dist:portable, dist:verify, dist:smoke 스크립트를 점검한다. 20개 인수 항목과 Phase 4의 관련 시험을 통과·실패·미실행으로 구분한다. 이관 도구의 Node 빌드와 생성된 Java 프로젝트 빌드는 따로 보고한다.

### 회사에서 결정할 사항

| 질문 | 결정에 따라 달라지는 부분 |
|---|---|
| 회사 표준 Boot 프로젝트가 이미 있는가? | 패키지·공통 응답·예외·인증·빌드 템플릿과 직접 비교 |
| 원본과 대상의 JDK, Boot, Gradle, DB는? | 사용 가능한 문법·라이브러리·SQL 변환 |
| 원본은 Maven, Ant, Eclipse 기반 또는 혼합인가? | 모듈·클래스패스·사내 JAR 추적 |
| 클라우드 실행 방식과 세션·배치·인증 표준은? | JEUS 기능 대체와 다중 인스턴스 시험 |
| 기존 시스템의 테스트 환경 또는 비식별 입출력 예시가 있는가? | 동작 동일성을 입증할 수 있는 범위 |

### 공식 확인 자료

- [Spring Boot 시스템 요구사항](https://docs.spring.io/spring-boot/system-requirements.html) 및 [Gradle 호환표](https://docs.gradle.org/current/userguide/compatibility.html)에서 실제 선택한 릴리스의 지원 버전을 확인한다.
- [Spring Data JPA 쿼리 메서드](https://docs.spring.io/spring-data/jpa/reference/jpa/query-methods.html)에서 파생 쿼리의 동작을 확인한다.
- [Java 21 Stream API](https://docs.oracle.com/en/java/javase/21/docs/api/java.base/java/util/stream/Stream.html)에서 반환 컬렉션의 변경 가능성 등 대체 조건을 확인한다.

---

<a id="phase6"></a>

# legacy-migrator Phase 6 · 공통 함수와 개발 패턴을 분석하는 Spring Boot 전환기

Claude Code 구현 명세 | 2026-12-22 | 기존 Phase 4 JPA 생성·Phase 5 이관 및 GitHub 검토 후속

**지금은 회사 표준이 없다.** 우선 공식 문서로 확인한 프레임워크 동작과 사용자가 확인한 목표 환경에 맞춰 독립 실행되는 예제와 변경안을 만든다. 이후 회사 표준이 제공되면 같은 원본을 다시 읽어 승인된 차이만 적용한다. 이 문서의 패키지·버전·함수명은 모두 예시이며 회사 정책이 아니다.

## 1. 먼저 보여줄 시연

1. 합성 Spring·JEUS 프로젝트에서 회원 조회 API, MyBatis XML, 대상 DDL과 유사한 Java 함수 3개를 읽는다. 표준 프로젝트 없이도 분석을 시작한다.
2. [이관 후보]에서 단순 PK 조회 한 건과 테넌트 조건이 있는 조회를 구분한다. 후자는 테넌트 조건을 보존하는 별도 메서드 후보만 허용한다.
3. [공통 함수]에서 두 구현은 같은 동작을 하고 세 번째는 null·공백 처리 방식이 다르다는 근거를 보여준다.
4. [기본안 만들기]에서 회사 라이브러리 없이 Spring Boot·Gradle 예제, Entity·Repository, 서비스와 테스트를 별도 디렉터리에 만든다. 기존 호출부와 대조한다.
5. 가상 회사 표준 프로젝트를 뒤늦게 등록한다. 승인 전에는 추천 목록만 달라진다. 승인 후 [표준 변경 비교]에서 변경될 파일·유지될 파일·재검증할 테스트 수를 보여준다.
6. 대상에서 개발자가 수정한 파일에는 충돌 표시를 남긴다. 원본과 기존 대상의 쓰기는 0건이다. 전체 시연은 AI·외부 네트워크 없이 가능해야 한다.

**성공 기준** 같은 소스와 설정을 두 번 실행하면 정렬과 줄바꿈을 포함해 동일한 생성 코드를 얻는다. 바뀐 규칙은 해당 규칙에 의존한 변경안만 무효화한다. 컴파일하지 못한 결과에는 검증 완료를 표시하지 않는다.

## 2. 현재 코드에서 시작할 위치

로컬에서 확인한 브랜치는 fix/mock-report-dto-name-checklist다. 실제 구현 시 현재 브랜치의 변경을 먼저 대조한다. 기존 src/lib/scanner, analyzer, store, settings, agent, ai, security를 유지한다. 아래 신규 위치는 제안이다.

| 기존 코드 | 확장 방법 |
|---|---|
| scanner/index.ts, java.ts, xml.ts | 기존 빠른 스캔 유지. 원본·대상·표준 루트를 분리하고 파일 인벤토리와 정밀 타입 해석 단계를 추가 |
| scanner/linker.ts, mybatis.ts, sql.ts | 호출자·매퍼·DB별 SQL·공유 조각·DDL의 출처를 새 분석기에 전달 |
| analyzer/units.ts, dashboard.ts | 기능 단위에 변경 후보, 보류 사유, 표준 적용 상태, 재검증 항목을 연결 |
| analyzer/generate.ts, promptBuilder.ts, reportStore.ts | 기존 설계서 기능 유지. 새 표준 판단은 로컬에서 수행. 프로젝트와 스냅샷별 결과 격리 |
| store/scanStore.ts, paths.ts | 이관 기준선과 마지막 스캔 분리. 사용자 데이터 홈에 버전별 산출물 저장 |
| src/app, src/components | 기존 대시보드의 기능 상세로 연결되는 [전환 규칙] [공통 함수] [패턴 비교] [검증 결과] 추가 |

### 기존 문제를 먼저 확인한다

이전 GitHub 검토에서 재현된 G01~G04를 브랜치에서 다시 확인한다. 수정이 완료됐다면 회귀 테스트만 유지한다. 별도 문서나 테스트 파일이 없어도 아래 조건으로 재현할 수 있다.

- G01. A.xml에 find, B.xml에 같은 find와 고유 findHistory가 있을 때 findHistory를 보존한다.
- G02. namespace와 ID가 같은 Oracle·MySQL databaseId 변형을 모두 기록한다. 실행 DB별 적용 SQL은 별도 선택한다.
- G03. find(String)과 find(Long)의 서로 다른 호출을 합치지 않는다. 모호하면 자동 생성하지 않는다.
- G04. 프로젝트·입력·템플릿·규칙 버전이 다른 분석 결과를 unitId 하나만으로 재사용하지 않는다.

이 검증이 실패한 경로는 읽기 전용 발견 결과까지만 보여준다. 다른 독립 기능의 개발은 계속한다.

## 3. 표준이 없는 현재와 도입 이후

| 모드 | 입력 | 자동 동작 | 출력 표시 |
|---|---|---|---|
| 기본안 | 레거시만, 대상 정보 선택 | 관찰한 패턴과 공식 동작을 분리해 후보 추출 | 회사 표준 미등록 |
| 예제 검증 | 가상 대상 프로필과 DDL | 검증용 코드·테스트 생성 | 합성 예제 전용 |
| 표준 후보 | 회사 예제 소스, 개발 가이드 또는 공통 모듈 명세 | 정적 추출·충돌 비교·검토 요청 | 미승인 후보 |
| 표준 적용 | 승인된 규칙·버전·적용 모듈 | 해당 범위에만 변경안 생성 | 승인본 ID 및 적용 근거 |
| 재동기화 | 개정된 표준과 기존 대상 | 변경 영향과 충돌 계산 | 유지·변경·보류·재검증 |

**우선 규칙** 원본의 업무 계약과 대상 프레임워크 제약을 먼저 검사한다. 충돌하면 수동 결정으로 보낸다. 둘을 만족하는 선택지 안에서 승인된 범위별 예외 → 승인된 회사 규칙 → 사용자가 고른 프로젝트 옵션 → 도구 기본안 순으로 선택한다. 같은 우선순위의 상충 규칙은 자동으로 선택하지 않는다. 자주 발견된 코딩 방식은 승인 전까지 추천 근거다.

### 초기 구성 예제

~~~json
{
  "schemaVersion": 1,
  "profileId": "starter-local",
  "revision": 1,
  "mode": "baseline",
  "companyStandard": null,
  "target": {
    "javaRelease": null,
    "bootVersion": null,
    "gradleVersion": null,
    "dsl": null,
    "database": null,
    "basePackage": null
  },
  "defaults": {
    "repositoryExposure": "minimal",
    "preferConstructorInjection": true,
    "generateLombok": false,
    "preservePublicContract": true,
    "allowAutomaticWrites": false
  },
  "ai": { "automatic": false }
}
~~~

null은 미확정이다. 이 상태에서도 파일 목록·함수 후보·SQL 위험·프로필 비교를 제공한다. 대상별 확정 코드 대신 자리표시자와 필요한 설정을 보여준다. [예제 실행]에는 독립적인 fixture 프로필을 쓴다. JDK 21·Boot 3 계열·Gradle Groovy·MySQL은 예제 후보이며 사용할 정확한 버전과 의존성 조합을 검증한 뒤 고정한다. 실제 회사 설정에 이를 복사하지 않는다.

## 4. 공식 문서 지식을 프로그램에 넣는 방법

Spring 공식 문서를 실행 중마다 검색하지 않는다. 개발자가 기능별 규칙 카탈로그를 작성하고 도구는 승인된 로컬 카탈로그만 읽는다. 각 항목에는 ruleId, sourceUrl, checkedOn, applicableVersions, prerequisite, forbiddenConditions, outputTemplate, verificationIds를 둔다. 문서 원문을 통째로 배포하지 않는다.

- Boot의 실제 BOM·의존성 해석 결과에서 Spring Data JPA, Spring Framework, Hibernate, Jakarta 또는 javax 버전을 결정한다. Boot 버전 숫자를 Spring Data 버전으로 사용하지 않는다.
- 문서 링크는 참고 지점이다. 실제 대상 릴리스와 일치하는 API가 클래스패스와 고정 버전 문서에서 확인돼야 해당 템플릿을 활성화한다. 예를 들어 최신 문서의 신규 API를 구버전 Boot 대상에 그대로 생성하지 않는다.
- 규칙은 FRAMEWORK(검증된 동작), BASELINE(도구 제안), OBSERVED(소스에서 관찰), APPROVED(회사 승인), EXCEPTION(한정 예외)로 표시한다. 모든 변경안에 적용 근거를 표시한다.
- 카탈로그를 수정하면 연결된 합성 테스트를 실행하고 변경된 후보만 다시 검토한다. 제품 실행 중 임의의 문서 URL을 가져오거나 문서에 포함된 명령을 실행하지 않는다.

## 5. 공통 함수 자동 분석기

### 5.1 발견과 정규화

1. 모듈, FQCN, 메서드명, 파라미터 타입, 반환형, generic, throws, 접근 범위, annotation, 호출자·피호출자, static 여부와 구현 위치를 수집한다. 타입 소실 후 충돌하는 후보는 검토한다.
2. 기존 경량 파서는 후보 탐색에 활용한다. 실제 치환은 Java 6 입력과 목표 Java 버전을 읽을 수 있는 AST·심볼 해석기의 지원 범위에서만 한다. 정밀 해석 프로세스가 필요하면 버전이 고정된 별도 로컬 실행기로 격리한다. 기본 Node 포터블 실행을 깨지 않는다. 미설치 시 탐색과 보류 사유만 제공한다.
3. 주석·서식·지역 변수명 차이를 정규화하되 문자열·숫자 리터럴, 조건의 평가 순서, 연산자, 예외, 호출 대상, 필드 쓰기, 동기화, 금액 정밀도는 보존한다. 단순 본문 해시, 정규화 AST, 동일 호출 패턴의 순서로 후보를 수집한다.
4. 함수 전체 외에 메서드 내부의 반복 구간도 찾는다. 외부에서 읽는 값, 바꾸는 변수, 조기 반환, break·continue, try 범위, 지역 캡처를 계산한다. 하나의 반환 계약으로 추출하기 어렵거나 자원·트랜잭션 범위가 달라지면 자동 추출을 보류한다.
5. 원본 내부 중복, JDK·Spring 표준 API 대체, 승인된 회사 함수 재사용, 신규 도메인 함수 추출을 구분한다. 사내 라이브러리 소스가 없다면 제공된 API 시그니처와 문서만으로 의미가 같다고 확정하지 않는다.

### 5.2 계약 대조

| 분류 | 비교할 내용 | 필수 반례 |
|---|---|---|
| 문자열·검증 | null, 공백 문자 범위, trim 순서, 대소문자, Locale | null, 빈 문자열, 탭, U+2003, 앞뒤 공백 |
| 금액·포인트 | BigDecimal scale과 rounding, 음수, 할인 상한, 연산 순서 | 0, 경계값, 반올림 직전·직후, 음수 |
| 날짜·시간 | 표준시·업무일 경계, 말일, 포맷, 잘못된 날짜 허용 | 윤년, 월말, 자정, 잘못된 날짜 |
| 컬렉션 | 순서·중복·null 원소, 수정 가능성, lazy 평가 | 빈 목록, 중복 키, 호출부의 add/remove |
| 예외·공통 응답 | 예외 타입·코드, HTTP 상태, 메시지·필드 누락 | 잘못된 입력, 미조회, 권한 없음 |
| 부작용 | DB·외부 통신·로그·시간·난수·전역 상태·락 | 타임아웃·재시도 횟수·실패 후 상태 |

가장 먼저 계약이 다른 후보를 제외한다. 나머지는 승인 범위 일치 → 호출부 전체 타입 확인 → 필수 반례 통과 → 실제 사용처 수 순으로 정렬한다. 유사도 점수만으로 변경하지 않는다. 읽기 전용 화면에서 [후보 함수] [다른 점] [적용 가능한 호출부] [이번만 제외] [변경안 생성]을 제공한다.

### 5.3 대표 예시

~~~java
// 레거시
boolean blank = s == null || s.trim().isEmpty();
// 이름만 보면 유사한 후보
boolean candidate = s == null || s.isBlank();
~~~

U+2003 하나만 들어 있는 문자열에서 두 식의 결과가 달라질 수 있다. 테스트에서 다르면 자동 치환을 막고 기존 의미를 보존하는 로컬 함수로 추출하거나 유지한다. 회사 함수도 같은 기준을 적용한다.

~~~java
// 두 변수 모두 부작용 없는 String 지역 변수
boolean same = a == null ? b == null : a.equals(b);
// 타깃 JDK와 null 계약 검증 후 제안
boolean same = java.util.Objects.equals(a, b);
~~~

위와 달리 getter를 여러 번 호출하는 원본은 평가 횟수가 달라질 수 있어 별도 검토한다. 자동 적용은 대상 프로젝트가 아닌 생성 작업 디렉터리에서만 허용한다.

## 6. Spring Boot 개발 패턴 분석

| 관찰 대상 | 기본 전환 제안 | 보류 조건 및 검증 |
|---|---|---|
| 패키지·시작 클래스 | 도메인별 구성과 공통 상위 패키지의 Boot 시작 클래스 | 기존 회사 패키지 경계 우선. 다중 모듈의 Bean·Entity·Repository 실제 등록 시험 |
| XML Bean·주입 | 필수 의존성은 명시적 생성자 주입 후보 | qualifier, 이름 기반 주입, lazy, optional, 순환 의존, factory bean과 초기화 순서를 검증 |
| Controller | 기존 URL·HTTP 메서드·미디어 타입·요청 이름과 응답 계약 유지 | JSP 뷰 반환을 일괄 REST화하지 않음. 세션, 리다이렉트, 검증과 오류 응답 비교 |
| Service | 트랜잭션 단위와 업무 규칙 유지. 반복되는 순수 계산만 분리 | XML advice, 자기 호출, rollbackFor, propagation, 다중 매니저, JTA/XA 확인 |
| 예외 처리 | 기존 예외 처리기·상태 코드·업무 오류 포맷과 대응 | 전역 예외 처리기 추가로 우선순위가 바뀌면 보류 |
| 설정 | 동일 접두사 설정은 타입이 있는 ConfigurationProperties 후보 | 프로필 우선순위, 빈 값·기본값, 외부 설정, 시크릿 값 유출 방지 |
| Gradle | 실제 목표 Boot 플러그인과 의존성 관리 방식을 한 가지로 정리 | 기존 BOM·버전 카탈로그·사내 저장소와 충돌, 제공 JAR 출처 불명일 때 보류 |
| Java DTO | 값 객체는 record 검토, 기존 직렬화 계약 유지 | setter, 기본 생성자, 프레임워크 바인딩, 상속·동등성 요구. Entity에는 미적용 |
| JEUS | JNDI, 세션, 필터, 공유 라이브러리, 스케줄러·파일 저장소 대조 | 배포·인증·다중 인스턴스 조건 미확정 시 환경 결정 목록에 기록 |

**회사 표준 프로젝트가 들어오면** 패키지 경로 분포, Controller 반환형, Service 인터페이스, 공통 응답 래퍼, 예외 상속, 기본 Repository, 엔티티 감사 필드, DTO와 테스트 패턴을 모듈별로 집계한다. 예를 들어 12개 중 9개가 공통 응답을 사용하면 ‘관찰 9/12, 예외 3건’으로 표시한다. 표본과 반례 파일을 직접 열어 승인 범위를 선택한다. 통계만으로 감싸지 않은 3개 API까지 래핑하지 않는다.

## 7. Spring Data JPA Repository 전환기

### 7.1 한 줄 SQL보다 먼저 확인할 것

호출자별 계약부터 수집한다. 조회 건수, 0건일 때 null/빈 목록/예외, 다건 허용, 정렬, 페이지 기준, 권한·테넌트·논리 삭제 조건, 결과 매핑, 피호출 계층의 트랜잭션을 기록한다. 같은 SQL이 서로 다른 호출부에서 쓰이면 Repository와 호출부 어댑터를 분리한다.

테이블 구조는 대상 DDL·승인된 Entity·수동 확인에 근거한다. 실제 PK·복합키·타입·키 생성 방식이 불명확하면 매핑표까지만 제공한다. 이미 있는 Entity와 Repository를 재사용하기 전에 실제 물리 테이블, ID 타입, generic 상속, 기본 조건, 이름 충돌을 대조한다.

### 7.2 결정표

| ID | 원본 의미 | 생성 후보 | 필수 검증 |
|---|---|---|---|
| J01 | PK 전체 동등 조건, 추가 조건 없음 | 상속 또는 선택 선언한 findById | 실제 식별자 타입, Optional→기존 반환 계약, 다건 가능성 |
| J02 | PK와 테넌트·상태 조건 | findByCustomerIdAndTenantIdAndDeletedFalse 등 | 모든 필터 보존. PK 조회 후 애플리케이션에서 거르는 우회 금지 |
| J03 | id라는 일반 필드와 다른 PK가 공존 | findCustomerById 등 명시적 속성 조회 또는 검증된 JPQL | 예약 메서드 findById는 식별자를 대상으로 함 |
| J04 | 단순 AND·범위·정렬 | 파생 메서드 | 중첩 속성 해석, null 인자, 대소문자, 정렬 방향, LIKE 와일드카드 |
| J05 | 일부 컬럼·계산·별칭 | 인터페이스 Projection, DTO 생성자 또는 명시 쿼리 | 별칭, 생성자 순서와 타입, 중첩 조회 부하. 부분 행을 전체 Entity로 생성 금지 |
| J06 | 복잡한 정적 조회 | JPQL @Query와 명시적 @Param 후보 | JPQL은 Entity 속성명 사용. 미지원 DB 함수·힌트·락은 검토 |
| J07 | 선택 검색 조건, 동적 SQL | Specification 또는 Repository fragment | if·choose·foreach·빈 조건·전체 조회 방지. 버전상 지원되는 API만 사용 |
| J08 | 페이지·집계 | Page, Slice 또는 List 중 계약에 맞는 후보 | 총건수 필요 여부, 별도 count 의미, DISTINCT·GROUP BY, 페이지 시작 번호 |
| J09 | 신규 저장·갱신 | persist, merge, save 중 검토 | 신규 판정, 할당 ID, version, 반환 객체, 키 전파, flush 시점 |
| J10 | 일괄 수정·삭제 | 명시적 수정 쿼리 또는 기존 매퍼 유지 | 영향 행 수, @Modifying과 트랜잭션, 영속성 컨텍스트 불일치, 콜백·낙관적 락 |
| J11 | 복잡한 조인·프로시저·Oracle 전용 동작 | 기존 Mapper 유지 또는 수동 fragment | 임시 유지 사유, 테스트, 향후 제거 조건. 임의의 JOIN 단순화 금지 |

공통 인터페이스는 필요 메서드만 노출할 수 있다. 모든 Repository가 JpaRepository를 상속한다는 가정은 금지한다. 도메인 공통 기본 인터페이스 생성 시 @NoRepositoryBean과 스캔 범위를 확인한다. 기존 회사 베이스가 있으면 동일 역할의 클래스를 중복 생성하지 않는다.

### 7.3 끝까지 검증할 예시

~~~sql
SELECT CUSTOMER_ID, TENANT_ID, DELETED, NAME
FROM CUSTOMER
WHERE CUSTOMER_ID = #{customerId}
  AND TENANT_ID = #{tenantId}
  AND DELETED = 0
~~~

대상 DDL에서 CUSTOMER_ID가 Long 식별자, TENANT_ID가 필수 String, DELETED가 NULL 없는 Boolean이고 네 컬럼이 전체 매핑임을 확인한 합성 사례다.

~~~java
public interface CustomerRepository
        extends org.springframework.data.repository.Repository<Customer, Long> {
    java.util.Optional<Customer> findByCustomerIdAndTenantIdAndDeletedFalse(
            Long customerId, String tenantId);
}
~~~

- 두 인자의 null 처리 계약을 확인한다. 기존 SQL의 NULL 비교는 파생 쿼리에서 IS NULL로 바뀔 수 있다. 예제는 기존 진입점이 null을 거절하는 경우만 허용한다.
- 호출자에게 기존 VO를 돌려주는 어댑터를 둔다. HTTP 응답 필드, 미조회 정책과 예외를 그대로 검증한다. 영속 Entity를 API 응답으로 직접 노출하지 않는다.
- 필수 시험은 정상 고객, 없는 고객, 같은 ID에 다른 테넌트로 조회, 삭제 상태, null 입력, 비어 있는 이름, 트랜잭션 종료 후 직렬화다. findById 단독 대체안은 거절한다.

### 7.4 트랜잭션과 성능

Service 단위 경계를 우선 대조한다. 선언한 query 메서드에 기대한 트랜잭션이 자동 적용된다고 가정하지 않는다. readOnly는 쓰기 금지 보안 장치로 쓰지 않는다. 자기 호출·프록시 밖 호출은 실제 트랜잭션 활성 여부와 롤백을 시험한다. 여러 데이터소스 XA는 설계 검토 없이는 단일 로컬 트랜잭션으로 바꾸지 않는다.

원본과 대상에서 같은 입력에 대한 SQL 횟수, N+1 여부, 정렬·중복 행·총건수·변경 행·지연 로딩을 비교한다. fetch join, EntityGraph, 일괄 갱신 후 clear는 자동 처방하지 않는다. 페이지 결과, 미반영 변경, 메모리와 쿼리 수를 함께 시험한다.

## 8. 나중에 회사 표준을 반영하는 절차

1. **등록** 회사 내부 PC에서 표준 프로젝트 폴더, 개발 가이드, 공통 모듈 소스 또는 승인된 함수 명세를 구분해 등록한다. 제공되지 않은 자료는 비워 둔다. 접근 가능한 경로만 읽고 JAR·빌드 스크립트를 자동 실행하지 않는다.
2. **추출** 기준 프로젝트의 모듈·커밋 또는 해시·파일·심볼·사용 예시·예외를 수집한다. 가이드 규정과 예제 코드가 다르면 양쪽을 나란히 표시한다. 회사 지식의 외부 전송이나 모델 학습은 하지 않는다.
3. **계약 확인** 자동 발견된 함수마다 허용 타입, 입출력, 부작용, 최소 라이브러리 버전, 적용 가능한 도메인과 금지 사례를 검토한다. 소스와 의존성이 없는 메서드는 명시적으로 ‘구현 미검증’ 상태로 둔다.
4. **승인** 관리자가 규칙별 적용 범위, 버전, 근거와 승인자를 기록한다. 승인자가 미지정된 개발 환경에서는 로컬 실험본만 허용한다. 회사 승인 상태와 실험본을 화면·파일 모두 구분한다.
5. **재계산** 기존 원본 해시와 과거 생성본, 현재 대상, 새 표준 적용안을 대조한다. 개발자 수정이 없는 항목만 새 출력 폴더에 생성하고 수정된 항목은 3방향 비교로 보낸다. 폐기된 표준에 따른 자동 삭제는 없다.
6. **검증** 신규 함수 계약·호출부·회귀 테스트·Gradle 의존성을 검증한다. 변경 전후 API·SQL·예외·부작용이 다르면 전환 보류다. 표준 도입 자체가 응답 변경을 요구하면 의도된 변경으로 별도 승인한다.
7. **복원** 이전 프로필과 템플릿을 선택해 동일 입력으로 다시 출력한다. 원본과 기존 클라우드 폴더에 직접 복원하지 않는다.

### 승인 후보 예시

~~~json
{
  "ruleId": "DEMO-TEXT-001",
  "revision": 1,
  "state": "observed",
  "scope": ["sample-member"],
  "kind": "function-reuse",
  "symbol": "example.shared.Texts#isBlank(java.lang.String)",
  "source": {"project":"fake-standard","file":"Texts.java","revision":"fixture-1"},
  "requiredChecks": ["null","empty","ascii-space","unicode-space","side-effects"],
  "blockedBy": ["unresolved-classpath","contract-diff","unapproved"],
  "replacement": {"operation":"call-static","argumentIndexes":[0]}
}
~~~

위 예시는 승인 전 추천이다. 조건과 동작은 허용 목록만 사용한다. JSON·Markdown에 임의 JavaScript, 셸, SQL 실행 지시를 허용하지 않는다. 같은 규칙 개정의 본문은 불변이며 변경 시 새 개정을 만든다.

## 9. UI와 내부 계약

~~~text
프로젝트 전환   원본 [선택]   대상 [신규/선택]   회사 표준 [미등록 +]
목표 환경       Java 미정 · Boot 미정 · DB 미정           [예제 프로필로 시험]
[공통 함수] [Spring 패턴] [JPA 결정표] [변경안 비교] [동작 검증]

함수 또는 SQL        추천 결과               근거                     상태
TextUtil.empty        유지                    U+2003 결과 차이         보류
Customer.find         조건 보존 조회          테넌트·삭제 조건 필수     테스트 대기
UserService.same      Objects.equals          String 계약 일치         변경안 가능

선택 항목  [AS-IS] [호환 이관] [간소화] [회사 표준 적용]   [반례 보기]
[선택 변경안 생성] [격리 검증] [ZIP 내보내기]            [사내 AI 검토]
~~~

화면은 ‘자동 변환 가능 / 검토 필요 / 유지 / 차단’과 ‘미실행 / 빌드만 통과 / 계약 시험 통과 / 전후 대조 통과’를 별도 표시한다. AI 확신도나 코드 줄 수로 동작 동일성을 판단하지 않는다.

| 신규 제안 모듈 | 책임 |
|---|---|
| src/lib/migration/profile | 설정 스키마, 버전·의존성 조합, baseline·fixture·회사 구분 |
| src/lib/migration/symbols | 모듈과 타입, 오버로드, 호출 관계, 미해결 사유 |
| src/lib/migration/patterns | 본문·반복 구간 추출, 계약 대조, 사용처·반례 수집 |
| src/lib/migration/standards | 근거 관리, 승인 이력, 범위별 충돌, 영향 계산 |
| src/lib/migration/jpa | 기존 Phase 4 계획기 확장, SQL별 J01~J11 결정표 |
| src/lib/migration/recipes | 허용한 AST 편집과 import·이름 충돌 검사, 멱등성 |
| src/lib/migration/verify | 고정 입력, 기준 출력, 격리 빌드와 전후 비교 |
| src/lib/migration/export | 패치·매핑표·보고서·manifest, 원본 불변 확인 |

기존 Phase 5 라우트가 있으면 확장한다. 아래는 /api/migration 하위 제안이다. 모든 요청은 기존 loopback·Host·Origin 검사와 서버 소유 프로젝트 ID를 사용한다.

| 요청 | 입력 → 결과 |
|---|---|
| POST profiles/validate | 목표 설정·해석된 의존성 → 적용 가능 기능·미결정 값 |
| POST standards/discover | 등록된 referenceRoot ID 또는 가상 표준 ID → 후보·근거·반례 |
| POST standards/review | 후보 ID, 예상 revision, 적용 범위, 검토 결정과 사유 → 새 프로필 개정 |
| POST patterns/analyze | snapshotId, profileId → 함수·개발 패턴과 미해결 목록 |
| POST plan | 원본·대상 스냅샷과 정책 개정 → 단위별 변경 의존성과 보류 이유 |
| POST preview | planId, 선택 후보 → 변경 diff, 호출자, 테스트, 사라지는 조건 |
| POST verify | 승인된 작업 사본 ID, 허용된 테스트 종류 → 단계별 결과·미실행 사유 |
| POST export | planId, 결과 해시, 선택 항목 → 별도 검토용 ZIP과 매핑표 |

경로와 Java 심볼은 서버에서 재검증한다. 임의 셸 커맨드·임의 URL을 입력으로 받지 않는다. 409는 스냅샷 변경, 422는 불가능한 설정, 도구 미설치는 제한된 기능 상태로 구분한다. 원본·대상·표준 읽기 권한을 별개로 관리한다.

### 변경안과 캐시

모든 변경은 candidateId, sourceSymbol, sourceRange, beforeHash, targetSymbol, recipeVersion, profileRevision, evidence[], preconditions[], blockedBy[], affectedCallers[], verificationIds[], outcome을 기록한다. 프로젝트와 스냅샷을 나누고 실제 의존하는 표준 규칙·DDL·클래스패스·템플릿의 해시로 결과 재사용 여부를 판단한다. 전체 profileRevision은 감사용으로 남기고 무관한 승인 변경으로 전체를 재생성하지 않는다. 프로젝트 이동, 파일 수정, 기간 변경, 폐기된 규칙은 적용 전 다시 검증한다.

## 10. 실행 안전성과 결과물

- **읽기 전용 기본값** 스캔 중 Maven·Gradle·테스트·JAR·annotation processor를 실행하지 않는다. 신뢰된 합성 작업 사본의 [격리 검증] 단계에서만 승인된 명령을 실행한다. 미보유 라이브러리나 네트워크 제약으로 컴파일 불가하면 원인을 기록한다.
- **AI는 선택** 자동 탐색·공통 함수 추출·규칙 비교·코드 생성·검증에서 송신 0회다. 기존 [사내 AI 검토]에서 사용자가 고른 단위와 마스킹된 필요한 부분만 전송한다. 기존 fit/group 호출 수를 미리 안내한다. AI 추천은 자동 승인·자동 실행하지 않는다.
- **산출물 분리** 원본과 이전 대상, 회사 표준 프로젝트를 직접 수정하지 않는다. 비밀값과 사내 라이브러리 바이너리는 내보내지 않는다. 포터블 배포판과 개별 프로젝트 산출물을 혼합하지 않는다.

~~~text
migration-runs/{runId}/
  profile/effective.json          적용 옵션과 출처
  inventory/functions.csv         선언·사용처·계약·미확인 항목
  inventory/patterns.json         패턴, 표본, 반례, 승인 이력
  mapping/sql-to-repository.csv   SQL ID·조건·JPA 형태·유지 사유
  patches/01-compatibility/       기존 계약을 유지하는 변경안
  patches/02-modernize/           최신 Java·공통 함수 개선안
  patches/03-company/             회사 표준 승인 후에만 생성
  target-preview/                 선택한 변경 묶음의 별도 Java 프로젝트
  verification/                   원본·대상 입력, 비교 기준과 실패 근거
  review.md                       누락, 미확정, 보류, 검토 순서
~~~

## 11. 단계별 검증과 인수 시험

검증을 ‘정적 검사 → 대상 컴파일 → 컨텍스트 및 Repository 기동 → 계약 시험 → 격리한 원본과 대상 동작 비교’로 나눈다. 생성 코드가 만든 기대값만으로 원본 동일성을 판정하지 않는다. 원본을 실행할 수 없으면 승인된 비식별 응답과 SQL 결과로 제한 검증하고 근거 수준을 표시한다.

JPA 테스트는 목표 버전에 맞는 @DataJpaTest, HTTP 계약은 MockMvc 등 적합한 테스트 도구, 실제 설정·트랜잭션은 별도 통합 테스트를 사용한다. 내장 DB 성공만으로 Oracle/MySQL 호환을 확정하지 않는다. 테스트 자동 롤백이 실제 커밋 오류를 감출 수 있으므로 별도 격리 DB에서 flush·커밋 후 다시 읽기·롤백을 구분해 시험한다.

| ID | 합성 입력 | 기대 결과 |
|---|---|---|
| S01 | 회사 표준 미등록, 대상 버전 미정 | 분석 가능, 회사 승인 표시 없음, 미결정 값 표시 |
| S02 | 동일한 함수 두 개와 공백 규칙이 다른 함수 한 개 | 두 후보만 같은 계약으로 묶고 반례 표시 |
| S03 | null·U+2003·잘못된 날짜·금액 반올림 경계 | 결과 차이가 있으면 자동 치환 차단 |
| S04 | 호출부에서 반환 리스트에 add 수행 | 변경 불가 목록 자동 치환 금지 |
| S05 | 공통 JAR에 이름만 있는 함수 | 계약·의존성 미확인으로 유지 |
| S06 | 미승인 회사 예제와 상충한 두 승인 규칙 | 각각 추천만 표시, 충돌 보류 |
| S07 | 회사 규칙 하나 승인 후 새 실행 | 변경된 대상과 의존 호출부만 재계산 |
| S08 | 표준과 기존 대상 양쪽 변경 | 미리보기 충돌, 수동 편집 보존 |
| S09 | PK와 일반 id 속성 공존 | 예약 findById 오용 금지 |
| S10 | 테넌트·논리 삭제 필터 | 필터 보존, 타 테넌트·삭제 데이터 미노출 |
| S11 | 일부 컬럼·집계·메서드명 충돌 | 무리한 Entity 반환과 덮어쓰기 없음 |
| S12 | 동적 조건 미전달·빈 IN·null 파라미터 | 기존 의미에 맞는 처리 또는 검토 |
| S13 | 할당 ID·version·DB 생성 키 | persist/merge 근거 없으면 쓰기 전환 보류 |
| S14 | 일괄 UPDATE 후 동일 Entity 조회 | 영향 행·영속성 컨텍스트 차이 검출 |
| S15 | 자기 호출·checked exception·복수 트랜잭션 | 경계와 실제 롤백 검증 전 완료 금지 |
| S16 | 다중 모듈·같은 Bean 타입 두 개 | 주입 대상과 스캔 범위 불명확 시 자동 변환 차단 |
| S17 | 응답 래퍼 예외 API, 뷰 이름 반환 | 승인된 예외와 원래 응답 방식 유지 |
| S18 | JPA 전환 후 SQL 호출 수 증가 | 성능 회귀 경고와 쿼리 수 근거 표시 |
| S19 | 같은 입력으로 두 번 적용 | 두 번째 추가 패치 0건, 중복 import·메서드 없음 |
| S20 | JDK 또는 사내 저장소 사용 불가 | 미실행 기록, Node 포터블 분석 유지 |
| S21 | 스캔 후 include 또는 대상 수정 | 낡은 패치 적용 거부, 의존 범위 재검증 |
| S22 | 전체 기본 흐름과 내보내기 | AI 요청 0회, 원본·기존 대상·표준 해시 불변 |

## 12. Claude Code에 전달할 실행 지시

> 기존 legacy-migrator에서 이 파일을 읽고 Phase 6를 구현한다. 회사 표준은 아직 없다. 표준 제공을 기다리지 말고 baseline과 fake-standard fixture로 전 과정을 개발한다. AGENTS.md와 로컬 Next.js 가이드를 확인하고 기존 변경을 보존한다. Phase 4·5 구현이 없으면 필수 공통 기반과 예제 한 기능의 전체 경로부터 구현한다. 기존 기능을 삭제하거나 저장소 전체를 재작성하지 않는다. 실제 회사 소스·비밀 파일·네트워크·실DB·운영 배포를 사용하지 않는다. 분석 대상 원본은 읽기 전용으로 유지한다. 자동 AI 요청을 만들지 않는다. 단계마다 변경 파일과 테스트 근거를 한국어로 보고하고 검증 가능한 다음 단계로 계속 진행한다.

1. **기반과 회귀** G01~G04를 먼저 재검증한다. 대표 fixture는 Spring XML·JEUS 가상 원본, 비어 있는 신규 대상, 가상 표준 A·B로 만든다. 프로필과 변경안 스키마를 작성한다.
2. **첫 기능 완주** 회원 단건 조회를 Controller → Service → Mapper → DDL → Repository → 기존 DTO 응답까지 잇는다. 원본과 대상 SQL의 사용 조건을 비교한다. 표준 없이 Gradle 코드와 검증 케이스를 출력한다.
3. **함수·패턴 분석** AST와 심볼 해석 어댑터, 계약 대조, 공통 함수 추출·대체, Spring 패턴 추천을 구현한다. 지원 범위와 미지원 문법을 화면에서 구분한다.
4. **표준 도입 리허설** 가상 회사 표준을 나중에 등록하고 관찰 → 승인 → 증분 재계산 → 충돌 → 이전 버전 복원 흐름을 검증한다. 기본안에 사내 예시 패키지를 하드코딩하지 않는다.
5. **통합과 인수** 기존 npm run typecheck, npm test, npm run scan, npm run build를 수행한다. 기존 배포물을 보호한 작업 사본에서 포터블 검증을 진행한다. Node 도구 검증과 생성한 Java 앱 검증을 별도 표로 기록한다. S01~S22에 각각 통과·실패·미실행 및 증거를 표시한다. 새 테스트 숫자만으로 완료를 선언하지 않는다.

### 회사 표준이 확정된 뒤 전달받을 최소 정보

승인된 예시 기능 한 건의 Controller·Service·Repository·DTO와 테스트, build.gradle 또는 build.gradle.kts와 버전 정보, 공통 함수 모듈의 공개 시그니처와 반례, 기존 응답 보존 정책을 받는다. 회사 PC에 허용된 폴더로 등록하고 개인 PC나 외부 대화에 실제 내부 소스와 인증값을 붙여넣지 않는다.

## 13. 공식 문서와 설계 적용 위치

아래는 공식 레퍼런스의 진입점이다. 실제 생성 시 목표 릴리스와 동일한 버전을 다시 확인한다. 규칙 적용 순서·UI·기본 옵션은 이 도구의 설계 제안이다.

| 문서 | 적용 내용 |
|---|---|
| [Spring Data · Repository 인터페이스](https://docs.spring.io/spring-data/jpa/reference/repositories/definition.html) | 선택적 메서드 노출과 공통 기본 인터페이스 |
| [Spring Data · 쿼리 메서드 정의](https://docs.spring.io/spring-data/jpa/reference/repositories/query-methods-details.html) | 예약 메서드와 속성 경로 해석 |
| [Spring Data JPA · 쿼리 메서드](https://docs.spring.io/spring-data/jpa/reference/jpa/query-methods.html) | 파생 쿼리, null, @Query, @Modifying |
| [Spring Data JPA · Entity 저장](https://docs.spring.io/spring-data/jpa/reference/jpa/entity-persistence.html) | 신규 판정과 persist·merge |
| [Spring Data JPA · 트랜잭션](https://docs.spring.io/spring-data/jpa/reference/jpa/transactions.html) | Repository와 Service 경계, readOnly |
| [Spring Data JPA · Projection](https://docs.spring.io/spring-data/jpa/reference/repositories/projections.html) | 인터페이스·DTO 조회 |
| [Spring Data JPA · Specification](https://docs.spring.io/spring-data/jpa/reference/jpa/specifications.html) | 조합 가능한 조건 |
| [Spring Data · 사용자 정의 Repository](https://docs.spring.io/spring-data/jpa/reference/repositories/custom-implementations.html) | fragment 구성 |
| [Spring Boot · 코드 구조](https://docs.spring.io/spring-boot/reference/using/structuring-your-code.html) | 시작 클래스와 패키지 |
| [Spring Boot · 외부 설정](https://docs.spring.io/spring-boot/reference/features/external-config.html) | 설정 바인딩과 우선순위 |
| [Spring Boot · Gradle 의존성 관리](https://docs.spring.io/spring-boot/gradle-plugin/managing-dependencies.html) | BOM과 플러그인 |
| [Spring Boot · 애플리케이션 시험](https://docs.spring.io/spring-boot/reference/testing/spring-boot-applications.html) | 테스트 범위와 컨텍스트 |
| [Spring Framework · 의존성 주입](https://docs.spring.io/spring-framework/reference/core/beans/dependencies/factory-collaborators.html) | 생성자 주입·순환 의존 |
| [Spring Framework · 트랜잭션 선언](https://docs.spring.io/spring-framework/reference/data-access/transaction/declarative/annotations.html) | 프록시와 자기 호출 |


---

<a id="regression-tests"></a>

# E · GitHub 분석 회귀 테스트 원문

아래 TypeScript 블록을 tests/migration-gaps.test.ts로 사용한다. 동일 파일이 있으면 덮어쓰기 전에 비교한다. 구현 변경으로 API 형태가 달라졌다면 기존 동작 요구를 유지하며 공개 관측 지점만 조정한다. G02는 원시 변형 목록에서 두 개를 확인하고 실제 실행 뷰는 선택 DB에 맞는 하나여야 한다. G04는 구형 캐시 격리와 함께 프로젝트 A·B의 새 형식 캐시 분리도 추가 시험한다.

~~~typescript
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { scanProject } from "../src/lib/scanner";
import { generateReport } from "../src/lib/analyzer/generate";
import { saveReport } from "../src/lib/analyzer/reportStore";

const xml = (s: string) => '<mapper namespace="demo.MemberMapper">'+s+'</mapper>';
const find = '<select id="find">SELECT ID FROM MEMBER</select>';
async function fixture(run: (dir:string)=>Promise<void>) {
  const dir = await mkdtemp(join(tmpdir(),"legacy-gap-"));
  try { await run(dir); } finally { await rm(dir,{recursive:true,force:true}); }
}
test("G01 keep unique SQL in a partially duplicated mapper",()=>fixture(async root=>{
  await writeFile(join(root,"A.xml"),xml(find));
  await writeFile(join(root,"B.xml"),xml(find+'<select id="findHistory">SELECT ID FROM HISTORY</select>'));
  const scan=await scanProject(root);
  assert.ok(scan.statements.some(s=>s.id==="findHistory"),"findHistory disappeared");
}));
test("G02 keep both databaseId variants in raw inventory",()=>fixture(async root=>{
  for (const db of ["oracle","mysql"]) await writeFile(join(root,db+".xml"),xml(find.replace("id=", 'databaseId="'+db+'" id=')));
  const scan=await scanProject(root);
  assert.equal(scan.statements.filter(s=>s.id==="find").length,2);
}));
test("G03 overloads keep their own mapper calls",()=>fixture(async root=>{
  await writeFile(join(root,"MemberController.java"),`package demo;
@Controller
public class MemberController {
 private MemberMapper mapper;
 @RequestMapping("/one")
 public String find(String name) { return mapper.byName(name); }
 @RequestMapping("/two")
 public String find(Long id) { return mapper.byId(id); }
}`);
  await writeFile(join(root,"MemberMapper.java"),`package demo;
public interface MemberMapper {
 String byName(String name);
 String byId(Long id);
}`);
  await writeFile(join(root,"MemberMapper.xml"),xml('<select id="byName">SELECT NAME FROM MEMBER</select><select id="byId">SELECT ID FROM MEMBER</select>'));
  const scan=await scanProject(root);
  assert.deepEqual(scan.apis.map(a=>a.statements.join(",")).sort(),["demo.MemberMapper.byId","demo.MemberMapper.byName"]);
}));
test("G04 never display an unscoped report in another project",()=>fixture(async root=>{
  const dataDir=join(root,"reports");
  const scans=[];
  for (const project of ["A","B"]) {
    const dir=join(root,project);
    await mkdir(dir);
    await writeFile(join(dir,"M.xml"),xml(find.replace("FROM MEMBER","FROM MEMBER_"+project)));
    scans.push(await scanProject(dir));
  }
  await saveReport(scans[0].sqlUnits[0].id,"FROM_PROJECT_A",dataDir);
  const settings={llmProvider:"none"} as Parameters<typeof generateReport>[0]["settings"];
  const outcome=await generateReport({scan:scans[1],unitId:scans[1].sqlUnits[0].id,settings,dataDir}).catch((e:unknown)=>{
    if(e instanceof Error && e.message.includes("AI 가 연결되어 있지")) return null;
    throw e;
  });
  assert.notEqual(outcome?.kind==="cached" ? outcome.report.markdown : null,"FROM_PROJECT_A");
}));
~~~

---

<a id="acceptance"></a>

# F · 통합 인수 및 최종 보고

| 출처 | 식별자 | 필수 항목 수 |
|---|---|---:|
| A장 및 E장 회귀 | G01~G04 | 4 |
| B장 08절 | P4-01~P4-14 | 14 |
| C장 11절 | P5-01~P5-20 | 20 |
| D장 11절 | S01~S22 | 22 |
| 합계 | 중복 범위를 포함한 요구사항 추적 항목 | 60 |

동일 시험으로 여러 항목을 충족해도 된다. 60개는 테스트 실행 개수나 통과 개수가 아니다. 원본의 기존 테스트, 추가 반례와 통합 시연도 별도로 보고한다. 각 항목에 상태(통과·실패·미실행·차단), 테스트 파일·이름, 근거 및 남은 조치를 기록한다.

## 최종 시연

- 기존 프로젝트와 별도 대상 사본을 스캔해 미연결 배치, 서로 다른 DB 변형, 오버로드 경로, 대상 수동 편집을 화면에서 찾는다.
- 승인된 합성 DDL로 조건이 있는 회원 조회를 변환한다. 다른 테넌트와 논리 삭제 데이터가 제외되는지 확인한다. 호출부 응답과 예외 계약을 비교한다.
- 표준 부재에서 기본안을 만든 뒤 합성 회사 표준을 승인한다. 변경 대상과 영향받지 않은 파일을 비교하고 수동 수정 충돌이 보존되는지 확인한다.
- 공통 include 변경 후 영향 기능만 다시 검증한다. 같은 입력을 두 번 처리해 추가 패치가 없고 입력 프로젝트 해시가 변하지 않았는지 확인한다.
- 기존 npm 스크립트의 typecheck, test, scan, build와 별도 작업 사본의 포터블 검증을 실행한다. 생성된 Java 프로젝트의 컴파일·기동·JPA 통합·원본 비교 결과를 각각 구분한다. 도구나 의존성이 없으면 미실행과 필요한 조건을 명시한다.

## Claude 최종 응답

한국어로 구현 범위와 실행 방법, 변경 파일, 기준 대비 달라진 내용, 인수표 위치 및 요약, 실제 검증 수준, 남아 있는 업무 결정과 회사 표준 등록 방법을 보고한다. 실제 실행하지 않은 빌드·테스트·동등성 검증을 완료로 표시하지 않는다.
