/**
 * Phase 6 · 회사 표준 등록·관찰·승인·재계산·복원.
 * - 회사 표준을 코드에 하드코딩하지 않는다. 표준 프로젝트 폴더(또는 합성 fixture)를 등록해 읽기 전용으로 관찰한다.
 * - 관찰(observed) 후보는 승인 전까지 추천일 뿐이다. 승인자가 없으면 '로컬 실험본'으로만 기록한다.
 * - 표준 프로필 개정 파일은 불변이다(덮어쓰기 금지). 변경은 항상 새 개정을 만든다.
 * - 상충하는 승인 규칙은 자동으로 고르지 않고 보류한다. 폐기된 표준에 따른 자동 삭제는 없다.
 * - JAR·빌드 스크립트를 실행하지 않는다. JSON 에 실행 지시가 있으면 거절한다.
 */
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { getUserDataDir } from '../paths';
import { decodeSource, scanProject } from '../scanner';
import { loadScannerConfig } from '../scanner/config';
import { readJsonOrNull } from '../store/json';
import { compareCompanyFunction, extractFunctions, type ContractGroup, type Counterexample, type FunctionInfo } from './functions';
import { hashTree } from './inventory';
import { analyzePatterns, type PatternObservation } from './patterns';
import { BASELINE_PROFILE, findForbiddenContent, type MigrationProfile } from './profile';
import type { CompanyReplacement } from './recipes';

export interface StandardSource {
  standardId: string;
  label: string;
  kind: 'fixture' | 'registered';
  root: string;
}

export type CandidateKind = 'function-reuse' | 'pattern' | 'signature-only';

export interface StandardCandidate {
  candidateId: string;
  standardId: string;
  sourceManifest: string;
  kind: CandidateKind;
  symbol: string;
  state: 'observed';
  status: 'possible' | 'blocked' | 'keep';
  evidence: string[];
  requiredChecks: string[];
  blockedBy: string[];
  counterexamples: Counterexample[];
  replacement?: { operation: 'call-static'; from: string; to: string };
  observation?: PatternObservation;
}

export interface Discovery {
  standardId: string;
  label: string;
  manifestHash: string;
  candidates: StandardCandidate[];
  rejected: { file: string; reason: string }[];
  /** 관찰한 표준 폴더(로컬 경로) — 분석 시 불변 확인에 사용 */
  root?: string;
}

/** 합성 표준 fixture (가짜). 실제 회사 표준이 아니다. */
export function fixtureStandards(appDir = process.cwd()): StandardSource[] {
  const base = path.join(appDir, 'fixtures', 'migration');
  return [
    { standardId: 'standard-a', label: '가상 회사 표준 A (fixture)', kind: 'fixture' as const, root: path.join(base, 'standard-a') },
    { standardId: 'standard-b', label: '가상 회사 표준 B — 개정본 (fixture)', kind: 'fixture' as const, root: path.join(base, 'standard-b') },
  ].filter((s) => existsSync(/*turbopackIgnore: true*/ s.root));
}

/** 루트 아래 모든 .java (심볼릭 링크·제외 폴더 제외) */
async function readJavaSources(root: string): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const exclude = new Set(loadScannerConfig().excludeDirs.map((d) => d.toLowerCase()));
  const stack = [root];
  while (stack.length) {
    const dir = stack.pop()!;
    for (const e of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
      if (e.isSymbolicLink()) continue;
      const full = path.join(dir, e.name);
      if (e.isDirectory() && !exclude.has(e.name.toLowerCase())) stack.push(full);
      else if (e.isFile() && e.name.endsWith('.java')) out.set(path.relative(root, full).split(path.sep).join('/'), decodeSource(await readFile(full)));
    }
  }
  return new Map([...out.entries()].sort(([a], [b]) => a.localeCompare(b)));
}

