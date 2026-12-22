/**
 * JSON 비교기 — 키 순서 무관, 배열 순서 유지(기본), 타입 엄격, null·누락·빈 문자열 구분.
 * 숫자는 원문 토큰을 십진수로 비교한다(큰 정수·금액 손실 없음). 결과 경로는 JSON Pointer.
 */
import type { ApprovedException, CompareOptions, Difference } from '../types';

export type JNode =
  | { t: 'obj'; entries: [string, JNode][] }
  | { t: 'arr'; items: JNode[] }
  | { t: 'str'; v: string }
  | { t: 'num'; raw: string; lossy?: boolean }
  | { t: 'bool'; v: boolean }
  | { t: 'null' };

export class JsonSyntaxError extends Error {
  constructor(
    message: string,
    public pos: number,
  ) {
    super(message);
    this.name = 'JsonSyntaxError';
  }
}

/** 숫자 토큰을 보존하는 JSON 파서 (중복 키도 보존) */
export function parseLossless(text: string): JNode {
  let i = 0;
  const s = text;
  const ws = () => {
    while (i < s.length && /\s/.test(s[i])) i++;
  };
  const fail = (m: string): never => {
    throw new JsonSyntaxError(`${m} (위치 ${i})`, i);
  };
  const value = (depth: number): JNode => {
    if (depth > 200) fail('중첩이 너무 깊습니다');
    ws();
    const c = s[i];
    if (c === '{') {
      i++;
      const entries: [string, JNode][] = [];
      ws();
      if (s[i] === '}') {
        i++;
        return { t: 'obj', entries };
      }
      for (;;) {
        ws();
        if (s[i] !== '"') fail('키는 문자열이어야 합니다');
        const k = str();
        ws();
        if (s[i++] !== ':') fail('":" 가 필요합니다');
        entries.push([k, value(depth + 1)]);
        ws();
        if (s[i] === ',') {
          i++;
          continue;
        }
        if (s[i] === '}') {
          i++;
          return { t: 'obj', entries };
        }
        fail('"," 또는 "}" 가 필요합니다');
      }
    }
    if (c === '[') {
      i++;
      const items: JNode[] = [];
      ws();
      if (s[i] === ']') {
        i++;
        return { t: 'arr', items };
      }
      for (;;) {
        items.push(value(depth + 1));
        ws();
        if (s[i] === ',') {
          i++;
          continue;
        }
        if (s[i] === ']') {
          i++;
          return { t: 'arr', items };
        }
        fail('"," 또는 "]" 가 필요합니다');
      }
    }
    if (c === '"') return { t: 'str', v: str() };
    if (s.startsWith('true', i)) {
      i += 4;
      return { t: 'bool', v: true };
    }
    if (s.startsWith('false', i)) {
      i += 5;
      return { t: 'bool', v: false };
    }
    if (s.startsWith('null', i)) {
      i += 4;
      return { t: 'null' };
    }
    const m = /^-?(0|[1-9]\d*)(\.\d+)?([eE][+-]?\d+)?/.exec(s.slice(i, i + 400));
    if (!m) return fail('값을 읽을 수 없습니다');
    i += m[0].length;
    return { t: 'num', raw: m[0] };
  };
  const str = (): string => {
    i++; // "
    let out = '';
    while (i < s.length) {
      const c = s[i++];
      if (c === '"') return out;
      if (c === '\\') {
        const e = s[i++];
        if (e === 'u') {
          const h = s.slice(i, i + 4);
          if (!/^[0-9a-fA-F]{4}$/.test(h)) fail('잘못된 \\u 이스케이프');
          out += String.fromCharCode(parseInt(h, 16));
          i += 4;
        } else out += ({ '"': '"', '\\': '\\', '/': '/', b: '\b', f: '\f', n: '\n', r: '\r', t: '\t' } as Record<string, string>)[e] ?? fail('잘못된 이스케이프');
      } else out += c;
    }
    return fail('문자열이 닫히지 않았습니다');
  };
  const v = value(0);
  ws();
  if (i < s.length) fail('JSON 뒤에 남은 문자가 있습니다');
  return v;
}

