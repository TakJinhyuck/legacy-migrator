/**
 * Phase 4 + Phase 6 §7 · JPA 계획기 (AI 없음, 결정적).
 * SQL 별 구조 판정 → 대상 스키마 확인 → Entity·키 결정 → Repository 메서드(J01~J11) → 보류 사유.
 *
 * 보수적 기본값: 검증된 정적 SELECT 만 Repository 메서드로 자동 생성한다(READY).
 * 쓰기·동적·조인·부분 컬럼·집계는 검토(REVIEW) 목록으로만 남긴다. 기존 DAO·서비스 호출부는 바꾸지 않는다.
 */
import { createHash } from 'node:crypto';
import { analyzeSql, type Predicate, type SqlStructure } from './sqlStructure';
import { javaTypeFor, type DdlColumn, type DdlDialect, type DdlTable } from './ddl';

export const JPA_RULE_VERSION = 'jpa-rules-1.0.0';

export type PlanStatus = 'READY' | 'NEEDS_SCHEMA' | 'REVIEW' | 'BLOCKED';
export type Decision = 'J01' | 'J02' | 'J03' | 'J04' | 'J05' | 'J06' | 'J07' | 'J08' | 'J09' | 'J10' | 'J11' | 'NONE';

export const DECISION_LABEL: Record<Decision, string> = {
  J01: 'PK 단건 — findById',
  J02: 'PK + 테넌트·상태 조건 — 조건 보존 파생 메서드',
  J03: '일반 id 필드와 다른 PK — 명시 속성 조회(JPQL)',
  J04: '단순 AND·정렬 — 파생 메서드',
  J05: '일부 컬럼·계산·별칭 — Projection/DTO 후보',
  J06: '복잡한 정적 조회 — JPQL @Query 후보',
  J07: '동적 SQL — Specification/fragment 후보',
  J08: '페이지·집계 — count/Page 후보',
  J09: '신규 저장·갱신 — persist/merge 검토',
  J10: '일괄 수정·삭제 — 명시 쿼리 또는 기존 매퍼 유지',
  J11: '조인·프로시저·Oracle 전용 — 기존 Mapper 유지 또는 수동 fragment',
  NONE: '해당 없음',
};

export interface JpaStatementInput {
  uid: string;
  key: string;
  namespace: string;
  id: string;
  kind: 'select' | 'insert' | 'update' | 'delete';
  file: string;
  line: number;
  sql: string;
  resultType?: string;
  resultMap?: string;
  unresolvedIncludes: string[];
  dynamicTags: number;
  callable: boolean;
  databaseId?: string;
  variant?: string;
  variantReason?: string;
  hasSelectKey?: boolean;
  /** 이 SQL 을 쓰는 API·배치 등 (역참조) */
  callers?: string[];
  /** Mapper 인터페이스/DAO 의 반환형 (List<X>, X, int 등). 없으면 미상 */
  callerReturnType?: string;
}

export interface ManualTableMapping {
  table: string;
  columns: { name: string; type: string; length?: number; precision?: number; scale?: number; nullable: boolean; autoIncrement?: boolean }[];
  primaryKey: string[];
  /** 확인한 사람·근거 (확인 내역 기록) */
  confirmedBy: string;
}

export interface ExistingEntity {
  className: string;
  table: string;
  file: string;
  idType?: string;
  columns: string[];
}

export interface JpaTarget {
  basePackage: string | null;
  /** jakarta (Boot 3+) / javax (Boot 2 이하). null = 미확정 → jakarta 예제로 표시하되 확정 아님 */
  jpaPackage: 'jakarta' | 'javax' | null;
  repositoryExposure: 'minimal' | 'crud';
}

export interface JpaPlanInput {
  statements: JpaStatementInput[];
  targetDdl: DdlTable[];
  sourceDdl: DdlTable[];
  manualMappings?: ManualTableMapping[];
  existingEntities?: ExistingEntity[];
  resultMaps?: { key: string; mappings: { column: string; property: string; kind: string }[] }[];
  target: JpaTarget;
}

export interface FieldPlan {
  column: string;
  property: string;
  javaType: string;
  imports: string[];
  nullable: boolean;
  length?: number;
  precision?: number;
  scale?: number;
  id: boolean;
  generated: boolean;
  /** 근거 파일·행 */
  evidence: string;
  status: 'confirmed' | 'review' | 'conflict';
  note?: string;
}

