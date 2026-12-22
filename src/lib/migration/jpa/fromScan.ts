/**
 * 스캔 결과(MyBatis SQL)를 단일 테이블 여부로 판정하고 JPA Repository 메서드를 보여 준다.
 * - 스캔 루트 안의 DDL(*.sql)이 있으면 Phase 4 계획기(buildJpaPlan)의 확정 결과를 쓴다.
 * - DDL 이 없어 계획기가 NEEDS_SCHEMA 로 멈춘 단일 테이블 SQL 은 SQL 구조만으로 "후보" 메서드를 만든다.
 *   후보는 타입·PK·유일 제약을 확인하지 않았으므로 완료로 표시하지 않는다.
 * 레거시 폴더는 읽기만 한다.
 */
import { readFile, readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import type { ScanResult } from '../../scanner/types';
import { decodeSource } from '../../scanner';
import { inputFromScan } from './analyze';
import { parseDdl, type DdlTable } from './ddl';
import { buildJpaPlan, toCamel, toPascal, type MethodPlan, type JpaStatementInput } from './planner';
import { analyzeSql, type SqlStructure } from './sqlStructure';

export type JpaViewLabel = 'AUTO' | 'CANDIDATE' | 'REVIEW' | 'KEEP';

export const JPA_VIEW_LABEL: Record<JpaViewLabel, string> = {
  AUTO: 'JPA 자동 변환',
  CANDIDATE: 'JPA 후보 · 스키마 확인 필요',
  REVIEW: 'JPA 검토',
  KEEP: 'MyBatis 유지',
};

export interface JpaParamView {
  name: string;
  /** 확인된 Java 타입. 스키마 없이 만든 후보는 undefined */
  type?: string;
  binding: string;
}

export interface JpaStatementView {
  uid: string;
  sqlId: string;
  singleTable: boolean;
  table?: string;
  tables: string[];
  label: JpaViewLabel;
  entityClass?: string;
  repositoryClass?: string;
  methodName?: string;
  returnType?: string;
  params: JpaParamView[];
  /** 저장소에 선언할 시그니처 (예: List<TbCode> findByCodeGroup(String codeGroup)) */
  signature?: string;
  /** @Query 가 필요한 경우 */
  jpql?: string;
  /** @Modifying 등 붙여야 할 어노테이션 */
  annotations: string[];
  /** 계획기 결정 코드 (J01..J11) */
  decision: string;
  /** 스키마 없이 SQL 구조만으로 만든 후보인가 */
  inferred: boolean;
  reasons: string[];
  preconditions: string[];
}

export interface JpaScanView {
  hasSchema: boolean;
  ddlFiles: string[];
  byUid: Map<string, JpaStatementView>;
  summary: { total: number; singleTable: number; auto: number; candidate: number; review: number; keep: number };
}

const SKIP_DIRS = new Set(['node_modules', '.git', '.svn', 'target', 'build', 'dist', 'out', '.idea', '.gradle', 'bin']);
const MAX_DDL_FILES = 200;
const MAX_DDL_BYTES = 2 * 1024 * 1024;

/** 스캔 루트 안의 CREATE TABLE 이 든 *.sql 을 읽는다 (읽기 전용, 개수·크기 제한) */
export async function loadRootDdl(root: string): Promise<{ targetDdl: DdlTable[]; sourceDdl: DdlTable[]; files: string[] }> {
  const out = { targetDdl: [] as DdlTable[], sourceDdl: [] as DdlTable[], files: [] as string[] };
  const found: string[] = [];
  const walk = async (dir: string, depth: number): Promise<void> => {
    if (depth > 12 || found.length >= MAX_DDL_FILES) return;
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (found.length >= MAX_DDL_FILES) return;
      if (e.isSymbolicLink()) continue;
      const full = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (!SKIP_DIRS.has(e.name) && !e.name.startsWith('.')) await walk(full, depth + 1);
      } else if (e.isFile() && /\.sql$/i.test(e.name)) found.push(full);
    }
  };
  await walk(root, 0);
  for (const f of found) {
    try {
      if ((await stat(f)).size > MAX_DDL_BYTES) continue;
      const text = decodeSource(await readFile(f));
      if (!/CREATE\s+TABLE/i.test(text)) continue;
      const rel = path.relative(root, f).split(path.sep).join('/');
      const oracle = /VARCHAR2|NUMBER\s*\(|NVARCHAR2/i.test(text);
      const parsed = parseDdl(text, rel, oracle ? 'oracle' : 'mysql');
      if (!parsed.tables.length) continue;
      (oracle ? out.sourceDdl : out.targetDdl).push(...parsed.tables);
      out.files.push(rel);
    } catch {
      /* 읽을 수 없는 파일은 건너뛴다 */
    }
  }
  return out;
}

