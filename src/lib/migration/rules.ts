/**
 * Phase 6 · 로컬 규칙 카탈로그.
 * 실행 중 공식 문서를 검색하지 않는다. 개발자가 확인한 내용을 규칙으로 기록하고 도구는 이 로컬 카탈로그만 읽는다.
 * 문서 원문은 배포하지 않으며 링크는 참고 지점이다. 실제 대상 릴리스에서 다시 확인해야 한다.
 */

export type RuleTier = 'FRAMEWORK' | 'BASELINE' | 'OBSERVED' | 'APPROVED' | 'EXCEPTION';

export interface CatalogRule {
  ruleId: string;
  tier: RuleTier;
  title: string;
  sourceUrl: string;
  checkedOn: string;
  applicableVersions: string;
  prerequisite: string[];
  forbiddenConditions: string[];
  /** 허용 목록 연산만 (임의 코드 아님) */
  outputTemplate: 'objects-equals' | 'stream-tolist' | 'call-static' | 'derived-query' | 'find-by-id' | 'none';
  verificationIds: string[];
}

export const RULE_CATALOG_VERSION = 'catalog-2026.12.22';

export const RULE_CATALOG: CatalogRule[] = [
  {
    ruleId: 'BOOT3-JAVA17',
    tier: 'FRAMEWORK',
    title: 'Spring Boot 3.x 는 Java 17 이상',
    sourceUrl: 'https://docs.spring.io/spring-boot/system-requirements.html',
    checkedOn: '2026-12-22',
    applicableVersions: 'spring-boot >= 3.0',
    prerequisite: ['target.bootVersion', 'target.javaRelease'],
    forbiddenConditions: ['javaRelease < 17'],
    outputTemplate: 'none',
    verificationIds: ['P5-07'],
  },
  {
    ruleId: 'BOOT3-GRADLE7',
    tier: 'FRAMEWORK',
    title: 'Spring Boot 3 Gradle 플러그인 최소 Gradle 버전',
    sourceUrl: 'https://docs.spring.io/spring-boot/gradle-plugin/index.html',
    checkedOn: '2026-12-22',
    applicableVersions: 'spring-boot >= 3.0',
    prerequisite: ['target.gradleVersion'],
    forbiddenConditions: ['gradle < 7.x'],
    outputTemplate: 'none',
    verificationIds: ['P5-07'],
  },
  {
    ruleId: 'GRADLE-JAVA21',
    tier: 'FRAMEWORK',
    title: 'Gradle 실행 JDK 호환표',
    sourceUrl: 'https://docs.gradle.org/current/userguide/compatibility.html',
    checkedOn: '2026-12-22',
    applicableVersions: 'gradle',
    prerequisite: ['target.gradleVersion', 'target.javaRelease'],
    forbiddenConditions: ['java 21 runtime with gradle < 8.5'],
    outputTemplate: 'none',
    verificationIds: ['P5-07'],
  },
  {
    ruleId: 'JDK-OBJECTS-EQUALS',
    tier: 'FRAMEWORK',
    title: 'Objects.equals(a,b) — 둘 다 null 이면 true, 하나만 null 이면 false',
    sourceUrl: 'https://docs.oracle.com/en/java/javase/21/docs/api/java.base/java/util/Objects.html',
    checkedOn: '2026-12-22',
    applicableVersions: 'java >= 7',
    prerequisite: ['두 피연산자가 부작용 없는 지역 변수·파라미터', '배열·참조 동일성 비교가 아님'],
    forbiddenConditions: ['getter 등 메서드 호출 피연산자(평가 횟수 변화)', '사용자 정의 비교'],
    outputTemplate: 'objects-equals',
    verificationIds: ['S19'],
  },
  {
    ruleId: 'JDK-STREAM-TOLIST',
    tier: 'FRAMEWORK',
    title: 'Stream.toList() 는 수정 불가능한 목록을 반환',
    sourceUrl: 'https://docs.oracle.com/en/java/javase/21/docs/api/java.base/java/util/stream/Stream.html',
    checkedOn: '2026-12-22',
    applicableVersions: 'java >= 16',
    prerequisite: ['반환 목록을 호출부가 수정하지 않음', '반복문에 break·예외·부작용 없음'],
    forbiddenConditions: ['호출부가 반환 목록에 add/remove/set/clear', 'null 원소 처리 차이'],
    outputTemplate: 'stream-tolist',
    verificationIds: ['P5-14', 'S04'],
  },
  {
    ruleId: 'JDK-ISBLANK-TRIM',
    tier: 'FRAMEWORK',
    title: 'String.isBlank 는 Character.isWhitespace 기준, trim 은 U+0020 이하만 제거',
    sourceUrl: 'https://docs.oracle.com/en/java/javase/21/docs/api/java.base/java/lang/String.html',
    checkedOn: '2026-12-22',
    applicableVersions: 'java >= 11',
    prerequisite: ['반례 null·""·탭·U+2003·앞뒤 공백 결과 동일'],
    forbiddenConditions: ['U+2003 등 유니코드 공백 결과 차이'],
    outputTemplate: 'call-static',
    verificationIds: ['S02', 'S03'],
  },
  {
    ruleId: 'SDJ-FINDBYID',
    tier: 'FRAMEWORK',
    title: '예약 메서드 findById 는 식별자(@Id) 대상',
    sourceUrl: 'https://docs.spring.io/spring-data/jpa/reference/repositories/query-methods-details.html',
    checkedOn: '2026-12-22',
    applicableVersions: 'spring-data-jpa >= 2.0',
    prerequisite: ['PK 전체 동등 조건', '추가 조건 없음'],
    forbiddenConditions: ['테넌트·상태·삭제 조건 추가', 'id 라는 일반 속성'],
    outputTemplate: 'find-by-id',
    verificationIds: ['P4-01', 'P4-09', 'S09', 'S10'],
  },
  {
    ruleId: 'SDJ-DERIVED',
    tier: 'FRAMEWORK',
    title: '파생 쿼리 — 속성 경로·null 인자는 IS NULL 로 바뀔 수 있음',
    sourceUrl: 'https://docs.spring.io/spring-data/jpa/reference/jpa/query-methods.html',
    checkedOn: '2026-12-22',
    applicableVersions: 'spring-data-jpa >= 2.0',
    prerequisite: ['컬럼과 속성 1:1 대응', 'null 인자 계약 확인'],
    forbiddenConditions: ['LIKE 와일드카드 의미 차이', 'Oracle 빈 문자열=NULL 차이 미확인'],
    outputTemplate: 'derived-query',
    verificationIds: ['P4-01', 'S12'],
  },
  {
    ruleId: 'BASE-CONSTRUCTOR-INJECTION',
    tier: 'BASELINE',
    title: '필수 의존성은 생성자 주입 후보 (도구 제안)',
    sourceUrl: 'https://docs.spring.io/spring-framework/reference/core/beans/dependencies/factory-collaborators.html',
    checkedOn: '2026-12-22',
    applicableVersions: 'spring >= 4.3',
    prerequisite: ['단일 구현체', 'qualifier 해석 완료'],
    forbiddenConditions: ['같은 타입 Bean 2개 이상 + qualifier 불명', '순환 의존'],
    outputTemplate: 'none',
    verificationIds: ['S16'],
  },
];

export function ruleById(id: string): CatalogRule | undefined {
  return RULE_CATALOG.find((r) => r.ruleId === id);
}
