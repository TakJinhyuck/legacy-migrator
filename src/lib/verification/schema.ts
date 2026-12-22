/**
 * 입력 검증 — 허용 필드만 받는다. 스크립트·셸·임의 SQL·XML 외부 엔티티는 실행하지 않고 거절/표시한다.
 */
import { VerificationInputError } from './store';
import type { CompareOptions, Observation, RiskLevel, RunMode, TestCase } from './types';

const MODES: RunMode[] = ['sample', 'file_pair', 'baseline_replay', 'both', 'isolated'];
const RISKS: RiskLevel[] = ['read_only', 'isolated_write', 'blocked'];
const SOURCES = ['original-observation', 'reviewed-baseline', 'business-rule', 'estimated'];
const MAX_CASES = 500;
const MAX_BYTES = 5 * 1024 * 1024;

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

function str(v: unknown, label: string, max = 200): string {
  if (typeof v !== 'string' || !v.trim() || v.length > max) throw new VerificationInputError(`${label} 이(가) 올바르지 않습니다.`);
  return v;
}

function forbidden(v: unknown, at: string): void {
  const s = typeof v === 'string' ? v : '';
  if (/<!ENTITY/i.test(s)) throw new VerificationInputError(`${at}: XML 외부 엔티티 선언은 허용하지 않습니다.`);
}

function observation(v: unknown, at: string): Observation | undefined {
  if (v === undefined || v === null) return undefined;
  if (!isObj(v)) throw new VerificationInputError(`${at} 는 객체여야 합니다.`);
  const allowed = ['status', 'headers', 'body', 'bodyText', 'text', 'rows', 'sideEffects', 'businessCode', 'error'];
  const extra = Object.keys(v).filter((k) => !allowed.includes(k));
  if (extra.length) throw new VerificationInputError(`${at}: 허용되지 않은 필드 ${extra.join(', ')}`);
  if (v.status !== undefined && (!Number.isInteger(v.status) || (v.status as number) < 100 || (v.status as number) > 599)) throw new VerificationInputError(`${at}.status 가 올바르지 않습니다.`);
  if (v.text !== undefined) forbidden(v.text, `${at}.text`);
  if (v.headers !== undefined && (!isObj(v.headers) || Object.values(v.headers).some((x) => typeof x !== 'string'))) throw new VerificationInputError(`${at}.headers 는 문자열 맵이어야 합니다.`);
  if (v.rows !== undefined) {
    const r = v.rows as Record<string, unknown>;
    if (!isObj(r) || !Array.isArray(r.columns) || !Array.isArray(r.rows)) throw new VerificationInputError(`${at}.rows 는 {columns, rows} 형식이어야 합니다.`);
  }
  return v as Observation;
}

export function validateCase(v: unknown, idx: number): TestCase {
  const at = `cases[${idx}]`;
  if (!isObj(v)) throw new VerificationInputError(`${at} 는 객체여야 합니다.`);
  const allowed = ['caseId', 'mappingId', 'title', 'mode', 'risk', 'fixtureVersion', 'input', 'baseline', 'candidate', 'compare', 'requiredChecks', 'expectedSource', 'expectedError', 'target', 'links'];
  const extra = Object.keys(v).filter((k) => !allowed.includes(k));
  if (extra.some((k) => /script|exec|command|shell|sql|event|prerequest/i.test(k))) throw new VerificationInputError(`${at}: 스크립트·명령·SQL 실행 필드(${extra.join(', ')})는 허용하지 않습니다.`);
  if (extra.length) throw new VerificationInputError(`${at}: 허용되지 않은 필드 ${extra.join(', ')}`);
  const caseId = str(v.caseId, `${at}.caseId`, 80);
  const mode = (v.mode ?? 'file_pair') as RunMode;
  if (!MODES.includes(mode)) throw new VerificationInputError(`${at}.mode 가 올바르지 않습니다.`);
  if (v.risk !== undefined && !RISKS.includes(v.risk as RiskLevel)) throw new VerificationInputError(`${at}.risk 는 read_only·isolated_write·blocked 중 하나입니다.`);
  if (v.expectedSource !== undefined && !SOURCES.includes(v.expectedSource as string)) throw new VerificationInputError(`${at}.expectedSource 가 올바르지 않습니다.`);
  if (v.requiredChecks !== undefined && (!Array.isArray(v.requiredChecks) || v.requiredChecks.some((x) => typeof x !== 'string'))) throw new VerificationInputError(`${at}.requiredChecks 는 문자열 배열입니다.`);
  let target: TestCase['target'];
  if (v.target !== undefined) {
    const t = v.target as Record<string, unknown>;
    const rq = (t?.request ?? {}) as Record<string, unknown>;
    if (!isObj(t) || typeof t.targetId !== 'string' || !isObj(rq) || typeof rq.path !== 'string' || typeof rq.method !== 'string') throw new VerificationInputError(`${at}.target 은 {targetId, request:{method, path}} 형식입니다.`);
    if (/^[a-z][a-z0-9+.-]*:/i.test(rq.path) || rq.path.startsWith('//')) throw new VerificationInputError(`${at}.target.request.path: 절대 주소는 받지 않습니다 — 등록된 대상 ID 를 사용하세요.`);
    target = { targetId: t.targetId, request: { method: rq.method.toUpperCase(), path: rq.path, body: rq.body } };
  }
  return {
    caseId,
    mappingId: str(v.mappingId ?? caseId, `${at}.mappingId`, 120),
    title: typeof v.title === 'string' ? v.title.slice(0, 120) : undefined,
    mode,
    risk: v.risk as RiskLevel | undefined,
    fixtureVersion: typeof v.fixtureVersion === 'string' ? v.fixtureVersion.slice(0, 60) : 'unversioned',
    input: isObj(v.input) ? v.input : {},
    baseline: observation(v.baseline, `${at}.baseline`),
    candidate: observation(v.candidate, `${at}.candidate`),
    compare: isObj(v.compare) ? (v.compare as CompareOptions) : undefined,
    requiredChecks: (v.requiredChecks as string[] | undefined) ?? ['http.status', 'json.body'],
    expectedSource: v.expectedSource as TestCase['expectedSource'],
    expectedError: isObj(v.expectedError) ? (v.expectedError as TestCase['expectedError']) : undefined,
    target,
    links: isObj(v.links) ? (v.links as TestCase['links']) : undefined,
  };
}

