/**
 * 전환 설계서 생성 오케스트레이션.
 * 캐시 우선 → 예산 확인 → LLM 호출 → 사용량 원장 기록 → 저장.
 * 프롬프트는 항상 서버에서 스캔 결과로 다시 조립한다(클라이언트가 보낸 임의 프롬프트를 신뢰하지 않음).
 */
import { estimateCall, estimateTokens, type CallEstimate } from '../settings/tokenEstimate';
import { generate, type LlmGenerateOptions } from '../llm';
import { McpFailure } from '../mcp/diagnose';
import type { McpConfig } from '../mcp/config';
import type { ScanResult } from '../scanner/types';
import type { ScannerConfig } from '../scanner/config';
import type { EffectiveSettings } from '../settings/store';
import { loadMonthlySummary, projectBudget, recordUsage, type BudgetLevel } from '../settings/usage';
import { buildPrompt, collectContextFiles } from './promptBuilder';
import { loadReport, missingSections, normalizeReport, saveReport, type StoredReport } from './reportStore';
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
  /** true 일 때만 캐시를 무시하고 토큰을 사용한다 */
  regenerate?: boolean;
  /** 예산 80%/100% 경고를 확인한 경우 */
  confirmOverBudget?: boolean;
  settings: EffectiveSettings;
  signal?: AbortSignal;
  dataDir?: string;
  scannerConfig?: ScannerConfig;
  mcpConfig?: McpConfig;
  llm?: Pick<LlmGenerateOptions, 'backend'>;
}

export type GenerateOutcome =
  | { kind: 'cached'; report: StoredReport; missing: string[] }
  | { kind: 'confirm'; level: Exclude<BudgetLevel, 'none' | 'ok'>; percent: number; estimate: CallEstimate; used: number; budget: number }
  | { kind: 'generated'; report: StoredReport; missing: string[]; usage: { inputTokens: number; outputTokens: number; estimated: boolean } };

export async function estimateForUnit(scan: ScanResult, unitId: string, include: string[] | undefined, scannerConfig?: ScannerConfig): Promise<{ prompt: string; estimate: CallEstimate }> {
  const unit = findUnit(scan, unitId, scannerConfig);
  if (!unit) throw new UnitNotFoundError(unitId);
  const files = await collectContextFiles(scan, unit);
  const prompt = buildPrompt(scan, unit, files, { include });
  return { prompt, estimate: estimateCall(prompt) };
}

export async function generateReport(req: GenerateRequest): Promise<GenerateOutcome> {
  const { scan, unitId, settings, dataDir } = req;
  if (!findUnit(scan, unitId, req.scannerConfig)) throw new UnitNotFoundError(unitId);

  // 1) 캐시 우선 — 토큰 사용 없음
  if (!req.regenerate) {
    const cached = await loadReport(unitId, dataDir);
    if (cached) return { kind: 'cached', report: cached, missing: missingSections(cached.markdown) };
  }

  if (settings.llmProvider === 'none') {
    throw new McpFailure('unknown', 'AI 가 연결되어 있지 않아 설계서를 생성할 수 없습니다.', '[설정]에서 연결 방식을 선택하거나 [분석 프롬프트 복사]를 이용해 주세요.');
  }

  // 2) 프롬프트 조립 + 예상 토큰 + 예산 확인
  const { prompt, estimate } = await estimateForUnit(scan, unitId, req.include, req.scannerConfig);
  const summary = await loadMonthlySummary(settings.monthlyTokenBudget, dataDir);
  const proj = projectBudget(summary, estimate.totalTokens);
  if ((proj.level === 'warn' || proj.level === 'over') && !req.confirmOverBudget) {
    return { kind: 'confirm', level: proj.level, percent: proj.percent!, estimate, used: summary.totalTokens, budget: summary.budget! };
  }

  // 3) 호출 + 원장 기록 (프롬프트 원문/토큰은 기록하지 않는다)
  const provider = settings.llmProvider === 'mcp' ? `mcp-${settings.mcpMode}` : settings.llmProvider;
  try {
    const out = await generate(prompt, settings, { signal: req.signal, maxTokens: 6000, mcpConfig: req.mcpConfig, backend: req.llm?.backend });
    const markdown = normalizeReport(out.text);
    const estimated = !out.usage;
    const inputTokens = out.usage?.inputTokens ?? estimate.inputTokens;
    const outputTokens = out.usage?.outputTokens ?? estimateTokens(out.text);
    await recordUsage({ unitId, inputTokens, outputTokens, estimated, status: 'success', provider }, dataDir);
    const report = await saveReport(unitId, markdown, dataDir);
    return { kind: 'generated', report, missing: missingSections(markdown), usage: { inputTokens, outputTokens, estimated } };
  } catch (e) {
    const aborted = e instanceof McpFailure && e.code === 'aborted';
    // 서버에 요청이 도달하지 못했거나 인증 단계에서 거절된 실패는 토큰을 쓰지 않은 것으로 기록한다.
    const noCost = e instanceof McpFailure && ['auth', 'forbidden', 'not_found', 'bad_url', 'no_token', 'network', 'tls', 'no_tool'].includes(e.code);
    await recordUsage(
      {
        unitId,
        inputTokens: noCost ? 0 : estimate.inputTokens,
        outputTokens: 0,
        estimated: true,
        status: aborted ? 'aborted' : 'failed',
        provider,
        reason: e instanceof McpFailure ? e.code : 'unknown',
      },
      dataDir,
    ).catch(() => undefined);
    throw e;
  }
}
