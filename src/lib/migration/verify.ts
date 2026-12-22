/**
 * Phase 5·6 · 전후 동작 검증 엔진.
 * - 단계: L0 정적 검사 → L1 대상 컴파일 → L2 컨텍스트·Repository 기동 → L3 계약 시험 → L4 원본·대상 동작 대조.
 * - 원본에서 확보한 기대 결과(baseline)와 대상 관측값을 비교한다. 같은 생성기가 만든 기대값만으로 동일성을 판정하지 않는다.
 * - 필드별 승인된 정규화 규칙만 적용한다(전체 응답 일괄 무시 금지). 의도된 차이는 승인자·사유와 별도 집계.
 * - 실제로 실행하지 않은 단계는 '미실행', 도구가 없으면 '환경 차단'으로 남긴다. 이 모듈은 빌드·테스트를 실행하지 않는다.
 */
import { existsSync } from 'node:fs';
import path from 'node:path';

export type StageId = 'L0' | 'L1' | 'L2' | 'L3' | 'L4';
export type StageStatus = '통과' | '실패' | '미실행' | '환경 차단' | '부분 통과';

export const STAGE_LABEL: Record<StageId, string> = { L0: '정적 검사', L1: '대상 컴파일', L2: '컨텍스트·Repository 기동', L3: '계약 시험', L4: '원본·대상 동작 대조' };

export interface SideEffect {
  /** 예: payment.charge, mail.send, db.insert:ORDERS */
  type: string;
  key: string;
  count: number;
}

export interface Observation {
  caseId: string;
  /** baseline-execution = 원본 실행 기록, approved-sample = 승인된 비식별 입출력, generated = 생성기 산출(증거 아님) */
  origin: 'baseline-execution' | 'approved-sample' | 'generated' | 'target-execution';
  http?: { status: number; headers?: Record<string, string>; body?: unknown };
  db?: { rows?: unknown[]; affected?: number; after?: unknown };
  sideEffects?: SideEffect[];
  error?: { type: string; rolledBack?: boolean };
  /** 배치: 인스턴스별 처리 키 */
  batch?: { instance: string; processedKeys: string[]; restarted?: boolean }[];
  /** 성능 지표 (동등성 판정에는 쓰지 않고 경고만) */
  metrics?: { sqlCount?: number; elapsedMs?: number };
}

export interface NormalizationRule {
  /** JSON 경로 (예: body.createdAt) */
  path: string;
  reason: string;
  approvedBy: string;
}

export interface IntendedDifference {
  caseId: string;
  path: string;
  approvedBy: string;
  reason: string;
  impact: string;
}

export interface CaseResult {
  caseId: string;
  status: '통과' | '불일치' | '미실행' | '계약 일부 통과';
  evidenceLevel: '원본 실행' | '승인 샘플' | '없음';
  differences: { path: string; baseline: unknown; target: unknown; kind: 'http' | 'db' | 'side-effect' | 'error' | 'batch' }[];
  intended: IntendedDifference[];
  warnings?: string[];
  note?: string;
}

export interface VerificationReport {
  stages: { id: StageId; label: string; status: StageStatus; reason: string }[];
  cases: CaseResult[];
  summary: { passed: number; mismatched: number; notRun: number; partial: number; intended: number };
  equivalence: '전후 대조 통과' | '불일치' | '미실행' | '계약 일부 통과';
}

function getPath(obj: unknown, p: string): unknown {
  return p.split('.').reduce<unknown>((o, k) => (o && typeof o === 'object' ? (o as Record<string, unknown>)[k] : undefined), obj);
}

function deepDiff(a: unknown, b: unknown, at: string, skip: Set<string>, out: { path: string; baseline: unknown; target: unknown }[]) {
  if (skip.has(at)) return;
  if (a === b) return;
  if (typeof a !== typeof b || a === null || b === null || typeof a !== 'object') {
    out.push({ path: at, baseline: a, target: b });
    return;
  }
  if (Array.isArray(a) !== Array.isArray(b)) {
    out.push({ path: at, baseline: a, target: b });
    return;
  }
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) out.push({ path: `${at}.length`, baseline: a.length, target: b.length });
    for (let i = 0; i < Math.min(a.length, b.length); i++) deepDiff(a[i], b[i], `${at}[${i}]`, skip, out);
    return;
  }
  const keys = new Set([...Object.keys(a as object), ...Object.keys(b as object)]);
  for (const k of [...keys].sort()) deepDiff((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k], at ? `${at}.${k}` : k, skip, out);
}