const cap = (s: string) => (s ? s[0].toUpperCase() + s.slice(1) : s);
const leaf = (binding: string) => binding.split('.').pop() ?? binding;
/** MyBatis 바인딩 이름이 Java 식별자면 그대로 쓴다 (groupCd → groupCd) */
const paramName = (binding: string, column: string) => (/^[a-z][A-Za-z0-9]*$/.test(leaf(binding)) ? leaf(binding) : toCamel(column));
const LIST_RE = /^(List|Collection|Set|Iterable)\b/;
const COMPLEX = ['COMPLEX_WHERE', 'COMPLEX_ORDER', 'GROUP_BY', 'HAVING', 'SET_OPERATION', 'ANALYTIC', 'HIERARCHICAL', 'CTE', 'SUBQUERY', 'SUBQUERY_SAME_TABLE', 'LOCK', 'ROWNUM', 'DISTINCT'];

function signatureOf(v: Pick<JpaStatementView, 'methodName' | 'returnType' | 'params'>): string | undefined {
  if (!v.methodName) return undefined;
  const ps = v.params.map((p) => `${p.type ?? '타입확인'} ${p.name}`).join(', ');
  return `${v.returnType ?? 'void'} ${v.methodName}(${ps})`;
}

/** 스키마 없이 SQL 구조만으로 만드는 후보 메서드. 확정하지 못하면 methodName 없이 사유만 남긴다 */
export function inferCandidate(st: Pick<JpaStatementInput, 'kind' | 'callerReturnType'>, s: SqlStructure, table: string): Pick<JpaStatementView, 'entityClass' | 'repositoryClass' | 'methodName' | 'returnType' | 'params' | 'jpql' | 'annotations' | 'reasons' | 'preconditions' | 'label'> {
  const entity = toPascal(table);
  const r: ReturnType<typeof inferCandidate> = {
    entityClass: entity,
    repositoryClass: `${entity}Repository`,
    params: [],
    annotations: [],
    reasons: [],
    preconditions: ['DDL 이 없어 컬럼 타입·PK·유일 제약을 확인하지 못했습니다 — 대상 DDL 을 넣으면 확정 판정으로 바뀝니다'],
    label: 'CANDIDATE',
  };
  if (s.reasons.includes('DYNAMIC_SQL') || s.reasons.includes('DOLLAR_SUBSTITUTION')) {
    r.label = 'REVIEW';
    r.reasons.push('동적 조건(if·choose·foreach) 또는 ${} 치환 — Specification/QueryDSL 또는 분기별 메서드로 검토');
    return r;
  }
  const where = s.where;
  const props = (cols: string[]) => cols.map((c) => cap(toCamel(c)));
  const predParts = (ps: NonNullable<SqlStructure['where']>): string[] | null => {
    const parts: string[] = [];
    for (const p of ps) {
      if (p.kind === 'eqParam') {
        parts.push(cap(toCamel(p.column)));
        r.params.push({ name: paramName(p.param, p.column), binding: p.param });
      } else if (p.kind === 'isNull') parts.push(`${cap(toCamel(p.column))}${p.negated ? 'IsNotNull' : 'IsNull'}`);
      else return null;
    }
    return parts;
  };

  if (st.kind === 'insert') {
    r.label = 'REVIEW';
    r.methodName = 'save';
    r.returnType = entity;
    r.params = [{ name: 'entity', type: entity, binding: s.writeColumns.join(',') || 'entity' }];
    r.reasons.push('INSERT — 상속 메서드 save() 후보. 키 생성(시퀀스·IDENTITY)과 신규 판정(persist/merge) 확인 전 자동 전환하지 않음');
    return r;
  }
  if (st.kind === 'delete' || st.kind === 'update') {
    r.label = 'REVIEW';
    if (!where) {
      r.reasons.push(`${st.kind.toUpperCase()} — WHERE 가 단순 AND 조건이 아니어서 메서드 이름으로 표현하지 않음`);
      return r;
    }
    if (st.kind === 'delete') {
      const parts = predParts(where);
      if (!parts || !parts.length) {
        r.params = [];
        r.reasons.push('DELETE — 조건 없음 또는 상수 조건 — 일괄 삭제는 자동 전환하지 않음');
        return r;
      }
      r.methodName = `deleteBy${parts.join('And')}`;
      r.returnType = 'long';
      r.annotations.push('@Modifying', '@Transactional');
      r.reasons.push('DELETE — 파생 삭제 메서드 후보. 영향 행 수·논리 삭제 여부 확인 필요');
      return r;
    }
    const parts = predParts(where);
    if (!parts) {
      r.params = [];
      r.reasons.push('UPDATE — 상수 조건 포함 — JPQL 로 검토');
      return r;
    }
    const setParams = s.writeColumns.map((c) => ({ name: toCamel(c), binding: c }));
    r.params = [...setParams, ...r.params];
    r.methodName = `update${props(s.writeColumns.slice(0, 2)).join('And')}${parts.length ? `By${parts.join('And')}` : ''}`;
    r.returnType = 'int';
    r.annotations.push('@Modifying', '@Query');
    r.jpql = `update ${entity} e set ${s.writeColumns.map((c) => `e.${toCamel(c)} = :${toCamel(c)}`).join(', ')}${where.length ? ` where ${where.map((p) => (p.kind === 'eqParam' ? `e.${toCamel(p.column)} = :${paramName(p.param, p.column)}` : p.kind === 'isNull' ? `e.${toCamel(p.column)} is ${p.negated ? 'not ' : ''}null` : `e.${toCamel(p.column)} = ${p.literal}`)).join(' and ')}` : ''}`;
    r.reasons.push('UPDATE — @Modifying @Query 후보 (또는 Entity 조회 후 변경 감지). 영향 행 수·영속성 컨텍스트 동기화 확인 필요');
    if (!s.hasWhere) r.preconditions.push('WHERE 없음 — 전체 행 대상 (일괄 변경)');
    return r;
  }
  // SELECT
  const complex = s.reasons.filter((x) => COMPLEX.includes(x));
  if (s.aggregate && s.columns.length === 1 && s.aggregate.fn === 'COUNT' && !complex.length) {
    const parts = where ? predParts(where) : null;
    if (where && parts) {
      r.methodName = parts.length ? `countBy${parts.join('And')}` : 'count';
      r.returnType = 'long';
      r.label = 'REVIEW';
      r.reasons.push(`COUNT — 파생 count 메서드 후보. 기존 반환형${st.callerReturnType ? `(${st.callerReturnType})` : ''}과 long 차이·NULL 제외 의미 확인`);
      return r;
    }
  }
  if (complex.length || s.aggregate) {
    r.label = 'REVIEW';
    r.params = [];
    r.reasons.push(`단일 테이블이지만 복잡한 구조(${[...complex, ...(s.aggregate ? ['AGGREGATE'] : [])].join(', ')}) — 메서드 이름 대신 @Query(JPQL/네이티브) 로 검토`);
    return r;
  }
  if (!where) {
    r.label = 'REVIEW';
    r.reasons.push('WHERE 가 단순 AND 조건이 아님(OR·함수·괄호) — @Query 로 검토');
    return r;
  }
  const parts = predParts(where);
  const order = (s.orderBy ?? []).map((o) => `${cap(toCamel(o.column))}${o.dir === 'DESC' ? 'Desc' : 'Asc'}`).join('');
  const star = s.columns.some((c) => c.star);
  const partial = !star && s.columns.length > 0;
  const target = partial ? `${entity}View` : entity;
  const single = !!st.callerReturnType && !LIST_RE.test(st.callerReturnType) && !/^void$/.test(st.callerReturnType);
  const computed = s.columns.filter((c) => !c.star && !c.column);
  if (computed.length) r.preconditions.push(`계산식 컬럼(${computed.map((c) => c.expr).join(', ')}) — JPQL 로 그대로 옮길 수 없음. 함수 이관 후 Projection/서비스 계산으로 대체`);
  if (!parts) {
    // 상수 조건은 메서드 이름으로 표현하지 않고 @Query 후보로 보여 준다
    r.label = 'REVIEW';
    r.params = [];
    const conds = where.map((p) => {
      const prop = toCamel(p.column);
      if (p.kind === 'eqParam') {
        const n = paramName(p.param, p.column);
        r.params.push({ name: n, binding: p.param });
        return `e.${prop} = :${n}`;
      }
      if (p.kind === 'isNull') return `e.${prop} is ${p.negated ? 'not ' : ''}null`;
      return `e.${prop} = ${p.literalKind === 'string' ? `'${p.literal}'` : p.literal}`;
    });
    const paramParts = where.filter((p) => p.kind === 'eqParam').map((p) => cap(toCamel(p.column)));
    r.methodName = `find${partial ? `${entity}View` : ''}${paramParts.length ? `By${paramParts.join('And')}` : 'All'}`;
    r.returnType = single ? `Optional<${target}>` : `List<${target}>`;
    r.annotations.push('@Query');
    const orderJpql = (s.orderBy ?? []).length ? ` order by ${(s.orderBy ?? []).map((o) => `e.${toCamel(o.column)} ${o.dir.toLowerCase()}`).join(', ')}` : '';
    r.jpql = `select e from ${entity} e where ${conds.join(' and ')}${orderJpql}`;
    r.reasons.push(`상수 조건(${where.filter((p) => p.kind === 'eqLiteral').map((p) => p.column).join(', ')}) 포함 — 파생 메서드 대신 @Query(JPQL) 후보`);
    if (partial) r.preconditions.push(`일부 컬럼 조회 — select 절을 Projection ${target} 생성자/인터페이스로 바꿔야 합니다`);
    return r;
  }
  if (!parts.length && !order) {
    r.methodName = 'findAll';
    r.returnType = `List<${target}>`;
    r.label = 'REVIEW';
    r.reasons.push('조건 없는 전체 조회 — 상속 메서드 findAll() 후보. 페이지·건수 계약 확인');
    return r;
  }
  const by = parts.length ? `By${parts.join('And')}${order ? `OrderBy${order}` : ''}` : `AllByOrderBy${order}`;
  r.methodName = partial ? `find${entity}View${by}` : `find${by}`;
  r.returnType = single ? `Optional<${target}>` : `List<${target}>`;
  r.reasons.push(`단일 테이블 ${table} — 파생 쿼리 메서드 후보`);
  if (partial) r.preconditions.push(`일부 컬럼(${s.columns.map((c) => c.alias ?? c.column ?? c.expr).join(', ')}) 조회 — 인터페이스 Projection ${target} 후보`);
  if (single) r.preconditions.push(`호출부 반환형 ${st.callerReturnType} 은 단건 — PK·유일 제약이 확인되지 않으면 List 로 바꿔야 합니다`);
  for (const p of r.params) r.preconditions.push(`${p.binding}: 파생 쿼리는 null 인자를 IS NULL 로 바꿀 수 있습니다 — 기존 진입점의 null 처리 확인`);
  return r;
}

