/**
 * Phase 6 · 공통 함수 분석기.
 * - 메서드 본문을 정규화(주석·서식·지역 이름)해 중복 후보를 모으되 리터럴·연산자·호출 대상은 보존한다.
 * - 지원하는 계약 종류(문자열 판정·금액 반올림·날짜 파싱)는 Java 의미를 재현한 평가기로 필수 반례를 실행한다.
 *   결과가 하나라도 다르면 같은 계약으로 묶지 않고 자동 치환을 막는다. 평가할 수 없으면 '계약 미확인 — 유지'.
 * - 유사도 점수만으로 변경하지 않는다. 메서드 내부 반복 구간 추출은 아직 지원하지 않는다(보류로 표시).
 */
import { createHash } from 'node:crypto';
import { parseJavaFile } from '../scanner/java';

export type ContractKind = 'string-predicate' | 'money-round' | 'date-parse' | 'unknown';

export interface FunctionInfo {
  symbol: string;
  className: string;
  name: string;
  file: string;
  line: number;
  isStatic: boolean;
  isPublic: boolean;
  paramTypes: string[];
  returnType: string;
  body: string;
  normalizedHash: string;
  contract: ContractKind;
  /** 반례별 결과 (평가 가능할 때) */
  behavior: Record<string, string> | null;
  unsupported?: string;
}

export interface ContractGroup {
  groupId: string;
  contract: ContractKind;
  members: string[];
  behavior: Record<string, string>;
}

export interface Counterexample {
  input: string;
  expected: string;
  actual: string;
}

export interface ReplacementCandidate {
  id: string;
  kind: 'jdk-api' | 'internal-duplicate' | 'company-function';
  from: string[];
  to: string;
  requiresJava?: number;
  status: 'possible' | 'blocked' | 'keep';
  reasons: string[];
  counterexamples: Counterexample[];
  ruleId?: string;
}

export interface FunctionAnalysis {
  functions: FunctionInfo[];
  duplicateGroups: { hash: string; members: string[] }[];
  contractGroups: ContractGroup[];
  candidates: ReplacementCandidate[];
  unsupportedNotes: string[];
}

/** 문자열 계약 필수 반례 (null, 빈 문자열, 공백, 탭, U+2003, 앞뒤 공백, 일반 문자) */
export const STRING_COUNTEREXAMPLES: (string | null)[] = [null, '', ' ', '\t', '\u2003', ' a ', 'a'];
export const MONEY_COUNTEREXAMPLES = ['0', '0.5', '1.5', '2.5', '-0.5', '-2.5', '1.49'];
export const DATE_COUNTEREXAMPLES = ['2024-02-29', '2023-02-29', '2024-13-01', '2024-04-31', '2024-1-5'];

export const showInput = (s: string | null) => (s === null ? 'null' : JSON.stringify(s).replace(/\u2003/g, '\\u2003'));

// ── Java 문자열 의미 ────────────────────────────────────────────────
const javaTrim = (s: string) => {
  let a = 0;
  let b = s.length;
  while (a < b && s.charCodeAt(a) <= 0x20) a++;
  while (b > a && s.charCodeAt(b - 1) <= 0x20) b--;
  return s.slice(a, b);
};
/** Character.isWhitespace — 줄 바꿈 없는 공백(U+00A0·U+2007·U+202F)은 제외 */
export const javaIsWhitespace = (ch: string) => /[\t\n\u000B\f\r\u001C-\u001F]/.test(ch) || (/[\p{Zs}\p{Zl}\p{Zp}]/u.test(ch) && !/[\u00A0\u2007\u202F]/.test(ch));
const javaStrip = (s: string) => {
  const cs = [...s];
  let a = 0;
  let b = cs.length;
  while (a < b && javaIsWhitespace(cs[a])) a++;
  while (b > a && javaIsWhitespace(cs[b - 1])) b--;
  return cs.slice(a, b).join('');
};

class JavaNpe extends Error {}

type Val = string | number | boolean | null;

// ── 제한된 Java 식 평가기 (허용 목록: ==, !=, !, &&, ||, 비교, 문자열 메서드 몇 개, StringUtils) ──
type Tok = { t: 'id' | 'num' | 'str' | 'op'; v: string };