export interface EntityPlan {
  table: string;
  className: string;
  packageName: string;
  status: PlanStatus;
  reasons: { code: string; message: string }[];
  fields: FieldPlan[];
  idType: string;
  composite?: { className: string; fields: FieldPlan[] };
  generation: 'IDENTITY' | 'ASSIGNED' | 'REVIEW' | 'NONE';
  schemaSource: 'target-ddl' | 'manual' | 'none';
  existing?: { className: string; file: string; decision: 'reuse' | 'conflict'; detail: string };
  usedBy: string[];
  /** DDL 이 없을 때 SQL·resultMap 에서 모은 컬럼 후보 (확정 아님) */
  columnCandidates: string[];
}

export interface MethodParam {
  name: string;
  type: string;
  /** 원래 MyBatis 바인딩 이름 */
  binding: string;
}

export interface MethodPlan {
  uid: string;
  sqlId: string;
  file: string;
  line: number;
  category: SqlStructure['category'];
  structureReasons: string[];
  decision: Decision;
  status: PlanStatus;
  reasons: { code: string; message: string }[];
  table?: string;
  entityClass?: string;
  repositoryClass?: string;
  methodName?: string;
  returnType?: string;
  params: MethodParam[];
  /** 상속 예약 메서드(findById 등) — crud 노출이면 선언하지 않는다 */
  reserved: boolean;
  /** Repository 에 선언해야 하는지 */
  declare: boolean;
  jpql?: string;
  preconditions: string[];
  callers: string[];
  /** 같은 메서드로 합쳐진 다른 SQL */
  mergedWith: string[];
}

export interface JpaPlan {
  planId: string;
  inputHash: string;
  ruleVersion: string;
  target: JpaTarget & { jpaPackageEffective: 'jakarta' | 'javax'; packageConfirmed: boolean };
  entities: EntityPlan[];
  methods: MethodPlan[];
  summary: { sql: number; auto: number; review: number; blocked: number; needsSchema: number; entities: number; repositories: number; newMethods: number; reservedMappings: number };
}

const JAVA_RESERVED = new Set('abstract assert boolean break byte case catch char class const continue default do double else enum extends final finally float for goto if implements import instanceof int interface long native new package private protected public return short static strictfp super switch synchronized this throw throws transient try void volatile while true false null record var yield'.split(' '));

export function toCamel(column: string): string {
  const parts = column.toLowerCase().split(/[_\s]+/).filter(Boolean);
  let name = parts.map((p, i) => (i === 0 ? p : p[0].toUpperCase() + p.slice(1))).join('');
  if (/^\d/.test(name)) name = `c${name}`;
  if (JAVA_RESERVED.has(name)) name = `${name}Value`;
  return name;
}

export function toPascal(name: string): string {
  const c = toCamel(name);
  return c[0].toUpperCase() + c.slice(1);
}

const cap = (s: string) => s[0].toUpperCase() + s.slice(1);

function canon(value: unknown): string {
  return JSON.stringify(value, (_k, v) => (v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, (v as Record<string, unknown>)[k]])) : v));
}

export function planInputHash(input: JpaPlanInput): string {
  return createHash('sha256').update(canon({ rule: JPA_RULE_VERSION, input })).digest('hex').slice(0, 32);
}

const boolLiteral = (lit: string) => (/^(1|TRUE)$/i.test(lit) ? true : /^(0|FALSE)$/i.test(lit) ? false : undefined);

function tableOf(s: SqlStructure): string | undefined {
  const names = [...new Set(s.tables.filter((t) => t.name !== 'DUAL').map((t) => t.name))];
  return names.length === 1 ? names[0] : undefined;
}

