/**
 * Phase 5·6 · 이관 실행 오케스트레이터.
 * 인벤토리 → 대장 → Spring·JEUS 계획 → Gradle 초안 → JPA(Phase 4 재사용) → 공통 함수·패턴 → 레시피 패치 → 검증 → (동기화)
 * 모든 단계는 로컬 코드로 실행되며 AI·네트워크 호출이 없다. 입력 루트(레거시·기존 대상·표준)는 읽기 전용이다.
 */
import { createHash, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { getUserDataDir } from '../paths';
import { decodeSource, PARSER_VERSION } from '../scanner';
import { loadScannerConfig } from '../scanner/config';
import { readJsonOrNull, writeJsonAtomic } from '../store/json';
import { analyzeFunctions, type FunctionAnalysis } from './functions';
import { generateGradleProject, type GradlePreview } from './gradle';
import { buildInventory, hashTree, type Inventory } from './inventory';
import { inputFromScan, makePlan, readExistingEntities, type StoredPlan } from './jpa/analyze';
import { parseDdl, type DdlTable } from './jpa/ddl';
import { JPA_RULE_VERSION } from './jpa/planner';
import { checkJavaShape } from './jpa/render';
import { buildLedger, ledgerCsv, type DecisionRecord, type Ledger } from './ledger';
import { analyzePatterns, type PatternAnalysis } from './patterns';
import { jpaPackageOf, type MigrationProfile } from './profile';
import { RECIPE_VERSION, runRecipes, type RecipeResult } from './recipes';
import { RULE_CATALOG, RULE_CATALOG_VERSION } from './rules';
import { buildSpringPlan, type SpringPlan } from './springPlan';
import { companyReplacements, type StandardRevision } from './standards';
import { compareSync, takeSnapshot, type Snapshot, type SyncResult } from './sync';
import { caseTemplates, probeTools, runVerification, type IntendedDifference, type NormalizationRule, type Observation, type VerificationReport } from './verify';
import { buildZip } from './zip';

export interface MigrationRequest {
  legacyRoot: string;
  targetRoot?: string | null;
  /** 표준 프로젝트 루트(관찰용) — 해시 불변 확인에 포함 */
  standardRoots?: string[];
  profile: MigrationProfile;
  standard?: StandardRevision | null;
  decisions?: Record<string, DecisionRecord>;
  observations?: { baseline: Observation[]; target: Observation[]; normalization?: NormalizationRule[]; intended?: IntendedDifference[] };
  /** 증분 동기화 기준 (사용자가 확정한 이전 스냅샷) */
  baseline?: { source: Snapshot; target: Snapshot | null; generated?: Record<string, string> } | null;
  now?: string;
}

export interface MigrationRun {
  runId: string;
  createdAt: string;
  inputs: {
    legacyRoot: string;
    targetRoot: string | null;
    standardRoots: string[];
    legacyTreeHash: string;
    targetTreeHash: string | null;
    standardTreeHashes: string[];
    profile: { profileId: string; revision: number; mode: MigrationProfile['mode'] };
    standardRevision: number | null;
    standardHash: string | null;
    versions: Record<string, string>;
  };
  inputHash: string;
  profile: MigrationProfile;
  inventory: Omit<Inventory, 'scan'>;
  targetInventory: Omit<Inventory, 'scan'> | null;
  ledger: Ledger;
  springPlan: SpringPlan;
  gradle: GradlePreview;
  jpa: StoredPlan;
  functions: FunctionAnalysis;
  patterns: PatternAnalysis;
  recipes: RecipeResult;
  verification: VerificationReport;
  snapshots: { source: Snapshot; target: Snapshot | null };
  sync: SyncResult | null;
  aiCalls: 0;
}

const stripScan = (inv: Inventory): Omit<Inventory, 'scan'> => {
  const { scan: _scan, ...rest } = inv;
  void _scan;
  return rest;
};

async function readTexts(root: string, files: string[]): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const f of files) out[f] = decodeSource(await readFile(path.join(root, f))).replace(/\r\n/g, '\n');
  return out;
}