function tokenizeExpr(src: string): Tok[] {
  const out: Tok[] = [];
  let i = 0;
  while (i < src.length) {
    const c = src[i];
    if (/\s/.test(c)) {
      i++;
      continue;
    }
    if (c === '"') {
      let j = i + 1;
      let s = '';
      while (j < src.length && src[j] !== '"') {
        if (src[j] === '\\') {
          const n = src[j + 1];
          if (n === 'u') {
            s += String.fromCharCode(parseInt(src.slice(j + 2, j + 6), 16));
            j += 6;
            continue;
          }
          s += n === 't' ? '\t' : n === 'n' ? '\n' : n;
          j += 2;
          continue;
        }
        s += src[j++];
      }
      out.push({ t: 'str', v: s });
      i = j + 1;
      continue;
    }
    const two = src.slice(i, i + 2);
    if (['||', '&&', '==', '!=', '>=', '<='].includes(two)) {
      out.push({ t: 'op', v: two });
      i += 2;
      continue;
    }
    if ('!().,<>'.includes(c)) {
      out.push({ t: 'op', v: c });
      i++;
      continue;
    }
    const m = /^[A-Za-z_$][\w$]*/.exec(src.slice(i));
    if (m) {
      out.push({ t: 'id', v: m[0] });
      i += m[0].length;
      continue;
    }
    const n = /^\d+/.exec(src.slice(i));
    if (n) {
      out.push({ t: 'num', v: n[0] });
      i += n[0].length;
      continue;
    }
    throw new Error(`지원하지 않는 문자: ${c}`);
  }
  return out;
}

type Node =
  | { k: 'lit'; v: Val }
  | { k: 'var'; name: string }
  | { k: 'not'; e: Node }
  | { k: 'bin'; op: string; a: Node; b: Node }
  | { k: 'call'; target: Node | null; owner?: string; name: string; args: Node[] };

export function parseExpr(src: string): Node {
  const toks = tokenizeExpr(src);
  let p = 0;
  const peek = () => toks[p];
  const eat = (v?: string) => {
    const t = toks[p++];
    if (!t || (v && t.v !== v)) throw new Error(`구문 오류 근처: ${t?.v ?? '끝'}`);
    return t;
  };
  const or = (): Node => {
    let a = and();
    while (peek()?.v === '||') {
      eat();
      a = { k: 'bin', op: '||', a, b: and() };
    }
    return a;
  };
  const and = (): Node => {
    let a = unary();
    while (peek()?.v === '&&') {
      eat();
      a = { k: 'bin', op: '&&', a, b: unary() };
    }
    return a;
  };
  const unary = (): Node => {
    if (peek()?.v === '!') {
      eat();
      return { k: 'not', e: unary() };
    }
    return cmp();
  };
  const cmp = (): Node => {
    const a = postfix();
    const op = peek();
    if (op && ['==', '!=', '>', '<', '>=', '<='].includes(op.v)) {
      eat();
      return { k: 'bin', op: op.v, a, b: postfix() };
    }
    return a;
  };
  const args = (): Node[] => {
    eat('(');
    const out: Node[] = [];
    if (peek()?.v !== ')') {
      out.push(or());
      while (peek()?.v === ',') {
        eat();
        out.push(or());
      }
    }
    eat(')');
    return out;
  };
  const postfix = (): Node => {
    let n = primary();
    while (peek()?.v === '.') {
      eat();
      const name = eat().v;
      n = { k: 'call', target: n, name, args: args() };
    }
    return n;
  };
  const primary = (): Node => {
    const t = peek();
    if (!t) throw new Error('식이 끝났습니다');
    if (t.v === '(') {
      eat();
      const e = or();
      eat(')');
      return e;
    }
    if (t.t === 'str') {
      eat();
      return { k: 'lit', v: t.v };
    }
    if (t.t === 'num') {
      eat();
      return { k: 'lit', v: Number(t.v) };
    }
    if (t.t === 'id') {
      eat();
      if (t.v === 'null') return { k: 'lit', v: null };
      if (t.v === 'true' || t.v === 'false') return { k: 'lit', v: t.v === 'true' };
      // 정적 호출 Owner.method(x)
      if (/^[A-Z]/.test(t.v) && peek()?.v === '.' && toks[p + 1]?.t === 'id' && toks[p + 2]?.v === '(') {
        eat('.');
        const name = eat().v;
        return { k: 'call', target: null, owner: t.v, name, args: args() };
      }
      return { k: 'var', name: t.v };
    }
    throw new Error(`예상하지 못한 토큰 ${t.v}`);
  };
  const n = or();
  if (p !== toks.length) throw new Error(`남은 토큰: ${toks[p].v}`);
  return n;
}