/** 이미 파싱된 값 → JNode (JS Number 로 정밀도를 잃었을 수 있는 큰 정수는 lossy 표시) */
export function fromValue(v: unknown): JNode {
  if (v === null || v === undefined) return { t: 'null' };
  if (typeof v === 'string') return { t: 'str', v };
  if (typeof v === 'boolean') return { t: 'bool', v };
  if (typeof v === 'number') return { t: 'num', raw: String(v), lossy: Number.isInteger(v) && !Number.isSafeInteger(v) };
  if (typeof v === 'bigint') return { t: 'num', raw: v.toString() };
  if (Array.isArray(v)) return { t: 'arr', items: v.map(fromValue) };
  if (typeof v === 'object') return { t: 'obj', entries: Object.entries(v as Record<string, unknown>).map(([k, x]) => [k, fromValue(x)]) };
  return { t: 'str', v: String(v) };
}

export function toPlain(n: JNode): unknown {
  switch (n.t) {
    case 'obj':
      return Object.fromEntries(n.entries.map(([k, v]) => [k, toPlain(v)]));
    case 'arr':
      return n.items.map(toPlain);
    case 'str':
      return n.v;
    case 'num':
      return Number.isSafeInteger(Number(n.raw)) || /[.eE]/.test(n.raw) ? Number(n.raw) : n.raw;
    case 'bool':
      return n.v;
    default:
      return null;
  }
}

const typeName = (n: JNode | undefined): string => (!n ? 'missing' : ({ obj: 'object', arr: 'array', str: 'string', num: 'number', bool: 'boolean', null: 'null' } as const)[n.t]);

// ── 십진수 ──────────────────────────────────────────
export interface Dec {
  int: bigint;
  scale: number;
}

export function parseDec(raw: string): Dec {
  const m = /^(-?)(\d+)(?:\.(\d+))?(?:[eE]([+-]?\d+))?$/.exec(raw.trim());
  if (!m) throw new Error(`숫자가 아닙니다: ${raw}`);
  const frac = m[3] ?? '';
  let scale = frac.length - Number(m[4] ?? 0);
  let int = BigInt(`${m[1]}${m[2]}${frac}`);
  if (scale < 0) {
    int *= 10n ** BigInt(-scale);
    scale = 0;
  }
  return { int, scale };
}

function align(a: Dec, b: Dec): [bigint, bigint, number] {
  const sc = Math.max(a.scale, b.scale);
  return [a.int * 10n ** BigInt(sc - a.scale), b.int * 10n ** BigInt(sc - b.scale), sc];
}

export function decEquals(a: string, b: string): boolean {
  const [x, y] = align(parseDec(a), parseDec(b));
  return x === y;
}

export function decWithin(a: string, b: string, tol: string): boolean {
  const da = parseDec(a);
  const db = parseDec(b);
  const dt = parseDec(tol);
  const sc = Math.max(da.scale, db.scale, dt.scale);
  const up = (d: Dec) => d.int * 10n ** BigInt(sc - d.scale);
  const diff = up(da) - up(db);
  return (diff < 0n ? -diff : diff) <= up(dt);
}

// ── 날짜 ────────────────────────────────────────────
const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;
const DATE_TIME = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?$/;

export function instantOf(s: string): number | null {
  if (!DATE_TIME.test(s) || !/(Z|[+-]\d{2}:?\d{2})$/.test(s)) return null; // offset 없는 시각은 시점 확정 불가
  const t = Date.parse(s.replace(' ', 'T').replace(/([+-]\d{2})(\d{2})$/, '$1:$2'));
  return Number.isNaN(t) ? null : t;
}

// ── 비교 ────────────────────────────────────────────
export const ptr = (base: string, key: string | number) => `${base}/${String(key).replace(/~/g, '~0').replace(/\//g, '~1')}`;

interface Ctx {
  opts: CompareOptions;
  out: Omit<Difference, 'id'>[];
  warnings: string[];
  usedExceptions: Set<string>;
  activeExceptions: ApprovedException[];
}

function canon(n: JNode): string {
  switch (n.t) {
    case 'obj':
      return `{${[...n.entries].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0)).map(([k, v]) => `${JSON.stringify(k)}:${canon(v)}`).join(',')}}`;
    case 'arr':
      return `[${n.items.map(canon).join(',')}]`;
    case 'num': {
      const d = parseDec(n.raw);
      let { int, scale } = d;
      while (scale > 0 && int % 10n === 0n) {
        int /= 10n;
        scale--;
      }
      return `n:${int}e-${scale}`;
    }
    case 'str':
      return `s:${JSON.stringify(n.v)}`;
    case 'bool':
      return `b:${n.v}`;
    default:
      return 'null';
  }
}