export function validateCases(raw: unknown): TestCase[] {
  if (typeof raw === 'string' && raw.length > MAX_BYTES) throw new VerificationInputError('입력이 너무 큽니다 (5MB 초과).');
  const list = Array.isArray(raw) ? raw : isObj(raw) && Array.isArray(raw.cases) ? raw.cases : null;
  if (!list) throw new VerificationInputError('cases 배열이 필요합니다.');
  if (list.length > MAX_CASES) throw new VerificationInputError(`케이스는 최대 ${MAX_CASES}개입니다.`);
  const out = list.map(validateCase);
  const dup = out.map((c) => c.caseId).filter((id, i, a) => a.indexOf(id) !== i);
  if (dup.length) throw new VerificationInputError(`caseId 중복: ${[...new Set(dup)].join(', ')}`);
  return out;
}

export interface ImportedRequest {
  case: TestCase;
  manualSetup: string | null;
}

/** Postman 컬렉션에서 요청 정의(method·path·body)만 읽는다. 스크립트·환경 변수 의존은 실행하지 않고 ‘수동 설정 필요’. */
export function importPostman(raw: unknown, targetId: string): ImportedRequest[] {
  if (!isObj(raw)) throw new VerificationInputError('컬렉션 JSON 이 필요합니다.');
  const out: ImportedRequest[] = [];
  const walk = (items: unknown[], prefix: string) => {
    for (const it of items) {
      if (!isObj(it)) continue;
      if (Array.isArray(it.item)) {
        walk(it.item, `${prefix}${String(it.name ?? '')}/`);
        continue;
      }
      const req = it.request as Record<string, unknown> | undefined;
      if (!isObj(req)) continue;
      const scripts = Array.isArray(it.event) && it.event.some((e) => isObj(e) && isObj(e.script));
      const urlObj = req.url;
      let p = '';
      if (typeof urlObj === 'string') p = urlObj;
      else if (isObj(urlObj)) p = Array.isArray(urlObj.path) ? `/${(urlObj.path as unknown[]).join('/')}` : String(urlObj.raw ?? '');
      p = p.replace(/^[a-z][a-z0-9+.-]*:\/\/[^/]+/i, '').replace(/^\{\{[^}]+\}\}/, '');
      const usesVars = /\{\{[^}]+\}\}/.test(p) || /\{\{[^}]+\}\}/.test(JSON.stringify(req.body ?? ''));
      const name = `${prefix}${String(it.name ?? 'request')}`.slice(0, 70);
      const caseId = name.replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '') || `req-${out.length + 1}`;
      let body: unknown;
      const rb = req.body as Record<string, unknown> | undefined;
      if (isObj(rb) && rb.mode === 'raw' && typeof rb.raw === 'string') {
        try {
          body = JSON.parse(rb.raw);
        } catch {
          body = rb.raw;
        }
      }
      out.push({
        case: { caseId, mappingId: caseId, title: name, mode: 'baseline_replay', risk: undefined, fixtureVersion: 'imported', input: {}, requiredChecks: ['http.status', 'json.body'], expectedSource: 'estimated', target: { targetId, request: { method: String(req.method ?? 'GET').toUpperCase(), path: p.startsWith('/') ? p : `/${p}`, body } } },
        manualSetup: scripts ? '스크립트 의존 요청 — 스크립트는 실행하지 않음, 수동 설정 필요' : usesVars ? '환경 변수({{...}}) 의존 — 수동 설정 필요' : null,
      });
    }
  };
  walk(Array.isArray(raw.item) ? raw.item : [], '');
  return out;
}