function evalNode(n: Node, env: Record<string, Val>): Val {
  switch (n.k) {
    case 'lit':
      return n.v;
    case 'var':
      if (!(n.name in env)) throw new Error(`알 수 없는 변수 ${n.name}`);
      return env[n.name];
    case 'not':
      return !evalNode(n.e, env);
    case 'bin': {
      if (n.op === '||') return Boolean(evalNode(n.a, env)) || Boolean(evalNode(n.b, env));
      if (n.op === '&&') return Boolean(evalNode(n.a, env)) && Boolean(evalNode(n.b, env));
      const a = evalNode(n.a, env);
      const b = evalNode(n.b, env);
      if (n.op === '==') return a === b;
      if (n.op === '!=') return a !== b;
      if (typeof a !== 'number' || typeof b !== 'number') throw new Error('숫자 비교만 지원');
      return n.op === '>' ? a > b : n.op === '<' ? a < b : n.op === '>=' ? a >= b : a <= b;
    }
    case 'call': {
      const args = n.args.map((a) => evalNode(a, env));
      if (n.target === null) {
        const s = args[0];
        if (n.owner === 'StringUtils' || n.owner === 'StringUtil') {
          if (n.name === 'isEmpty') return s === null || s === '';
          if (n.name === 'isBlank') return s === null || javaStrip(String(s)) === '';
          if (n.name === 'isNotEmpty') return !(s === null || s === '');
          if (n.name === 'isNotBlank') return !(s === null || javaStrip(String(s)) === '');
          if (n.name === 'hasText') return s !== null && javaStrip(String(s)) !== '';
        }
        if (n.owner === 'Objects' && n.name === 'isNull') return s === null;
        if (n.owner === 'Objects' && n.name === 'nonNull') return s !== null;
        throw new Error(`지원하지 않는 정적 호출 ${n.owner}.${n.name}`);
      }
      const recv = evalNode(n.target, env);
      if (recv === null) throw new JavaNpe('NullPointerException');
      if (typeof recv !== 'string') throw new Error('문자열 메서드만 지원');
      switch (n.name) {
        case 'trim':
          return javaTrim(recv);
        case 'strip':
          return javaStrip(recv);
        case 'isEmpty':
          return recv.length === 0;
        case 'isBlank':
          return javaStrip(recv) === '';
        case 'length':
          return recv.length;
        case 'equals':
          return args[0] !== null && recv === args[0];
        default:
          throw new Error(`지원하지 않는 메서드 ${n.name}`);
      }
    }
  }
}

/** 문자열 1개를 받는 boolean 식의 반례별 결과 (NPE 포함) */
export function stringBehavior(expr: string, param: string): Record<string, string> {
  const node = parseExpr(expr);
  const out: Record<string, string> = {};
  for (const s of STRING_COUNTEREXAMPLES) {
    try {
      out[showInput(s)] = String(evalNode(node, { [param]: s }));
    } catch (e) {
      if (e instanceof JavaNpe) out[showInput(s)] = 'NPE';
      else throw e;
    }
  }
  return out;
}

// ── 금액 반올림 (BigDecimal.setScale) ────────────────────────────
export type RoundMode = 'UP' | 'DOWN' | 'CEILING' | 'FLOOR' | 'HALF_UP' | 'HALF_DOWN' | 'HALF_EVEN';

export function roundDecimal(value: string, scale: number, mode: RoundMode): string {
  const neg = value.startsWith('-');
  const [ip, fp = ''] = value.replace('-', '').split('.');
  const digits = BigInt(ip + fp.padEnd(Math.max(fp.length, scale + 1), '0'));
  const exp = Math.max(fp.length, scale + 1);
  const drop = BigInt(10) ** BigInt(exp - scale);
  let q = digits / drop;
  const r = digits % drop;
  const half = drop / BigInt(2);
  const inc = (() => {
    if (r === BigInt(0)) return false;
    switch (mode) {
      case 'UP':
        return true;
      case 'DOWN':
        return false;
      case 'CEILING':
        return !neg;
      case 'FLOOR':
        return neg;
      case 'HALF_UP':
        return r >= half;
      case 'HALF_DOWN':
        return r > half;
      case 'HALF_EVEN':
        return r > half || (r === half && q % BigInt(2) === BigInt(1));
    }
  })();
  if (inc) q += BigInt(1);
  let s = q.toString().padStart(scale + 1, '0');
  if (scale > 0) s = `${s.slice(0, -scale)}.${s.slice(-scale)}`;
  return neg && /[1-9]/.test(s) ? `-${s}` : s;
}