/** 한 사례 비교 */
export function compareCase(baseline: Observation | undefined, target: Observation | undefined, rules: NormalizationRule[] = [], intended: IntendedDifference[] = []): CaseResult {
  const caseId = baseline?.caseId ?? target?.caseId ?? '?';
  if (!baseline || baseline.origin === 'generated') {
    return { caseId, status: '미실행', evidenceLevel: '없음', differences: [], intended: [], note: baseline ? '기대값이 생성기 산출물입니다 — 원본 동일성 증거가 아닙니다' : '원본 기대 결과가 없습니다 (원본 실행 불가 시 승인된 비식별 샘플 필요)' };
  }
  if (!target) return { caseId, status: '미실행', evidenceLevel: baseline.origin === 'baseline-execution' ? '원본 실행' : '승인 샘플', differences: [], intended: [], note: '대상 관측값 없음 — 대상 실행 전' };
  const skip = new Set(rules.filter((r) => r.approvedBy && r.reason).map((r) => r.path));
  const raw: { path: string; baseline: unknown; target: unknown }[] = [];
  const differences: CaseResult['differences'] = [];
  if (baseline.http || target.http) {
    deepDiff(baseline.http, target.http, 'http', new Set([...skip].map((p) => `http.${p}`)), raw);
    differences.push(...raw.splice(0).map((d) => ({ ...d, kind: 'http' as const })));
  }
  if (baseline.db || target.db) {
    deepDiff(baseline.db, target.db, 'db', new Set([...skip].map((p) => `db.${p}`)), raw);
    differences.push(...raw.splice(0).map((d) => ({ ...d, kind: 'db' as const })));
  }
  if (baseline.error || target.error) {
    deepDiff(baseline.error, target.error, 'error', new Set(), raw);
    differences.push(...raw.splice(0).map((d) => ({ ...d, kind: 'error' as const })));
  }
  // 부작용: 종류·키별 횟수 (응답이 같아도 중복 결제는 불일치)
  const fx = (o: Observation) => new Map((o.sideEffects ?? []).map((s) => [`${s.type}|${s.key}`, s.count]));
  const bf = fx(baseline);
  const tf = fx(target);
  for (const k of new Set([...bf.keys(), ...tf.keys()])) if ((bf.get(k) ?? 0) !== (tf.get(k) ?? 0)) differences.push({ path: `sideEffects.${k}`, baseline: bf.get(k) ?? 0, target: tf.get(k) ?? 0, kind: 'side-effect' });
  // 배치: 처리 키 중복·누락 (다중 인스턴스·재시작)
  if (baseline.batch || target.batch) {
    const keys = (o: Observation) => (o.batch ?? []).flatMap((b) => b.processedKeys);
    const count = (ks: string[]) => ks.reduce((m, k) => m.set(k, (m.get(k) ?? 0) + 1), new Map<string, number>());
    const bc = count(keys(baseline));
    const tc = count(keys(target));
    for (const k of new Set([...bc.keys(), ...tc.keys()])) if ((bc.get(k) ?? 0) !== (tc.get(k) ?? 0)) differences.push({ path: `batch.${k}`, baseline: bc.get(k) ?? 0, target: tc.get(k) ?? 0, kind: 'batch' });
  }
  const approved = intended.filter((i) => i.caseId === caseId && i.approvedBy && i.reason);
  const remaining = differences.filter((d) => !approved.some((a) => a.path === d.path));
  const evidenceLevel = baseline.origin === 'baseline-execution' ? '원본 실행' : '승인 샘플';
  const status = remaining.length ? '불일치' : evidenceLevel === '원본 실행' ? '통과' : '계약 일부 통과';
  const warnings: string[] = [];
  const bq = baseline.metrics?.sqlCount;
  const tq = target.metrics?.sqlCount;
  if (bq !== undefined && tq !== undefined && tq > bq) warnings.push(`성능 회귀 경고: SQL 호출 ${bq}회 → ${tq}회 (N+1·지연 로딩 확인)`);
  return { caseId, status, evidenceLevel, differences: remaining, intended: approved.filter((a) => differences.some((d) => d.path === a.path)), ...(warnings.length ? { warnings } : {}) };
}

export interface ToolProbe {
  java: boolean;
  gradle: boolean;
  maven: boolean;
  details: string[];
}

/** PATH 에서 실행 파일 존재만 확인한다 (실행하지 않음) */
export function probeTools(envPath = process.env.PATH ?? '', platform = process.platform): ToolProbe {
  const dirs = envPath.split(platform === 'win32' ? ';' : ':').filter(Boolean);
  const exts = platform === 'win32' ? ['.exe', '.bat', '.cmd', ''] : [''];
  const has = (name: string) => dirs.some((d) => exts.some((e) => existsSync(path.join(d, name + e))));
  const java = has('java');
  const gradle = has('gradle');
  const maven = has('mvn');
  return { java, gradle, maven, details: [`java: ${java ? '있음' : '없음'}`, `gradle: ${gradle ? '있음' : '없음'}`, `mvn: ${maven ? '있음' : '없음'}`] };
}