export async function runMigration(req: MigrationRequest): Promise<MigrationRun> {
  const cfg = loadScannerConfig();
  const now = req.now ?? new Date().toISOString();
  const legacyTreeHash = await hashTree(req.legacyRoot, cfg);
  const targetTreeHash = req.targetRoot ? await hashTree(req.targetRoot, cfg) : null;
  const standardTreeHashes = await Promise.all((req.standardRoots ?? []).map((r) => hashTree(r, cfg)));
  const inv = await buildInventory(req.legacyRoot, { role: 'legacy', config: cfg });
  const tgt = req.targetRoot ? await buildInventory(req.targetRoot, { role: 'target', config: cfg }) : null;
  const ledger = buildLedger(inv, tgt, req.decisions ?? {});
  const springPlan = buildSpringPlan(inv, req.profile);
  const gradle = generateGradleProject(inv, req.profile);

  // Phase 4 JPA — 레거시 스캔 + 원본 안의 DDL(방언으로 원본/대상 구분) + 기존 대상 Entity
  const ddl: { targetDdl: DdlTable[]; sourceDdl: DdlTable[] } = { targetDdl: [], sourceDdl: [] };
  const ddlFiles = [...new Set(inv.items.filter((i) => i.kind === 'ddl-table').map((i) => i.file))];
  for (const f of ddlFiles) {
    const text = decodeSource(await readFile(path.join(req.legacyRoot, f)));
    const oracle = /VARCHAR2|NUMBER\s*\(|NVARCHAR2/i.test(text);
    const parsed = parseDdl(text, f, oracle ? 'oracle' : 'mysql');
    (oracle ? ddl.sourceDdl : ddl.targetDdl).push(...parsed.tables);
  }
  const existing = [];
  if (req.targetRoot && tgt) {
    for (const f of tgt.files.filter((x) => x.kind === 'java')) {
      const text = decodeSource(await readFile(path.join(req.targetRoot, f.path)));
      existing.push(...readExistingEntities(f.path, text));
    }
  }
  const jpaInput = inputFromScan(inv.scan, ddl, existing);
  const jpaTarget = { basePackage: req.profile.target.basePackage, jpaPackage: jpaPackageOf(req.profile.target), repositoryExposure: req.profile.defaults.repositoryExposure };
  const jpa = makePlan({ analysisId: 'run', input: jpaInput }, jpaTarget);

  // 공통 함수·패턴·레시피
  const javaFiles = inv.files.filter((f) => f.kind === 'java').map((f) => f.path);
  const texts = await readTexts(req.legacyRoot, javaFiles);
  const functions = analyzeFunctions(Object.entries(texts).map(([file, src]) => ({ file, src })), req.profile.target.javaRelease);
  const adviceMethods = inv.items.filter((i) => i.kind === 'tx-advice').flatMap((i) => ((i.details.methods as string[]) ?? []).map((m) => /name=(\S+)/.exec(m)?.[1] ?? '').filter(Boolean));
  const patterns = analyzePatterns(inv.scan, new Map(Object.entries(texts)), adviceMethods);
  const recipes = runRecipes(texts, { targetJava: req.profile.target.javaRelease, jpaPackage: jpaPackageOf(req.profile.target), profileRevision: req.profile.revision, company: companyReplacements(req.standard ?? null) });

  // 검증 — L0 정적 구조 검사만 실제 수행. 빌드·기동·대조는 관측값이 없으면 미실행
  const generatedJava = [...jpa.files.filter((f) => f.path.endsWith('.java')), ...gradle.files.filter((f) => f.path.endsWith('.java'))];
  const staticIssues = generatedJava.flatMap((f) => checkJavaShape(f.content).map((m) => `${f.path}: ${m}`));
  const verification = runVerification({ staticIssues, baseline: req.observations?.baseline ?? [], target: req.observations?.target ?? [], normalization: req.observations?.normalization, intended: req.observations?.intended, tools: probeTools() });

  const snapshots = { source: takeSnapshot(inv, now), target: tgt ? takeSnapshot(tgt, now) : null };
  const targetRefs = Object.fromEntries(ledger.entries.map((e) => [e.stableId, e.targetRefs.map((r) => r.path)]));
  const sync = req.baseline ? compareSync({ baseline: req.baseline, current: snapshots, targetRefs }) : null;
  const versions = { parser: PARSER_VERSION, inventory: inv.version, jpaRules: JPA_RULE_VERSION, recipes: RECIPE_VERSION, catalog: RULE_CATALOG_VERSION };
  const inputs: MigrationRun['inputs'] = {
    legacyRoot: req.legacyRoot,
    targetRoot: req.targetRoot ?? null,
    standardRoots: req.standardRoots ?? [],
    legacyTreeHash,
    targetTreeHash,
    standardTreeHashes,
    profile: { profileId: req.profile.profileId, revision: req.profile.revision, mode: req.profile.mode },
    standardRevision: req.standard?.revision ?? null,
    standardHash: req.standard?.hash ?? null,
    versions,
  };
  const inputHash = createHash('sha256').update(JSON.stringify({ legacyTreeHash, targetTreeHash, standardTreeHashes, profile: req.profile, standard: req.standard?.hash ?? null, decisions: req.decisions ?? {}, versions })).digest('hex').slice(0, 24);
  return {
    runId: inputHash.slice(0, 16),
    createdAt: now,
    inputs,
    inputHash,
    profile: req.profile,
    inventory: stripScan(inv),
    targetInventory: tgt ? stripScan(tgt) : null,
    ledger,
    springPlan,
    gradle,
    jpa,
    functions,
    patterns,
    recipes,
    verification,
    snapshots,
    sync,
    aiCalls: 0,
  };
}

export class StaleRunError extends Error {
  readonly status = 409;
  readonly code = 'SNAPSHOT_CHANGED';
  constructor(
    message: string,
    public changed: string[],
  ) {
    super(message);
  }
}

/** 실행 이후 원본·대상·표준 트리가 바뀌었으면 낡은 결과의 반영을 막는다 */
export async function assertRunFresh(run: MigrationRun): Promise<void> {
  const cfg = loadScannerConfig();
  const changed: string[] = [];
  if ((await hashTree(run.inputs.legacyRoot, cfg)) !== run.inputs.legacyTreeHash) changed.push('레거시 원본');
  if (run.inputs.targetRoot && (await hashTree(run.inputs.targetRoot, cfg)) !== run.inputs.targetTreeHash) changed.push('기존 대상');
  for (let i = 0; i < run.inputs.standardRoots.length; i++) if ((await hashTree(run.inputs.standardRoots[i], cfg)) !== run.inputs.standardTreeHashes[i]) changed.push(`표준 ${path.basename(run.inputs.standardRoots[i])}`);
  if (changed.length) throw new StaleRunError(`분석 이후 ${changed.join('·')} 이(가) 바뀌었습니다. 다시 분석한 뒤 변경안을 만드세요 (낡은 변경안 적용 차단).`, changed);
}

// ── 저장·내보내기 ───────────────────────────────────────────────
const runsDir = (dataDir?: string) => path.join(dataDir ?? getUserDataDir(), 'workspace', 'migration', 'runs');

export async function saveRun(run: MigrationRun, dataDir?: string): Promise<void> {
  await writeJsonAtomic(path.join(runsDir(dataDir), `${run.runId}.json`), run);
}

export async function loadRun(runId: string, dataDir?: string): Promise<MigrationRun | null> {
  if (!/^[0-9a-f]{16}$/.test(runId)) return null;
  return readJsonOrNull<MigrationRun>(path.join(runsDir(dataDir), `${runId}.json`));
}

const csv = (rows: unknown[][]) => rows.map((r) => r.map((v) => {
  const s = Array.isArray(v) ? v.join(' ') : String(v ?? '');
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}).join(',')).join('\n') + '\n';

export function reportMarkdown(run: MigrationRun): string {
  const m = run.ledger.metrics;
  const inv = run.inventory;
  const st = (id: string) => run.verification.stages.find((s) => s.id === id);
  const lines = [
    `# 이관 보고서 — ${inv.rootName}`,
    '',
    `- 실행 ID: ${run.runId} · 입력 해시: ${run.inputHash} · 생성: ${run.createdAt}`,
    `- 프로필: ${run.profile.profileId}@${run.profile.revision} (${run.profile.mode === 'company' ? `회사 표준 승인본 ${run.profile.companyStandard?.standardId}@${run.profile.companyStandard?.revision}` : run.profile.mode === 'fixture' ? '합성 예제 전용' : '회사 표준 미등록'})`,
    `- AI 호출: 0회 · 외부 전송: 없음 · 입력 루트 쓰기: 0건`,
    '',
    '## 1. 분석 범위',
    `- 파일 ${inv.counts.files.total}개 (분석 ${inv.counts.files.analyzed} · 목록만 ${inv.counts.files.listed} · 제외 ${inv.counts.files.excluded} · 실패 ${inv.counts.files.failed})`,
    `- 업무 진입점 ${inv.counts.entrypoints} · SQL ${inv.counts.sql} · 설정 의존성 ${inv.counts.configDeps}`,
    `- 완료 판정: ${inv.complete ? '미분석 없음' : `**누락 없음 표시 불가** — ${inv.completeReasons.join(', ')}`}`,
    ...inv.unanalyzed.map((u) => `  - 미분석: ${u.file} — ${u.reason}`),
    '',
    '## 2. 이관 지표 (분모 포함)',
    `- 매핑률 ${m.features.mapping.text} · 검증률 ${m.features.verification.text} · 처리 결정 ${m.features.decided.text} · 승인 제외 ${m.features.excluded}`,
    `- 파일 분석률 ${m.files.analyzed.text} · 미해결 동적 호출 ${m.unresolvedDynamic} · 임시 유지 ${m.temporaryKeep}`,
    `- 누락 없음: ${m.noMissing ? '예' : `아니오 (${m.noMissingBlockedBy.join(', ')})`}`,
    `- 대상에만 있는 기능: ${run.ledger.targetOnly.map((t) => t.symbol).join(', ') || '없음'}`,
    '',
    '## 3. 전환 계획 (결정 필요·차단)',
    ...run.springPlan.items.filter((i) => i.status !== 'draft').map((i) => `- [${i.status === 'blocked' ? '차단' : '결정 필요'}] ${i.title} — ${i.proposal}`),
    '',
    '## 4. JPA (Phase 4)',
    `- SQL ${run.jpa.plan.summary.sql} · 자동 ${run.jpa.plan.summary.auto} · 검토 ${run.jpa.plan.summary.review} · 차단 ${run.jpa.plan.summary.blocked} · 스키마 필요 ${run.jpa.plan.summary.needsSchema} · Entity ${run.jpa.plan.summary.entities} · Repository ${run.jpa.plan.summary.repositories}`,
    '',
    '## 5. 공통 함수·패턴',
    ...run.functions.candidates.filter((c) => c.status !== 'keep').map((c) => `- [${c.status === 'possible' ? '변경안 가능' : '차단'}] ${c.from.join(', ')} → ${c.to}${c.counterexamples.length ? ` · 반례 ${c.counterexamples.map((x) => `${x.input}: ${x.expected}≠${x.actual}`).join('; ')}` : ''}`),
    ...run.patterns.risks.map((r) => `- [위험] ${r.message} → 차단: ${r.blocks}`),
    '',
    '## 6. 변경안',
    ...(['01-compatibility', '02-modernize', '03-company'] as const).map((g) => `- ${g}: 적용 ${run.recipes.records.filter((r) => r.group === g && r.outcome === 'applied').length}건 · 차단 ${run.recipes.records.filter((r) => r.group === g && r.outcome === 'blocked').length}건${g === '03-company' && !run.profile.companyStandard ? ' (회사 표준 미승인 — 생성 안 함)' : ''}`),
    '',
    '## 7. 검증 (실제 실행 여부 그대로)',
    ...run.verification.stages.map((s) => `- ${s.id} ${s.label}: **${s.status}** — ${s.reason}`),
    `- 동작 동일성: **${run.verification.equivalence}**`,
    `- 생성 Java 프로젝트 빌드: **${st('L1')?.status ?? '미실행'}** · 데이터 이관 검증: **미실행**`,
    '',
    '## 8. 다음 작업',
    ...run.springPlan.decisions.map((d) => `- [ ] ${d}`),
    '',
  ];
  if (run.sync) {
    lines.push('## 9. 증분 동기화', `- 재검증 ${run.sync.revalidate.length}건 · 개발자 수정 보존 ${run.sync.preservedTargetEdits.length}건 · 충돌 ${run.sync.conflicts.length}건 · 자동 삭제 0건`, '');
  }
  return lines.join('\n');
}

export interface ExportResult {
  runId: string;
  dir: string;
  files: string[];
  zip: Buffer;
  invariance: { legacy: boolean; target: boolean | null; standards: boolean[] };
}

/** migration-runs/{runId}/ 에 결과를 쓰고 ZIP 을 만든다. 입력 트리 해시가 바뀌었으면 거절한다 */
export async function exportRun(run: MigrationRun, dataDir?: string): Promise<ExportResult> {
  await assertRunFresh(run);
  const out: { path: string; content: string }[] = [];
  const put = (p: string, content: string) => out.push({ path: p, content });
  put('profile/effective.json', JSON.stringify({ profile: run.profile, catalog: RULE_CATALOG.map((r) => ({ ruleId: r.ruleId, tier: r.tier, sourceUrl: r.sourceUrl, checkedOn: r.checkedOn })) }, null, 2));
  put('inventory.json', JSON.stringify({ source: run.inventory, target: run.targetInventory }, null, 2));
  put('inventory/functions.csv', csv([['symbol', 'file', 'line', 'contract', 'normalizedHash', 'behavior', 'unsupported'], ...run.functions.functions.map((f) => [f.symbol, f.file, f.line, f.contract, f.normalizedHash, f.behavior ? JSON.stringify(f.behavior) : '', f.unsupported ?? ''])]));
  put('inventory/patterns.json', JSON.stringify(run.patterns, null, 2));
  put('traceability.csv', ledgerCsv(run.ledger));
  const mapping = run.jpa.files.find((f) => f.id === 'mapping');
  if (mapping) put('mapping/sql-to-repository.csv', mapping.content);
  put('spring-plan.json', JSON.stringify(run.springPlan, null, 2));
  for (const f of run.gradle.files) put(`target-preview/${f.path}`, f.content);
  for (const f of run.jpa.files.filter((x) => x.path.endsWith('.java'))) put(`target-preview/${f.path}`, f.content);
  const review = run.jpa.files.find((f) => f.id === 'review');
  for (const p of run.recipes.patches) {
    if (p.group === '03-company' && !run.profile.companyStandard) continue;
    put(`patches/${p.group}/${p.file.replace(/[\\/]/g, '__')}.diff`, p.diff);
  }
  put('patches/changes.json', JSON.stringify(run.recipes.records, null, 2));
  put('verification/report.json', JSON.stringify(run.verification, null, 2));
  put('verification/case-templates.json', JSON.stringify(caseTemplates(run.ledger.entries.filter((e) => ['web-entry', 'sql', 'batch', 'scheduled'].includes(e.kind))), null, 2));
  put('verification/environment.json', JSON.stringify({ tools: probeTools(), note: '빌드·테스트는 이 도구가 실행하지 않았습니다. 승인된 작업 사본에서 실행한 결과만 기록하세요.' }, null, 2));
  if (run.sync) put('sync.json', JSON.stringify(run.sync, null, 2));
  put('review.md', [`# 검토 목록`, '', ...(review ? [review.content] : []), '', '## 공통 함수·패턴 보류', ...run.functions.candidates.filter((c) => c.status !== 'possible').map((c) => `- ${c.from.join(', ')} → ${c.to}: ${c.reasons.join('; ')}`), ''].join('\n'));
  put('migration-report.md', reportMarkdown(run));
  // 비밀값 혼입 방지 — 원본 비밀 파일 경로의 내용은 처음부터 읽지 않는다. 출력에 설정 값 패턴이 있으면 실패
  for (const f of out) if (/password\s*[=:]\s*[^\s$<{][^\n]*/i.test(f.content) && !f.path.endsWith('.json')) throw new Error(`비밀값으로 보이는 내용이 ${f.path} 에 있습니다 — 내보내기 중단`);
  const cfg = loadScannerConfig();
  const invariance = {
    legacy: (await hashTree(run.inputs.legacyRoot, cfg)) === run.inputs.legacyTreeHash,
    target: run.inputs.targetRoot ? (await hashTree(run.inputs.targetRoot, cfg)) === run.inputs.targetTreeHash : null,
    standards: await Promise.all(run.inputs.standardRoots.map(async (r, i) => (await hashTree(r, cfg)) === run.inputs.standardTreeHashes[i])),
  };
  put('manifest.json', JSON.stringify({ schemaVersion: 1, runId: run.runId, inputHash: run.inputHash, inputs: { ...run.inputs, legacyRoot: path.basename(run.inputs.legacyRoot), targetRoot: run.inputs.targetRoot ? path.basename(run.inputs.targetRoot) : null, standardRoots: run.inputs.standardRoots.map((r) => path.basename(r)) }, invariance, aiCalls: 0, files: out.map((f) => f.path).sort() }, null, 2));
  out.sort((a, b) => a.path.localeCompare(b.path));
  const base = path.join(dataDir ?? getUserDataDir(), 'migration-runs');
  let dir = path.join(base, run.runId);
  for (let i = 2; existsSync(dir); i++) dir = path.join(base, `${run.runId}-${i}`);
  for (const f of out) {
    const abs = path.join(dir, f.path);
    if (!abs.startsWith(dir + path.sep)) throw new Error(`경로 이탈: ${f.path}`);
    await mkdir(path.dirname(abs), { recursive: true });
    await writeFile(abs, f.content, 'utf8');
  }
  const zip = buildZip(out);
  await writeFile(path.join(dir, `migration-${run.runId}.zip`), zip);
  return { runId: run.runId, dir, files: out.map((f) => f.path), zip, invariance };
}

export function newJobId(): string {
  return randomUUID();
}
