/**
 * Oracle SQL 규칙 기반 분석기.
 * - 주석/문자열 리터럴을 같은 길이의 공백으로 마스킹한 뒤(줄바꿈·인덱스 보존) 정규식 규칙을 적용한다.
 * - 옵티마이저 힌트(/*+ ... *\/)는 마스킹 전에 별도로 수집한다.
 */
import type { ScannerConfig } from './config';
import type { Crud, FunctionCall, OracleFinding, ParamRef, TableRef } from './types';

export interface Located {
  file: string;
  line: number;
}
/** 평탄화 SQL 의 문자 인덱스 → 원본 파일/라인 */
export type Locator = (index: number) => Located;

export interface LexResult {
  masked: string;
  hints: { start: number; end: number; text: string }[];
  comments: { start: number; end: number }[];
}

function blank(s: string): string {
  return s.replace(/[^\n]/g, ' ');
}

/** 주석·문자열 내용을 공백으로 치환한다. 따옴표는 남긴다. 길이·줄바꿈 보존. */
export function lexSql(sql: string): LexResult {
  const hints: LexResult['hints'] = [];
  const comments: LexResult['comments'] = [];
  let out = '';
  let i = 0;
  const n = sql.length;
  while (i < n) {
    const c = sql[i];
    const c2 = sql[i + 1];
    if (c === "'") {
      let j = i + 1;
      while (j < n) {
        if (sql[j] === "'") {
          if (sql[j + 1] === "'") {
            j += 2;
            continue;
          }
          break;
        }
        j++;
      }
      const end = Math.min(j, n - 1);
      out += "'" + blank(sql.slice(i + 1, end)) + (j < n ? "'" : '');
      i = j + 1;
      continue;
    }
    if (c === '/' && c2 === '*') {
      const close = sql.indexOf('*/', i + 2);
      const end = close === -1 ? n : close + 2;
      const text = sql.slice(i, end);
      if (sql[i + 2] === '+') hints.push({ start: i, end, text });
      else comments.push({ start: i, end });
      out += blank(text);
      i = end;
      continue;
    }
    if (c === '-' && c2 === '-') {
      const nl = sql.indexOf('\n', i);
      const end = nl === -1 ? n : nl;
      comments.push({ start: i, end });
      out += blank(sql.slice(i, end));
      i = end;
      continue;
    }
    out += c;
    i++;
  }
  return { masked: out, hints, comments };
}

interface OracleRule {
  rule: string;
  label: string;
  re: RegExp;
  /** 난이도 가중치 키 (scanner.config.json difficulty.weights) */
  weightKey: string;
  /** 전환 가이드 한 줄 */
  hint: string;
}

