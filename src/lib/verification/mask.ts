/**
 * 마스킹 — 자격증명·개인 식별 정보는 파일·보고서·로그·화면·AI 입력에 남기지 않는다.
 * 키 이름과 값 패턴을 함께 본다. 합성 자료에도 동일하게 적용한다.
 */
const SECRET_KEY = /(pass(word|wd)?|pwd|secret|token|authorization|cookie|api[_-]?key|credential|session[_-]?id|jsessionid|private[_-]?key)/i;
const PII_KEY = /^(ssn|rrn|jumin|resident(no|number)?|card(no|number)?|account(no|number)?|phone|mobile|tel|email|e-mail|address|birth(day|date)?)$/i;

const PATTERNS: [RegExp, string][] = [
  [/\bBearer\s+[A-Za-z0-9._~+/-]+=*/gi, 'Bearer ***'],
  [/\bjdbc:[^\s"']+/gi, 'jdbc:***'],
  [/\b(password|passwd|pwd|secret|token)\s*[=:]\s*[^\s&"',;]+/gi, '$1=***'],
  [/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '***@***'],
  [/\b01[016789]-?\d{3,4}-?\d{4}\b/g, '***-****-****'],
  [/\b\d{6}-?[1-4]\d{6}\b/g, '******-*******'],
  [/\b(?:\d{4}[- ]?){3}\d{4}\b/g, '****-****-****-****'],
  [/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}/g, '***jwt***'],
];

export function maskText(s: string, extraSecrets: string[] = []): string {
  let out = s;
  for (const sec of extraSecrets) if (sec && sec.length >= 4) out = out.split(sec).join('***');
  for (const [re, rep] of PATTERNS) out = out.replace(re, rep);
  return out;
}

export function maskDeep<T>(v: T, extraSecrets: string[] = [], depth = 0): T {
  if (depth > 50) return '***' as unknown as T;
  if (typeof v === 'string') return maskText(v, extraSecrets) as unknown as T;
  if (Array.isArray(v)) return v.map((x) => maskDeep(x, extraSecrets, depth + 1)) as unknown as T;
  if (v && typeof v === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
      if (SECRET_KEY.test(k) || PII_KEY.test(k)) out[k] = x === null || x === undefined ? x : '***';
      else if (k === 'bodyText' && typeof x === 'string') out[k] = maskBodyText(x, extraSecrets);
      else out[k] = maskDeep(x, extraSecrets, depth + 1);
    }
    return out as T;
  }
  return v;
}

function maskBodyText(t: string, extra: string[]): string {
  try {
    return JSON.stringify(maskDeep(JSON.parse(t), extra));
  } catch {
    return maskText(t, extra);
  }
}

/** 마스킹 후에도 남은 민감 흔적 검사 (내보내기·AI 전송 전 최종 확인) */
export function findLeaks(text: string, extraSecrets: string[] = []): string[] {
  const out: string[] = [];
  for (const sec of extraSecrets) if (sec && sec.length >= 4 && text.includes(sec)) out.push('등록된 비밀값');
  for (const [re] of PATTERNS) {
    re.lastIndex = 0;
    const m = text.match(re);
    if (m && m.some((x) => !x.includes('***'))) out.push(re.source.slice(0, 24));
  }
  return out;
}
