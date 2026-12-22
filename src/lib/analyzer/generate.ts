/**
 * 전환 설계서 생성 오케스트레이션.
 * 캐시 우선 → AI(사내 Agent API 또는 시연용 Mock) 호출 → 호출 기록 → 저장.
 * 사내 AI 의 실제 과금 단위(토큰 등)는 알 수 없으므로 호출 횟수만 기록한다.
 * 프롬프트는 항상 서버에서 스캔 결과로 다시 조립한다(클라이언트가 보낸 임의 프롬프트를 신뢰하지 않음).
 */
import { generate, promptLimitFor, providerLabel, type LlmGenerateOptions } from '../llm';
import { failure, AiFailure } from '../ai/diagnose';
import type { ScanResult } from '../scanner/types';
import type { ScannerConfig } from '../scanner/config';
import type { EffectiveSettings } from '../settings/store';
import { recordUsage } from '../settings/usage';
import { assembleFinalPrompt, buildFactsMarkdown, buildFittedPrompt, collectContextFiles, planGroups, type FitResult, type GroupPlan } from './promptBuilder';
import { loadScopedReport, missingSections, normalizeReport, saveScopedReport, type ReportManifest, type StoredReport } from './reportStore';
import { changedFiles, hashFiles, resolveReportScope, SourceChangedError, TEMPLATE_VERSION, type ResolvedScope } from './reportScope';
import { PARSER_VERSION } from '../scanner';
import { findUnit } from './units';

export class UnitNotFoundError extends Error {
  constructor(unitId: string) {
    super(`분석 대상을 찾을 수 없습니다: ${unitId}. 다시 스캔한 뒤 시도해 주세요.`);
    this.name = 'UnitNotFoundError';
  }
}

export interface GenerateRequest {
  scan: ScanResult;
  unitId: string;
  /** 프롬프트에 포함할 컨텍스트 파일 id (미지정 시 전체) */
  include?: string[];
  /** true 일 때만 캐시를 무시하고 AI 를 다시 호출한다 */
  regenerate?: boolean;
  /**
   * 길이 제한을 넘을 때의 처리. fit = 우선순위대로 줄여 1번 호출(기본),
   * group = 호출 경로별 그룹으로 나눠 메모를 받고 마지막에 합쳐 작성(그룹 수 + 1번 호출).
   * group 이어도 나눌 수 없으면(경로가 하나 등) fit 으로 처리한다.
   */
  mode?: 'fit' | 'group';
  settings: EffectiveSettings;
  signal?: AbortSignal;
  dataDir?: string;
  scannerConfig?: ScannerConfig;
  llm?: Pick<LlmGenerateOptions, 'backend'>;
}

export type GenerateOutcome =
  | { kind: 'cached'; report: StoredReport; missing: string[] }
  | { kind: 'generated'; report: StoredReport; missing: string[]; fit?: PromptFitSummary; group?: GroupSummary };

/** 그룹 분석으로 만들었을 때의 요약 */
export interface GroupSummary {
  limit: number;
  calls: number;
  groups: { title: string; fileCount: number; trimmed: number; omitted: number }[];
  /** 마지막 단계에서 뒷부분을 자른 메모 수 */
  truncatedMemos: number;
}

export function groupNote(g: GroupSummary): string {
  const fmt = (n: number) => n.toLocaleString('ko-KR');
  const lines = [`> ℹ️ 그룹 분석: 소스가 길이 제한(${fmt(g.limit)}자)을 넘어 호출 경로별 ${g.groups.length}개 그룹으로 나눠 읽은 뒤 합쳐 작성했습니다 (AI 호출 ${g.calls}회).`];
  g.groups.forEach((x, i) => {
    const cut = x.trimmed + x.omitted ? ` — 이 그룹도 제한을 넘어 조각 ${x.trimmed + x.omitted}개를 줄이거나 뺌` : '';
    lines.push(`> - 그룹 ${i + 1}: ${x.title} (소스 조각 ${x.fileCount}개${cut})`);
  });
  if (g.truncatedMemos) lines.push(`> - 마지막 단계에서 메모 ${g.truncatedMemos}개의 뒷부분을 길이 제한으로 생략했습니다.`);
  return lines.join('\n');
}

/** 길이 제한 때문에 프롬프트를 줄였을 때의 요약 (줄이지 않았으면 생략) */
export interface PromptFitSummary {
  limit: number;
  originalLength: number;
  length: number;
  trimmed: FitResult['trimmed'];
  omitted: FitResult['omitted'];
}