export function moneyBehavior(scale: number, mode: RoundMode): Record<string, string> {
  return Object.fromEntries(MONEY_COUNTEREXAMPLES.map((v) => [v, roundDecimal(v, scale, mode)]));
}

// ── 날짜 파싱 (SimpleDateFormat yyyy-MM-dd, lenient 기본 true) ─────
export function parseYmd(s: string, lenient: boolean): string {
  const m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(s);
  if (!m) return 'ParseException';
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const dt = new Date(Date.UTC(y, mo - 1, d));
  const valid = dt.getUTCFullYear() === y && dt.getUTCMonth() === mo - 1 && dt.getUTCDate() === d;
  if (!valid && !lenient) return 'ParseException';
  return dt.toISOString().slice(0, 10);
}

export function dateBehavior(lenient: boolean): Record<string, string> {
  return Object.fromEntries(DATE_COUNTEREXAMPLES.map((v) => [v, parseYmd(v, lenient)]));
}

// ── 메서드 추출·정규화 ───────────────────────────────────────────
function stripComments(s: string): string {
  return s.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/\/\/[^\n]*/g, ' ');
}

export function normalizeBody(body: string, paramNames: string[]): string {
  let s = stripComments(body);
  const names = new Map<string, string>();
  paramNames.forEach((p, i) => names.set(p, `p${i}`));
  // 지역 변수 선언 이름
  let v = 0;
  for (const m of s.matchAll(/\b(?:final\s+)?[A-Z]?[\w.<>\[\]]*\s+([a-z]\w*)\s*=/g)) if (!names.has(m[1])) names.set(m[1], `v${v++}`);
  // 문자열 리터럴을 보호하며 식별자 치환
  s = s.replace(/"(?:\\.|[^"\\])*"|\b[A-Za-z_]\w*\b/g, (tok) => (tok.startsWith('"') ? tok : names.get(tok) ?? tok));
  return s.replace(/\s+/g, ' ').replace(/\s*([(){};,=!<>+\-*/?:.|&])\s*/g, '$1').trim();
}

function bodyOf(lines: string[], startLine: number, endLine: number, name: string): string {
  let text = lines.slice(startLine - 1, endLine).join('\n');
  const sig = new RegExp(`\\b${name}\\s*\\(`).exec(text);
  if (sig) text = text.slice(sig.index);
  // 같은 줄에 다른 멤버가 이어지면 짝이 맞는 닫는 괄호까지만
  const first = text.indexOf('{');
  if (first >= 0) {
    let depth = 0;
    for (let i = first; i < text.length; i++) {
      if (text[i] === '{') depth++;
      else if (text[i] === '}' && --depth === 0) {
        text = text.slice(0, i + 1);
        break;
      }
    }
  }
  const open = text.indexOf('{');
  const close = text.lastIndexOf('}');
  return open >= 0 && close > open ? text.slice(open + 1, close) : '';
}

/** 반환식 하나로 이뤄진 메서드면 그 식 (boolean x = expr; return x; 도 허용) */
export function singleReturnExpr(body: string): string | null {
  const s = stripComments(body).trim();
  const direct = /^return\s+([\s\S]+?);\s*$/.exec(s);
  if (direct) return direct[1];
  const viaVar = /^(?:final\s+)?boolean\s+(\w+)\s*=\s*([\s\S]+?);\s*return\s+\1\s*;\s*$/.exec(s);
  return viaVar ? viaVar[2] : null;
}