/** 표준 프로젝트 관찰 — legacyGroups 와 계약을 비교해 함수 재사용 후보를 만든다 */
export async function discoverStandard(src: StandardSource, legacyGroups: ContractGroup[]): Promise<Discovery> {
  const cfg = loadScannerConfig();
  const scan = await scanProject(src.root, { config: cfg });
  const manifestHash = await hashTree(src.root, cfg);
  const sources = await readJavaSources(src.root);
  const candidates: StandardCandidate[] = [];
  const rejected: Discovery['rejected'] = [];
  const id = (s: string) => `${src.standardId}:${createHash('sha256').update(s).digest('hex').slice(0, 10)}`;
  // 공개 정적 함수 → 계약 비교
  const fns: FunctionInfo[] = [];
  for (const [file, text] of sources) fns.push(...extractFunctions(file, text));
  for (const f of fns.filter((x) => x.isStatic && x.isPublic && x.contract !== 'unknown')) {
    const cmp = compareCompanyFunction(f, null, legacyGroups);
    for (const legacy of cmp.from.length ? cmp.from : ['']) {
      candidates.push({
        candidateId: id(`fn:${f.symbol}:${legacy}`),
        standardId: src.standardId,
        sourceManifest: manifestHash,
        kind: 'function-reuse',
        symbol: f.symbol,
        state: 'observed',
        status: cmp.status,
        evidence: [`${f.file}:${f.line}`, ...cmp.reasons],
        requiredChecks: ['null', 'empty', 'ascii-space', 'tab', 'unicode-space', 'side-effects'],
        blockedBy: cmp.status === 'blocked' ? ['contract-diff', 'unapproved'] : ['unapproved'],
        counterexamples: cmp.counterexamples,
        ...(legacy ? { replacement: { operation: 'call-static' as const, from: legacy, to: f.symbol } } : {}),
      });
    }
  }
  // 소스 없이 이름만 제공된 함수 (lib-signatures.json)
  const sigFile = path.join(src.root, 'lib-signatures.json');
  if (existsSync(sigFile)) {
    try {
      const raw = JSON.parse(await readFile(sigFile, 'utf8')) as { functions?: { symbol?: unknown }[] };
      const bad = findForbiddenContent(raw);
      if (bad.length) rejected.push({ file: 'lib-signatures.json', reason: bad.map((b) => `${b.path}: ${b.message}`).join('; ') });
      else
        for (const fn of raw.functions ?? []) {
          if (typeof fn.symbol !== 'string') continue;
          const cmp = compareCompanyFunction(null, fn.symbol, legacyGroups);
          candidates.push({ candidateId: id(`sig:${fn.symbol}`), standardId: src.standardId, sourceManifest: manifestHash, kind: 'signature-only', symbol: fn.symbol, state: 'observed', status: 'keep', evidence: ['lib-signatures.json', ...cmp.reasons], requiredChecks: ['implementation-source', 'dependency'], blockedBy: ['unresolved-classpath', 'implementation-unverified', 'unapproved'], counterexamples: [] });
        }
    } catch (e) {
      rejected.push({ file: 'lib-signatures.json', reason: `JSON 오류: ${(e as Error).message}` });
    }
  }
  // 개발 패턴 관찰
  const pat = analyzePatterns(scan, sources);
  for (const o of pat.observations.filter((x) => x.total > 0 && x.observed > 0)) {
    candidates.push({ candidateId: id(`pat:${o.id}:${o.value ?? ''}`), standardId: src.standardId, sourceManifest: manifestHash, kind: 'pattern', symbol: `${o.id}${o.value ? `=${o.value}` : ''}`, state: 'observed', status: 'possible', evidence: [o.text, ...o.samples.slice(0, 3)], requiredChecks: ['표본·반례 파일 직접 확인', '적용 범위 선택'], blockedBy: ['unapproved'], counterexamples: [], observation: o });
  }
  candidates.sort((a, b) => a.candidateId.localeCompare(b.candidateId));
  return { standardId: src.standardId, label: src.label, manifestHash, candidates, rejected };
}

// ── 표준 프로필 개정 (불변) ─────────────────────────────────────
export interface Approval {
  candidateId: string;
  standardId: string;
  kind: CandidateKind;
  symbol: string;
  decision: 'approve' | 'exception' | 'reject';
  scope: string[];
  approver: string | null;
  reason: string;
  replacement?: StandardCandidate['replacement'];
  observationValue?: string | null;
  sourceManifest: string;
  at: string;
}

export interface StandardRevision {
  profileId: string;
  revision: number;
  basedOn: number | null;
  createdAt: string;
  /** 회사 승인 (승인자 기록) */
  approvals: Approval[];
  /** 승인자 미지정 — 로컬 실험본 (회사 승인과 구분) */
  experiments: Approval[];
  /** 상충 — 자동 선택하지 않고 보류 */
  conflicts: { key: string; candidates: string[]; reason: string }[];
  hash: string;
}

export class RevisionConflictError extends Error {
  readonly status = 409;
  readonly code = 'REVISION_CONFLICT';
}

const PROFILE_ID = /^[\w.-]{1,64}$/;
const revDir = (profileId: string, dataDir?: string) => path.join(dataDir ?? getUserDataDir(), 'workspace', 'standards', 'profiles', profileId);

