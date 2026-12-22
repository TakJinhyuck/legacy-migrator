/**
 * 테스트 계획 생성기 — 스캐너 결과에서 URL·메서드·입력·반환·예외·SQL 을 뽑아 케이스 후보를 만든다.
 * 추론 값은 출처 파일·행과 함께 후보로만 표시한다. 미확정 입력은 BLOCKED, 위험 등급은 검토 전까지 미분류(=blocked).
 * 기대값은 자동 추정(estimated) — 승인 전에는 검증 완료로 처리하지 않는다.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { flattenChain } from '../analyzer/units';
import type { ApiUnit, ScanResult } from '../scanner/types';
import type { RiskLevel, TestCase } from './types';

export type CandidateKind = 'normal' | 'missing' | 'null' | 'empty' | 'boundary' | 'zero-rows' | 'many-rows' | 'denied' | 'duplicate' | 'exception';

export interface PlanCandidate {
  candidateId: string;
  unitId: string;
  url: string;
  httpMethods: string[];
  kind: CandidateKind;
  title: string;
  input: Record<string, unknown>;
  /** 실행 가능 여부 — 입력 미확정이면 BLOCKED */
  state: 'READY_FOR_REVIEW' | 'BLOCKED';
  blockedReason?: string;
  /** 검토 전 제안 등급 (확정 아님) */
  suggestedRisk: RiskLevel;
  riskReason: string;
  evidence: { file: string; line: number; note: string }[];
  sqlKeys: string[];
  linkState: '연결 확정' | '연결 미확정';
  expectedSource: 'estimated';
}

export interface PlanResult {
  candidates: PlanCandidate[];
  units: number;
  notes: string[];
}

interface Param {
  name: string;
  type: string;
  required: boolean;
  source: 'param' | 'path' | 'body' | 'other';
}

function controllerParams(scan: ScanResult, api: ApiUnit): Param[] {
  const cls = scan.classes.find((c) => c.name === api.className || c.fqcn === api.className);
  const m = cls?.methods.find((x) => x.name === api.method && x.line === api.line) ?? cls?.methods.find((x) => x.name === api.method);
  if (!m) return [];
  const raw = rawParamList(scan, cls!.file, m.startLine, m.name) ?? m.params.split(/,(?![^<]*>)/).map((s) => s.trim()).filter(Boolean);
  return raw
    .map((p, i): Param | null => {
      const type = m.paramTypes?.[i] ?? p.replace(/@\w+(\([^)]*\))?/g, '').trim().split(/\s+/).slice(-2, -1)[0] ?? '';
      const name = /@RequestParam\(\s*(?:value\s*=\s*)?"([^"]+)"/.exec(p)?.[1] ?? /@PathVariable\(\s*"([^"]+)"/.exec(p)?.[1] ?? m.paramNames?.[i] ?? `p${i}`;
      if (/^(Model|ModelMap|HttpServletRequest|HttpServletResponse|HttpSession|BindingResult|Principal|Locale|RedirectAttributes)$/.test(type)) return null;
      const required = /@RequestParam/.test(p) ? !/required\s*=\s*false/.test(p) && !/defaultValue/.test(p) : /@PathVariable/.test(p);
      return { name, type, required, source: /@RequestParam/.test(p) ? 'param' : /@PathVariable/.test(p) ? 'path' : /@RequestBody/.test(p) ? 'body' : 'other' };
    })
    .filter((x): x is Param => !!x);
}