/** 설계서 맨 위에 남기는 안내 — 어떤 소스를 줄이거나 빼고 만들었는지 사람이 알 수 있게 한다 */
export function fitNote(fit: PromptFitSummary): string {
  const fmt = (n: number) => n.toLocaleString('ko-KR');
  const lines = [`> ⚠️ 프롬프트 길이 제한(${fmt(fit.limit)}자) 때문에 소스 일부를 줄여서 생성했습니다 (원래 ${fmt(fit.originalLength)}자 → ${fmt(fit.length)}자). 아래 부분은 직접 확인해 주세요.`];
  if (fit.trimmed.length) lines.push(`> - 앞뒤만 남긴 조각: ${fit.trimmed.map((t) => `${t.label} (${t.totalLines}행 중 ${t.keptLines}행)`).join(', ')}`);
  if (fit.omitted.length) lines.push(`> - 뺀 조각: ${fit.omitted.map((o) => o.label).join(', ')}`);
  return lines.join('\n');
}

export async function promptForUnit(scan: ScanResult, unitId: string, include: string[] | undefined, scannerConfig?: ScannerConfig, limit = 0): Promise<FitResult> {
  const unit = findUnit(scan, unitId, scannerConfig);
  if (!unit) throw new UnitNotFoundError(unitId);
  const files = await collectContextFiles(scan, unit);
  return buildFittedPrompt(scan, unit, files, { include, limit });
}

/** 생성 결과 저장 — 생성 시작 시점의 범위(revision)에 연결한다. 생성 중 원본이 바뀌었으면 manifest 에 표시한다. */
async function saveForScope(req: GenerateRequest, resolved: ResolvedScope, markdown: string): Promise<StoredReport> {
  const after = await hashFiles(req.scan.root, Object.keys(resolved.sources));
  const changedDuring = Object.keys(after).some((f) => after[f] !== resolved.sources[f]);
  const manifest: ReportManifest = {
    schemaVersion: 1,
    projectId: resolved.scope.projectId,
    unitId: resolved.scope.unitId,
    revision: resolved.scope.revision,
    createdAt: new Date().toISOString(),
    provider: resolved.provider,
    mode: resolved.mode,
    include: resolved.include,
    parserVersion: req.scan.parserVersion ?? PARSER_VERSION,
    templateVersion: TEMPLATE_VERSION,
    sources: resolved.sources,
    ...(changedDuring ? { sourceChangedDuringGeneration: true } : {}),
  };
  return saveScopedReport(manifest, markdown, req.dataDir);
}

async function findViewableForNone(req: GenerateRequest): Promise<StoredReport | null> {
  for (const provider of ['agent', 'mock']) {
    const r = await resolveReportScope({ scan: req.scan, unitId: req.unitId, include: req.include, mode: req.mode, provider, dataDir: req.dataDir, scannerConfig: req.scannerConfig });
    const found = await loadScopedReport(r.scope, req.dataDir);
    if (found) return found;
  }
  return null;
}

/** 프롬프트를 보내기 직전 원본을 다시 확인한다 — 다르면 SOURCE_CHANGED 로 전송하지 않는다 */
async function assertUnchanged(req: GenerateRequest, resolved: ResolvedScope): Promise<void> {
  const now = await hashFiles(req.scan.root, Object.keys(resolved.sources));
  const changed = changedFiles(req.scan, now);
  if (changed.length) throw new SourceChangedError(changed);
}

