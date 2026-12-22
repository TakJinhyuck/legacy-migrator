/**
 * Phase 7 통합 테스트 자동화센터 — 공통 타입.
 * 모든 비교·실행·보고는 로컬 규칙으로 처리한다. AI 는 단건 명시 실행 경로(ai/)에서만 쓴다.
 */

export type RiskLevel = 'read_only' | 'isolated_write' | 'blocked';
export type RunMode = 'sample' | 'file_pair' | 'baseline_replay' | 'both' | 'isolated';
export type CaseStatus = 'PASS' | 'DIFF' | 'ERROR' | 'BLOCKED' | 'NOT_RUN' | 'CANCELLED';
export const CASE_STATUSES: CaseStatus[] = ['PASS', 'DIFF', 'ERROR', 'BLOCKED', 'NOT_RUN', 'CANCELLED'];

/** 기대값 출처 — estimated 만 있으면 검증 완료로 처리하지 않는다 */
export type ExpectedSource = 'original-observation' | 'reviewed-baseline' | 'business-rule' | 'estimated';

export interface SideEffectCall {
  /** 가짜 수신기 별칭 (예: payment-gateway) */
  target: string;
  operation: string;
  fields?: Record<string, unknown>;
}

export interface RowSet {
  columns: string[];
  rows: Record<string, unknown>[];
  /** 분할 대조: 기대 페이지 수와 실제로 읽은 페이지 */
  pages?: { expected: number; received: number[] };
  /** 전체가 아닌 표본만 읽었으면 true */
  sample?: boolean;
  /** 자료 기준 시점(동일 시점 확인용) */
  asOf?: string;
}

export interface Observation {
  status?: number;
  headers?: Record<string, string>;
  /** 이미 파싱된 본문 (JS Number 로 손실됐을 수 있음) */
  body?: unknown;
  /** 원문 JSON 본문 — 있으면 숫자 토큰을 손실 없이 비교 */
  bodyText?: string;
  /** XML·텍스트 본문 */
  text?: string;
  rows?: RowSet;
  sideEffects?: SideEffectCall[];
  /** 정의된 업무 오류 코드 */
  businessCode?: string;
  /** 실행 실패 (업무 오류와 구분) */
  error?: { kind: 'timeout' | 'connection' | 'parse' | 'cancelled' | 'internal'; message: string };
  /** 관측 출처 */
  origin?: 'file' | 'fake-http' | 'baseline' | 'target-execution';
}

export type ExceptionTransform = 'ignore-value' | 'number-tolerance' | 'same-instant' | 'unordered' | 'dynamic-header';

/** 승인 예외 — 경로·변환·사유·담당자·승인일·만료일·적용 버전 */
export interface ApprovedException {
  id: string;
  path: string;
  transform: ExceptionTransform;
  tolerance?: string;
  reason: string;
  owner: string;
  approvedAt: string;
  expiresAt: string | null;
  appliesTo?: string[];
}

export interface CompareOptions {
  arrayMode?: 'ordered' | 'multiset';
  /** 경로별 정렬 비교 키 (승인된 키) — 예: {"/items": "orderNo"} */
  arrayKeys?: Record<string, string>;
  /** 하위 호환: 무시 경로 (승인 예외 없이 쓰면 무시하지 않고 경고) */
  ignore?: string[];
  exceptions?: ApprovedException[];
  /** 동적 헤더 허용 목록 (근거 기록) */
  dynamicHeaders?: string[];
  /** 비교할 업무 헤더 */
  businessHeaders?: string[];
  /** 행 비교 키 컬럼 */
  rowKey?: string[];
  /** 원본→대상 컬럼 대응 */
  columnMap?: Record<string, string>;
  /** 행 순서가 계약이면 true */
  rowOrdered?: boolean;
  /** 외부 호출 필수 필드 */
  requiredSideEffectFields?: Record<string, string[]>;
  /** 동적 ID 참조 관계: 응답 경로 → 외부 호출 필드 */
  references?: { from: string; to: { target: string; field: string } }[];
}

export interface TestCase {
  caseId: string;
  mappingId: string;
  title?: string;
  mode: RunMode;
  /** 미분류(undefined)는 blocked 로 본다 */
  risk?: RiskLevel;
  fixtureVersion: string;
  input: Record<string, unknown>;
  baseline?: Observation;
  candidate?: Observation;
  compare?: CompareOptions;
  requiredChecks: string[];
  expectedSource?: ExpectedSource;
  /** 양쪽 오류가 기대 결과로 승인된 경우만 true */
  expectedError?: { approvedBy: string; status: number };
  /** 가짜/개발 대상 실행: 관리자 등록 대상 ID 만 (절대 주소 금지) */
  target?: { targetId: string; request: { method: string; path: string; body?: unknown } };
  /** 소스 근거 (Controller → Service → Mapper → 대상 Repository) */
  links?: { sqlKeys?: string[]; fragments?: string[]; symbols?: string[]; files?: string[] };
}

export type DiffLayer = 'http' | 'json' | 'text' | 'db' | 'side-effect' | 'error' | 'check';

export interface Difference {
  id: string;
  layer: DiffLayer;
  /** JSON Pointer 등 안정 경로 */
  path: string;
  kind:
    | 'type'
    | 'missing'
    | 'added'
    | 'value'
    | 'null-vs-missing'
    | 'empty-vs-null'
    | 'status'
    | 'header'
    | 'media-type'
    | 'charset'
    | 'order'
    | 'count'
    | 'row-missing'
    | 'row-added'
    | 'row-duplicate-key'
    | 'row-count'
    | 'column-missing'
    | 'page-missing'
    | 'partial-read'
    | 'side-effect-count'
    | 'side-effect-order'
    | 'side-effect-field'
    | 'reference'
    | 'date-offset'
    | 'date-format'
    | 'precision'
    | 'text'
    | 'business-code';
  before?: unknown;
  after?: unknown;
  beforeType?: string;
  afterType?: string;
  note?: string;
  /** 승인 예외 적용 여부 */
  exceptionId?: string;
}

export interface CheckResult {
  name: string;
  status: 'pass' | 'diff' | 'missing' | 'error' | 'skipped';
  note?: string;
}

export interface CaseResult {
  caseId: string;
  status: CaseStatus;
  /** 승인 예외를 적용해 통과했으면 true (일반 일치와 구분 표시) */
  passedWithException?: boolean;
  /** 예외 적용 후 남은 차이 */
  differences: Difference[];
  /** 예외 적용 전 전체 차이 */
  rawDifferences: Difference[];
  checks: CheckResult[];
  reason?: string;
  /** 대상(TO-BE) 요청 실제 전송 횟수 */
  targetRequests: number;
  expectedSource: ExpectedSource;
  warnings: string[];
  links?: TestCase['links'];
  finishedAt: string;
}
