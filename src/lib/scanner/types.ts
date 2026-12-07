/**
 * 정적 스캐너 공용 타입.
 * 이 모듈(src/lib/**)은 Next.js에 의존하지 않는 순수 모듈이다.
 */

export type Crud = 'C' | 'R' | 'U' | 'D' | 'MERGE';
export type Difficulty = '하' | '중' | '상';
export type Recommendation = 'JPA' | 'QueryDSL' | 'Native Query' | 'Java 이관';
export type StatementKind = 'select' | 'insert' | 'update' | 'delete';

/** 파일 경로는 항상 스캔 루트 기준 POSIX 상대 경로 (예: src/main/java/A.java) */
export interface SourceLoc {
  file: string;
  line: number;
}

export interface OracleFinding {
  rule: string;
  label: string;
  file: string;
  line: number;
  snippet: string;
}

export interface FunctionCall {
  /** 대문자 정규화된 함수명 (스키마 제외), 예: FC_CALC_FEE */
  name: string;
  /** 스키마/패키지 접두 (예: SHOP) */
  schema?: string;
  /** 원문 표기 (예: SHOP.FC_CALC_FEE) */
  raw: string;
  /** 인자 조각 (최대 160자) */
  args: string;
  file: string;
  line: number;
}

export interface ParamRef {
  name: string;
  kind: '#' | '$';
  file: string;
  line: number;
}

export interface TableRef {
  table: string;
  crud: Crud[];
}

export interface DynamicStats {
  if: number;
  choose: number;
  foreach: number;
  where: number;
  set: number;
  trim: number;
  total: number;
}

export interface SelectKeyInfo {
  line: number;
  file: string;
  order?: string;
  keyProperty?: string;
  sql: string;
  sequences: string[];
  usesDual: boolean;
}

export interface MapperStatement {
  key: string;
  namespace: string;
  id: string;
  kind: StatementKind;
  file: string;
  line: number;
  endLine: number;
  parameterType?: string;
  resultType?: string;
  resultMap?: string;
  /** include 펼침 + 동적 태그 본문 포함된 평탄화 SQL */
  sql: string;
  includes: string[];
  unresolvedIncludes: string[];
  params: ParamRef[];
  /** <if test>, <foreach collection> 등 조건에서 참조하는 키 */
  conditionKeys: string[];
  tables: TableRef[];
  oracle: OracleFinding[];
  functions: FunctionCall[];
  procedures: string[];
  selectKey?: SelectKeyInfo;
  callable: boolean;
  dynamic: DynamicStats;
  recommendation: Recommendation;
  recommendationReason: string;
  difficulty: Difficulty;
  difficultyScore: number;
  difficultyReasons: string[];
}

export interface ResultMapping {
  column: string;
  property: string;
  kind: string;
}

export interface ResultMapInfo {
  key: string;
  id: string;
  namespace: string;
  type?: string;
  file: string;
  line: number;
  endLine: number;
  mappings: ResultMapping[];
}

export interface SqlFragmentInfo {
  key: string;
  file: string;
  line: number;
  endLine: number;
}

export interface MapperFileInfo {
  file: string;
  namespace: string;
  statements: string[];
  resultMaps: string[];
  sqlFragments: string[];
}

export type JavaRole = 'controller' | 'service' | 'serviceImpl' | 'dao' | 'mapper' | 'vo' | 'other';

export interface JavaAnnotation {
  name: string;
  args: string;
}

export interface JavaField {
  name: string;
  type: string;
  line: number;
  annotations: JavaAnnotation[];
}

export interface JavaCall {
  /** 호출 대상 필드명 */
  target: string;
  method: string;
  line: number;
}

export interface JavaSqlCall {
  op: string;
  /** 해석된 "namespace.id" (해석 실패 시 원문 식) */
  statementKey: string;
  resolved: boolean;
  line: number;
}

export interface MapKeyUse {
  key: string;
  op: 'get' | 'put';
  line: number;
}

export interface JavaMethod {
  name: string;
  /** 어노테이션 포함 선언 시작 라인 */
  startLine: number;
  /** 메서드 시그니처 라인 */
  line: number;
  endLine: number;
  returnType: string;
  params: string;
  annotations: JavaAnnotation[];
  hasBody: boolean;
  mapping?: { urls: string[]; httpMethods: string[] };
  calls: JavaCall[];
  sqlCalls: JavaSqlCall[];
  mapKeys: MapKeyUse[];
  /** getXxx()/setXxx() 로 접근한 VO 속성명 */
  voProps: string[];
}

export interface JavaClass {
  file: string;
  packageName: string;
  name: string;
  fqcn: string;
  isInterface: boolean;
  role: JavaRole;
  annotations: JavaAnnotation[];
  classMapping: string[];
  extendsName?: string;
  implementsNames: string[];
  fields: JavaField[];
  methods: JavaMethod[];
  stringConstants: Record<string, string>;
  line: number;
}

export type ChainLayer = 'controller' | 'service' | 'dao' | 'mapper' | 'sql';

export interface ChainNode {
  layer: ChainLayer;
  label: string;
  className?: string;
  method?: string;
  statementKey?: string;
  file?: string;
  startLine?: number;
  line?: number;
  endLine?: number;
  resolved: boolean;
  note?: string;
  children: ChainNode[];
}

export interface UnitSummary {
  id: string;
  kind: 'api' | 'sql';
  title: string;
  url?: string;
  httpMethods?: string[];
  className?: string;
  method?: string;
  file: string;
  line: number;
  statements: string[];
  functionNames: string[];
  functionCallCount: number;
  oracleCount: number;
  dollarParamCount: number;
  difficulty: Difficulty;
  difficultyScore: number;
  recommendations: Recommendation[];
  unresolvedCount: number;
}

export interface ApiUnit extends UnitSummary {
  kind: 'api';
  chain: ChainNode;
}

export interface FunctionUsageLocation extends FunctionCall {
  /** 이 호출 위치를 사용하는 쿼리 (include 경유 포함) */
  statements: string[];
}

export interface FunctionInventoryItem {
  name: string;
  schemas: string[];
  /** 물리적 호출 위치 수 (파일:라인 기준) */
  callCount: number;
  statements: string[];
  apis: string[];
  locations: FunctionUsageLocation[];
}

export interface SkippedFile {
  file: string;
  reason: string;
}

export interface ScanSummary {
  apiCount: number;
  statementCount: number;
  oracleCount: number;
  functionUnique: number;
  functionTotal: number;
  javaFiles: number;
  xmlFiles: number;
  mapperFiles: number;
}

export interface ScanResult {
  version: 1;
  root: string;
  scannedAt: string;
  durationMs: number;
  summary: ScanSummary;
  skipped: SkippedFile[];
  classes: JavaClass[];
  mappers: MapperFileInfo[];
  statements: MapperStatement[];
  resultMaps: ResultMapInfo[];
  sqlFragments: SqlFragmentInfo[];
  apis: ApiUnit[];
  /** API에서 도달하지 않는 쿼리 단위 */
  sqlUnits: UnitSummary[];
  functions: FunctionInventoryItem[];
}