export async function listRevisions(profileId: string, dataDir?: string): Promise<number[]> {
  if (!PROFILE_ID.test(profileId)) return [];
  try {
    return (await readdir(revDir(profileId, dataDir))).map((f) => /^rev-(\d+)\.json$/.exec(f)?.[1]).filter((x): x is string => !!x).map(Number).sort((a, b) => a - b);
  } catch {
    return [];
  }
}

export async function loadRevision(profileId: string, revision: number, dataDir?: string): Promise<StandardRevision | null> {
  if (!PROFILE_ID.test(profileId) || !Number.isInteger(revision)) return null;
  return readJsonOrNull<StandardRevision>(path.join(revDir(profileId, dataDir), `rev-${revision}.json`));
}

export async function latestRevision(profileId: string, dataDir?: string): Promise<StandardRevision | null> {
  const revs = await listRevisions(profileId, dataDir);
  return revs.length ? loadRevision(profileId, revs[revs.length - 1], dataDir) : null;
}

function conflictsOf(approvals: Approval[]): StandardRevision['conflicts'] {
  const out: StandardRevision['conflicts'] = [];
  const live = approvals.filter((a) => a.decision === 'approve');
  const overlaps = (a: string[], b: string[]) => a.includes('*') || b.includes('*') || a.some((x) => b.includes(x));
  for (let i = 0; i < live.length; i++) {
    for (let j = i + 1; j < live.length; j++) {
      const a = live[i];
      const b = live[j];
      if (!overlaps(a.scope, b.scope)) continue;
      if (a.kind === 'function-reuse' && b.kind === 'function-reuse' && a.replacement && b.replacement && a.replacement.from === b.replacement.from && a.replacement.to !== b.replacement.to) out.push({ key: `fn:${a.replacement.from}`, candidates: [a.candidateId, b.candidateId], reason: `같은 레거시 함수에 서로 다른 대체 함수(${a.replacement.to} / ${b.replacement.to})` });
      if (a.kind === 'pattern' && b.kind === 'pattern' && a.symbol.split('=')[0] === b.symbol.split('=')[0] && a.symbol !== b.symbol) out.push({ key: `pat:${a.symbol.split('=')[0]}`, candidates: [a.candidateId, b.candidateId], reason: `같은 패턴에 서로 다른 값(${a.symbol} / ${b.symbol})` });
    }
  }
  return out;
}

async function writeRevision(rev: StandardRevision, dataDir?: string) {
  const dir = revDir(rev.profileId, dataDir);
  await mkdir(dir, { recursive: true });
  // 'wx' — 같은 개정 파일이 있으면 실패 (불변)
  await writeFile(path.join(dir, `rev-${rev.revision}.json`), JSON.stringify(rev, null, 2), { flag: 'wx' });
}

export interface ReviewInput {
  profileId: string;
  expectedRevision: number;
  candidate: StandardCandidate;
  decision: Approval['decision'];
  scope: string[];
  approver: string | null;
  reason: string;
  now?: string;
}

/** 검토 결정 → 새 개정. 기대 개정이 최신과 다르면 409 */
export async function reviewCandidate(input: ReviewInput, dataDir?: string): Promise<StandardRevision> {
  if (!PROFILE_ID.test(input.profileId)) throw new Error('profileId 형식 오류');
  if (!input.reason.trim()) throw new Error('검토 사유가 필요합니다');
  const bad = findForbiddenContent({ reason: input.reason, scope: input.scope, approver: input.approver ?? '' });
  if (bad.length) throw new Error(`허용되지 않는 내용: ${bad[0].message}`);
  const latest = await latestRevision(input.profileId, dataDir);
  const current = latest?.revision ?? 0;
  if (current !== input.expectedRevision) throw new RevisionConflictError(`표준 프로필이 그 사이 바뀌었습니다 (기대 ${input.expectedRevision}, 현재 ${current}). 다시 불러온 뒤 검토해 주세요.`);
  const c = input.candidate;
  const approval: Approval = {
    candidateId: c.candidateId,
    standardId: c.standardId,
    kind: c.kind,
    symbol: c.symbol,
    decision: input.decision,
    scope: input.scope.length ? input.scope : ['*'],
    approver: input.approver?.trim() || null,
    reason: input.reason.trim().slice(0, 500),
    ...(c.replacement ? { replacement: c.replacement } : {}),
    observationValue: c.observation?.value ?? null,
    sourceManifest: c.sourceManifest,
    at: input.now ?? new Date().toISOString(),
  };
  if (input.decision === 'approve' && c.status === 'blocked') throw new Error(`차단된 후보는 승인할 수 없습니다: ${c.blockedBy.join(', ')}`);
  if (input.decision === 'approve' && c.kind === 'signature-only') throw new Error('구현 미검증(이름만 제공) 함수는 승인할 수 없습니다 — 소스·계약 확인 필요');
  const without = (xs: Approval[]) => xs.filter((x) => x.candidateId !== c.candidateId);
  const approvals = without(latest?.approvals ?? []);
  const experiments = without(latest?.experiments ?? []);
  if (approval.approver) approvals.push(approval);
  else experiments.push(approval);
  const body = { profileId: input.profileId, revision: current + 1, basedOn: latest?.revision ?? null, createdAt: approval.at, approvals, experiments, conflicts: conflictsOf(approvals) };
  const rev: StandardRevision = { ...body, hash: createHash('sha256').update(JSON.stringify({ approvals, experiments })).digest('hex').slice(0, 20) };
  await writeRevision(rev, dataDir);
  return rev;
}

