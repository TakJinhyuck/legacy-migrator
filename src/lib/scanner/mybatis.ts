/**
 * MyBatis 3.0 매퍼 XML 파서 (DTD Mapper 3.0 기준, iBatis 2.x sqlMap 제외).
 */
import type { ScannerConfig } from './config';
import { recommend, scoreDifficulty } from './difficulty';
import {
  buildFunctionMatchers,
  detectFunctions,
  detectOracle,
  detectParams,
  detectProcedures,
  detectTables,
  lexSql,
  type Locator,
} from './sql';
import type {
  DynamicStats,
  MapperFileInfo,
  MapperStatement,
  ParamRef,
  ResultMapInfo,
  ResultMapping,
  SelectKeyInfo,
  SqlFragmentInfo,
  StatementKind,
} from './types';
import { childElements, parseXml, XmlParseError, type XmlElement } from './xml';

export type XmlKind = 'mapper3' | 'ibatis2' | 'other';

/** XML 종류 판별 (DOCTYPE/루트 요소 기준) */
export function classifyXml(src: string): XmlKind {
  const head = src.slice(0, 4000);
  if (/<!DOCTYPE\s+sqlMap\b/i.test(head) || /ibatis\.apache\.org\/\/DTD SQL Map/i.test(head) || /<sqlMap[\s>]/.test(head)) {
    return 'ibatis2';
  }
  if (/<!DOCTYPE\s+mapper\b/i.test(head) || /<mapper\s+[^>]*namespace\s*=/.test(head)) return 'mapper3';
  return 'other';
}

export interface ParsedMapper {
  file: string;
  src: string;
  namespace: string;
  root: XmlElement;
  /** DTD Mapper 3.0 선언 여부 (없으면 경고 대상) */
  hasDtd30: boolean;
}

export type ParseMapperResult = { ok: true; mapper: ParsedMapper } | { ok: false; reason: string; kind: XmlKind };

export function parseMapperFile(file: string, src: string): ParseMapperResult {
  const kind = classifyXml(src);
  if (kind === 'ibatis2') return { ok: false, kind, reason: 'iBatis 2.x sqlMap 파일 — MyBatis 3.0 대상 아님(제외)' };
  if (kind === 'other') return { ok: false, kind, reason: 'MyBatis 매퍼 아님' };
  try {
    const doc = parseXml(src);
    if (!doc.root || doc.root.name !== 'mapper') return { ok: false, kind, reason: '<mapper> 루트 요소가 없습니다' };
    const namespace = (doc.root.attrs.namespace ?? '').trim();
    if (!namespace) return { ok: false, kind, reason: 'namespace 속성이 없습니다' };
    const hasDtd30 = /-\/\/mybatis\.org\/\/DTD Mapper 3\.0\/\/EN/i.test(doc.doctype ?? '');
    return { ok: true, mapper: { file, src, namespace, root: doc.root, hasDtd30 } };
  } catch (e) {
    const err = e as XmlParseError;
    return { ok: false, kind, reason: `XML 파싱 오류 (${err.line ?? '?'}행): ${err.message}` };
  }
}

interface Fragment {
  key: string;
  el: XmlElement;
  file: string;
  namespace: string;
}

interface Piece {
  start: number;
  file: string;
  line: number;
  text: string;
}

const DYNAMIC_TAGS = new Set(['if', 'choose', 'when', 'otherwise', 'foreach', 'where', 'set', 'trim', 'bind']);
const TEST_KEYWORDS = new Set(['null', 'and', 'or', 'not', 'true', 'false', 'eq', 'neq', 'lt', 'gt', 'lte', 'gte', 'instanceof', 'empty']);

class Flattener {
  sql = '';
  pieces: Piece[] = [];
  includes: string[] = [];
  unresolved: string[] = [];
  conditionKeys = new Set<string>();
  foreachVars = new Set<string>();
  dynamic: DynamicStats = { if: 0, choose: 0, foreach: 0, where: 0, set: 0, trim: 0, total: 0 };

  constructor(private fragments: Map<string, Fragment>) {}

  push(text: string, file: string, line: number) {
    if (!text) return;
    this.pieces.push({ start: this.sql.length, file, line, text });
    this.sql += text;
  }