export interface VerifyInput {
  /** L0 정적 검사 결과 (구조 검사 문제 목록) */
  staticIssues: string[] | null;
  /** 외부에서 실제로 실행한 빌드·기동 결과가 있으면 기록 (없으면 미실행) */
  buildResult?: { status: '통과' | '실패'; log: string } | null;
  contextResult?: { status: '통과' | '실패'; log: string } | null;
  baseline: Observation[];
  target: Observation[];
  normalization?: NormalizationRule[];
  intended?: IntendedDifference[];
  tools?: ToolProbe;
}

export function runVerification(input: VerifyInput): VerificationReport {
  const tools = input.tools ?? probeTools();
  const stages: VerificationReport['stages'] = [];
  stages.push(input.staticIssues === null ? { id: 'L0', label: STAGE_LABEL.L0, status: '미실행', reason: '정적 검사 대상 없음' } : { id: 'L0', label: STAGE_LABEL.L0, status: input.staticIssues.length ? '실패' : '통과', reason: input.staticIssues.length ? input.staticIssues.join('; ') : '구조 검사 문제 없음 (컴파일 아님)' });
  const toolMissing = !tools.java || !tools.gradle;
  const stageFor = (id: 'L1' | 'L2', r: VerifyInput['buildResult']) =>
    r ? { id, label: STAGE_LABEL[id], status: r.status as StageStatus, reason: r.log.slice(0, 300) } : toolMissing ? { id, label: STAGE_LABEL[id], status: '환경 차단' as StageStatus, reason: `JDK·Gradle 미설치 (${tools.details.join(', ')}) — Node 포터블 분석은 계속 사용 가능` } : { id, label: STAGE_LABEL[id], status: '미실행' as StageStatus, reason: '승인된 작업 사본에서 [격리 검증]을 실행하지 않았습니다' };
  stages.push(stageFor('L1', input.buildResult ?? null));
  stages.push(stageFor('L2', input.contextResult ?? null));
  const byId = (obs: Observation[]) => new Map(obs.map((o) => [o.caseId, o]));
  const b = byId(input.baseline);
  const t = byId(input.target);
  const ids = [...new Set([...b.keys(), ...t.keys()])].sort();
  const cases = ids.map((id) => compareCase(b.get(id), t.get(id), input.normalization, input.intended));
  const summary = {
    passed: cases.filter((c) => c.status === '통과').length,
    mismatched: cases.filter((c) => c.status === '불일치').length,
    notRun: cases.filter((c) => c.status === '미실행').length,
    partial: cases.filter((c) => c.status === '계약 일부 통과').length,
    intended: cases.reduce((n, c) => n + c.intended.length, 0),
  };
  const anyRun = cases.some((c) => c.status !== '미실행');
  stages.push({ id: 'L3', label: STAGE_LABEL.L3, status: !anyRun ? '미실행' : summary.mismatched ? '실패' : summary.partial ? '부분 통과' : '통과', reason: anyRun ? `사례 ${cases.length}건 중 통과 ${summary.passed} · 일부 ${summary.partial} · 불일치 ${summary.mismatched} · 미실행 ${summary.notRun}` : '비교 가능한 사례 없음' });
  const l4ok = anyRun && summary.mismatched === 0 && summary.notRun === 0 && summary.partial === 0;
  stages.push({ id: 'L4', label: STAGE_LABEL.L4, status: !anyRun ? '미실행' : summary.mismatched ? '실패' : l4ok ? '통과' : '부분 통과', reason: !anyRun ? '원본·대상 관측값이 없어 대조하지 않았습니다' : l4ok ? '모든 사례가 원본 실행 기록과 일치' : summary.mismatched ? '불일치 사례 있음' : '원본 실행 기록이 없는 사례가 있어 계약 일부만 확인' });
  const equivalence = !anyRun ? '미실행' : summary.mismatched ? '불일치' : l4ok ? '전후 대조 통과' : '계약 일부 통과';
  return { stages, cases, summary, equivalence };
}

/** 표준 검증 사례 템플릿 — 실제 관측값은 사용자가 승인된 환경에서 채운다 */
export function caseTemplates(features: { stableId: string; symbol: string; kind: string }[]): { caseId: string; feature: string; scenario: string }[] {
  const out: { caseId: string; feature: string; scenario: string }[] = [];
  for (const f of features) {
    const scen = f.kind === 'web-entry' ? ['정상', '빈 결과', '잘못된 입력', '인증 만료', '권한 거부'] : f.kind === 'sql' ? ['경계값', '0건', 'null 파라미터'] : f.kind === 'batch' || f.kind === 'scheduled' ? ['기준 시각 직전·직후', '인스턴스 2개', '재시작'] : ['정상'];
    for (const s of scen) out.push({ caseId: `${f.stableId}#${s}`, feature: f.symbol, scenario: s });
  }
  return out;
}

export function getObservedPath(o: Observation, p: string): unknown {
  return getPath(o, p);
}
