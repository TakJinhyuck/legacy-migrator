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
}

export function buildStatements(mappers: ParsedMapper[], cfg: ScannerConfig): MapperBuildResult {
  const fragments = new Map<string, Fragment>();
  for (const m of mappers) {
    for (const s of childElements(m.root, 'sql')) {
      const key = `${m.namespace}.${s.attrs.id}`;
      fragments.set(key, { key, el: s, file: m.file, namespace: m.namespace });
    }
  }
  const matchers = buildFunctionMatchers(cfg);
  const files: MapperFileInfo[] = [];
  const statements: MapperStatement[] = [];
  const resultMaps: ResultMapInfo[] = [];

  for (const m of mappers) {
    const rms = parseResultMaps(m);
    resultMaps.push(...rms);
    const info: MapperFileInfo = {
      file: m.file,
      namespace: m.namespace,
      statements: [],
      resultMaps: rms.map((r) => r.key),
      sqlFragments: childElements(m.root, 'sql').map((s) => `${m.namespace}.${s.attrs.id}`),
    };

    for (const el of childElements(m.root)) {
      if (!['select', 'insert', 'update', 'delete'].includes(el.name)) continue;
      const id = el.attrs.id ?? '';
      const key = `${m.namespace}.${id}`;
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

      statements.push({
        key,
        namespace: m.namespace,
        id,
        kind: el.name as StatementKind,
        file: m.file,
        line: el.line,
        endLine: el.endLine,
        parameterType: el.attrs.parameterType,
        resultType: el.attrs.resultType,
        resultMap: el.attrs.resultMap,
        sql: sql.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim(),
        includes: fl.includes,
        unresolvedIncludes: fl.unresolved,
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
      info.statements.push(key);
    }
    files.push(info);
  }
  const sqlFragments: SqlFragmentInfo[] = [...fragments.values()].map((f) => ({ key: f.key, file: f.file, line: f.el.line, endLine: f.el.endLine }));
  return { files, statements, resultMaps, sqlFragments };
}

const STATEMENT_TAGS = ['select', 'insert', 'update', 'delete'];

/** 원본 소스일수록 낮은 값: src/ 아래 → 경로 깊이가 얕은 것 → 사전순 */
function mapperPathRank(file: string): [number, number, string] {
  const parts = file.split('/');
  return [parts.includes('src') ? 0 : 1, parts.length, file];
}

/**
 * 같은 namespace 의 같은 statement id 를 가진 매퍼 파일이 여러 벌 있으면(빌드 산출물 복사본, 백업 폴더 등)
 * 원본에 가까운 한 파일만 남긴다. MyBatis 도 같은 id 중복을 허용하지 않으므로 겹치는 파일은 통째로 제외한다.
 * namespace 를 여러 파일로 나눴더라도 id 가 겹치지 않으면 모두 유지한다.
 */
export function dedupeMappers(mappers: ParsedMapper[]): { kept: ParsedMapper[]; dropped: { file: string; reason: string }[] } {
  const ordered = [...mappers].sort((a, b) => {
    const ra = mapperPathRank(a.file);
    const rb = mapperPathRank(b.file);
    return ra[0] - rb[0] || ra[1] - rb[1] || ra[2].localeCompare(rb[2]);
  });
  const owner = new Map<string, string>(); // statement key → 채택된 파일
  const keptSet = new Set<ParsedMapper>();
  const dropped: { file: string; reason: string }[] = [];
  for (const m of ordered) {
    const keys = childElements(m.root)
      .filter((el) => STATEMENT_TAGS.includes(el.name))
      .map((el) => `${m.namespace}.${el.attrs.id ?? ''}`);
    const clash = keys.find((k) => owner.has(k));
    if (clash) {
      dropped.push({ file: m.file, reason: `중복 매퍼 — ${owner.get(clash)} 와 같은 namespace/id (${clash}) 를 가짐(제외)` });
      continue;
    }
    for (const k of keys) owner.set(k, m.file);
    keptSet.add(m);
  }
  // 원래(파일 경로) 순서 유지
  return { kept: mappers.filter((m) => keptSet.has(m)), dropped };
}