  locator(): Locator {
    const pieces = this.pieces;
    return (index: number) => {
      let lo = 0;
      let hi = pieces.length - 1;
      while (lo < hi) {
        const mid = (lo + hi + 1) >> 1;
        if (pieces[mid].start <= index) lo = mid;
        else hi = mid - 1;
      }
      const p = pieces[lo];
      if (!p) return { file: '', line: 0 };
      let nl = 0;
      const upto = Math.min(index - p.start, p.text.length);
      for (let i = 0; i < upto; i++) if (p.text[i] === '\n') nl++;
      return { file: p.file, line: p.line + nl };
    };
  }

  addConditionKeys(expr: string) {
    const cleaned = expr.replace(/'[^']*'|"[^"]*"/g, ' ');
    const re = /[A-Za-z_][\w]*(?:\.[A-Za-z_]\w*)*/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(cleaned))) {
      const root = m[0].split('.')[0];
      if (TEST_KEYWORDS.has(root.toLowerCase())) continue;
      if (/^\d/.test(root)) continue;
      this.conditionKeys.add(root);
    }
  }

  walk(el: XmlElement, file: string, namespace: string, visiting: Set<string>) {
    for (const child of el.children) {
      if (child.type === 'text') {
        this.push(child.text, file, child.line);
        continue;
      }
      const name = child.name;
      if (name === 'selectKey') continue;
      if (name === 'include') {
        const refid = child.attrs.refid ?? '';
        const key = this.fragments.has(refid) ? refid : `${namespace}.${refid}`;
        const frag = this.fragments.get(key);
        if (!frag || visiting.has(key)) {
          this.unresolved.push(refid);
          this.push(` /* include ${refid} (미해석) */ `, file, child.line);
          continue;
        }
        if (!this.includes.includes(key)) this.includes.push(key);
        visiting.add(key);
        this.walk(frag.el, frag.file, frag.namespace, visiting);
        visiting.delete(key);
        continue;
      }
      if (DYNAMIC_TAGS.has(name)) {
        if (name === 'if') this.dynamic.if++;
        else if (name === 'choose') this.dynamic.choose++;
        else if (name === 'foreach') this.dynamic.foreach++;
        else if (name === 'where') this.dynamic.where++;
        else if (name === 'set') this.dynamic.set++;
        else if (name === 'trim') this.dynamic.trim++;
        if (child.attrs.test) this.addConditionKeys(child.attrs.test);
        if (name === 'foreach') {
          if (child.attrs.collection) this.addConditionKeys(child.attrs.collection);
          if (child.attrs.item) this.foreachVars.add(child.attrs.item);
          if (child.attrs.index) this.foreachVars.add(child.attrs.index);
        }
        if (name === 'bind') {
          if (child.attrs.name) this.foreachVars.add(child.attrs.name);
          continue;
        }
        const prefix = name === 'where' ? ' WHERE ' : name === 'set' ? ' SET ' : name === 'trim' ? ` ${child.attrs.prefix ?? ''} ` : ' ';
        this.push(prefix, file, child.line);
        if (name === 'foreach' && child.attrs.open) this.push(child.attrs.open, file, child.line);
        this.walk(child, file, namespace, visiting);
        if (name === 'foreach' && child.attrs.close) this.push(child.attrs.close, file, child.line);
        this.push(' ', file, child.endLine);
        continue;
      }
      this.walk(child, file, namespace, visiting);
    }
  }
}

function dedupeParams(params: ParamRef[], exclude: Set<string>): ParamRef[] {
  const seen = new Set<string>();
  const out: ParamRef[] = [];
  for (const p of params) {
    const root = p.name.split('.')[0];
    if (exclude.has(root)) continue;
    const k = `${p.kind}${p.name}`;
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(p);
  }
  return out;
}

function parseResultMaps(m: ParsedMapper): ResultMapInfo[] {
  const out: ResultMapInfo[] = [];
  for (const rm of childElements(m.root, 'resultMap')) {
    const mappings: ResultMapping[] = [];
    const collect = (el: XmlElement, prefix: string) => {
      for (const c of childElements(el)) {
        if (c.attrs.column || c.attrs.property) {
          if (c.name === 'id' || c.name === 'result' || c.name === 'idArg' || c.name === 'arg') {
            mappings.push({ column: c.attrs.column ?? '', property: prefix + (c.attrs.property ?? c.attrs.name ?? ''), kind: c.name });
          }
        }
        if (c.name === 'association' || c.name === 'collection' || c.name === 'constructor' || c.name === 'discriminator') {
          if (c.name === 'association' || c.name === 'collection') {
            mappings.push({ column: c.attrs.column ?? '', property: prefix + (c.attrs.property ?? ''), kind: c.name });
          }
          collect(c, c.attrs.property ? `${prefix}${c.attrs.property}.` : prefix);
        }
      }
    };
    collect(rm, '');
    out.push({
      key: `${m.namespace}.${rm.attrs.id}`,
      id: rm.attrs.id ?? '',
      namespace: m.namespace,
      type: rm.attrs.type,
      file: m.file,
      line: rm.line,
      endLine: rm.endLine,
      mappings,
    });
  }
  return out;
}