function classifyContract(f: Omit<FunctionInfo, 'contract' | 'behavior' | 'normalizedHash'>, paramNames: string[]): Pick<FunctionInfo, 'contract' | 'behavior' | 'unsupported'> {
  const ret = f.returnType.replace(/^java\.lang\./, '');
  if (ret === 'boolean' && f.paramTypes.length === 1 && /^(java\.lang\.)?String$/.test(f.paramTypes[0])) {
    const expr = singleReturnExpr(f.body);
    if (!expr) return { contract: 'unknown', behavior: null, unsupported: '반환식이 하나가 아님 — 평가 미지원' };
    try {
      return { contract: 'string-predicate', behavior: stringBehavior(expr, paramNames[0]) };
    } catch (e) {
      return { contract: 'unknown', behavior: null, unsupported: `평가 미지원 식: ${(e as Error).message}` };
    }
  }
  const scale = /\.setScale\(\s*(\d+)\s*,\s*(?:BigDecimal\.ROUND_|RoundingMode\.)(\w+)\s*\)/.exec(f.body);
  if (scale && /BigDecimal/.test(ret)) return { contract: 'money-round', behavior: moneyBehavior(Number(scale[1]), scale[2] as RoundMode) };
  if (/new\s+SimpleDateFormat\(\s*"yyyy-MM-dd"\s*\)/.test(f.body) && /\.parse\(/.test(f.body)) return { contract: 'date-parse', behavior: dateBehavior(!/setLenient\(\s*false\s*\)/.test(f.body)) };
  return { contract: 'unknown', behavior: null, unsupported: '지원 계약 종류 아님' };
}

export function extractFunctions(file: string, src: string): FunctionInfo[] {
  const lines = src.split(/\r?\n/);
  const out: FunctionInfo[] = [];
  for (const c of parseJavaFile(file, src)) {
    for (const m of c.methods) {
      if (!m.hasBody) continue;
      const body = bodyOf(lines, m.line, m.endLine, m.name);
      const header = lines.slice(m.startLine - 1, m.line).join(' ');
      const base = {
        symbol: `${c.fqcn}#${m.signature}`,
        className: c.fqcn,
        name: m.name,
        file,
        line: m.line,
        isStatic: /\bstatic\b/.test(header),
        isPublic: /\bpublic\b/.test(header),
        paramTypes: m.paramTypes,
        returnType: m.returnType,
        body,
      };
      out.push({ ...base, normalizedHash: createHash('sha256').update(normalizeBody(body, m.paramNames)).digest('hex').slice(0, 16), ...classifyContract(base, m.paramNames) });
    }
  }
  return out;
}

export function sameBehavior(a: Record<string, string>, b: Record<string, string>): Counterexample[] {
  const diffs: Counterexample[] = [];
  for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) if (a[k] !== b[k]) diffs.push({ input: k, expected: a[k] ?? '-', actual: b[k] ?? '-' });
  return diffs;
}

/** JDK API 대체 후보 (카탈로그 규칙). 반례 결과가 같을 때만 possible */
const JDK_STRING_REPLACEMENTS: { to: string; expr: string; requiresJava: number; ruleId: string }[] = [
  { to: 's == null || s.isBlank()', expr: 's == null || s.isBlank()', requiresJava: 11, ruleId: 'JDK-ISBLANK-TRIM' },
  { to: 's == null || s.isEmpty()', expr: 's == null || s.isEmpty()', requiresJava: 6, ruleId: 'JDK-ISBLANK-TRIM' },
];