export function pathMatches(pattern: string, p: string): boolean {
  if (pattern === p) return true;
  if (pattern.endsWith('/*')) {
    const base = pattern.slice(0, -2);
    return p.startsWith(`${base}/`) && !p.slice(base.length + 1).includes('/');
  }
  // 배열 원소 일반화: /items/*/price
  if (pattern.includes('/*/')) {
    const re = new RegExp(`^${pattern.split('/*/').map((x) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('/[^/]+/')}$`);
    return re.test(p);
  }
  return false;
}

function exceptionFor(ctx: Ctx, p: string, transform: ApprovedException['transform']): ApprovedException | undefined {
  return ctx.activeExceptions.find((e) => e.transform === transform && pathMatches(e.path, p));
}

function nodeOf(n: JNode | undefined): unknown {
  return n === undefined ? undefined : n.t === 'num' ? n.raw : toPlain(n);
}

function cmp(a: JNode | undefined, b: JNode | undefined, p: string, ctx: Ctx): void {
  const push = (d: Omit<Difference, 'id' | 'layer' | 'path'>): void => {
    ctx.out.push({ layer: 'json', path: p || '/', ...d });
  };
  if (a === undefined && b === undefined) return;
  if (a === undefined) return push({ kind: 'added', after: nodeOf(b), afterType: typeName(b), beforeType: 'missing' });
  if (b === undefined) return push({ kind: a.t === 'null' ? 'null-vs-missing' : 'missing', before: nodeOf(a), beforeType: typeName(a), afterType: 'missing' });
  if (a.t !== b.t) {
    const pair = new Set([a.t, b.t]);
    const emptyNull = pair.has('null') && ((a.t === 'str' && a.v === '') || (b.t === 'str' && b.v === ''));
    return push({ kind: emptyNull ? 'empty-vs-null' : 'type', before: nodeOf(a), after: nodeOf(b), beforeType: typeName(a), afterType: typeName(b) });
  }
  switch (a.t) {
    case 'obj': {
      const bo = b as Extract<JNode, { t: 'obj' }>;
      const dupA = dupKeys(a.entries);
      const dupB = dupKeys(bo.entries);
      for (const k of dupA) ctx.warnings.push(`원본 응답 ${ptr(p, k)} 키 중복 — 덮어쓰지 않고 차이로 기록`);
      for (const k of dupB) ctx.warnings.push(`대상 응답 ${ptr(p, k)} 키 중복 — 덮어쓰지 않고 차이로 기록`);
      const keys = [...new Set([...a.entries.map((e) => e[0]), ...bo.entries.map((e) => e[0])])];
      for (const k of keys) {
        const av = a.entries.filter((e) => e[0] === k).map((e) => e[1]);
        const bv = bo.entries.filter((e) => e[0] === k).map((e) => e[1]);
        if (av.length > 1 || bv.length > 1) {
          if (av.length !== bv.length) ctx.out.push({ layer: 'json', path: ptr(p, k), kind: 'count', before: av.length, after: bv.length, note: '같은 키가 중복됨' });
          for (let i = 0; i < Math.max(av.length, bv.length); i++) cmp(av[i], bv[i], ptr(p, k), ctx);
        } else cmp(av[0], bv[0], ptr(p, k), ctx);
      }
      return;
    }
    case 'arr':
      return cmpArray(a, b as Extract<JNode, { t: 'arr' }>, p, ctx);
    case 'str': {
      const bv = (b as { v: string }).v;
      if (a.v === bv) return;
      const ia = instantOf(a.v);
      const ib = instantOf(bv);
      if (ia !== null && ib !== null && ia === ib) {
        const offA = /(Z|[+-]\d{2}:?\d{2})$/.exec(a.v)?.[1];
        const offB = /(Z|[+-]\d{2}:?\d{2})$/.exec(bv)?.[1];
        return push({ kind: offA !== offB ? 'date-offset' : 'date-format', before: a.v, after: bv, note: '같은 시점, 표현이 다름' });
      }
      if ((DATE_ONLY.test(a.v) && DATE_TIME.test(bv)) || (DATE_ONLY.test(bv) && DATE_TIME.test(a.v))) return push({ kind: 'date-format', before: a.v, after: bv, note: '날짜만인 값과 시각 값 — 임의 시간대를 붙이지 않음' });
      return push({ kind: 'value', before: a.v, after: bv });
    }
    case 'num': {
      const bn = b as Extract<JNode, { t: 'num' }>;
      if (a.lossy || bn.lossy) ctx.warnings.push(`${p || '/'}: JS Number 범위를 넘는 정수 — 원문 토큰(bodyText)으로 재검증 필요`);
      if (decEquals(a.raw, bn.raw)) return;
      return push({ kind: 'value', before: a.raw, after: bn.raw, beforeType: 'number', afterType: 'number' });
    }
    case 'bool':
      if (a.v !== (b as { v: boolean }).v) push({ kind: 'value', before: a.v, after: (b as { v: boolean }).v });
      return;
    default:
      return;
  }
}