export interface MapperBuildResult {
  files: MapperFileInfo[];
  statements: MapperStatement[];
  resultMaps: ResultMapInfo[];
  sqlFragments: SqlFragmentInfo[];
  /** 모든 선언이 다른 파일과 완전히 같은 산출물 사본 (출처는 statement.sources 에 보존) */
  copies: { file: string; reason: string }[];
  /** 같은 범위·키에 본문이 다른 sql 조각 */
  fragmentConflicts: string[];
  view: { declarations: number; variants: number; active: number; conflicts: number; pending: number; databaseId: string | null };
}

export interface MapperBuildOptions {
  /** 파일 → 모듈 경로 (빌드 파일 기준). 없으면 단일 모듈 */
  moduleOf?: (file: string) => string;
  /** 원본 실행 DB 의 databaseId. null/undefined = 미확정 (databaseId 지정 변형은 선택하지 않음) */
  databaseId?: string | null;
}

/** 원본 소스일수록 낮은 값: src/ 아래 → 경로 깊이가 얕은 것 → 사전순 */
function mapperPathRank(file: string): [number, number, string] {
  const parts = file.split('/');
  return [parts.includes('src') ? 0 : 1, parts.length, file];
}

function byRank(a: ParsedMapper, b: ParsedMapper): number {
  const ra = mapperPathRank(a.file);
  const rb = mapperPathRank(b.file);
  return ra[0] - rb[0] || ra[1] - rb[1] || ra[2].localeCompare(rb[2]);
}

/** 작은따옴표 리터럴 밖의 공백만 하나로 줄인다 (리터럴 내부 공백·대소문자는 의미가 있으므로 보존) */
export function normalizeSqlWhitespace(text: string): string {
  let out = '';
  let inQuote = false;
  let pendingSpace = false;
  for (const ch of text) {
    if (ch === "'") {
      if (pendingSpace && out) out += ' ';
      pendingSpace = false;
      inQuote = !inQuote;
      out += ch;
      continue;
    }
    if (!inQuote && /\s/.test(ch)) {
      pendingSpace = true;
      continue;
    }
    if (pendingSpace && out) out += ' ';
    pendingSpace = false;
    out += ch;
  }
  return out;
}

/** 요소 구조 직렬화: 태그·정렬된 속성·자식(텍스트는 리터럴 밖 공백만 정규화) */
export function serializeStructure(el: XmlElement): string {
  const attrs = Object.keys(el.attrs)
    .sort()
    .map((k) => `${k}=${JSON.stringify(el.attrs[k])}`)
    .join(' ');
  const body = el.children
    .map((c) => (c.type === 'text' ? normalizeSqlWhitespace(c.text) : serializeStructure(c)))
    .filter((x) => x !== '')
    .join(' ');
  return `<${el.name} ${attrs}>${body}</${el.name}>`;
}

function shortHash(text: string): string {
  // FNV-1a 64bit (순수 JS, 동기) — 구조 동일성 비교용
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ c, 0x5bd1e995) >>> 0;
  }
  return h1.toString(16).padStart(8, '0') + h2.toString(16).padStart(8, '0');
}

interface Decl {
  mapper: ParsedMapper;
  el: XmlElement;
  module: string;
  key: string;
  databaseId?: string;
  hash: string;
}

/**
 * MyBatis 의 databaseId 선택 규칙에 맞춘 실행 뷰 선택.
 * - 실행 DB 가 정해졌으면: 그 DB 변형 → 공통 변형 순. 다른 DB 변형은 inactive.
 * - 미확정이면: 공통 변형만 선택. DB 지정 변형은 pending(대상 미확정).
 * - 같은 범위·키·DB 에 본문이 다른 변형이 있으면 그 그룹은 conflict 이며 경로 순서로 우승자를 고르지 않는다.
 */
