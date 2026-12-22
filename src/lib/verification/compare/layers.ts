/**
 * HTTP · 텍스트/XML · DB 행 · 외부 호출 비교기 (순수 함수).
 */
import type { CompareOptions, Difference, Observation, RowSet, SideEffectCall } from '../types';
import { canonValue } from './util';

type D = Omit<Difference, 'id'>;

// ── HTTP ────────────────────────────────────────────
function mediaOf(ct: string | undefined): { type: string; charset: string | null } {
  if (!ct) return { type: '', charset: null };
  const [type, ...params] = ct.split(';').map((x) => x.trim());
  const cs = params.find((p) => /^charset=/i.test(p));
  return { type: type.toLowerCase(), charset: cs ? cs.split('=')[1].replace(/"/g, '').toLowerCase() : null };
}

const lower = (h: Record<string, string> | undefined) => Object.fromEntries(Object.entries(h ?? {}).map(([k, v]) => [k.toLowerCase(), v]));

export function compareHttp(a: Observation, b: Observation, opts: CompareOptions = {}): { diffs: D[]; notes: string[] } {
  const diffs: D[] = [];
  const notes: string[] = [];
  if (a.status !== b.status) diffs.push({ layer: 'http', path: 'http.status', kind: 'status', before: a.status, after: b.status });
  const ha = lower(a.headers);
  const hb = lower(b.headers);
  const ma = mediaOf(ha['content-type']);
  const mb = mediaOf(hb['content-type']);
  if ((ha['content-type'] || hb['content-type']) && ma.type !== mb.type) diffs.push({ layer: 'http', path: 'http.header.content-type', kind: 'media-type', before: ma.type || null, after: mb.type || null });
  if (ma.charset !== mb.charset && (ma.charset || mb.charset)) diffs.push({ layer: 'http', path: 'http.header.content-type;charset', kind: 'charset', before: ma.charset, after: mb.charset });
  const dyn = new Set((opts.dynamicHeaders ?? []).map((x) => x.toLowerCase()));
  for (const h of dyn) notes.push(`동적 헤더 ${h} 는 허용 목록에 따라 값 비교 제외`);
  for (const h of new Set([...(opts.businessHeaders ?? []).map((x) => x.toLowerCase()), 'location'])) {
    if (dyn.has(h)) continue;
    if ((ha[h] ?? null) !== (hb[h] ?? null)) diffs.push({ layer: 'http', path: `http.header.${h}`, kind: 'header', before: ha[h] ?? null, after: hb[h] ?? null });
  }
  if ((a.businessCode ?? null) !== (b.businessCode ?? null)) diffs.push({ layer: 'http', path: 'business.code', kind: 'business-code', before: a.businessCode ?? null, after: b.businessCode ?? null });
  return { diffs, notes };
}

// ── 텍스트·XML ──────────────────────────────────────
/** 공백이 의미 있는 콘텐츠는 보존한다. XML 은 요소·속성 단위 비교 (외부 엔티티 미해석) */
export function compareText(a: string, b: string, kind: 'text' | 'xml'): D[] {
  if (kind === 'xml') {
    if (/<!ENTITY/i.test(a) || /<!ENTITY/i.test(b)) return [{ layer: 'text', path: 'xml', kind: 'text', note: '<!ENTITY> 선언 — 펼치지 않음, 수동 확인 필요' }];
    const ta = xmlTokens(a);
    const tb = xmlTokens(b);
    if ('error' in ta || 'error' in tb) return [{ layer: 'text', path: 'xml', kind: 'text', note: `XML 파싱 오류: ${'error' in ta ? `원본 ${ta.error}` : ''} ${'error' in tb ? `대상 ${tb.error}` : ''}`.trim() }];
    const out: D[] = [];
    const n = Math.max(ta.length, tb.length);
    for (let i = 0; i < n; i++) {
      if (ta[i] !== tb[i]) {
        out.push({ layer: 'text', path: `xml[${i}]`, kind: ta[i] === undefined ? 'added' : tb[i] === undefined ? 'missing' : 'text', before: ta[i], after: tb[i] });
        if (out.length >= 20) break;
      }
    }
    return out;
  }
  if (a === b) return [];
  const la = a.split('\n');
  const lb = b.split('\n');
  const out: D[] = [];
  for (let i = 0; i < Math.max(la.length, lb.length) && out.length < 20; i++) if (la[i] !== lb[i]) out.push({ layer: 'text', path: `line:${i + 1}`, kind: 'text', before: la[i], after: lb[i] });
  return out;
}

function xmlTokens(xml: string): string[] | { error: string } {
  const out: string[] = [];
  const stack: string[] = [];
  const re = /<\?[^>]*\?>|<!--[\s\S]*?-->|<!\[CDATA\[([\s\S]*?)\]\]>|<(\/?)([\w:.-]+)((?:\s+[\w:.-]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>|([^<]+)/g;
  let m: RegExpExecArray | null;
  let consumed = 0;
  while ((m = re.exec(xml))) {
    if (m.index !== consumed) return { error: `해석할 수 없는 위치 ${consumed}` };
    consumed = re.lastIndex;
    if (m[0].startsWith('<?') || m[0].startsWith('<!--')) continue;
    if (m[1] !== undefined) {
      out.push(`text:${m[1]}`);
      continue;
    }
    if (m[6] !== undefined) {
      if (m[6].trim()) out.push(`text:${m[6]}`);
      continue;
    }
    const [closing, name, attrs, selfClose] = [m[2] === '/', m[3], m[4], m[5] === '/'];
    if (closing) {
      if (stack.pop() !== name) return { error: `태그 짝 불일치 </${name}>` };
      out.push(`/${name}`);
      continue;
    }
    const at = [...attrs.matchAll(/([\w:.-]+)\s*=\s*("([^"]*)"|'([^']*)')/g)].map((x) => `${x[1]}=${x[3] ?? x[4]}`).sort();
    out.push(`<${name}${at.length ? ` ${at.join(' ')}` : ''}>`);
    if (selfClose) out.push(`/${name}`);
    else stack.push(name);
  }
  if (consumed !== xml.length) return { error: '끝까지 해석하지 못함' };
  if (stack.length) return { error: `닫히지 않은 태그 <${stack.at(-1)}>` };
  return out;
}

// ── DB 행 ──────────────────────────────────────────
/**
 * 행 수 → 컬럼 대응 → 키 중복 → 누락·추가 → 값 차이 → 순서·페이지 순서로 대조.
 * 행 수가 같아도 동일성을 확정하지 않는다. 표본·페이지 누락이면 완료 금지 사유를 남긴다.
 */
export function compareRows(a: RowSet, b: RowSet, opts: CompareOptions = {}): { diffs: D[]; incomplete: string[] } {
  const diffs: D[] = [];
  const incomplete: string[] = [];
  const colMap = opts.columnMap ?? {};
  const mapCol = (c: string) => colMap[c] ?? c;
  if (a.rows.length !== b.rows.length) diffs.push({ layer: 'db', path: 'rows', kind: 'row-count', before: a.rows.length, after: b.rows.length });
  for (const c of a.columns) if (!b.columns.includes(mapCol(c))) diffs.push({ layer: 'db', path: `column:${c}`, kind: 'column-missing', before: c, after: null, note: `대상에 ${mapCol(c)} 컬럼 없음` });
  for (const side of [a, b] as const) {
    const label = side === a ? '원본' : '대상';
    if (side.sample) incomplete.push(`${label} 결과는 표본 — 전체 통과로 올리지 않음`);
    if (side.pages) {
      const missing = Array.from({ length: side.pages.expected }, (_, i) => i + 1).filter((p) => !side.pages!.received.includes(p));
      if (missing.length) {
        incomplete.push(`${label} 페이지 ${missing.join(',')} 누락`);
        diffs.push({ layer: 'db', path: `pages:${label}`, kind: 'page-missing', before: side.pages.expected, after: side.pages.received.length, note: `누락 페이지 ${missing.join(',')}` });
      }
    }
  }
  if (a.asOf && b.asOf && a.asOf !== b.asOf) incomplete.push(`자료 기준 시점 다름 (${a.asOf} ↔ ${b.asOf})`);
  const keyCols = opts.rowKey ?? [];
  if (!keyCols.length) {
    incomplete.push('행 비교 키가 없어 누락·추가를 정확히 판정할 수 없음');
    return { diffs, incomplete };
  }
  const keyOf = (r: Record<string, unknown>, mapped: boolean) => keyCols.map((k) => canonValue(r[mapped ? mapCol(k) : k])).join('|');
  const group = (rs: RowSet, mapped: boolean) => {
    const m = new Map<string, Record<string, unknown>[]>();
    for (const r of rs.rows) {
      const k = keyOf(r, mapped);
      m.set(k, [...(m.get(k) ?? []), r]);
    }
    return m;
  };
  const ga = group(a, false);
  const gb = group(b, true);
  for (const [k, rs] of ga) if (rs.length > 1) diffs.push({ layer: 'db', path: `row[${k}]`, kind: 'row-duplicate-key', before: rs.length, note: '원본 키 중복' });
  for (const [k, rs] of gb) if (rs.length > 1) diffs.push({ layer: 'db', path: `row[${k}]`, kind: 'row-duplicate-key', after: rs.length, note: '대상 키 중복' });
  for (const k of ga.keys()) if (!gb.has(k)) diffs.push({ layer: 'db', path: `row[${k}]`, kind: 'row-missing', before: ga.get(k)![0] });
  for (const k of gb.keys()) if (!ga.has(k)) diffs.push({ layer: 'db', path: `row[${k}]`, kind: 'row-added', after: gb.get(k)![0] });
  for (const [k, ra] of ga) {
    const rb = gb.get(k);
    if (!rb) continue;
    for (let i = 0; i < Math.min(ra.length, rb.length); i++) {
      for (const c of a.columns) {
        const va = ra[i][c];
        const vb = rb[i][mapCol(c)];
        if (canonValue(va) === canonValue(vb)) continue;
        const emptyNull = (va === '' && vb === null) || (va === null && vb === '') || (va === null && vb === undefined);
        diffs.push({ layer: 'db', path: `row[${k}].${c}`, kind: emptyNull ? 'empty-vs-null' : 'value', before: va ?? null, after: vb ?? null, note: emptyNull ? 'Oracle 빈 문자열=NULL 차이 가능 — 업무 승인 없이 자동 정규화하지 않음' : undefined });
      }
    }
  }
  if (opts.rowOrdered) {
    const oa = a.rows.map((r) => keyOf(r, false)).filter((k) => gb.has(k));
    const ob = b.rows.map((r) => keyOf(r, true)).filter((k) => ga.has(k));
    if (oa.join('§') !== ob.join('§')) diffs.push({ layer: 'db', path: 'rows', kind: 'order', note: '정렬 순서가 계약인데 다름 (ROWNUM·정렬 기준 확인)' });
  }
  return { diffs, incomplete };
}

// ── 외부 호출 (가짜 수신기 기록) ─────────────────────
export function compareSideEffects(a: SideEffectCall[], b: SideEffectCall[], opts: CompareOptions = {}): D[] {
  const diffs: D[] = [];
  const key = (c: SideEffectCall) => `${c.target}:${c.operation}`;
  const count = (xs: SideEffectCall[]) => xs.reduce((m, c) => m.set(key(c), (m.get(key(c)) ?? 0) + 1), new Map<string, number>());
  const ca = count(a);
  const cb = count(b);
  for (const k of new Set([...ca.keys(), ...cb.keys()])) {
    if ((ca.get(k) ?? 0) !== (cb.get(k) ?? 0)) diffs.push({ layer: 'side-effect', path: `call:${k}`, kind: 'side-effect-count', before: ca.get(k) ?? 0, after: cb.get(k) ?? 0, note: (cb.get(k) ?? 0) > (ca.get(k) ?? 0) ? '중복 호출 — 응답이 같아도 불일치' : '호출 누락' });
  }
  const oa = a.map(key);
  const ob = b.map(key);
  if (!diffs.length && oa.join('|') !== ob.join('|')) diffs.push({ layer: 'side-effect', path: 'calls', kind: 'side-effect-order', before: oa, after: ob });
  for (const c of b) {
    const req = opts.requiredSideEffectFields?.[c.target] ?? [];
    for (const f of req) if (c.fields?.[f] === undefined) diffs.push({ layer: 'side-effect', path: `call:${key(c)}.${f}`, kind: 'side-effect-field', note: `필수 필드 ${f} 없음` });
  }
  return diffs;
}

/** 동적 ID 참조 관계 — 응답의 값과 후속 호출 필드가 대응하는지 */
export function compareReferences(obs: Observation, refs: CompareOptions['references'], side: '원본' | '대상'): D[] {
  const out: D[] = [];
  for (const r of refs ?? []) {
    const v = getPointer(obs.body, r.from);
    const calls = (obs.sideEffects ?? []).filter((c) => c.target === r.to.target);
    if (v === undefined) continue;
    if (!calls.some((c) => canonValue(c.fields?.[r.to.field]) === canonValue(v))) out.push({ layer: 'side-effect', path: `ref:${r.from}→${r.to.target}.${r.to.field}`, kind: 'reference', before: v, note: `${side}: 응답 ID 와 후속 호출 ID 가 대응하지 않음` });
  }
  return out;
}

export function getPointer(v: unknown, p: string): unknown {
  if (!p || p === '/') return v;
  let cur = v;
  for (const raw of p.split('/').slice(1)) {
    const k = raw.replace(/~1/g, '/').replace(/~0/g, '~');
    if (cur === null || typeof cur !== 'object') return undefined;
    cur = (cur as Record<string, unknown>)[k];
  }
  return cur;
}
