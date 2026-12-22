/**
 * Phase 4 · SQL 구조 판정기 (AI 없음).
 * 주석·문자열·MyBatis 바인딩을 토큰으로 구분한 뒤 쿼리 블록을 읽는다. 정규식으로 FROM 뒤 단어만 세지 않는다.
 * MyBatis #{x} 는 원래 속성명과 순서를 보존한 PARAM 토큰, ${x} 는 DOLLAR 토큰으로 바꾼다.
 *
 * 판정: SIMPLE_SINGLE / COMPLEX_SINGLE / MULTI_SOURCE / UNRESOLVED / UNSUPPORTED
 */

export type SqlCategory = 'SIMPLE_SINGLE' | 'COMPLEX_SINGLE' | 'MULTI_SOURCE' | 'UNRESOLVED' | 'UNSUPPORTED';

export type TokKind = 'word' | 'quoted' | 'string' | 'number' | 'param' | 'dollar' | 'sym' | 'hint';

export interface Tok {
  kind: TokKind;
  /** word 는 대문자, quoted 는 따옴표 안 원문 */
  text: string;
  /** param/dollar 의 원래 속성명 (예: customerId, item.id) */
  name?: string;
  depth: number;
}

export interface TableUse {
  schema?: string;
  name: string;
  alias?: string;
  /** 쿼리 블록 깊이 (0 = 최상위) */
  depth: number;
}

export interface SelectColumn {
  /** 원문 식 */
  expr: string;
  /** 단순 컬럼이면 컬럼명 (대문자) */
  column?: string;
  /** 단순 컬럼 앞의 별칭 (c.ID 의 c) */
  qualifier?: string;
  alias?: string;
  star: boolean;
}

export type Predicate =
  | { kind: 'eqParam'; column: string; qualifier?: string; param: string }
  | { kind: 'eqLiteral'; column: string; qualifier?: string; literal: string; literalKind: 'number' | 'string' | 'bool' }
  | { kind: 'isNull'; column: string; qualifier?: string; negated: boolean };

export interface OrderItem {
  column: string;
  qualifier?: string;
  dir: 'ASC' | 'DESC';
}

export interface SqlStructure {
  statementKind: 'select' | 'insert' | 'update' | 'delete' | 'merge' | 'other';
  category: SqlCategory;
  /** 사유 코드 (예: JOIN, SELF_JOIN, SUBQUERY_OTHER_TABLE, UNION, DYNAMIC_IDENTIFIER, DB_LINK, DUAL_ONLY, MERGE, MULTI_STATEMENT) */
  reasons: string[];
  tables: TableUse[];
  /** 서로 다른 물리 테이블 (대문자) */
  distinctTables: string[];
  columns: SelectColumn[];
  distinct: boolean;
  /** WHERE 가 단순 AND 술어로만 구성되면 그 목록, 아니면 null */
  where: Predicate[] | null;
  hasWhere: boolean;
  orderBy: OrderItem[] | null;
  groupBy: boolean;
  aggregate: { fn: string; star: boolean } | null;
  forUpdate: boolean;
  rownum: boolean;
  hints: boolean;
  /** INSERT/UPDATE 대상 컬럼 */
  writeColumns: string[];
  params: string[];
}

const KEYWORDS_AFTER_TABLE = new Set([
  'WHERE', 'GROUP', 'ORDER', 'HAVING', 'UNION', 'INTERSECT', 'MINUS', 'EXCEPT', 'JOIN', 'INNER', 'LEFT', 'RIGHT', 'FULL', 'CROSS', 'NATURAL', 'ON', 'USING',
  'CONNECT', 'START', 'FOR', 'FETCH', 'OFFSET', 'LIMIT', 'SET', 'VALUES', 'WHEN', 'THEN', 'ELSE', 'END', 'SELECT', 'INTO', 'OUTER', 'PARTITION', 'MODEL', 'PIVOT', 'UNPIVOT', 'WINDOW', 'RETURNING', 'LOG',
]);
const AGGREGATES = new Set(['COUNT', 'SUM', 'AVG', 'MIN', 'MAX', 'LISTAGG', 'STDDEV', 'VARIANCE', 'MEDIAN']);