export function analyzeFunctions(sources: { file: string; src: string }[], targetJava: number | null = null): FunctionAnalysis {
  const functions = sources.flatMap((s) => extractFunctions(s.file, s.src)).sort((a, b) => a.symbol.localeCompare(b.symbol));
  const byHash = new Map<string, string[]>();
  for (const f of functions) if (f.body.trim()) byHash.set(f.normalizedHash, [...(byHash.get(f.normalizedHash) ?? []), f.symbol]);
  const duplicateGroups = [...byHash.entries()].filter(([, m]) => m.length > 1).map(([hash, members]) => ({ hash, members }));
  const contractGroups: ContractGroup[] = [];
  for (const f of functions.filter((x) => x.behavior)) {
    const g = contractGroups.find((x) => x.contract === f.contract && sameBehavior(x.behavior, f.behavior!).length === 0);
    if (g) g.members.push(f.symbol);
    else contractGroups.push({ groupId: `${f.contract}:${createHash('sha256').update(JSON.stringify(f.behavior)).digest('hex').slice(0, 10)}`, contract: f.contract, members: [f.symbol], behavior: f.behavior! });
  }
  const candidates: ReplacementCandidate[] = [];
  // 같은 계약의 내부 중복 → 공통 함수 후보. 같은 종류인데 계약이 다른 함수는 반례와 함께 제외
  for (const g of contractGroups.filter((x) => x.members.length > 1)) {
    const others = contractGroups.filter((x) => x !== g && x.contract === g.contract);
    candidates.push({
      id: `dup:${g.groupId}`,
      kind: 'internal-duplicate',
      from: g.members,
      to: `공통 함수 1개로 추출 후보 (${g.members[0].replace(/#.*/, '')} 등)`,
      status: 'possible',
      reasons: [`반례 ${Object.keys(g.behavior).length}개 결과 동일`, '같은 업무 규칙인지 담당자 확인 필요 (같은 구현 ≠ 같은 규칙)'],
      counterexamples: others.flatMap((o) => sameBehavior(g.behavior, o.behavior).map((c) => ({ ...c, input: `${c.input} (vs ${o.members.join(', ')})` }))),
    });
  }
  for (const g of contractGroups.filter((x) => x.contract === 'string-predicate')) {
    for (const r of JDK_STRING_REPLACEMENTS) {
      const diffs = sameBehavior(g.behavior, stringBehavior(r.expr, 's'));
      const javaOk = targetJava === null ? null : targetJava >= r.requiresJava;
      candidates.push({
        id: `jdk:${g.groupId}:${r.to}`,
        kind: 'jdk-api',
        from: g.members,
        to: r.to,
        requiresJava: r.requiresJava,
        ruleId: r.ruleId,
        status: diffs.length ? 'blocked' : javaOk === false ? 'blocked' : 'possible',
        reasons: diffs.length ? [`반례 결과가 다릅니다 — 자동 치환 차단, 기존 의미를 보존하는 로컬 함수 유지`] : javaOk === false ? [`대상 Java ${targetJava} < ${r.requiresJava}`] : javaOk === null ? ['대상 Java 미정 — 확정 후 적용'] : ['반례 결과 동일'],
        counterexamples: diffs,
      });
    }
  }
  for (const kind of ['money-round', 'date-parse'] as const) {
    const gs = contractGroups.filter((g) => g.contract === kind);
    if (gs.length > 1) {
      candidates.push({
        id: `diff:${kind}`,
        kind: 'internal-duplicate',
        from: gs.flatMap((g) => g.members),
        to: '하나로 합치지 않음',
        status: 'blocked',
        reasons: [kind === 'money-round' ? '반올림 규칙이 다릅니다(경계값 결과 차이)' : '잘못된 날짜 허용 방식(lenient)이 다릅니다'],
        counterexamples: sameBehavior(gs[0].behavior, gs[1].behavior),
      });
    }
  }
  for (const f of functions.filter((x) => x.contract === 'unknown' && x.isStatic && x.isPublic)) candidates.push({ id: `keep:${f.symbol}`, kind: 'internal-duplicate', from: [f.symbol], to: '유지', status: 'keep', reasons: [f.unsupported ?? '계약 미확인'], counterexamples: [] });
  return { functions, duplicateGroups, contractGroups, candidates, unsupportedNotes: ['메서드 내부 반복 구간 추출: 미지원(보류) — 함수 전체 단위만 분석', 'AST·심볼 해석기 미연결: 경량 파서 기반 후보 탐색만 수행, 자동 치환은 허용 목록 레시피로 제한'] };
}

/** 회사(표준) 함수와 레거시 계약 비교 */
export function compareCompanyFunction(company: FunctionInfo | null, signatureOnly: string | null, legacy: ContractGroup[]): ReplacementCandidate {
  if (!company) {
    return { id: `company:${signatureOnly}`, kind: 'company-function', from: [], to: signatureOnly ?? '?', status: 'keep', reasons: ['소스·의존성 없이 이름만 제공됨 — 구현 미검증, 계약·의존성 미확인으로 유지'], counterexamples: [] };
  }
  if (!company.behavior) return { id: `company:${company.symbol}`, kind: 'company-function', from: [], to: company.symbol, status: 'keep', reasons: [company.unsupported ?? '계약 평가 미지원'], counterexamples: [] };
  const same = legacy.find((g) => g.contract === company.contract && sameBehavior(g.behavior, company.behavior!).length === 0);
  if (same) return { id: `company:${company.symbol}`, kind: 'company-function', from: same.members, to: company.symbol, status: 'possible', reasons: ['레거시 함수와 반례 결과 동일 — 승인 후에만 적용'], counterexamples: [] };
  const nearest = legacy.find((g) => g.contract === company.contract);
  return { id: `company:${company.symbol}`, kind: 'company-function', from: nearest?.members ?? [], to: company.symbol, status: 'blocked', reasons: ['레거시 계약과 반례 결과가 다릅니다 — 자동 치환 차단'], counterexamples: nearest ? sameBehavior(nearest.behavior, company.behavior) : [] };
}