const SIMPLE_PARAM: Record<string, string> = { string: 'String', 'java.lang.string': 'String', int: 'Integer', integer: 'Integer', 'java.lang.integer': 'Integer', _int: 'int', long: 'Long', 'java.lang.long': 'Long', _long: 'long', date: 'Date', 'java.util.date': 'Date', bigdecimal: 'BigDecimal', 'java.math.bigdecimal': 'BigDecimal' };

/** parameterType 이 단순 타입이고 바인딩이 하나뿐이면 그 타입을 쓴다 (예: parameterType="string" → String) */
export function simpleParamType(parameterType: string | undefined): string | undefined {
  return parameterType ? SIMPLE_PARAM[parameterType.trim().toLowerCase()] : undefined;
}

function fromPlan(m: MethodPlan, tables: string[]): JpaStatementView {
  const single = m.category === 'SIMPLE_SINGLE' || m.category === 'COMPLEX_SINGLE';
  const label: JpaViewLabel = !single || m.status === 'BLOCKED' ? 'KEEP' : m.status === 'READY' ? 'AUTO' : m.status === 'NEEDS_SCHEMA' ? 'CANDIDATE' : 'REVIEW';
  const v: JpaStatementView = {
    uid: m.uid,
    sqlId: m.sqlId,
    singleTable: single,
    table: m.table,
    tables,
    label,
    entityClass: single ? m.entityClass : undefined,
    repositoryClass: single ? m.repositoryClass : undefined,
    methodName: single ? m.methodName : undefined,
    returnType: single ? m.returnType : undefined,
    params: single ? m.params.map((p) => ({ name: p.name, type: p.type, binding: p.binding })) : [],
    jpql: single ? m.jpql : undefined,
    annotations: m.jpql ? ['@Query'] : [],
    decision: m.decision,
    inferred: false,
    reasons: m.reasons.map((x) => x.message),
    preconditions: m.preconditions,
  };
  if (!single) {
    const why = m.category === 'MULTI_SOURCE' ? `여러 테이블(${tables.join(', ') || m.structureReasons.join(', ')}) — 조인·서브쿼리는 기존 Mapper 유지 또는 수동 @Query` : m.category === 'UNSUPPORTED' ? `JPA 로 표현할 수 없는 구문(${m.structureReasons.join(', ')}) — 기존 Mapper 유지` : `include·테이블을 확정하지 못함(${m.structureReasons.join(', ')}) — 기존 Mapper 유지`;
    v.reasons = [why, ...v.reasons.filter((x) => x !== why)];
  }
  v.signature = signatureOf(v);
  return v;
}