/** SQL 토큰화: 주석 제거(힌트는 표시), 문자열·따옴표 식별자 보존, MyBatis 바인딩 치환 */
export function tokenize(sql: string): Tok[] {
  const out: Tok[] = [];
  let depth = 0;
  let i = 0;
  const n = sql.length;
  while (i < n) {
    const c = sql[i];
    const c2 = sql[i + 1];
    if (/\s/.test(c)) {
      i++;
      continue;
    }
    if (c === '-' && c2 === '-') {
      const nl = sql.indexOf('\n', i);
      i = nl === -1 ? n : nl + 1;
      continue;
    }
    if (c === '/' && c2 === '*') {
      const close = sql.indexOf('*/', i + 2);
      if (sql[i + 2] === '+') out.push({ kind: 'hint', text: sql.slice(i, close === -1 ? n : close + 2), depth });
      i = close === -1 ? n : close + 2;
      continue;
    }
    if ((c === '#' || c === '$') && c2 === '{') {
      const close = sql.indexOf('}', i + 2);
      const inner = sql.slice(i + 2, close === -1 ? n : close);
      const name = inner.split(',')[0].trim();
      out.push({ kind: c === '#' ? 'param' : 'dollar', text: c === '#' ? '?' : '${}', name, depth });
      i = close === -1 ? n : close + 1;
      continue;
    }
    if (c === "'") {
      let j = i + 1;
      let v = '';
      while (j < n) {
        if (sql[j] === "'" && sql[j + 1] === "'") {
          v += "'";
          j += 2;
          continue;
        }
        if (sql[j] === "'") break;
        v += sql[j++];
      }
      out.push({ kind: 'string', text: v, depth });
      i = j + 1;
      continue;
    }
    if (c === '"' || c === '`') {
      const close = sql.indexOf(c, i + 1);
      out.push({ kind: 'quoted', text: sql.slice(i + 1, close === -1 ? n : close), depth });
      i = close === -1 ? n : close + 1;
      continue;
    }
    if (/\d/.test(c)) {
      const m = /^\d+(\.\d+)?/.exec(sql.slice(i))!;
      out.push({ kind: 'number', text: m[0], depth });
      i += m[0].length;
      continue;
    }
    if (/[A-Za-z_\u0080-￿]/.test(c)) {
      const m = /^[A-Za-z_\u0080-￿][\w$#\u0080-￿]*/.exec(sql.slice(i))!;
      out.push({ kind: 'word', text: m[0].toUpperCase(), depth });
      i += m[0].length;
      continue;
    }
    if (c === '(') {
      out.push({ kind: 'sym', text: '(', depth });
      depth++;
      i++;
      continue;
    }
    if (c === ')') {
      depth = Math.max(0, depth - 1);
      out.push({ kind: 'sym', text: ')', depth });
      i++;
      continue;
    }
    const two = sql.slice(i, i + 2);
    if (['<>', '!=', '<=', '>=', '||', ':='].includes(two)) {
      out.push({ kind: 'sym', text: two, depth });
      i += 2;
      continue;
    }
    out.push({ kind: 'sym', text: c, depth });
    i++;
  }
  return out;
}

const identText = (t: Tok | undefined) => (t && (t.kind === 'word' || t.kind === 'quoted') ? (t.kind === 'quoted' ? t.text.toUpperCase() : t.text) : undefined);

/** 토큰 배열을 depth 0 기준 콤마로 나눈다 */
function splitComma(toks: Tok[], base: number): Tok[][] {
  const parts: Tok[][] = [[]];
  for (const t of toks) {
    if (t.kind === 'sym' && t.text === ',' && t.depth === base) parts.push([]);
    else parts[parts.length - 1].push(t);
  }
  return parts.filter((p) => p.length);
}

function render(toks: Tok[]): string {
  return toks
    .map((t) => (t.kind === 'string' ? `'${t.text}'` : t.kind === 'param' ? `#{${t.name}}` : t.kind === 'dollar' ? `\${${t.name}}` : t.kind === 'quoted' ? `"${t.text}"` : t.text))
    .join(' ')
    .replace(/\s*\.\s*/g, '.')
    .replace(/\(\s+/g, '(')
    .replace(/\s+\)/g, ')')
    .replace(/\s+,/g, ',');
}

/** [schema.]column 형태의 단순 참조면 { qualifier, column } */
function simpleColumn(toks: Tok[]): { qualifier?: string; column: string } | null {
  if (toks.length === 1 && identText(toks[0])) return { column: identText(toks[0])! };
  if (toks.length === 3 && identText(toks[0]) && toks[1].text === '.' && identText(toks[2])) return { qualifier: identText(toks[0]), column: identText(toks[2])! };
  return null;
}

function findTop(toks: Tok[], word: string, from = 0, base = 0): number {
  for (let i = from; i < toks.length; i++) if (toks[i].depth === base && toks[i].kind === 'word' && toks[i].text === word) return i;
  return -1;
}

/** FROM 절에서 테이블 참조 수집 (JOIN·콤마 조인·인라인 뷰) */
function readFrom(toks: Tok[], base: number, tables: TableUse[], reasons: Set<string>) {
  let i = 0;
  let expectTable = true;
  while (i < toks.length) {
    const t = toks[i];
    if (t.depth !== base) {
      i++;
      continue;
    }
    if (t.kind === 'sym' && t.text === ',') {
      reasons.add('COMMA_JOIN');
      expectTable = true;
      i++;
      continue;
    }
    if (t.kind === 'word' && t.text === 'JOIN') {
      reasons.add('JOIN');
      expectTable = true;
      i++;
      continue;
    }
    if (t.kind === 'word' && (t.text === 'ON' || t.text === 'USING')) {
      expectTable = false;
      i++;
      continue;
    }
    if (!expectTable) {
      i++;
      continue;
    }
    if (t.kind === 'sym' && t.text === '(') {
      reasons.add('INLINE_VIEW');
      expectTable = false;
      i++;
      continue;
    }
    if (t.kind === 'dollar') {
      reasons.add('DYNAMIC_IDENTIFIER');
      expectTable = false;
      i++;
      continue;
    }
    const name = identText(t);
    if (!name || KEYWORDS_AFTER_TABLE.has(name)) {
      i++;
      continue;
    }
    let schema: string | undefined;
    let table = name;
    let j = i + 1;
    if (toks[j]?.text === '.' && identText(toks[j + 1])) {
      schema = table;
      table = identText(toks[j + 1])!;
      j += 2;
    }
    if (toks[j]?.kind === 'sym' && toks[j].text === '@') {
      reasons.add('DB_LINK');
      j += 2;
    }
    if (toks[j]?.kind === 'dollar') reasons.add('DYNAMIC_IDENTIFIER');
    let alias: string | undefined;
    if (toks[j]?.kind === 'word' && toks[j].text === 'AS') j++;
    const a = identText(toks[j]);
    if (a && !KEYWORDS_AFTER_TABLE.has(a) && toks[j].depth === base) {
      alias = a;
      j++;
    }
    tables.push({ schema, name: table, alias, depth: base });
    expectTable = false;
    i = j;
  }
}

function readPredicates(toks: Tok[], base: number): Predicate[] | null {
  // AND 로만 이어진 단순 술어 — OR·괄호·서브쿼리·함수가 있으면 null
  const parts: Tok[][] = [[]];
  for (const t of toks) {
    if (t.depth !== base) return null;
    if (t.kind === 'word' && t.text === 'OR') return null;
    if (t.kind === 'word' && t.text === 'AND') parts.push([]);
    else parts[parts.length - 1].push(t);
  }
  const out: Predicate[] = [];
  for (const p of parts) {
    if (!p.length) return null;
    const eq = p.findIndex((t) => t.kind === 'sym' && t.text === '=');
    if (eq > 0) {
      const lhs = simpleColumn(p.slice(0, eq));
      const rhs = p.slice(eq + 1);
      if (!lhs || rhs.length !== 1) return null;
      const r = rhs[0];
      if (r.kind === 'param') out.push({ kind: 'eqParam', column: lhs.column, qualifier: lhs.qualifier, param: r.name! });
      else if (r.kind === 'number') out.push({ kind: 'eqLiteral', column: lhs.column, qualifier: lhs.qualifier, literal: r.text, literalKind: 'number' });
      else if (r.kind === 'string') out.push({ kind: 'eqLiteral', column: lhs.column, qualifier: lhs.qualifier, literal: r.text, literalKind: 'string' });
      else if (r.kind === 'word' && (r.text === 'TRUE' || r.text === 'FALSE')) out.push({ kind: 'eqLiteral', column: lhs.column, qualifier: lhs.qualifier, literal: r.text, literalKind: 'bool' });
      else return null;
      continue;
    }
    const isIdx = p.findIndex((t) => t.kind === 'word' && t.text === 'IS');
    if (isIdx > 0) {
      const lhs = simpleColumn(p.slice(0, isIdx));
      const rest = p.slice(isIdx + 1).map((t) => t.text).join(' ');
      if (lhs && (rest === 'NULL' || rest === 'NOT NULL')) {
        out.push({ kind: 'isNull', column: lhs.column, qualifier: lhs.qualifier, negated: rest === 'NOT NULL' });
        continue;
      }
    }
    return null;
  }
  return out;
}

function readOrder(toks: Tok[], base: number): OrderItem[] | null {
  const out: OrderItem[] = [];
  for (const part of splitComma(toks, base)) {
    let dir: 'ASC' | 'DESC' = 'ASC';
    let body = part;
    const last = part[part.length - 1];
    if (last?.kind === 'word' && (last.text === 'ASC' || last.text === 'DESC')) {
      dir = last.text;
      body = part.slice(0, -1);
    }
    if (body.some((t) => t.kind === 'word' && t.text === 'NULLS')) return null;
    const c = simpleColumn(body);
    if (!c) return null;
    out.push({ ...c, dir });
  }
  return out;
}

/** 평탄화한 MyBatis SQL 의 구조를 판정한다 */
export function analyzeSql(sql: string, opts: { unresolvedIncludes?: string[]; dynamicTags?: number; callable?: boolean } = {}): SqlStructure {
  const toks = tokenize(sql);
  const reasons = new Set<string>();
  const tables: TableUse[] = [];
  const params = toks.filter((t) => t.kind === 'param').map((t) => t.name!);
  const base: SqlStructure = {
    statementKind: 'other',
    category: 'UNSUPPORTED',
    reasons: [],
    tables,
    distinctTables: [],
    columns: [],
    distinct: false,
    where: null,
    hasWhere: false,
    orderBy: null,
    groupBy: false,
    aggregate: null,
    forUpdate: false,
    rownum: false,
    hints: toks.some((t) => t.kind === 'hint'),
    writeColumns: [],
    params,
  };
  const first = toks.find((t) => t.kind === 'word');
  const kw = first?.text;
  if (opts.callable || kw === 'CALL' || kw === 'BEGIN' || kw === 'DECLARE' || kw === 'EXEC') {
    reasons.add('PROCEDURE');
    return { ...base, reasons: [...reasons] };
  }
  if (toks.some((t, i) => t.kind === 'sym' && t.text === ';' && i < toks.length - 1)) reasons.add('MULTI_STATEMENT');
  if (toks.some((t) => t.kind === 'dollar')) reasons.add('DOLLAR_SUBSTITUTION');
  if (opts.unresolvedIncludes?.length) reasons.add(opts.unresolvedIncludes.some((x) => /충돌/.test(x)) ? 'INCLUDE_CONFLICT' : 'INCLUDE_UNRESOLVED');
  if (opts.dynamicTags) reasons.add('DYNAMIC_SQL');
  if (toks.some((t) => t.kind === 'word' && t.text === 'ROWNUM')) base.rownum = true;
  if (toks.some((t) => t.kind === 'word' && ['UNION', 'INTERSECT', 'MINUS', 'EXCEPT'].includes(t.text))) reasons.add('SET_OPERATION');
  if (toks.some((t, i) => t.kind === 'word' && t.text === 'OVER' && toks[i + 1]?.text === '(')) reasons.add('ANALYTIC');
  if (toks.some((t) => t.kind === 'word' && (t.text === 'CONNECT' || t.text === 'PRIOR'))) reasons.add('HIERARCHICAL');
  if (kw === 'WITH') reasons.add('CTE');

  // 모든 깊이의 FROM 절 테이블 수집 (서브쿼리 포함)
  const selectStarts = toks.map((t, i) => (t.kind === 'word' && t.text === 'SELECT' ? i : -1)).filter((i) => i >= 0);
  if (selectStarts.some((i) => toks[i].depth > 0)) reasons.add('SUBQUERY');
  for (let i = 0; i < toks.length; i++) {
    const t = toks[i];
    if (!(t.kind === 'word' && (t.text === 'FROM' || (t.text === 'INTO' && kw === 'INSERT') || (t.text === 'UPDATE' && i === toks.indexOf(first!)) || (t.text === 'JOIN')))) continue;
    if (t.text === 'JOIN') continue; // readFrom 이 처리
    const d = t.depth;
    let j = i + 1;
    while (j < toks.length && !(toks[j].depth === d && toks[j].kind === 'word' && ['WHERE', 'GROUP', 'ORDER', 'HAVING', 'UNION', 'INTERSECT', 'MINUS', 'EXCEPT', 'CONNECT', 'START', 'FOR', 'FETCH', 'SET', 'VALUES', 'SELECT', 'OFFSET', 'LIMIT'].includes(toks[j].text)) && !(toks[j].depth < d)) j++;
    const slice = toks.slice(i + 1, j);
    // INSERT INTO T (cols) 의 컬럼 목록은 테이블이 아님
    if (t.text === 'INTO') readFrom(slice.filter((x) => x.depth === d).slice(0, 3), d, tables, new Set());
    else readFrom(slice, d, tables, reasons);
  }
  base.distinctTables = [...new Set(tables.map((x) => `${x.schema ? `${x.schema}.` : ''}${x.name}`))];
  const physical = [...new Set(tables.filter((x) => x.name !== 'DUAL').map((x) => x.name))];

  if (kw === 'MERGE') {
    reasons.add('MERGE');
    return { ...base, statementKind: 'merge', category: 'UNSUPPORTED', reasons: [...reasons] };
  }

  if (kw === 'SELECT' || kw === 'WITH') {
    base.statementKind = 'select';
    const sel = findTop(toks, 'SELECT');
    const from = findTop(toks, 'FROM', sel + 1);
    if (sel >= 0 && from > sel) {
      let colToks = toks.slice(sel + 1, from);
      if (colToks[0]?.kind === 'word' && (colToks[0].text === 'DISTINCT' || colToks[0].text === 'UNIQUE')) {
        base.distinct = true;
        colToks = colToks.slice(1);
      }
      colToks = colToks.filter((x) => x.kind !== 'hint');
      for (const part of splitComma(colToks, 0)) {
        let body = part;
        let alias: string | undefined;
        const asIdx = part.findIndex((x, k) => x.kind === 'word' && x.text === 'AS' && x.depth === 0 && k > 0);
        if (asIdx > 0) {
          alias = identText(part[asIdx + 1]);
          body = part.slice(0, asIdx);
        } else if (part.length >= 2 && identText(part[part.length - 1]) && part[part.length - 2].text !== '.' && part[part.length - 2].kind !== 'sym') {
          alias = identText(part[part.length - 1]);
          body = part.slice(0, -1);
        }
        const star = body.length === 1 && body[0].text === '*' ? true : body.length === 3 && body[2].text === '*' && body[1].text === '.';
        const sc = simpleColumn(body);
        const fn = body[0]?.kind === 'word' && body[1]?.text === '(' ? body[0].text : undefined;
        if (fn && AGGREGATES.has(fn)) base.aggregate = { fn, star: body[2]?.text === '*' };
        base.columns.push({ expr: render(body), column: sc?.column, qualifier: sc?.qualifier, alias, star });
      }
    }
    const where = findTop(toks, 'WHERE');
    const endWhere = ['GROUP', 'ORDER', 'HAVING', 'CONNECT', 'START', 'FOR', 'FETCH', 'UNION', 'MINUS', 'INTERSECT', 'OFFSET', 'LIMIT']
      .map((w) => findTop(toks, w, where + 1))
      .filter((x) => x > where)
      .sort((a, b) => a - b)[0] ?? toks.length;
    if (where >= 0) {
      base.hasWhere = true;
      base.where = readPredicates(toks.slice(where + 1, endWhere), 0);
      if (!base.where) reasons.add('COMPLEX_WHERE');
    } else base.where = [];
    const grp = findTop(toks, 'GROUP');
    if (grp >= 0) {
      base.groupBy = true;
      reasons.add('GROUP_BY');
    }
    if (findTop(toks, 'HAVING') >= 0) reasons.add('HAVING');
    const ord = findTop(toks, 'ORDER');
    if (ord >= 0 && toks[ord + 1]?.text === 'BY') {
      const end = ['FOR', 'FETCH', 'OFFSET', 'LIMIT'].map((w) => findTop(toks, w, ord + 2)).filter((x) => x > ord).sort((a, b) => a - b)[0] ?? toks.length;
      base.orderBy = readOrder(toks.slice(ord + 2, end), 0);
      if (!base.orderBy) reasons.add('COMPLEX_ORDER');
    } else base.orderBy = [];
    if (findTop(toks, 'FOR') >= 0 && toks[findTop(toks, 'FOR') + 1]?.text === 'UPDATE') {
      base.forUpdate = true;
      reasons.add('LOCK');
    }
    if (base.aggregate && !base.groupBy) reasons.add('AGGREGATE');
    if (base.distinct) reasons.add('DISTINCT');
    if (base.rownum) reasons.add('ROWNUM');
    // 함수·계산식 컬럼
    if (base.columns.some((c) => !c.star && !c.column && !(base.aggregate && base.columns.length === 1))) reasons.add('EXPRESSION_COLUMN');
  } else if (kw === 'INSERT') {
    base.statementKind = 'insert';
    const into = findTop(toks, 'INTO');
    const open = toks.findIndex((x, k) => k > into && x.text === '(' && x.depth === 0);
    if (open > 0) {
      const close = toks.findIndex((x, k) => k > open && x.text === ')' && x.depth === 0);
      base.writeColumns = splitComma(toks.slice(open + 1, close), 1).map((p) => identText(p[p.length - 1]) ?? render(p));
    }
    if (findTop(toks, 'SELECT') >= 0) reasons.add('INSERT_SELECT');
  } else if (kw === 'UPDATE') {
    base.statementKind = 'update';
    const set = findTop(toks, 'SET');
    const where = findTop(toks, 'WHERE', set + 1);
    const setToks = toks.slice(set + 1, where >= 0 ? where : toks.length);
    base.writeColumns = splitComma(setToks, 0).map((p) => identText(p[0]) ?? render(p));
    if (where >= 0) {
      base.hasWhere = true;
      base.where = readPredicates(toks.slice(where + 1), 0);
      if (!base.where) reasons.add('COMPLEX_WHERE');
    } else reasons.add('NO_WHERE');
  } else if (kw === 'DELETE') {
    base.statementKind = 'delete';
    const where = findTop(toks, 'WHERE');
    if (where >= 0) {
      base.hasWhere = true;
      base.where = readPredicates(toks.slice(where + 1), 0);
      if (!base.where) reasons.add('COMPLEX_WHERE');
    } else reasons.add('NO_WHERE');
  }

  // 카테고리 결정
  const tableCount = tables.filter((x) => x.name !== 'DUAL').length;
  const unresolved = ['DYNAMIC_IDENTIFIER', 'DB_LINK', 'INCLUDE_UNRESOLVED', 'INCLUDE_CONFLICT'].some((r) => reasons.has(r));
  let category: SqlCategory;
  if (reasons.has('MULTI_STATEMENT') || reasons.has('PROCEDURE')) category = 'UNSUPPORTED';
  else if (unresolved) category = 'UNRESOLVED';
  else if (base.statementKind === 'select' && tableCount === 0) {
    reasons.add('DUAL_ONLY');
    category = 'UNSUPPORTED';
  } else if (base.statementKind === 'other') category = 'UNSUPPORTED';
  else if (physical.length > 1 || reasons.has('JOIN') || reasons.has('COMMA_JOIN') || reasons.has('INSERT_SELECT') || reasons.has('INLINE_VIEW')) {
    if (physical.length === 1 && (reasons.has('JOIN') || reasons.has('COMMA_JOIN'))) reasons.add('SELF_JOIN');
    if (physical.length > 1 && reasons.has('SUBQUERY') && !reasons.has('JOIN') && !reasons.has('COMMA_JOIN')) reasons.add('SUBQUERY_OTHER_TABLE');
    category = 'MULTI_SOURCE';
  } else if (tableCount > 1) {
    // 같은 테이블을 두 번 이상 참조 (서브쿼리·자기 조인)
    reasons.add(reasons.has('SUBQUERY') ? 'SUBQUERY_SAME_TABLE' : 'SELF_JOIN');
    category = reasons.has('SELF_JOIN') ? 'MULTI_SOURCE' : 'COMPLEX_SINGLE';
  } else {
    const complex = ['COMPLEX_WHERE', 'COMPLEX_ORDER', 'GROUP_BY', 'HAVING', 'SET_OPERATION', 'ANALYTIC', 'HIERARCHICAL', 'CTE', 'SUBQUERY', 'DYNAMIC_SQL', 'DOLLAR_SUBSTITUTION', 'LOCK', 'ROWNUM', 'EXPRESSION_COLUMN', 'AGGREGATE', 'DISTINCT', 'NO_WHERE'];
    category = complex.some((r) => reasons.has(r)) ? 'COMPLEX_SINGLE' : 'SIMPLE_SINGLE';
  }
  if (reasons.has('SET_OPERATION') && physical.length > 1) category = 'MULTI_SOURCE';
  return { ...base, category, reasons: [...reasons] };
}