export async function generateReport(req: GenerateRequest): Promise<GenerateOutcome> {
  const { scan, unitId, settings, dataDir } = req;
  if (!findUnit(scan, unitId, req.scannerConfig)) throw new UnitNotFoundError(unitId);

  // 1) 캐시 우선 — 같은 프로젝트·원본 내용·생성 조건일 때만 (AI 호출 없음)
  const resolved = await resolveReportScope({ scan, unitId, include: req.include, mode: req.mode, provider: providerLabel(settings), dataDir, scannerConfig: req.scannerConfig });
  if (!req.regenerate) {
    const cached = await loadScopedReport(resolved.scope, dataDir);
    if (cached) return { kind: 'cached', report: cached, missing: missingSections(cached.markdown) };
    // AI 미연결(none)은 새로 만들 수 없으므로, 같은 원본·범위·모드로 다른 연결 방식이 만든 설계서를 열람용으로 보여 준다
    if (settings.llmProvider === 'none') {
      const viewable = await findViewableForNone(req);
      if (viewable) return { kind: 'cached', report: viewable, missing: missingSections(viewable.markdown) };
    }
  }

  if (settings.llmProvider === 'none') {
    throw new AiFailure('unknown', 'AI 가 연결되어 있지 않아 설계서를 생성할 수 없습니다.', '[설정]에서 연결 방식을 선택하거나 [분석 프롬프트 복사]를 이용해 주세요.');
  }

  // 2) 프롬프트 조립 (항상 서버의 스캔 결과로) — 연결 방식의 길이 제한을 넘으면 소스 조각을 줄이거나 빼거나, 그룹으로 나눈다
  const limit = promptLimitFor(settings);
  if (req.mode === 'group') {
    const unit = findUnit(scan, unitId, req.scannerConfig)!;
    const files = await collectContextFiles(scan, unit);
    const selected = req.include ? files.filter((f) => req.include!.includes(f.id)) : files;
    const facts = buildFactsMarkdown(scan, unit);
    const plan = planGroups(facts, selected, limit);
    if (plan) return generateByGroups(req, facts, plan, resolved);
  }
  const fitted = await promptForUnit(scan, unitId, req.include, req.scannerConfig, limit);
  if (fitted.overLimit) throw failure('too_long', `팩트만 ${fitted.prompt.length.toLocaleString('ko-KR')}자, 제한 ${limit.toLocaleString('ko-KR')}자`);
  const prompt = fitted.prompt;
  const fit: PromptFitSummary | undefined =
    fitted.trimmed.length || fitted.omitted.length
      ? { limit, originalLength: fitted.originalLength, length: prompt.length, trimmed: fitted.trimmed, omitted: fitted.omitted }
      : undefined;

  // 3) 호출 + 기록 (프롬프트 원문·인증 정보는 기록하지 않는다)
  const provider = providerLabel(settings);
  await assertUnchanged(req, resolved);
  try {
    const out = await generate(prompt, settings, { signal: req.signal, backend: req.llm?.backend });
    const body = normalizeReport(out.text);
    const markdown = fit ? `${fitNote(fit)}\n\n${body}` : body;
    await recordUsage({ unitId, status: 'success', provider }, dataDir);
    const report = await saveForScope(req, resolved, markdown);
    return { kind: 'generated', report, missing: missingSections(markdown), ...(fit ? { fit } : {}) };
  } catch (e) {
    const aborted = e instanceof AiFailure && e.code === 'aborted';
    await recordUsage(
      {
        unitId,
        status: aborted ? 'aborted' : 'failed',
        provider,
        reason: e instanceof AiFailure ? e.code : 'unknown',
      },
      dataDir,
    ).catch(() => undefined);
    throw e;
  }
}

/** AI 를 1번 부르고 호출 기록을 남긴다 (성공·중단·실패 모두 1회로 센다) */
async function callAndRecord(prompt: string, req: GenerateRequest): Promise<string> {
  const provider = providerLabel(req.settings);
  try {
    const out = await generate(prompt, req.settings, { signal: req.signal, backend: req.llm?.backend });
    await recordUsage({ unitId: req.unitId, status: 'success', provider }, req.dataDir);
    return out.text;
  } catch (e) {
    const aborted = e instanceof AiFailure && e.code === 'aborted';
    await recordUsage({ unitId: req.unitId, status: aborted ? 'aborted' : 'failed', provider, reason: e instanceof AiFailure ? e.code : 'unknown' }, req.dataDir).catch(() => undefined);
    throw e;
  }
}

/** 그룹 분석: 그룹마다 분석 메모를 받고, 마지막에 팩트 + 모든 메모로 설계서를 쓴다 */
async function generateByGroups(req: GenerateRequest, facts: string, plan: GroupPlan, resolved: ResolvedScope): Promise<GenerateOutcome> {
  await assertUnchanged(req, resolved);
  const memos: string[] = [];
  for (const g of plan.groups) {
    if (req.signal?.aborted) throw failure('aborted');
    memos.push((await callAndRecord(g.fit.prompt, req)).trim());
  }
  const titles = plan.groups.map((g) => g.title);
  const final = assembleFinalPrompt(facts, titles, memos, plan.limit);
  if (final.overLimit) throw failure('too_long', '그룹별 메모를 합친 길이가 제한을 넘습니다');
  if (req.signal?.aborted) throw failure('aborted');
  const body = normalizeReport(await callAndRecord(final.prompt, req));
  const group: GroupSummary = {
    limit: plan.limit,
    calls: plan.calls,
    groups: plan.groups.map((g) => ({ title: g.title, fileCount: g.fileIds.length, trimmed: g.fit.trimmed.length, omitted: g.fit.omitted.length })),
    truncatedMemos: final.truncated,
  };
  const markdown = `${groupNote(group)}\n\n${body}`;
  const report = await saveForScope(req, resolved, markdown);
  return { kind: 'generated', report, missing: missingSections(markdown), group };
}