/** DDL·수동 매핑 → 엔티티 계획 */
function planEntity(table: string, input: JpaPlanInput, pkg: string, usedBy: string[], candidates: string[]): EntityPlan {
  const target = input.targetDdl.find((t) => t.name === table);
  const manual = input.manualMappings?.find((m) => m.table.toUpperCase() === table);
  const source = input.sourceDdl.find((t) => t.name === table);
  const className = toPascal(table);
  const plan: EntityPlan = {
    table,
    className,
    packageName: pkg,
    status: 'READY',
    reasons: [],
    fields: [],
    idType: 'Object',
    generation: 'NONE',
    schemaSource: target ? 'target-ddl' : manual ? 'manual' : 'none',
    usedBy,
    columnCandidates: candidates,
  };
  const ddl: { columns: DdlColumn[]; primaryKey: string[]; dialect: DdlDialect; file: string } | undefined = target
    ? { columns: target.columns, primaryKey: target.primaryKey, dialect: target.dialect === 'unknown' ? 'mysql' : target.dialect, file: target.file }
    : manual
      ? {
          columns: manual.columns.map((c, i) => ({ name: c.name.toUpperCase(), type: c.type.toUpperCase(), length: c.length, precision: c.precision, scale: c.scale, nullable: c.nullable, autoIncrement: !!c.autoIncrement, line: i + 1 })),
          primaryKey: manual.primaryKey.map((p) => p.toUpperCase()),
          dialect: 'mysql',
          file: `수동 확인(${manual.confirmedBy})`,
        }
      : undefined;
  if (!ddl) {
    plan.status = 'NEEDS_SCHEMA';
    plan.reasons.push({ code: 'NEEDS_SCHEMA', message: `대상 DDL 또는 수동 매핑이 없습니다 — ${table} 의 전체 컬럼·PK·키 생성 전략을 확인해 주세요. SELECT * 나 컬럼명(ID)만으로 PK·컬럼을 정하지 않습니다.` });
    if (source) plan.reasons.push({ code: 'SOURCE_DDL_ONLY', message: `원본(Oracle) DDL 만 있습니다(${source.file}:${source.line}) — 대상 매핑이 확정돼야 생성합니다.` });
    return plan;
  }
  if (ddl.primaryKey.length === 0) {
    plan.status = 'BLOCKED';
    plan.reasons.push({ code: 'MISSING_PK', message: `${table} 에 PRIMARY KEY 가 없습니다 — 식별자를 임의로 만들지 않으므로 Entity 생성을 차단합니다. 매핑표와 검토용 초안만 제공합니다.` });
  }
  const names = new Map<string, string>();
  for (const col of ddl.columns) {
    const t = javaTypeFor(col, ddl.dialect);
    let property = toCamel(col.name);
    if (names.has(property)) {
      plan.reasons.push({ code: 'NAME_COLLISION', message: `컬럼 ${col.name} 과 ${names.get(property)} 가 같은 속성명 ${property} 로 변환됩니다 — 매핑표에서 이름을 정해 주세요.` });
      property = `${property}${ddl.columns.indexOf(col)}`;
    }
    names.set(property, col.name);
    const f: FieldPlan = {
      column: col.name,
      property,
      javaType: t.javaType,
      imports: t.imports,
      nullable: col.nullable,
      length: ['String'].includes(t.javaType) ? col.length : undefined,
      precision: t.javaType === 'BigDecimal' ? col.precision : undefined,
      scale: t.javaType === 'BigDecimal' ? col.scale : undefined,
      id: ddl.primaryKey.includes(col.name),
      generated: false,
      evidence: `${ddl.file}:${col.line}`,
      status: t.status,
      note: t.reason,
    };
    // 원본 DDL 과 비교 (정밀도·누락)
    const sc = source?.columns.find((c) => c.name === col.name);
    if (source && !sc) f.note = [f.note, `원본 ${source.file} 에 없는 컬럼`].filter(Boolean).join('; ');
    if (sc && sc.precision !== undefined && col.precision !== undefined && (sc.precision !== col.precision || (sc.scale ?? 0) !== (col.scale ?? 0))) {
      f.status = 'conflict';
      f.note = [f.note, `정밀도 차이: 원본 ${sc.type}(${sc.precision},${sc.scale ?? 0}) ↔ 대상 ${col.type}(${col.precision},${col.scale ?? 0})`].filter(Boolean).join('; ');
    }
    if (sc && sc.type === 'DATE' && col.type === 'DATE') {
      f.status = 'conflict';
      f.note = [f.note, '원본 Oracle DATE(시분초 포함) → 대상 DATE(날짜만) — 시간 손실 위험'].filter(Boolean).join('; ');
    }
    plan.fields.push(f);
  }
  if (source) {
    for (const sc of source.columns) if (!ddl.columns.some((c) => c.name === sc.name)) plan.reasons.push({ code: 'TARGET_COLUMN_MISSING', message: `원본 컬럼 ${sc.name} 이 대상 DDL 에 없습니다 (${source.file}:${sc.line})` });
  }
  const ids = plan.fields.filter((f) => f.id);
  if (ids.length === 1) {
    plan.idType = ids[0].javaType;
    const col = ddl.columns.find((c) => c.name === ids[0].column)!;
    if (col.autoIncrement || col.identity) {
      plan.generation = 'IDENTITY';
      ids[0].generated = true;
    } else {
      plan.generation = 'ASSIGNED';
      const seqHint = input.statements.some((s) => s.hasSelectKey && tableOf(analyzeSql(s.sql)) === table);
      if (seqHint || (source && input.sourceDdl.length)) {
        plan.reasons.push({ code: 'KEY_POLICY', message: `${table}.${ids[0].column} 는 대상에서 AUTO_INCREMENT 가 아닙니다${seqHint ? ' — 원본 selectKey/시퀀스 채번 정책을 대상에서 어떻게 할지 확인' : ''}. IDENTITY 를 자동 지정하지 않습니다.` });
      }
    }
  } else if (ids.length > 1) {
    plan.idType = `${className}Id`;
    plan.composite = { className: `${className}Id`, fields: ids };
    if (ids.some((f) => ddl.columns.find((c) => c.name === f.column)?.autoIncrement)) {
      plan.generation = 'REVIEW';
      plan.reasons.push({ code: 'COMPOSITE_GENERATED', message: '복합키 일부 자동 생성 — 검토 필요' });
    }
  }
  if (plan.status === 'READY' && plan.fields.some((f) => f.status !== 'confirmed')) {
    plan.status = 'REVIEW';
    plan.reasons.push({ code: 'TYPE_CONFLICT', message: `확인이 필요한 필드: ${plan.fields.filter((f) => f.status !== 'confirmed').map((f) => `${f.column}(${f.note ?? f.status})`).join(', ')}` });
  }
  if (plan.reasons.some((r) => r.code === 'NAME_COLLISION') && plan.status === 'READY') plan.status = 'REVIEW';
  // 기존 Entity 대조 — 기존 파일은 바꾸지 않는다
  const existing = input.existingEntities?.find((e) => e.table.toUpperCase() === table) ?? input.existingEntities?.find((e) => e.className === className);
  if (existing) {
    const same = existing.table.toUpperCase() === table && existing.columns.length === plan.fields.length && plan.fields.every((f) => existing.columns.map((c) => c.toUpperCase()).includes(f.column));
    plan.existing = {
      className: existing.className,
      file: existing.file,
      decision: same ? 'reuse' : 'conflict',
      detail: same ? '물리 테이블·컬럼이 같아 기존 클래스를 재사용합니다 (새 파일 생성 안 함)' : existing.table.toUpperCase() !== table ? `같은 이름 ${existing.className} 이 다른 테이블(${existing.table})에 매핑돼 있습니다` : `기존 ${existing.className} 와 컬럼 구성이 다릅니다 — 충돌 검토`,
    };
    if (!same) {
      plan.status = plan.status === 'BLOCKED' ? 'BLOCKED' : 'REVIEW';
      plan.reasons.push({ code: 'EXISTING_ENTITY_CONFLICT', message: plan.existing.detail + ' — 기존 파일을 덮어쓰지 않습니다' });
    } else plan.className = existing.className;
  }
  return plan;
}