/** 이전 개정 복원 — 새 개정으로 기록 (기존 파일 불변) */
export async function restoreRevision(profileId: string, revision: number, expectedRevision: number, dataDir?: string, now = new Date().toISOString()): Promise<StandardRevision> {
  const target = await loadRevision(profileId, revision, dataDir);
  if (!target) throw new Error(`개정 ${revision} 을 찾을 수 없습니다`);
  const latest = await latestRevision(profileId, dataDir);
  if ((latest?.revision ?? 0) !== expectedRevision) throw new RevisionConflictError('표준 프로필이 그 사이 바뀌었습니다');
  const rev: StandardRevision = { ...target, revision: (latest?.revision ?? 0) + 1, basedOn: revision, createdAt: now };
  await writeRevision(rev, dataDir);
  return rev;
}

/** 상충하지 않는 승인 규칙만 적용한다 */
export function effectiveApprovals(rev: StandardRevision | null): Approval[] {
  if (!rev) return [];
  const held = new Set(rev.conflicts.flatMap((c) => c.candidates));
  return rev.approvals.filter((a) => a.decision === 'approve' && !held.has(a.candidateId));
}

export function companyReplacements(rev: StandardRevision | null): CompanyReplacement[] {
  return effectiveApprovals(rev)
    .filter((a) => a.kind === 'function-reuse' && a.replacement)
    .map((a) => ({ ruleId: a.candidateId, revision: rev!.revision, from: a.replacement!.from, to: a.replacement!.to }))
    .sort((a, b) => a.ruleId.localeCompare(b.ruleId));
}

/** 승인 개정 → 회사 프로필 (승인 규칙이 없으면 baseline 유지) */
export function profileFromRevision(base: MigrationProfile, rev: StandardRevision | null): MigrationProfile {
  const eff = effectiveApprovals(rev);
  if (!rev || !eff.length) return { ...base, companyStandard: null, mode: base.mode === 'company' ? 'baseline' : base.mode };
  return { ...base, mode: 'company', revision: rev.revision, companyStandard: { standardId: rev.profileId, revision: rev.revision, approvedRules: eff.map((a) => a.candidateId) } };
}

export interface StandardImpact {
  changed: string[];
  unchanged: string[];
  /** 개발자가 직접 고친 파일 — 덮어쓰지 않고 충돌로 표시 */
  conflicts: string[];
  added: string[];
  retests: number;
  autoDeletes: 0;
}

/**
 * 표준 변경 영향: 이전 생성본(prev) · 새 생성본(next) · 현재 작업본(current, 개발자 수정 포함)을 비교한다.
 * 개발자 수정이 없는 파일만 새 출력으로 바꾸고, 수정된 파일은 충돌로 보낸다.
 */
export function computeStandardImpact(prev: Record<string, string>, next: Record<string, string>, current: Record<string, string> = prev, callersOf: (file: string) => number = () => 1): StandardImpact {
  const changed: string[] = [];
  const unchanged: string[] = [];
  const conflicts: string[] = [];
  const added: string[] = [];
  for (const [file, content] of Object.entries(next).sort(([a], [b]) => a.localeCompare(b))) {
    if (!(file in prev)) {
      added.push(file);
      continue;
    }
    if (prev[file] === content) {
      unchanged.push(file);
      continue;
    }
    if (current[file] !== undefined && current[file] !== prev[file]) conflicts.push(file);
    else changed.push(file);
  }
  return { changed, unchanged, conflicts, added, retests: [...changed, ...conflicts].reduce((n, f) => n + callersOf(f), 0), autoDeletes: 0 };
}

export const DEFAULT_BASE_PROFILE = BASELINE_PROFILE;