export function selectVariants(variants: MapperStatement[], databaseId: string | null): void {
  const byScopeKey = new Map<string, MapperStatement[]>();
  for (const v of variants) {
    const k = `${v.module}|${v.key}`;
    if (!byScopeKey.has(k)) byScopeKey.set(k, []);
    byScopeKey.get(k)!.push(v);
  }
  for (const list of byScopeKey.values()) {
    const groups = new Map<string, MapperStatement[]>();
    for (const v of list) {
      const g = v.databaseId ?? '';
      if (!groups.has(g)) groups.set(g, []);
      groups.get(g)!.push(v);
    }
    for (const [g, vs] of groups) {
      if (vs.length > 1) {
        for (const v of vs) {
          v.variant = 'conflict';
          v.variantReason = `같은 범위·키·DB(${g || '공통'})에 본문이 다른 선언 ${vs.length}개 — 수동 선택 필요`;
        }
      }
    }
    const usable = (g: string) => {
      const vs = groups.get(g);
      return vs && vs.length === 1 ? vs[0] : undefined;
    };
    let chosen: MapperStatement | undefined;
    if (databaseId) {
      if (groups.has(databaseId)) chosen = usable(databaseId);
      else chosen = usable('');
    } else chosen = usable('');
    for (const v of list) {
      if (v.variant === 'conflict') continue;
      if (v === chosen) {
        v.variant = 'active';
        v.variantReason = v.databaseId ? `실행 DB(${databaseId}) 일치 변형` : databaseId && groups.has(databaseId) ? '공통 변형' : '공통 변형 (databaseId 없음)';
      } else if (!databaseId && v.databaseId) {
        v.variant = 'pending';
        v.variantReason = `원본 실행 DB 미확정 — databaseId="${v.databaseId}" 변형은 DB 확정 후 선택`;
      } else {
        v.variant = 'inactive';
        v.variantReason = chosen
          ? `실행 DB(${databaseId ?? '미확정'})에서는 ${chosen.databaseId ? `databaseId="${chosen.databaseId}"` : '공통'} 변형이 우선`
          : `선택 가능한 변형 없음 (충돌 또는 실행 DB 미일치)`;
      }
    }
  }
}