function containsAll(a: string[], b: string[]) {
  return b.every((x) => a.includes(x));
}

function reason(code: string, message: string) {
  return { code, message };
}

/** SQL 한 건의 메서드 결정 */
function planMethod(st: JpaStatementInput, s: SqlStructure, entity: EntityPlan | undefined, repoClass: string | undefined, exposure: JpaTarget['repositoryExposure']): MethodPlan {
  const m: MethodPlan = {
    uid: st.uid,
    sqlId: st.key,
    file: st.file,
    line: st.line,
    category: s.category,
    structureReasons: s.reasons,
    decision: 'NONE',
    status: 'REVIEW',
    reasons: [],
    table: tableOf(s),
    entityClass: entity?.className,
    repositoryClass: repoClass,
    params: [],
    reserved: false,
    declare: true,
    preconditions: [],
    callers: st.callers ?? [],
    mergedWith: [],
  };
  if (st.variant && st.variant !== 'active') {
    m.status = 'BLOCKED';
    m.reasons.push(reason(st.variant === 'conflict' ? 'VARIANT_CONFLICT' : 'VARIANT_INACTIVE', `실행 뷰에서 선택되지 않은 변형입니다 (${st.variantReason ?? st.variant}) — 검증된 활성 SQL 만 생성합니다`));
    return m;
  }
  if (s.category === 'UNRESOLVED') {
    m.status = 'BLOCKED';
    if (s.reasons.includes('DYNAMIC_IDENTIFIER')) m.reasons.push(reason('DYNAMIC_IDENTIFIER', '동적 테이블명(${...}) — 런타임 문자열 치환은 자동 변환을 차단합니다'));
    if (s.reasons.includes('DB_LINK')) m.reasons.push(reason('DB_LINK', 'DB 링크 참조 — 대상 불명'));
    if (s.reasons.includes('INCLUDE_UNRESOLVED')) m.reasons.push(reason(st.unresolvedIncludes.some((x) => /cycle|순환/i.test(x)) ? 'INCLUDE_CYCLE' : 'INCLUDE_UNRESOLVED', `include 를 펼치지 못했습니다: ${st.unresolvedIncludes.join(', ')} (누락·순환 — 이 SQL 만 보류)`));
    if (s.reasons.includes('INCLUDE_CONFLICT')) m.reasons.push(reason('INCLUDE_CONFLICT', `본문이 다른 sql 조각 충돌: ${st.unresolvedIncludes.join(', ')}`));
    return m;
  }
  if (s.category === 'UNSUPPORTED') {
    m.decision = 'J11';
    m.status = 'REVIEW';
    m.reasons.push(reason(s.reasons.includes('MERGE') ? 'MERGE' : s.reasons.includes('PROCEDURE') ? 'PROCEDURE' : s.reasons.includes('DUAL_ONLY') ? 'DUAL_ONLY' : 'UNSUPPORTED', '기존 검토 경로(전환 설계서)로 남깁니다 — 기존 Mapper 유지 후보'));
    return m;
  }
  if (s.category === 'MULTI_SOURCE') {
    m.decision = 'J11';
    m.status = 'REVIEW';
    m.reasons.push(reason('MULTI_SOURCE', `다중 참조(${s.reasons.filter((r) => ['JOIN', 'COMMA_JOIN', 'SELF_JOIN', 'SUBQUERY_OTHER_TABLE', 'INSERT_SELECT', 'INLINE_VIEW', 'SET_OPERATION'].includes(r)).join(', ')}) — 자동 메서드 제외. QueryDSL·수동 JPQL·기존 Mapper 유지 중 선택`));
    return m;
  }
  if (st.kind !== 'select') {
    m.decision = st.kind === 'insert' ? 'J09' : 'J10';
    m.status = 'REVIEW';
    m.reasons.push(reason('UNSAFE_WRITE', `${st.kind.toUpperCase()} — 신규 판정·키 생성·영향 행 수·WHERE 보호 조건·flush 시점을 검증하기 전에는 save/delete 로 자동 전환하지 않습니다`));
    const where = s.where ?? [];
    const guards = where.filter((p) => !entity?.fields.find((f) => f.column === p.column)?.id);
    if (guards.length) m.preconditions.push(`보존할 WHERE 조건: ${guards.map((g) => (g.kind === 'eqParam' ? `${g.column} = #{${g.param}}` : g.kind === 'eqLiteral' ? `${g.column} = ${g.literalKind === 'string' ? `'${g.literal}'` : g.literal}` : `${g.column} IS ${g.negated ? 'NOT ' : ''}NULL`)).join(' AND ')}`);
    if (!s.hasWhere && st.kind !== 'insert') m.preconditions.push('WHERE 없음 — 전체 행 대상 (일괄 변경)');
    if (st.kind === 'update' && s.writeColumns.some((c) => /^(DEL|DELETE|DELETED|DEL_YN|USE_YN|STATUS|STAT_CD)$/i.test(c))) m.preconditions.push(`논리 삭제·상태 변경 가능성: SET ${s.writeColumns.join(', ')} — 물리 delete 로 바꾸지 않음`);
    if (st.callerReturnType && /^(int|Integer|long|Long)$/.test(st.callerReturnType)) m.preconditions.push(`호출부가 영향 행 수(${st.callerReturnType})를 사용합니다 — JPA save() 는 행 수를 돌려주지 않음`);
    if (st.hasSelectKey) m.preconditions.push('selectKey 채번 — 대상 키 생성 정책 확인');
    if (st.kind === 'insert') {
      const gen = entity?.generation;
      m.reasons.push(reason('PERSIST_MERGE_UNVERIFIED', gen === 'IDENTITY' ? 'DB 생성 키(IDENTITY) — persist 후 생성 키 전달·반환 계약 확인 전 쓰기 전환 보류' : '할당 ID·version 근거 없음 — save() 가 merge 로 동작할 수 있어 신규 판정(Persistable·@Version) 확인 전 쓰기 전환 보류'));
    } else {
      const pkCols = entity?.fields.filter((f) => f.id).map((f) => f.column) ?? [];
      const pkCovered = pkCols.length > 0 && pkCols.every((c) => where.some((p) => p.kind === 'eqParam' && p.column === c));
      if (!pkCovered) m.reasons.push(reason('BULK_WRITE', 'PK 단건이 아닌 일괄 수정·삭제 — @Modifying 쿼리 후 같은 트랜잭션에서 Entity 를 다시 읽으면 영속성 컨텍스트의 이전 값이 보일 수 있음. 영향 행 수·clearAutomatically/flushAutomatically 비교 필요'));
    }
    return m;
  }
  // SELECT
  if (!entity || !m.table) {
    m.status = 'NEEDS_SCHEMA';
    m.reasons.push(reason('NEEDS_SCHEMA', '대상 테이블 구조가 확인되지 않았습니다'));
    return m;
  }
  if (entity.status === 'NEEDS_SCHEMA' || entity.status === 'BLOCKED') {
    m.status = entity.status;
    m.reasons.push(reason(entity.status === 'BLOCKED' ? entity.reasons[0]?.code ?? 'BLOCKED' : 'NEEDS_SCHEMA', `Entity ${entity.className}: ${entity.reasons[0]?.message ?? entity.status}`));
    return m;
  }
  if (s.reasons.includes('DYNAMIC_SQL') || s.reasons.includes('DOLLAR_SUBSTITUTION')) {
    m.decision = 'J07';
    m.status = 'REVIEW';
    m.reasons.push(reason(s.reasons.includes('DOLLAR_SUBSTITUTION') ? 'DOLLAR_SUBSTITUTION' : 'DYNAMIC_SQL', '동적 조건(if·choose·foreach) 또는 ${} 치환 — 모든 분기·빈 조건·전체 조회 방지를 확인한 뒤 Specification/fragment 로 검토'));
    return m;
  }
  const fieldOf = (col: string) => entity.fields.find((f) => f.column === col);
  const all = entity.fields.map((f) => f.column);
  const pk = entity.fields.filter((f) => f.id).map((f) => f.column);
  // 반환 컬럼: 전체 Entity 인가
  const star = s.columns.some((c) => c.star);
  const selected = s.columns.map((c) => c.column).filter((c): c is string => !!c);
  const aliased = s.columns.some((c) => c.alias && c.column && c.alias !== c.column);
  const fullRow = star || (selected.length === s.columns.length && !aliased && containsAll(selected, all) && containsAll(all, selected));
  if (s.aggregate && s.columns.length === 1 && s.aggregate.fn === 'COUNT') {
    m.decision = 'J08';
    m.status = 'REVIEW';
    m.reasons.push(reason('AGGREGATE', `COUNT${s.aggregate.star ? '(*)' : '(컬럼)'} — countBy 후보. ${s.aggregate.star ? '' : 'NULL 제외 COUNT 와 구분 필요. '}반환형(int→long)과 DISTINCT·GROUP BY 의미 확인`));
    if (s.where) m.methodName = `countBy${s.where.map((p) => cap(fieldOf(p.column)?.property ?? toCamel(p.column))).join('And')}`;
    return m;
  }
  const complex = s.reasons.filter((r) => ['COMPLEX_WHERE', 'COMPLEX_ORDER', 'GROUP_BY', 'HAVING', 'SET_OPERATION', 'ANALYTIC', 'HIERARCHICAL', 'CTE', 'SUBQUERY', 'SUBQUERY_SAME_TABLE', 'LOCK', 'ROWNUM', 'AGGREGATE', 'DISTINCT'].includes(r));
  if (complex.length) {
    m.decision = complex.some((r) => ['ROWNUM', 'GROUP_BY'].includes(r)) ? 'J08' : 'J06';
    m.status = 'REVIEW';
    m.reasons.push(reason('COMPLEX_SINGLE', `단일 테이블이지만 복잡한 구조(${complex.join(', ')}) — 초기 자동 변환 제외`));
    return m;
  }
  if (!fullRow) {
    m.decision = 'J05';
    m.status = 'REVIEW';
    m.reasons.push(reason('PARTIAL_SELECT', `일부 컬럼·별칭·계산식(${s.columns.map((c) => c.alias ?? c.expr).join(', ')}) — 전체 Entity 반환으로 바꾸지 않고 Projection/DTO 후보로 검토`));
    return m;
  }
  const where = s.where ?? [];
  for (const p of where) {
    if (!fieldOf(p.column)) {
      m.status = 'REVIEW';
      m.decision = 'J06';
      m.reasons.push(reason('UNKNOWN_COLUMN', `WHERE 컬럼 ${p.column} 이 Entity 에 없습니다`));
      return m;
    }
  }
  for (const o of s.orderBy ?? []) {
    if (!fieldOf(o.column)) {
      m.status = 'REVIEW';
      m.decision = 'J06';
      m.reasons.push(reason('UNKNOWN_COLUMN', `ORDER BY 컬럼 ${o.column} 이 Entity 에 없습니다`));
      return m;
    }
  }
  // 파생 메서드 조각
  const parts: string[] = [];
  for (const p of where) {
    const f = fieldOf(p.column)!;
    if (p.kind === 'eqParam') {
      parts.push(cap(f.property));
      m.params.push({ name: p.param.split('.').pop()!, type: f.javaType, binding: p.param });
      m.preconditions.push(`${p.param}: 파생 쿼리는 null 인자를 IS NULL 로 바꿀 수 있습니다 — 기존 진입점이 null 을 거절하는지 확인`);
      if (f.javaType === 'String') m.preconditions.push(`${p.param}: Oracle 은 빈 문자열을 NULL 로 취급 — MySQL 과 비교 결과 확인`);
    } else if (p.kind === 'eqLiteral') {
      const b = boolLiteral(p.literal);
      if (f.javaType === 'Boolean' && b !== undefined) parts.push(`${cap(f.property)}${b ? 'True' : 'False'}`);
      else {
        m.decision = 'J06';
        m.status = 'REVIEW';
        m.reasons.push(reason('LITERAL_CONDITION', `상수 조건 ${p.column} = ${p.literal} (${f.javaType}) — 파생 메서드로 표현하지 않고 JPQL 후보로 검토`));
        return m;
      }
    } else {
      parts.push(`${cap(f.property)}${p.negated ? 'IsNotNull' : 'IsNull'}`);
    }
  }
  const order = (s.orderBy ?? []).map((o) => `${cap(fieldOf(o.column)!.property)}${o.dir === 'DESC' ? 'Desc' : 'Asc'}`).join('');
  const eqCols = where.filter((p) => p.kind === 'eqParam').map((p) => p.column);
  const coversPk = pk.length > 0 && containsAll(eqCols, pk);
  const exactPk = coversPk && where.length === pk.length && where.every((p) => p.kind === 'eqParam' && pk.includes(p.column));
  const idProp = entity.fields.find((f) => f.property === 'id' && !f.id);
  const listLike = st.callerReturnType ? /^(List|Collection|Set|Iterable)\b/.test(st.callerReturnType) : false;
  const unique = coversPk;

  if (exactPk && !order) {
    m.decision = 'J01';
    m.status = 'READY';
    m.methodName = 'findById';
    m.reserved = true;
    m.declare = exposure === 'minimal';
    const idT = entity.composite ? entity.composite.className : entity.idType;
    m.returnType = `Optional<${entity.className}>`;
    m.params = entity.composite ? [{ name: 'id', type: idT, binding: pk.map((c) => fieldOf(c)!.property).join('+') }] : [{ name: 'id', type: idT, binding: m.params[0]?.binding ?? 'id' }];
    m.preconditions.push(`원래 호출부가 단건 null 반환이면 findById(id).orElse(null) 과 기존 VO 변환을 호출부 어댑터에서 처리 (Entity 를 API 응답으로 직접 노출하지 않음)`);
    if (listLike) m.preconditions.push('호출부 반환형이 목록입니다 — 단건 계약과 다름');
    return m;
  }
  if (idProp && where.some((p) => p.column === idProp.column)) {
    // J03: 예약 메서드 findById 는 식별자 대상 — 일반 id 필드는 명시 JPQL
    m.decision = 'J03';
    m.status = 'READY';
    m.methodName = `find${entity.className}By${where.map((p) => cap(fieldOf(p.column)!.property)).join('And')}${order ? `OrderBy${order}` : ''}`;
    m.jpql = `select e from ${entity.className} e where ${where.map((p) => `e.${fieldOf(p.column)!.property} = :${(p as { param?: string }).param?.split('.').pop() ?? fieldOf(p.column)!.property}`).join(' and ')}${(s.orderBy ?? []).length ? ` order by ${(s.orderBy ?? []).map((o) => `e.${fieldOf(o.column)!.property} ${o.dir.toLowerCase()}`).join(', ')}` : ''}`;
    m.returnType = coversPk ? `Optional<${entity.className}>` : `List<${entity.className}>`;
    m.reasons.push(reason('ID_PROPERTY_NOT_PK', `일반 속성 id(${idProp.column})와 PK(${pk.join(',')})가 다릅니다 — 예약 메서드 findById 를 쓰지 않음`));
    return m;
  }
  if (where.length === 0 && !order) {
    m.decision = 'J08';
    m.status = 'REVIEW';
    m.reasons.push(reason('FULL_SCAN', '조건 없는 전체 조회 — 페이지·건수 계약 확인'));
    return m;
  }
  m.decision = coversPk ? 'J02' : 'J04';
  m.methodName = `findBy${parts.join('And')}${order ? `OrderBy${order}` : ''}`;
  if (coversPk || unique) {
    m.returnType = `Optional<${entity.className}>`;
    if (coversPk && where.length > pk.length) m.preconditions.push(`PK 와 함께 다른 조건(${where.filter((p) => !pk.includes(p.column)).map((p) => p.column).join(', ')})을 보존합니다 — findById 후 애플리케이션에서 거르는 우회 금지`);
  } else {
    // 단건 계약 근거 없으면 findFirst 를 만들지 않는다
    if (st.callerReturnType && !listLike && !/^(void)$/.test(st.callerReturnType)) {
      m.status = 'REVIEW';
      m.returnType = `List<${entity.className}>`;
      m.reasons.push(reason('SINGLE_CONTRACT_UNKNOWN', `호출부 반환형 ${st.callerReturnType} 은 단건이지만 PK·유일 제약 근거가 없습니다 — findFirst 를 자동 생성하지 않음`));
      return m;
    }
    m.returnType = `List<${entity.className}>`;
    if (!order) m.preconditions.push('정렬 없는 목록 — 원본과 행 순서가 다를 수 있음 (비교 시 정렬 기준 확인)');
  }
  m.status = 'READY';
  return m;
}

export function buildJpaPlan(input: JpaPlanInput): JpaPlan {
  const inputHash = planInputHash(input);
  const jpaPackageEffective = input.target.jpaPackage ?? 'jakarta';
  const basePackage = input.target.basePackage ?? 'example.migration';
  const structures = new Map(input.statements.map((st) => [st.uid, analyzeSql(st.sql, { unresolvedIncludes: st.unresolvedIncludes, dynamicTags: st.dynamicTags, callable: st.callable })]));

  // 단일 테이블 SQL 이 참조하는 테이블별 Entity 1개
  const tablesUsed = new Map<string, string[]>();
  const candidates = new Map<string, Set<string>>();
  for (const st of input.statements) {
    const s = structures.get(st.uid)!;
    const t = tableOf(s);
    if (!t || s.category === 'MULTI_SOURCE' || s.category === 'UNRESOLVED') continue;
    tablesUsed.set(t, [...(tablesUsed.get(t) ?? []), st.uid]);
    const set = candidates.get(t) ?? new Set<string>();
    for (const c of s.columns) if (c.column) set.add(c.column);
    for (const c of s.writeColumns) set.add(c);
    for (const p of s.where ?? []) set.add(p.column);
    if (st.resultMap) {
      const rm = input.resultMaps?.find((r) => r.key === st.resultMap || r.key.endsWith(`.${st.resultMap}`));
      for (const mp of rm?.mappings ?? []) if (mp.column) set.add(mp.column.toUpperCase());
    }
    candidates.set(t, set);
  }
  const entities = [...tablesUsed.keys()].sort().map((t) => planEntity(t, input, `${basePackage}.${toCamel(t).toLowerCase()}`, tablesUsed.get(t)!, [...(candidates.get(t) ?? [])].sort()));
  const entityByTable = new Map(entities.map((e) => [e.table, e]));

  const methods: MethodPlan[] = [];
  for (const st of input.statements) {
    const s = structures.get(st.uid)!;
    const t = tableOf(s);
    const e = t ? entityByTable.get(t) : undefined;
    methods.push(planMethod(st, s, e, e ? `${e.className}Repository` : undefined, input.target.repositoryExposure));
  }

  // 같은 Repository 안 메서드 충돌·병합
  const byRepo = new Map<string, MethodPlan[]>();
  for (const m of methods) if (m.status === 'READY' && m.repositoryClass && m.methodName) byRepo.set(m.repositoryClass, [...(byRepo.get(m.repositoryClass) ?? []), m]);
  for (const list of byRepo.values()) {
    const bySig = new Map<string, MethodPlan>();
    for (const m of list) {
      const sig = `${m.methodName}(${m.params.map((p) => p.type).join(',')})`;
      const prev = bySig.get(sig);
      if (!prev) {
        bySig.set(sig, m);
        continue;
      }
      if (prev.returnType === m.returnType && (prev.jpql ?? '') === (m.jpql ?? '')) {
        // 같은 SQL 의미·반환 계약 → 한 메서드로 합치고 사용처 역참조
        prev.mergedWith.push(m.uid);
        prev.callers = [...new Set([...prev.callers, ...m.callers])];
        m.declare = false;
        m.mergedWith.push(prev.uid);
      } else {
        m.status = 'REVIEW';
        m.reasons.push(reason('METHOD_COLLISION', `${sig} 가 ${prev.uid} 와 반환형·조건이 다릅니다 (${prev.returnType} ↔ ${m.returnType})`));
      }
    }
  }

  const ready = methods.filter((m) => m.status === 'READY');
  const exportableEntities = entities.filter((e) => e.status === 'READY' && e.existing?.decision !== 'reuse');
  const repos = new Set(ready.map((m) => m.repositoryClass));
  const planId = createHash('sha256').update(`${inputHash}|plan`).digest('hex').slice(0, 20);
  return {
    planId,
    inputHash,
    ruleVersion: JPA_RULE_VERSION,
    target: { ...input.target, jpaPackageEffective, packageConfirmed: !!input.target.basePackage && !!input.target.jpaPackage },
    entities,
    methods,
    summary: {
      sql: methods.length,
      auto: ready.length,
      review: methods.filter((m) => m.status === 'REVIEW').length,
      blocked: methods.filter((m) => m.status === 'BLOCKED').length,
      needsSchema: methods.filter((m) => m.status === 'NEEDS_SCHEMA').length,
      entities: exportableEntities.length,
      repositories: repos.size,
      newMethods: ready.filter((m) => !m.reserved && m.declare).length,
      reservedMappings: ready.filter((m) => m.reserved).length,
    },
  };
}

export type { Predicate };
