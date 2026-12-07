/**
 * 프롬프트 템플릿 — Node API 를 쓰지 않는 순수 모듈 (브라우저에서도 동일하게 조립 가능)
 */

export const REPORT_SECTIONS = [
  '## 1. AS-IS 호출 흐름 및 유지할 핵심 비즈니스 로직',
  '## 2. Oracle 함수(FC_*) → Java 로직 분리 설계',
  '## 3. Oracle → MySQL 쿼리 전환 초안',
  '## 4. TO-BE Spring Boot 구조 초안',
  '## 5. 개발자 수동 점검 체크리스트',
] as const;

export type ContextLayer = 'controller' | 'service' | 'dao' | 'mapper' | 'xml';

export interface ContextFile {
  /** 체크박스 식별자 */
  id: string;
  layer: ContextLayer;
  label: string;
  file: string;
  startLine: number;
  endLine: number;
  language: 'java' | 'xml';
  content: string;
}

export const PROMPT_HEADER = [
  '당신은 Java 1.6 + Oracle + MyBatis 3.0 레거시를 Spring Boot(Java 17/21) + MySQL + Spring Data JPA/QueryDSL 로 전환하는 수석 아키텍트입니다.',
  '아래 [정적 분석 팩트]와 [소스 조각]만 근거로 이 API 1건의 **전환 설계서**를 한국어 Markdown 으로 작성하세요.',
  '',
  '## 작성 규칙',
  '- 반드시 아래 5개 섹션 제목을 그대로, 순서대로 사용합니다. 다른 최상위 섹션은 추가하지 않습니다.',
  '- 핵심 비즈니스 로직(조건 분기, 계산, 상태 변경)은 TO-BE 에서도 유지되도록 명시합니다.',
  '- `FC_*` 등 DB 사용자 정의 함수의 내부 로직은 절대 추측하지 말고, 호출 위치·인자·Java 메서드 시그니처만 제안한 뒤 **"DB 함수 본문 확인 필요"** 라고 명시합니다.',
  '- 소스·팩트에 없는 내용은 지어내지 말고 "확인 필요"로 표시합니다.',
  '- `${}` 동적 치환, `<selectKey>`/`NEXTVAL`, 옵티마이저 힌트, `||` 연결, `(+)` 외부조인은 반드시 주의사항으로 다룹니다.',
  '- JPA 와 QueryDSL 중 무엇을 쓸지 쿼리별로 근거와 함께 제시합니다.',
  '- TO-BE DTO 는 `@Builder` 기반 Request/Response DTO 로 작성합니다.',
  '',
  '## 출력 섹션 (고정)',
  REPORT_SECTIONS[0],
  '   - AS-IS 호출 흐름(Controller → Service → DAO/Mapper → SQL)과 유지해야 할 비즈니스 규칙',
  REPORT_SECTIONS[1],
  '   - 함수별 호출 위치·인자, 제안 Java 메서드 시그니처(도메인 서비스/유틸), "DB 함수 본문 확인 필요"',
  REPORT_SECTIONS[2],
  '   - 쿼리별 AS-IS(Oracle) vs TO-BE(MySQL) 비교 초안, 주의사항, JPA vs QueryDSL 근거',
  REPORT_SECTIONS[3],
  '   - Controller, @Builder Request/Response DTO, JPA Entity / Repository / QueryDSL 초안 코드',
  REPORT_SECTIONS[4],
  '   - 개발자가 직접 확인해야 할 항목(체크박스 목록)',
].join('\n');

/** 헤더 + 팩트 + 선택된 소스 조각으로 최종 프롬프트 조립 */
export function assemblePrompt(facts: string, selected: ContextFile[]): string {
  const out: string[] = [PROMPT_HEADER, '', '---', '# [정적 분석 팩트]', facts, '', '---', '# [소스 조각]'];
  if (selected.length === 0) out.push('(선택된 소스 조각 없음 — 정적 분석 팩트만으로 작성)');
  for (const f of selected) {
    out.push('', `### ${f.label}`, `파일: ${f.file} (${f.startLine}-${f.endLine}행)`, '```' + f.language, f.content, '```');
  }
  return out.join('\n');
}