export const ORACLE_RULES: OracleRule[] = [
  { rule: 'outerJoinPlus', label: '(+) 외부조인', re: /\(\s*\+\s*\)/g, weightKey: 'outerJoinPlus', hint: 'ANSI LEFT/RIGHT OUTER JOIN 으로 변경' },
  { rule: 'rownum', label: 'ROWNUM', re: /\bROWNUM\b/gi, weightKey: 'rownum', hint: 'LIMIT/OFFSET 또는 Pageable 로 변경' },
  { rule: 'nvl2', label: 'NVL2', re: /\bNVL2\s*\(/gi, weightKey: 'nvl', hint: 'CASE WHEN ... IS NOT NULL 로 변경' },
  { rule: 'nvl', label: 'NVL', re: /\bNVL\s*\(/gi, weightKey: 'nvl', hint: 'IFNULL/COALESCE 로 변경' },
  { rule: 'decode', label: 'DECODE', re: /\bDECODE\s*\(/gi, weightKey: 'decode', hint: 'CASE WHEN 또는 Java enum 으로 변경' },
  { rule: 'merge', label: 'MERGE INTO', re: /\bMERGE\s+INTO\b/gi, weightKey: 'merge', hint: 'INSERT ... ON DUPLICATE KEY UPDATE 또는 조회 후 save()' },
  { rule: 'connectBy', label: 'CONNECT BY', re: /\bCONNECT\s+BY\b/gi, weightKey: 'connectBy', hint: 'MySQL 8 WITH RECURSIVE 또는 Java 트리 조립' },
  { rule: 'startWith', label: 'START WITH', re: /\bSTART\s+WITH\b/gi, weightKey: 'connectBy', hint: 'WITH RECURSIVE 의 앵커 조건으로 변경' },
  { rule: 'sysConnectByPath', label: 'SYS_CONNECT_BY_PATH', re: /\bSYS_CONNECT_BY_PATH\s*\(/gi, weightKey: 'connectBy', hint: 'WITH RECURSIVE 에서 CONCAT 누적' },
  { rule: 'orderSiblings', label: 'ORDER SIBLINGS BY', re: /\bORDER\s+SIBLINGS\s+BY\b/gi, weightKey: 'connectBy', hint: '경로 컬럼 기준 정렬로 대체' },
  { rule: 'sysdate', label: 'SYSDATE', re: /\bSYS(?:DATE|TIMESTAMP)\b/gi, weightKey: 'dateFunction', hint: 'NOW() 또는 LocalDateTime.now()' },
  { rule: 'toChar', label: 'TO_CHAR', re: /\bTO_CHAR\s*\(/gi, weightKey: 'dateFunction', hint: 'DATE_FORMAT 또는 Java 포맷팅' },
  { rule: 'toDate', label: 'TO_DATE', re: /\bTO_DATE\s*\(/gi, weightKey: 'dateFunction', hint: 'STR_TO_DATE 또는 LocalDate 파라미터' },
  { rule: 'toNumber', label: 'TO_NUMBER', re: /\bTO_NUMBER\s*\(/gi, weightKey: 'dateFunction', hint: 'CAST(... AS DECIMAL)' },
  { rule: 'trunc', label: 'TRUNC', re: /\bTRUNC\s*\(/gi, weightKey: 'dateFunction', hint: 'DATE()/TRUNCATE() 등 용도별 변경' },
  { rule: 'addMonths', label: 'ADD_MONTHS', re: /\bADD_MONTHS\s*\(/gi, weightKey: 'dateFunction', hint: 'DATE_ADD(..., INTERVAL n MONTH)' },
  { rule: 'monthsBetween', label: 'MONTHS_BETWEEN', re: /\bMONTHS_BETWEEN\s*\(/gi, weightKey: 'dateFunction', hint: 'TIMESTAMPDIFF(MONTH, ...)' },
  { rule: 'dual', label: 'FROM DUAL', re: /\bFROM\s+DUAL\b/gi, weightKey: 'dual', hint: 'MySQL 은 FROM 생략 가능' },
  { rule: 'nextval', label: '.NEXTVAL', re: /\b[A-Za-z_][\w$#]*\s*\.\s*NEXTVAL\b/gi, weightKey: 'selectKeySequence', hint: 'AUTO_INCREMENT / GenerationType.IDENTITY' },
  { rule: 'currval', label: '.CURRVAL', re: /\b[A-Za-z_][\w$#]*\s*\.\s*CURRVAL\b/gi, weightKey: 'selectKeySequence', hint: 'LAST_INSERT_ID() 또는 엔티티 ID 반환값' },
  { rule: 'concat', label: '|| 문자열 연결', re: /\|\|/g, weightKey: 'etc', hint: 'MySQL 에서 || 는 OR — CONCAT() 으로 변경 필수' },
  { rule: 'listagg', label: 'LISTAGG', re: /\bLISTAGG\s*\(/gi, weightKey: 'etc', hint: 'GROUP_CONCAT 으로 변경' },
  { rule: 'rowid', label: 'ROWID', re: /\bROWID\b/gi, weightKey: 'etc', hint: 'PK 컬럼 기준으로 변경' },
  { rule: 'minus', label: 'MINUS', re: /\bMINUS\b/gi, weightKey: 'etc', hint: 'NOT EXISTS 또는 EXCEPT(MySQL 8.0.31+)' },
];

/** 힌트 규칙(별도 수집) */
export const HINT_RULE = { rule: 'hint', label: '옵티마이저 힌트', weightKey: 'hint', hint: 'MySQL 인덱스 힌트로 재검토 또는 제거' };

export function ruleHint(rule: string): string {
  if (rule === 'hint') return HINT_RULE.hint;
  return ORACLE_RULES.find((r) => r.rule === rule)?.hint ?? '';
}
export function ruleWeightKey(rule: string): string {
  if (rule === 'hint') return 'hint';
  return ORACLE_RULES.find((r) => r.rule === rule)?.weightKey ?? 'etc';
}

function lineSnippet(text: string, index: number): string {
  const s = text.lastIndexOf('\n', index - 1) + 1;
  let e = text.indexOf('\n', index);
  if (e === -1) e = text.length;
  const line = text.slice(s, e).trim().replace(/\s+/g, ' ');
  return line.length > 140 ? line.slice(0, 137) + '...' : line;
}

export function detectOracle(sql: string, lex: LexResult, loc: Locator): OracleFinding[] {
  const out: OracleFinding[] = [];
  for (const h of lex.hints) {
    const l = loc(h.start);
    out.push({ rule: 'hint', label: HINT_RULE.label, file: l.file, line: l.line, snippet: h.text.replace(/\s+/g, ' ').slice(0, 140) });
  }
  // NVL2 가 NVL 규칙에도 걸리지 않도록 이미 잡힌 위치는 제외
  const taken = new Set<number>();
  for (const rule of ORACLE_RULES) {
    rule.re.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = rule.re.exec(lex.masked))) {
      if (taken.has(m.index)) continue;
      taken.add(m.index);
      const l = loc(m.index);
      out.push({ rule: rule.rule, label: rule.label, file: l.file, line: l.line, snippet: lineSnippet(sql, m.index) });
    }
  }
  out.sort((a, b) => (a.file === b.file ? a.line - b.line : a.file < b.file ? -1 : 1));
  return out;
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** 괄호 짝 맞추기 (마스킹된 텍스트 기준). open 은 '(' 위치. 닫는 괄호 위치 또는 -1 */
export function matchParen(text: string, open: number): number {
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    const c = text[i];
    if (c === '(') depth++;
    else if (c === ')') {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

export function buildFunctionMatchers(cfg: Pick<ScannerConfig, 'functionPrefixes' | 'extraFunctionPatterns'>): RegExp[] {
  const prefixes = cfg.functionPrefixes.map(escapeRe).join('|');
  const list: RegExp[] = [new RegExp(`\\b(?:([A-Za-z_][\\w$#]*)\\s*\\.\\s*)?((?:${prefixes})[\\w$#]*)\\s*\\(`, 'gi')];
  for (const p of cfg.extraFunctionPatterns ?? []) {
    try {
      list.push(new RegExp(`\\b()(${p})\\s*\\(`, 'gi'));
    } catch {
      /* 잘못된 패턴은 무시 */
    }
  }
  return list;
}

export function detectFunctions(sql: string, lex: LexResult, loc: Locator, matchers: RegExp[]): FunctionCall[] {
  const out: FunctionCall[] = [];
  const seen = new Set<number>();
  for (const re of matchers) {
    re.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(lex.masked))) {
      const nameStart = m.index + m[0].indexOf(m[2]);
      if (seen.has(nameStart)) continue;
      seen.add(nameStart);
      let schema = m[1] || undefined;
      let name = m[2];
      if (!schema && name.includes('.')) {
        const idx = name.lastIndexOf('.');
        schema = name.slice(0, idx);
        name = name.slice(idx + 1);
      }
      const open = m.index + m[0].length - 1;
      const close = matchParen(lex.masked, open);
      let args = sql.slice(open + 1, close === -1 ? Math.min(sql.length, open + 160) : close);
      args = args.replace(/\s+/g, ' ').trim();
      if (args.length > 160) args = args.slice(0, 157) + '...';
      const l = loc(m.index);
      out.push({
        name: name.toUpperCase().replace(/\s+/g, ''),
        schema: schema ? schema.toUpperCase() : undefined,
        raw: m[0].slice(0, -1).replace(/\s+/g, '').trim(),
        args,
        file: l.file,
        line: l.line,
      });
    }
  }
  return out;
}

export function detectProcedures(lex: LexResult): string[] {
  const out = new Set<string>();
  const re = /\bCALL\s+([A-Za-z_][\w$#.]*)/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(lex.masked))) out.add(m[1].toUpperCase());
  return [...out];
}

export function detectParams(lex: LexResult, loc: Locator): ParamRef[] {
  const out: ParamRef[] = [];
  const re = /([#$])\{\s*([^},\s]+)[^}]*\}/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(lex.masked))) {
    const l = loc(m.index);
    out.push({ name: m[2], kind: m[1] as '#' | '$', file: l.file, line: l.line });
  }
  return out;
}

const STOP_WORDS = new Set([
  'WHERE', 'GROUP', 'ORDER', 'CONNECT', 'START', 'UNION', 'MINUS', 'INTERSECT', 'HAVING', 'ON', 'LEFT', 'RIGHT',
  'INNER', 'OUTER', 'FULL', 'CROSS', 'JOIN', 'SET', 'VALUES', 'SELECT', 'FROM', 'AND', 'OR', 'WHEN', 'THEN', 'USING',
  'AS', 'WITH', 'FOR', 'INTO', 'NATURAL', 'PARTITION', 'FETCH', 'OFFSET', 'LIMIT', 'PIVOT', 'UNPIVOT', 'MODEL',
  'SAMPLE', 'LATERAL', 'TABLE',
]);
const IDENT = /^[A-Za-z_][\w$#]*(?:\s*\.\s*[A-Za-z_][\w$#]*)?/;

function cleanIdent(s: string): string {
  return s.replace(/\s+/g, '').toUpperCase();
}

/** 참조 테이블과 CRUD 추출 */
export function detectTables(lex: LexResult): TableRef[] {
  // 파라미터 표현식은 공백 처리
  const text = lex.masked.replace(/[#$]\{[^}]*\}/g, (s) => ' '.repeat(s.length));
  const map = new Map<string, Set<Crud>>();
  const add = (t: string, c: Crud) => {
    const name = cleanIdent(t);
    if (!name || name === 'DUAL' || STOP_WORDS.has(name)) return;
    if (!map.has(name)) map.set(name, new Set());
    map.get(name)!.add(c);
  };

  const prevWord = (idx: number): string => {
    const before = text.slice(Math.max(0, idx - 40), idx);
    const m = /([A-Za-z_]+)\s*$/.exec(before);
    return m ? m[1].toUpperCase() : '';
  };

  // FROM 절 (콤마 조인 포함)
  const fromRe = /\bFROM\b/gi;
  let m: RegExpExecArray | null;
  while ((m = fromRe.exec(text))) {
    if (prevWord(m.index) === 'DELETE') continue;
    let i = m.index + m[0].length;
    for (let guard = 0; guard < 50; guard++) {
      while (i < text.length && /\s/.test(text[i])) i++;
      if (text[i] === '(') {
        const close = matchParen(text, i);
        if (close === -1) break;
        i = close + 1;
      } else {
        const id = IDENT.exec(text.slice(i));
        if (!id) break;
        if (STOP_WORDS.has(cleanIdent(id[0]))) break;
        add(id[0], 'R');
        i += id[0].length;
      }
      // alias
      const rest = text.slice(i);
      const alias = /^\s+(?:AS\s+)?([A-Za-z_][\w$#]*)/i.exec(rest);
      if (alias && !STOP_WORDS.has(alias[1].toUpperCase())) i += alias[0].length;
      while (i < text.length && /\s/.test(text[i])) i++;
      if (text[i] === ',') {
        i++;
        continue;
      }
      break;
    }
  }

  const simple: [RegExp, Crud][] = [
    [/\bJOIN\s+([A-Za-z_][\w$#]*(?:\s*\.\s*[A-Za-z_][\w$#]*)?)/gi, 'R'],
    [/\bINSERT\s+INTO\s+([A-Za-z_][\w$#]*(?:\s*\.\s*[A-Za-z_][\w$#]*)?)/gi, 'C'],
    [/\bMERGE\s+INTO\s+([A-Za-z_][\w$#]*(?:\s*\.\s*[A-Za-z_][\w$#]*)?)/gi, 'MERGE'],
    [/\bUSING\s+([A-Za-z_][\w$#]*(?:\s*\.\s*[A-Za-z_][\w$#]*)?)/gi, 'R'],
    [/\bDELETE\s+(?:FROM\s+)?([A-Za-z_][\w$#]*(?:\s*\.\s*[A-Za-z_][\w$#]*)?)/gi, 'D'],
  ];
  for (const [re, crud] of simple) {
    re.lastIndex = 0;
    while ((m = re.exec(text))) add(m[1], crud);
  }
  const upd = /\bUPDATE\s+([A-Za-z_][\w$#]*(?:\s*\.\s*[A-Za-z_][\w$#]*)?)/gi;
  while ((m = upd.exec(text))) {
    const w = cleanIdent(m[1]);
    if (w === 'SET' || ['OF', 'NOWAIT', 'WAIT', 'SKIP'].includes(w)) continue;
    if (prevWord(m.index) === 'FOR') continue;
    add(m[1], 'U');
  }

  const order: Crud[] = ['C', 'R', 'U', 'D', 'MERGE'];
  return [...map.entries()]
    .map(([table, set]) => ({ table, crud: order.filter((c) => set.has(c)) }))
    .sort((a, b) => a.table.localeCompare(b.table));
}

/** 하이라이트용 구간: 원문 텍스트 한 덩어리에서 FC_*·Oracle 문법·${} 위치를 찾는다. */
export interface HighlightSpan {
  start: number;
  end: number;
  kind: 'fn' | 'oracle' | 'dollar';
  title: string;
}

export function findHighlightSpans(text: string, matchers: RegExp[]): HighlightSpan[] {
  // XML 주석 영역은 제외
  const xmlMasked = text.replace(/<!--[\s\S]*?-->/g, (s) => blank(s));
  const lex = lexSql(xmlMasked.replace(/&apos;/g, '______').replace(/&#39;/g, '_____'));
  const spans: HighlightSpan[] = [];
  for (const re of matchers) {
    re.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(lex.masked))) {
      const nameEnd = m.index + m[0].length - 1;
      spans.push({ start: m.index, end: nameEnd, kind: 'fn', title: '사용자 정의 함수 → Java 로직 분리 대상' });
    }
  }
  for (const h of lex.hints) spans.push({ start: h.start, end: h.end, kind: 'oracle', title: HINT_RULE.hint });
  for (const rule of ORACLE_RULES) {
    rule.re.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = rule.re.exec(lex.masked))) {
      let end = m.index + m[0].length;
      if (m[0].endsWith('(')) end--;
      spans.push({ start: m.index, end, kind: 'oracle', title: `${rule.label}: ${rule.hint}` });
    }
  }
  const dre = /\$\{[^}]*\}/g;
  let m: RegExpExecArray | null;
  while ((m = dre.exec(lex.masked))) {
    spans.push({ start: m.index, end: m.index + m[0].length, kind: 'dollar', title: '${} 동적 치환 — SQL Injection 주의' });
  }
  spans.sort((a, b) => a.start - b.start || b.end - a.end);
  // 겹침 제거
  const out: HighlightSpan[] = [];
  let last = -1;
  for (const s of spans) {
    if (s.start < last) continue;
    out.push(s);
    last = s.end;
  }
  return out;
}