/** 스캐너는 파라미터 어노테이션을 지우므로 원본 시그니처를 소스에서 다시 읽는다 (@RequestParam 필수 여부 판정용) */
function rawParamList(scan: ScanResult, file: string, startLine: number, name: string): string[] | null {
  let text: string;
  try {
    text = readFileSync(path.join(scan.root, file), 'utf8').split(/\r?\n/).slice(startLine - 1, startLine + 15).join('\n');
  } catch {
    return null;
  }
  const at = text.search(new RegExp(`\\b${name}\\s*\\(`));
  if (at < 0) return null;
  let i = text.indexOf('(', at) + 1;
  let depth = 1;
  let cur = '';
  const out: string[] = [];
  let inStr = false;
  for (; i < text.length && depth > 0; i++) {
    const c = text[i];
    if (c === '"' && text[i - 1] !== '\\') inStr = !inStr;
    if (!inStr) {
      if (c === '(' || c === '<') depth++;
      if (c === ')' || c === '>') depth--;
      if (depth === 0) break;
      if (c === ',' && depth === 1) {
        out.push(cur.trim());
        cur = '';
        continue;
      }
    }
    cur += c;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

function methodBodies(scan: ScanResult, api: ApiUnit): { file: string; start: number; text: string }[] {
  const out: { file: string; start: number; text: string }[] = [];
  for (const { node } of flattenChain(api.chain)) {
    if (!node.file || !node.startLine || !node.endLine || (node.layer !== 'controller' && node.layer !== 'service')) continue;
    try {
      const lines = readFileSync(path.join(scan.root, node.file), 'utf8').split(/\r?\n/);
      out.push({ file: node.file, start: node.startLine, text: lines.slice(node.startLine - 1, node.endLine).join('\n') });
    } catch {
      /* 읽기 실패는 근거에서 제외 */
    }
  }
  return out;
}

export function planFromScan(scan: ScanResult, opts: { unitIds?: string[]; maxPerUnit?: number } = {}): PlanResult {
  const notes: string[] = ['모든 후보의 기대값은 자동 추정입니다 — 원본 관측·검토된 기준 응답으로 승인해야 검증 완료가 됩니다.'];
  const apis = scan.apis.filter((a) => !opts.unitIds?.length || opts.unitIds.includes(a.id));
  const candidates: PlanCandidate[] = [];
  for (const api of apis) {
    const params = controllerParams(scan, api);
    const nodes = flattenChain(api.chain).map((x) => x.node);
    const linkState = nodes.some((n) => n.edge && n.edge !== 'exact') ? '연결 미확정' : '연결 확정';
    const stmts = scan.statements.filter((s) => api.statements.includes(s.key) || api.statements.includes(s.uid));
    const crud = new Set(stmts.flatMap((s) => s.tables.flatMap((t) => t.crud)));
    const writes = [...crud].some((c) => c !== 'R');
    const suggestedRisk: RiskLevel = writes ? 'isolated_write' : stmts.length ? 'read_only' : 'blocked';
    const riskReason = writes ? `쓰기 SQL(${[...crud].join(',')}) — 격리 DB·가상 연동 필요` : stmts.length ? '연결된 SQL 이 모두 조회 — HTTP 메서드와 무관하게 검토 후 확정' : 'SQL 연결 없음 — 부작용 미확인, 검토 필요';
    const evidenceBase = [{ file: api.file, line: api.line, note: `${api.httpMethods?.join(',') || 'ANY'} ${api.url}` }];
    const add = (kind: CandidateKind, title: string, input: Record<string, unknown>, extra: Partial<PlanCandidate> = {}) => {
      if (candidates.filter((c) => c.unitId === api.id).length >= (opts.maxPerUnit ?? 12)) return;
      candidates.push({
        candidateId: `${api.id}#${kind}#${candidates.length + 1}`,
        unitId: api.id,
        url: api.url ?? '',
        httpMethods: api.httpMethods ?? [],
        kind,
        title,
        input,
        state: 'READY_FOR_REVIEW',
        suggestedRisk,
        riskReason,
        evidence: [...evidenceBase, ...(extra.evidence ?? [])],
        sqlKeys: stmts.map((s) => s.key),
        linkState,
        expectedSource: 'estimated',
        ...extra,
        ...(extra.evidence ? { evidence: [...evidenceBase, ...extra.evidence] } : {}),
      });
    };
    // 정상: 구체 입력값은 업무 자료에서 정해야 함 → 미확정이면 BLOCKED
    const normalInput = Object.fromEntries(params.map((p) => [p.name, `<${p.type} 값 필요>`]));
    add('normal', '정상 입력', normalInput, params.length ? { state: 'BLOCKED', blockedReason: `입력값 미확정: ${params.map((p) => p.name).join(', ')} — 합성 업무 키 대응표 필요` } : {});
    for (const p of params) {
      if (p.required) add('missing', `${p.name} 누락`, Object.fromEntries(params.filter((x) => x !== p).map((x) => [x.name, `<${x.type} 값 필요>`])), { evidence: [{ file: api.file, line: api.line, note: `@RequestParam ${p.name} 필수` }], state: params.length > 1 ? 'BLOCKED' : 'READY_FOR_REVIEW', blockedReason: params.length > 1 ? '다른 입력값 미확정' : undefined });
      if (p.type === 'String') {
        add('empty', `${p.name} 빈 문자열`, { ...normalInput, [p.name]: '' }, params.length > 1 ? { state: 'BLOCKED', blockedReason: '다른 입력값 미확정' } : {});
        add('null', `${p.name} 공백만`, { ...normalInput, [p.name]: ' ' }, params.length > 1 ? { state: 'BLOCKED', blockedReason: '다른 입력값 미확정' } : {});
      }
    }
    // 경계값: 조건문의 숫자 상수 (예: amount >= 10000 → 9999/10000/10001)
    for (const b of methodBodies(scan, api)) {
      const lines = b.text.split('\n');
      lines.forEach((ln, i) => {
        for (const m of ln.matchAll(/\b([A-Za-z_]\w*(?:\(\))?)\s*(>=|<=|>|<)\s*(\d[\d_]*)\b/g)) {
          const n = Number(m[3].replace(/_/g, ''));
          if (!Number.isFinite(n) || n < 2) continue;
          const target = params.find((p) => m[1].toLowerCase().includes(p.name.toLowerCase()));
          for (const v of [n - 1, n, n + 1]) {
            add('boundary', `${m[1]} ${m[2]} ${n} 경계 ${v}`, target ? { ...normalInput, [target.name]: v } : { [`<${m[1]}>`]: v }, {
              evidence: [{ file: b.file, line: b.start + i, note: ln.trim().slice(0, 100) }],
              state: target && params.length === 1 ? 'READY_FOR_REVIEW' : 'BLOCKED',
              blockedReason: target && params.length === 1 ? undefined : '경계 변수와 입력 파라미터 대응 미확정',
            });
          }
        }
        if (/throw\s+new\s+(\w+)/.test(ln)) add('exception', `예외 ${/throw\s+new\s+(\w+)/.exec(ln)![1]}`, normalInput, { evidence: [{ file: b.file, line: b.start + i, note: ln.trim().slice(0, 100) }], state: 'BLOCKED', blockedReason: '예외를 일으키는 입력 미확정' });
        if (/@(PreAuthorize|Secured|RolesAllowed)/.test(ln) || /hasRole|isUserInRole/.test(ln)) add('denied', '권한 거절', normalInput, { evidence: [{ file: b.file, line: b.start + i, note: ln.trim().slice(0, 100) }], state: 'BLOCKED', blockedReason: '테스트 사용자 역할 정책 필요' });
      });
    }
    // 0건·다건: 목록 반환 SQL
    const listSql = stmts.filter((s) => s.kind === 'select' && !/LIMIT 1|ROWNUM\s*=\s*1/i.test(s.sql));
    if (listSql.length && api.chain && flattenChain(api.chain).some((x) => /List</.test(x.node.label) || /list/i.test(x.node.method ?? ''))) {
      add('zero-rows', '0건 결과', normalInput, { evidence: listSql.map((s) => ({ file: s.file, line: s.line, note: s.key })), state: 'BLOCKED', blockedReason: '0건이 되는 합성 데이터 버전 필요' });
      add('many-rows', '다건 결과 (정렬 확인)', normalInput, { evidence: listSql.map((s) => ({ file: s.file, line: s.line, note: s.key })), state: 'BLOCKED', blockedReason: '다건 합성 데이터 버전 필요' });
    }
    if (stmts.some((s) => s.kind === 'insert')) add('duplicate', '중복 등록', normalInput, { state: 'BLOCKED', blockedReason: '격리 DB·중복 키 데이터 필요' });
    if (linkState === '연결 미확정') notes.push(`${api.id}: 호출 연결이 모호 — 후보만 표시, 임의 연결하지 않음`);
  }
  return { candidates, units: apis.length, notes };
}

/** 검토(위험 등급 확정·입력값 확정)된 후보만 케이스로 변환. 미검토 후보는 risk 미분류 → 실행 시 BLOCKED */
export function candidateToCase(c: PlanCandidate, review?: { risk: RiskLevel; input?: Record<string, unknown> }): TestCase {
  return {
    caseId: c.candidateId.replace(/[^A-Za-z0-9._-]+/g, '-').slice(0, 80),
    mappingId: c.unitId,
    title: `${c.url} · ${c.title}`,
    mode: 'file_pair',
    risk: review?.risk,
    fixtureVersion: 'unversioned',
    input: review?.input ?? c.input,
    requiredChecks: ['http.status', 'json.body'],
    expectedSource: 'estimated',
    links: { sqlKeys: c.sqlKeys, files: c.evidence.map((e) => e.file) },
  };
}