function dupKeys(entries: [string, JNode][]): string[] {
  const seen = new Set<string>();
  const d = new Set<string>();
  for (const [k] of entries) (seen.has(k) ? d : seen).add(k);
  return [...d];
}

function cmpArray(a: Extract<JNode, { t: 'arr' }>, b: Extract<JNode, { t: 'arr' }>, p: string, ctx: Ctx): void {
  const pathKey = p || '/';
  const key = ctx.opts.arrayKeys?.[pathKey];
  const unorderedEx = exceptionFor(ctx, pathKey, 'unordered');
  if (unorderedEx) ctx.usedExceptions.add(unorderedEx.id);
  if (key) {
    // 승인 키 비교: 같은 키 중복은 마지막 행으로 덮지 않는다
    const group = (items: JNode[]) => {
      const m = new Map<string, JNode[]>();
      for (const it of items) {
        const kv = it.t === 'obj' ? it.entries.find((e) => e[0] === key)?.[1] : undefined;
        const k = kv ? canon(kv) : '∅';
        m.set(k, [...(m.get(k) ?? []), it]);
      }
      return m;
    };
    const ga = group(a.items);
    const gb = group(b.items);
    for (const k of new Set([...ga.keys(), ...gb.keys()])) {
      const xa = ga.get(k) ?? [];
      const xb = gb.get(k) ?? [];
      const label = k.replace(/^[snb]:/, '').replace(/^"|"$/g, '');
      const sub = `${pathKey === '/' ? '' : pathKey}[${key}=${label}]`;
      if (xa.length !== xb.length) ctx.out.push({ layer: 'json', path: sub, kind: xa.length === 0 ? 'added' : xb.length === 0 ? 'missing' : 'count', before: xa.length, after: xb.length, note: xa.length > 1 || xb.length > 1 ? '키 중복 — 개수 보존 비교' : undefined });
      for (let i = 0; i < Math.min(xa.length, xb.length); i++) cmp(xa[i], xb[i], sub, ctx);
    }
    return;
  }
  if (unorderedEx || ctx.opts.arrayMode === 'multiset') {
    const count = (items: JNode[]) => {
      const m = new Map<string, { n: number; node: JNode }>();
      for (const it of items) {
        const c = canon(it);
        const e = m.get(c);
        if (e) e.n++;
        else m.set(c, { n: 1, node: it });
      }
      return m;
    };
    const ca = count(a.items);
    const cb = count(b.items);
    for (const k of new Set([...ca.keys(), ...cb.keys()])) {
      const na = ca.get(k)?.n ?? 0;
      const nb = cb.get(k)?.n ?? 0;
      if (na !== nb) ctx.out.push({ layer: 'json', path: pathKey, kind: na === 0 ? 'added' : nb === 0 ? 'missing' : 'count', before: na, after: nb, note: `원소 ${JSON.stringify(toPlain((ca.get(k) ?? cb.get(k))!.node))} 개수 ${na} → ${nb} (다중집합 비교)` });
    }
    return;
  }
  const n = Math.max(a.items.length, b.items.length);
  if (a.items.length !== b.items.length) ctx.out.push({ layer: 'json', path: pathKey, kind: 'count', before: a.items.length, after: b.items.length, note: '배열 길이 다름' });
  // 순서만 바뀐 경우를 별도 표시
  if (a.items.length === b.items.length && a.items.length > 1) {
    const sa = a.items.map(canon);
    const sb = b.items.map(canon);
    if (sa.join('|') !== sb.join('|') && [...sa].sort().join('|') === [...sb].sort().join('|')) {
      ctx.out.push({ layer: 'json', path: pathKey, kind: 'order', note: '같은 원소, 순서가 다름 (순서 비교가 기본 — 순서 무관은 승인 예외 필요)' });
      return;
    }
  }
  for (let i = 0; i < n; i++) cmp(a.items[i], b.items[i], ptr(p, i), ctx);
}

