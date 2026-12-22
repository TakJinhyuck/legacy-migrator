/**
 * Phase 5 · 이관 대장(traceability)과 지표.
 * - 원본 항목마다 stableId·대상 참조·결정·코드·검증 축을 따로 기록한다.
 * - 첫 대조는 경로·시그니처·URL·SQL ID·클래스명 근거로만 후보를 제시한다 (비슷한 이름만으로 확정 금지).
 * - 지표는 분모를 함께 표시한다. 미분석이 남으면 '누락 없음'을 금지한다.
 */
import type { Inventory, InventoryItem, ItemKind } from './inventory';

export type DecisionState = 'undecided' | 'migrate' | 'reuse-target' | 'temporary-keep' | 'approved-exclude';
export type CodeState = 'not-generated' | 'proposal-ready' | 'applied-in-target' | 'conflict' | 'unsupported';
export type VerifyState = 'not-run' | 'partial' | 'passed' | 'mismatch' | 'env-blocked';
export type MappingState = 'mapped' | 'candidate' | 'ambiguous' | 'unmapped' | 'not-applicable';

export const DECISION_LABEL: Record<DecisionState, string> = { undecided: '미결정', migrate: '이관', 'reuse-target': '기존 대상 재사용', 'temporary-keep': '임시 유지', 'approved-exclude': '승인 제외' };
export const CODE_LABEL: Record<CodeState, string> = { 'not-generated': '미생성', 'proposal-ready': '변경안 준비', 'applied-in-target': '대상에 반영 확인', conflict: '충돌', unsupported: '지원 불가' };
export const VERIFY_LABEL: Record<VerifyState, string> = { 'not-run': '미실행', partial: '부분 통과', passed: '통과', mismatch: '불일치', 'env-blocked': '환경 차단' };

export interface TargetRef {
  root: 'target';
  path: string;
  symbol: string;
}

export interface LedgerEntry {
  stableId: string;
  kind: ItemKind;
  module: string;
  symbol: string;
  file: string;
  line: number;
  sourceHash: string;
  dependencies: string[];
  targetRefs: TargetRef[];
  mapping: MappingState;
  mappingReason: string;
  decision: DecisionState;
  conversion: CodeState;
  verification: VerifyState;
  evidenceRefs: string[];
  reviewer: string | null;
  note?: string;
}

export interface DecisionRecord {
  decision: DecisionState;
  reviewer: string;
  reason: string;
  targetRef?: TargetRef;
}

export interface Ratio {
  numerator: number;
  denominator: number;
  /** 분모 0 = 해당 없음 */
  text: string;
}

export interface LedgerMetrics {
  features: { total: number; excluded: number; mapping: Ratio; verification: Ratio; decided: Ratio };
  files: { total: number; analyzed: Ratio; unanalyzed: number };
  unresolvedDynamic: number;
  temporaryKeep: number;
  approvedExclude: { stableId: string; reason: string }[];
  /** '누락 없음' 표시 가능 여부와 막는 사유 */
  noMissing: boolean;
  noMissingBlockedBy: string[];
}

export interface Ledger {
  entries: LedgerEntry[];
  /** 대상에만 있는 신규 기능 */
  targetOnly: { kind: ItemKind; symbol: string; file: string }[];
  metrics: LedgerMetrics;
}

/** 대장에 올리는 이관 대상 종류 (설정 세부 항목은 계획 단계에서 다룬다) */
export const LEDGER_KINDS: ItemKind[] = ['web-entry', 'xml-url-mapping', 'batch', 'scheduled', 'jms', 'sql', 'jndi', 'tx-advice', 'xa', 'filter', 'security', 'shared-library', 'jsp', 'uncertain'];
const FEATURE_KINDS: ItemKind[] = ['web-entry', 'xml-url-mapping', 'batch', 'scheduled', 'jms', 'sql'];

export function ratio(n: number, d: number): Ratio {
  return { numerator: n, denominator: d, text: d === 0 ? '해당 없음' : `${n}/${d}` };
}