export function buildStatements(mappers: ParsedMapper[], cfg: ScannerConfig, opts: MapperBuildOptions = {}): MapperBuildResult {
  const moduleOf = opts.moduleOf ?? (() => '');
  const databaseId = opts.databaseId ?? null;
  const ordered = [...mappers].sort(byRank);

  // sql 조각: 범위(모듈)·키별로 모은다. 본문이 다르면 충돌로 보고 include 를 미해석 처리한다.
  const fragGroups = new Map<string, Fragment[]>();
  const fragHash = new Map<Fragment, string>();
  for (const m of ordered) {
    for (const s of childElements(m.root, 'sql')) {
      const key = `${m.namespace}.${s.attrs.id}`;
      const frag: Fragment = { key, el: s, file: m.file, namespace: m.namespace };
      fragHash.set(frag, shortHash(serializeStructure(s)));
      const gk = `${moduleOf(m.file)}|${key}`;
      if (!fragGroups.has(gk)) fragGroups.set(gk, []);
      fragGroups.get(gk)!.push(frag);
    }
  }
  const fragmentConflicts: string[] = [];
  const fragByScope = new Map<string, Fragment>();
  for (const [gk, list] of fragGroups) {
    if (new Set(list.map((f) => fragHash.get(f))).size > 1) fragmentConflicts.push(gk.split('|')[1]);
    else fragByScope.set(gk, list[0]);
  }
  const fragmentsFor = (module: string): Map<string, Fragment> => {
    const map = new Map<string, Fragment>();
    // 같은 모듈 우선, 없으면 다른 모듈에 하나뿐인 조각
    const others = new Map<string, Fragment[]>();
    for (const [gk, f] of fragByScope) {
      const [mod, key] = [gk.slice(0, gk.indexOf('|')), gk.slice(gk.indexOf('|') + 1)];
      if (mod === module) map.set(key, f);
      else others.set(key, [...(others.get(key) ?? []), f]);
    }
    for (const [key, fs] of others) if (!map.has(key) && fs.length === 1) map.set(key, fs[0]);
    return map;
  };
  const fragCache = new Map<string, Map<string, Fragment>>();

  // 물리 선언 수집
  const decls: Decl[] = [];
  for (const m of ordered) {
    for (const el of childElements(m.root)) {
      if (!STATEMENT_TAGS.includes(el.name)) continue;
      const dbId = el.attrs.databaseId?.trim() || undefined;
      decls.push({ mapper: m, el, module: moduleOf(m.file), key: `${m.namespace}.${el.attrs.id ?? ''}`, databaseId: dbId, hash: shortHash(serializeStructure(el)) });
    }
  }

  // 논리 변형: 범위·키·DB·구조 해시가 같으면 하나로 합치고 모든 출처를 보존
  const variantsByGroup = new Map<string, Decl[][]>();
  for (const d of decls) {
    const gk = `${d.module}|${d.key}|${d.databaseId ?? ''}`;
    if (!variantsByGroup.has(gk)) variantsByGroup.set(gk, []);
    const groups = variantsByGroup.get(gk)!;
    const same = groups.find((g) => g[0].hash === d.hash);
    if (same) same.push(d);
    else groups.push([d]);
  }
  const variantCountByKey = new Map<string, number>();
  for (const groups of variantsByGroup.values()) {
    const key = groups[0][0].key;
    variantCountByKey.set(key, (variantCountByKey.get(key) ?? 0) + groups.length);
  }
  const modulesByKey = new Map<string, Set<string>>();
  for (const d of decls) modulesByKey.set(d.key, (modulesByKey.get(d.key) ?? new Set()).add(d.module));

  const matchers = buildFunctionMatchers(cfg);
  const statements: MapperStatement[] = [];
  const primaryFiles = new Set<string>();

  for (const groups of variantsByGroup.values()) {
    groups.forEach((group, idx) => {
      const d = group[0];
      const m = d.mapper;
      const el = d.el;
      primaryFiles.add(m.file);
      const multi = (variantCountByKey.get(d.key) ?? 1) > 1;
      const uid = multi
        ? `${(modulesByKey.get(d.key)?.size ?? 1) > 1 && d.module ? `${d.module}:` : ''}${d.key}${d.databaseId ? `@${d.databaseId}` : ''}${idx > 0 ? `#${idx + 1}` : ''}`
        : d.key;
      if (!fragCache.has(d.module)) fragCache.set(d.module, fragmentsFor(d.module));
      const fragments = fragCache.get(d.module)!;
      const fl = new Flattener(fragments);
      fl.walk(el, m.file, m.namespace, new Set());
      const sql = fl.sql;
      const loc = fl.locator();
      const lex = lexSql(sql);

      let oracle = detectOracle(sql, lex, loc);
      let functions = detectFunctions(sql, lex, loc, matchers);
      const procedures = detectProcedures(lex);
      const params = dedupeParams(detectParams(lex, loc), fl.foreachVars);

      // <selectKey> 별도 분석
      let selectKey: SelectKeyInfo | undefined;
      const sk = childElements(el, 'selectKey')[0];
      if (sk) {
        const skf = new Flattener(fragments);
        skf.walk(sk, m.file, m.namespace, new Set());
        const skLex = lexSql(skf.sql);
        const skLoc = skf.locator();
        const seqs = new Set<string>();
        const seqRe = /\b([A-Za-z_][\w$#]*)\s*\.\s*(?:NEXTVAL|CURRVAL)\b/gi;
        let sm: RegExpExecArray | null;
        while ((sm = seqRe.exec(skLex.masked))) seqs.add(sm[1].toUpperCase());
        selectKey = {
          file: m.file,
          line: sk.line,
          order: sk.attrs.order,
          keyProperty: sk.attrs.keyProperty,
          sql: skf.sql.replace(/\s+/g, ' ').trim(),
          sequences: [...seqs],
          usesDual: /\bDUAL\b/i.test(skLex.masked),
        };
        oracle = [...detectOracle(skf.sql, skLex, skLoc), ...oracle];
        functions = [...detectFunctions(skf.sql, skLex, skLoc, matchers), ...functions];
      }

      const callable = (el.attrs.statementType ?? '').toUpperCase() === 'CALLABLE';
      const tables = detectTables(lex);
      const dynamic = { ...fl.dynamic };
      dynamic.total = dynamic.if + dynamic.choose + dynamic.foreach + dynamic.where + dynamic.set + dynamic.trim;
      const dollarCount = params.filter((p) => p.kind === '$').length;
      const diff = scoreDifficulty(
        { oracle, functions, callable, dollarParamCount: dollarCount, dynamicTagCount: dynamic.if + dynamic.choose + dynamic.foreach },
        cfg,
      );
      const rec = recommend({ kind: el.name as StatementKind, callable, oracle, dynamic, tables, sql: lex.masked }, cfg);
      const unresolved = [...fl.unresolved];
      for (const inc of fl.unresolved) {
        const full = inc.includes('.') ? inc : `${m.namespace}.${inc}`;
        if (fragmentConflicts.includes(full)) unresolved[unresolved.indexOf(inc)] = `${inc} (본문이 다른 조각 충돌)`;
      }

      statements.push({
        key: d.key,
        uid,
        ...(d.databaseId ? { databaseId: d.databaseId } : {}),
        module: d.module,
        sources: group.map((x) => ({ file: x.mapper.file, line: x.el.line })),
        structureHash: d.hash,
        variant: 'active',
        variantReason: '',
        namespace: m.namespace,
        id: el.attrs.id ?? '',
        kind: el.name as StatementKind,
        file: m.file,
        line: el.line,
        endLine: el.endLine,
        parameterType: el.attrs.parameterType,
        resultType: el.attrs.resultType,
        resultMap: el.attrs.resultMap,
        sql: sql.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim(),
        includes: fl.includes,
        unresolvedIncludes: unresolved,
        params,
        conditionKeys: [...fl.conditionKeys].filter((k) => !fl.foreachVars.has(k)),
        tables,
        oracle,
        functions,
        procedures,
        selectKey,
        callable,
        dynamic,
        recommendation: rec.recommendation,
        recommendationReason: rec.reason,
        difficulty: diff.level,
        difficultyScore: diff.score,
        difficultyReasons: diff.reasons,
      });
    });
  }
  selectVariants(statements, databaseId);
  // 원래 파일 경로·선언 순서로 정렬 (결정적 출력)
  const order = new Map(mappers.map((m, i) => [m.file, i]));
  statements.sort((a, b) => (order.get(a.file)! - order.get(b.file)!) || a.line - b.line || a.uid.localeCompare(b.uid));

  // 대표 출처가 하나도 없는 파일 = 모든 선언이 다른 파일의 사본 (논리적으로 병합, 출처 보존)
  const copies: { file: string; reason: string }[] = [];
  const kept: ParsedMapper[] = [];
  for (const m of mappers) {
    const hasStatements = decls.some((d) => d.mapper === m);
    if (hasStatements && !primaryFiles.has(m.file)) {
      const twin = statements.find((s) => s.sources.some((src) => src.file === m.file));
      copies.push({ file: m.file, reason: `중복 매퍼 — ${twin?.file ?? '다른 파일'} 와 같은 namespace/id·본문 (사본 — 출처 보존, 논리적으로 병합)` });
    } else kept.push(m);
  }

  const resultMaps: ResultMapInfo[] = [];
  const seenRm = new Set<string>();
  for (const m of [...kept].sort(byRank)) {
    for (const rm of parseResultMaps(m)) {
      const k = `${moduleOf(m.file)}|${rm.key}`;
      if (seenRm.has(k)) continue;
      seenRm.add(k);
      resultMaps.push(rm);
    }
  }
  resultMaps.sort((a, b) => (order.get(a.file)! - order.get(b.file)!) || a.line - b.line);

  const files: MapperFileInfo[] = kept.map((m) => ({
    file: m.file,
    namespace: m.namespace,
    statements: statements.filter((s) => s.sources.some((src) => src.file === m.file)).map((s) => s.uid),
    resultMaps: childElements(m.root, 'resultMap').map((r) => `${m.namespace}.${r.attrs.id}`),
    sqlFragments: childElements(m.root, 'sql').map((s) => `${m.namespace}.${s.attrs.id}`),
  }));

  const sqlFragments: SqlFragmentInfo[] = [];
  const seenFrag = new Set<string>();
  for (const list of fragGroups.values()) {
    for (const f of list) {
      if (seenFrag.has(f.key) && copies.some((c) => c.file === f.file)) continue;
      if (seenFrag.has(f.key)) continue;
      seenFrag.add(f.key);
      sqlFragments.push({ key: f.key, file: f.file, line: f.el.line, endLine: f.el.endLine });
    }
  }

  return {
    files,
    statements,
    resultMaps,
    sqlFragments,
    copies,
    fragmentConflicts,
    view: {
      declarations: decls.length,
      variants: statements.length,
      active: statements.filter((s) => s.variant === 'active').length,
      conflicts: statements.filter((s) => s.variant === 'conflict').length,
      pending: statements.filter((s) => s.variant === 'pending').length,
      databaseId,
    },
  };
}

const STATEMENT_TAGS = ['select', 'insert', 'update', 'delete'];