/** 금액·권한·식별 필드나 전체 객체를 일괄 무시하는 예외는 거절한다 */
export function exceptionProblems(e: ApprovedException): string[] {
  const out: string[] = [];
  if (!e.path || e.path === '/' || e.path === '' || e.path === '/*') out.push('전체 응답을 무시하는 예외는 허용하지 않습니다');
  if (e.transform === 'ignore-value' && /(amount|price|point|money|won|balance|role|auth|permission|grant)/i.test(e.path)) out.push('금액·권한 필드는 값 무시 예외를 쓸 수 없습니다 — 허용 오차 또는 업무 승인 필요');
  if (!e.reason?.trim() || !e.owner?.trim() || !e.approvedAt) out.push('사유·담당자·승인일이 필요합니다');
  if (e.transform === 'number-tolerance' && !e.tolerance) out.push('허용 오차 값이 필요합니다');
  return out;
}

export function activeExceptions(list: ApprovedException[] | undefined, version: string | undefined, now: Date, warnings: string[]): ApprovedException[] {
  const out: ApprovedException[] = [];
  for (const e of list ?? []) {
    const probs = exceptionProblems(e);
    if (probs.length) {
      warnings.push(`예외 ${e.id} 미적용: ${probs.join(', ')}`);
      continue;
    }
    if (e.expiresAt && Date.parse(e.expiresAt) <= now.getTime()) {
      warnings.push(`예외 ${e.id} 만료(${e.expiresAt}) — 적용하지 않음`);
      continue;
    }
    if (e.appliesTo?.length && version && !e.appliesTo.includes(version)) {
      warnings.push(`예외 ${e.id} 는 버전 ${e.appliesTo.join(',')} 에만 적용`);
      continue;
    }
    out.push(e);
  }
  return out;
}

export interface JsonCompareResult {
  raw: Omit<Difference, 'id'>[];
  remaining: Omit<Difference, 'id'>[];
  usedExceptions: string[];
  warnings: string[];
}

export function compareJson(before: JNode, after: JNode, opts: CompareOptions = {}, active: ApprovedException[] = []): JsonCompareResult {
  const ctx: Ctx = { opts, out: [], warnings: [], usedExceptions: new Set(), activeExceptions: active };
  if (opts.ignore?.length) ctx.warnings.push(`ignore 경로 ${opts.ignore.join(', ')} 는 승인 예외(경로·사유·담당자·만료)가 아니므로 무시하지 않았습니다`);
  cmp(before, after, '', ctx);
  const remaining: Omit<Difference, 'id'>[] = [];
  for (const d of ctx.out) {
    const ex = applyException(d, active);
    if (ex) {
      d.exceptionId = ex.id;
      ctx.usedExceptions.add(ex.id);
    } else remaining.push(d);
  }
  return { raw: ctx.out, remaining, usedExceptions: [...ctx.usedExceptions], warnings: ctx.warnings };
}

export function applyException(d: Omit<Difference, 'id'>, active: ApprovedException[]): ApprovedException | undefined {
  for (const e of active) {
    if (!pathMatches(e.path, d.path)) continue;
    if (e.transform === 'ignore-value' && d.kind === 'value') return e;
    if (e.transform === 'number-tolerance' && d.kind === 'value' && typeof d.before === 'string' && typeof d.after === 'string' && /^-?\d/.test(d.before) && /^-?\d/.test(d.after) && e.tolerance) {
      try {
        if (decWithin(d.before, d.after, e.tolerance)) return e;
      } catch {
        /* 숫자 아님 */
      }
    }
    if (e.transform === 'same-instant' && (d.kind === 'date-offset' || d.kind === 'date-format') && d.note === '같은 시점, 표현이 다름') return e;
  }
  return undefined;
}

/** 원문 텍스트가 있으면 손실 없는 파싱, 없으면 값 변환 */
export function toNode(body: unknown, bodyText?: string): JNode {
  if (typeof bodyText === 'string') return parseLossless(bodyText);
  return fromValue(body);
}