const normUrl = (u: string) => u.replace(/\/+$/, '').toLowerCase();
const simple = (fqcn: string) => fqcn.replace(/^.*[.]/, '').replace(/#.*$/, '');

function urlOf(it: InventoryItem): string | null {
  if (it.kind === 'web-entry') return typeof it.details.url === 'string' ? it.details.url : null;
  if (it.kind === 'xml-url-mapping') return it.symbol;
  return null;
}

/** 원본 항목 하나의 대상 후보 */
function matchTarget(it: InventoryItem, tgt: Inventory | null): { refs: TargetRef[]; mapping: MappingState; reason: string } {
  if (!tgt) return { refs: [], mapping: 'unmapped', reason: '대상 프로젝트 없음(신규 생성 대상)' };
  const url = urlOf(it);
  if (url) {
    const hits = tgt.items.filter((t) => (t.kind === 'web-entry' || t.kind === 'xml-url-mapping') && urlOf(t) && normUrl(urlOf(t)!) === normUrl(url));
    if (hits.length === 1) return { refs: [{ root: 'target', path: hits[0].file, symbol: hits[0].symbol }], mapping: 'mapped', reason: `URL 일치 ${url}` };
    if (hits.length > 1) return { refs: hits.map((h) => ({ root: 'target', path: h.file, symbol: h.symbol })), mapping: 'ambiguous', reason: `URL ${url} 대상 후보 ${hits.length}개 — 담당자 지정 필요` };
    return { refs: [], mapping: 'unmapped', reason: `대상에 URL ${url} 없음` };
  }
  if (it.kind === 'sql') {
    const key = String(it.details.key ?? it.symbol);
    const same = tgt.items.filter((t) => t.kind === 'sql' && t.details.key === key);
    if (same.length) return { refs: same.map((s) => ({ root: 'target', path: s.file, symbol: s.symbol })), mapping: same.length === 1 ? 'mapped' : 'ambiguous', reason: `같은 SQL ID ${key}` };
    const tables = Array.isArray(it.details.tables) ? it.details.tables.map(String) : [];
    const entities = tgt.items.filter((t) => t.kind === 'entity' && typeof t.details.table === 'string' && tables.includes(String(t.details.table).toUpperCase()));
    if (entities.length) return { refs: entities.map((e) => ({ root: 'target', path: e.file, symbol: e.symbol })), mapping: 'candidate', reason: `테이블 ${tables.join(',')} 의 Entity 가 대상에 있음 — 대응 Repository 메서드 선택 필요` };
    return { refs: [], mapping: 'unmapped', reason: '대상에 같은 SQL ID·Entity 없음' };
  }
  if (it.kind === 'batch' || it.kind === 'scheduled' || it.kind === 'jms') {
    const name = simple(it.symbol.split('→').pop() ?? it.symbol);
    const hits = tgt.items.filter((t) => (t.kind === 'batch' || t.kind === 'scheduled' || t.kind === 'jms') && simple(t.symbol) === name);
    if (hits.length === 1) return { refs: [{ root: 'target', path: hits[0].file, symbol: hits[0].symbol }], mapping: 'mapped', reason: `클래스명 ${name} 일치 (주기·중복 실행 계약 확인 필요)` };
    return { refs: [], mapping: hits.length ? 'ambiguous' : 'unmapped', reason: hits.length ? `후보 ${hits.length}개` : `대상에 ${name} 없음` };
  }
  if (it.kind === 'jndi') {
    const ds = tgt.items.find((t) => t.kind === 'config-key' && /datasource\.url/i.test(String(t.details.key)));
    return ds ? { refs: [{ root: 'target', path: ds.file, symbol: ds.symbol }], mapping: 'candidate', reason: '대상에 DataSource 설정 있음 — 어느 JNDI 에 대응하는지 확인' } : { refs: [], mapping: 'unmapped', reason: '대상 DataSource 설정 없음' };
  }
  return { refs: [], mapping: 'not-applicable', reason: '설정·환경 결정 항목 — 계획 단계에서 결정' };
}

export function buildLedger(src: Inventory, tgt: Inventory | null, decisions: Record<string, DecisionRecord> = {}, verifications: Record<string, VerifyState> = {}, conversions: Record<string, CodeState> = {}): Ledger {
  const entries: LedgerEntry[] = [];
  const matchedTarget = new Set<string>();
  for (const it of src.items) {
    if (!LEDGER_KINDS.includes(it.kind)) continue;
    if (it.kind === 'sql' && it.details.variant !== 'active' && it.details.variant !== 'pending') continue;
    const m = matchTarget(it, tgt);
    const d = decisions[it.stableId];
    if (d?.targetRef) {
      m.refs = [d.targetRef];
      m.mapping = 'mapped';
      m.reason = `담당자 지정 (${d.reviewer})`;
    }
    for (const r of m.refs) matchedTarget.add(`${r.path}|${r.symbol}`);
    const applied = m.mapping === 'mapped';
    entries.push({
      stableId: it.stableId,
      kind: it.kind,
      module: it.module,
      symbol: it.symbol,
      file: it.file,
      line: it.line,
      sourceHash: it.sourceHash,
      dependencies: it.dependencies,
      targetRefs: m.refs,
      mapping: m.mapping,
      mappingReason: m.reason,
      decision: d?.decision ?? (applied ? 'reuse-target' : 'undecided'),
      conversion: conversions[it.stableId] ?? (applied ? 'applied-in-target' : 'not-generated'),
      verification: verifications[it.stableId] ?? 'not-run',
      evidenceRefs: [`${it.file}:${it.line}`, ...m.refs.map((r) => `target:${r.path}`)],
      reviewer: d?.reviewer ?? null,
      ...(d?.reason ? { note: d.reason } : {}),
    });
  }
  const targetOnly = (tgt?.items ?? [])
    .filter((t) => (t.kind === 'web-entry' || t.kind === 'batch' || t.kind === 'scheduled' || t.kind === 'jms') && !matchedTarget.has(`${t.file}|${t.symbol}`))
    .map((t) => ({ kind: t.kind, symbol: t.symbol, file: t.file }));

  const features = entries.filter((e) => FEATURE_KINDS.includes(e.kind));
  const excluded = features.filter((e) => e.decision === 'approved-exclude');
  const denom = features.length - excluded.length;
  const live = features.filter((e) => e.decision !== 'approved-exclude');
  const blocked: string[] = [];
  if (src.unanalyzed.length) blocked.push(`미분석 파일 ${src.unanalyzed.length}개`);
  const unresolved = src.items.filter((i) => i.kind === 'uncertain').length;
  if (unresolved) blocked.push(`미해결 동적 호출 ${unresolved}건`);
  const undecided = entries.filter((e) => e.decision === 'undecided').length;
  if (undecided) blocked.push(`처리 결정 없음 ${undecided}건`);
  const unmapped = live.filter((e) => e.decision !== 'temporary-keep' && e.mapping !== 'mapped').length;
  if (unmapped) blocked.push(`대상 미연결 기능 ${unmapped}건`);
  const analyzedFiles = src.files.filter((f) => f.status === 'analyzed' || f.status === 'listed').length;
  return {
    entries,
    targetOnly,
    metrics: {
      features: {
        total: features.length,
        excluded: excluded.length,
        mapping: ratio(live.filter((e) => e.mapping === 'mapped').length, denom),
        verification: ratio(live.filter((e) => e.verification === 'passed').length, denom),
        decided: ratio(live.filter((e) => e.decision !== 'undecided').length, denom),
      },
      files: { total: src.files.length, analyzed: ratio(analyzedFiles, src.files.length - src.files.filter((f) => f.status === 'excluded').length), unanalyzed: src.unanalyzed.length },
      unresolvedDynamic: unresolved,
      temporaryKeep: entries.filter((e) => e.decision === 'temporary-keep').length,
      approvedExclude: excluded.map((e) => ({ stableId: e.stableId, reason: e.note ?? '' })),
      noMissing: blocked.length === 0,
      noMissingBlockedBy: blocked,
    },
  };
}

const csvCell = (v: unknown) => {
  const s = Array.isArray(v) ? v.join(' ') : String(v ?? '');
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

export function ledgerCsv(l: Ledger): string {
  const head = ['stableId', 'kind', 'module', 'symbol', 'file', 'line', 'sourceHash', 'mapping', 'mappingReason', 'targetRefs', 'decision', 'conversion', 'verification', 'reviewer'];
  const rows = l.entries.map((e) => [e.stableId, e.kind, e.module, e.symbol, e.file, e.line, e.sourceHash, e.mapping, e.mappingReason, e.targetRefs.map((r) => `${r.path}#${r.symbol}`), DECISION_LABEL[e.decision], CODE_LABEL[e.conversion], VERIFY_LABEL[e.verification], e.reviewer ?? '']);
  return [head, ...rows].map((r) => r.map(csvCell).join(',')).join('\n') + '\n';
}