/** 스캔의 모든 SQL 에 대해 JPA 변환 보기를 만든다 (순수 함수, I/O 없음) */
export function jpaViewForScan(scan: ScanResult, ddl: { targetDdl: DdlTable[]; sourceDdl: DdlTable[]; files?: string[] } = { targetDdl: [], sourceDdl: [] }): JpaScanView {
  const input = inputFromScan(scan, { targetDdl: ddl.targetDdl, sourceDdl: ddl.sourceDdl });
  const plan = buildJpaPlan({ ...input, target: { basePackage: 'com.example', jpaPackage: 'jakarta', repositoryExposure: 'minimal' } } as never);
  const stmtByUid = new Map(input.statements.map((s) => [s.uid, s]));
  const ptypeByUid = new Map(scan.statements.map((s) => [s.uid ?? s.key, s.parameterType]));
  const tablesByUid = new Map(scan.statements.map((s) => [s.uid ?? s.key, [...new Set((s.tables ?? []).map((t) => t.table.toUpperCase()))]]));
  const byUid = new Map<string, JpaStatementView>();
  for (const m of plan.methods) {
    const v = fromPlan(m, tablesByUid.get(m.uid) ?? []);
    const st = stmtByUid.get(m.uid);
    if (v.singleTable && (m.status === 'NEEDS_SCHEMA' || m.status === 'REVIEW') && !m.methodName && st && m.table) {
      const s = analyzeSql(st.sql, { unresolvedIncludes: st.unresolvedIncludes, dynamicTags: st.dynamicTags, callable: st.callable });
      const c = inferCandidate(st, s, m.table);
      if (m.status === 'NEEDS_SCHEMA') Object.assign(v, c, { inferred: true });
      else if (c.methodName) {
        // 계획기가 검토로 판정한 SQL: 판정·사유는 유지하고 참고용 메서드 후보만 덧붙인다
        Object.assign(v, { entityClass: v.entityClass ?? c.entityClass, repositoryClass: v.repositoryClass ?? c.repositoryClass, methodName: c.methodName, returnType: c.returnType, params: c.params, jpql: c.jpql, annotations: c.annotations, inferred: true });
        v.reasons = [...v.reasons, ...c.reasons.filter((x) => !v.reasons.includes(x))];
        v.preconditions = [...v.preconditions, ...c.preconditions.filter((x) => !v.preconditions.includes(x))];
      }
      const simple = simpleParamType(ptypeByUid.get(m.uid));
      const untyped = v.params.filter((p) => !p.type);
      if (simple && v.params.length === 1 && untyped.length === 1) untyped[0].type = simple;
      v.signature = signatureOf(v);
    }
    byUid.set(m.uid, v);
  }
  const all = [...byUid.values()];
  return {
    hasSchema: ddl.targetDdl.length + ddl.sourceDdl.length > 0,
    ddlFiles: ddl.files ?? [],
    byUid,
    summary: {
      total: all.length,
      singleTable: all.filter((v) => v.singleTable).length,
      auto: all.filter((v) => v.label === 'AUTO').length,
      candidate: all.filter((v) => v.label === 'CANDIDATE').length,
      review: all.filter((v) => v.label === 'REVIEW').length,
      keep: all.filter((v) => v.label === 'KEEP').length,
    },
  };
}

/** 스캔 루트의 DDL 까지 읽어 보기를 만든다. 루트를 읽을 수 없으면 스키마 없이 만든다 */
/** 화면용: 실패(구형 스캔 등)하면 undefined */
export async function safeJpaView(scan: ScanResult): Promise<JpaScanView | undefined> {
  try {
    return await loadJpaViewForScan(scan);
  } catch {
    return undefined;
  }
}

export async function loadJpaViewForScan(scan: ScanResult): Promise<JpaScanView> {
  const ddl = scan.root ? await loadRootDdl(scan.root).catch(() => ({ targetDdl: [], sourceDdl: [], files: [] })) : { targetDdl: [], sourceDdl: [], files: [] };
  return jpaViewForScan(scan, ddl);
}
