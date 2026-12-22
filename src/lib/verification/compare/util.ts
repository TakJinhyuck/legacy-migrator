/** 값 정규 문자열 — 객체 키 순서 무관, 숫자는 십진 정규화 */
export function canonValue(v: unknown): string {
  if (v === undefined) return 'undef';
  if (v === null) return 'null';
  if (typeof v === 'number' || typeof v === 'bigint') return `n:${normNum(String(v))}`;
  if (typeof v === 'string') return `s:${JSON.stringify(v)}`;
  if (typeof v === 'boolean') return `b:${v}`;
  if (Array.isArray(v)) return `[${v.map(canonValue).join(',')}]`;
  const o = v as Record<string, unknown>;
  return `{${Object.keys(o).sort().map((k) => `${JSON.stringify(k)}:${canonValue(o[k])}`).join(',')}}`;
}

function normNum(s: string): string {
  if (!/^-?\d+(\.\d+)?$/.test(s)) return s;
  let [i, f = ''] = s.split('.');
  f = f.replace(/0+$/, '');
  i = i.replace(/^(-?)0+(?=\d)/, '$1');
  return f ? `${i}.${f}` : i === '-0' ? '0' : i;
}
