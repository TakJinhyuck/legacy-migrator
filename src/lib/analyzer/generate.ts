/**
 * 전환 설계서 생성 오케스트레이션.
 * 캐시 우선 → 사내 MCP 호출 → 호출 기록 → 저장.
 * 사내 MCP 의 실제 과금 단위(토큰 등)는 알 수 없으므로 호출 횟수만 기록한다.
 * 프롬프트는 항상 서버에서 스캔 결과로 다시 조립한다(클라이언트가 보낸 임의 프롬프트를 신뢰하지 않음).
 */
import { generate, providerLabel, type LlmGenerateOptions } from '../llm';
import { McpFailure } from '../mcp/diagnose';
import type { McpConfig } from '../mcp/config';
import type { ScanResult } from '../scanner/types';
import type { ScannerConfig } from '../scanner/config';
import type { EffectiveSettings } from '../settings/store';
import { recordUsage } from '../settings/usage';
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
  /** true 일 때만 캐시를 무시하고 AI 를 다시 호출한다 */
  regenerate?: boolean;
  settings: EffectiveSettings;
  signal?: AbortSignal;
  dataDir?: string;
  scannerConfig?: ScannerConfig;
  mcpConfig?: McpConfig;
  llm?: Pick<LlmGenerateOptions, 'backend'>;
}

export type GenerateOutcome =
  | { kind: 'cached'; report: StoredReport; missing: string[] }
  | { kind: 'generated'; report: StoredReport; missing: string[] };

/** 사내 MCP 호출 시 설계서 1건의 출력 상한 (mcp.config.json 에 maxTokensArg 가 있을 때만 전달) */
const MAX_OUTPUT = 6000;

export async function promptForUnit(scan: ScanResult, unitId: string, include: string[] | undefined, scannerConfig?: ScannerConfig): Promise<string> {
  const unit = findUnit(scan, unitId, scannerConfig);
  if (!unit) throw new UnitNotFoundError(unitId);
  const files = await collectContextFiles(scan, unit);
  return buildPrompt(scan, unit, files, { include });
}

export async function generateReport(req: GenerateRequest): Promise<GenerateOutcome> {
  const { scan, unitId, settings, dataDir } = req;
  if (!findUnit(scan, unitId, req.scannerConfig)) throw new UnitNotFoundError(unitId);

  // 1) 캐시 우선 — AI 호출 없음
  if (!req.regenerate) {
    const cached = await loadReport(unitId, dataDir);
    if (cached) return { kind: 'cached', report: cached, missing: missingSections(cached.markdown) };
  }

  if (settings.llmProvider === 'none') {
    throw new McpFailure('unknown', 'AI 가 연결되어 있지 않아 설계서를 생성할 수 없습니다.', '[설정]에서 연결 방식을 선택하거나 [분석 프롬프트 복사]를 이용해 주세요.');
  }

  // 2) 프롬프트 조립 (항상 서버의 스캔 결과로)
  const prompt = await promptForUnit(scan, unitId, req.include, req.scannerConfig);

  // 3) 호출 + 기록 (프롬프트 원문·인증 정보는 기록하지 않는다)
  const provider = providerLabel(settings);
  try {
    const out = await generate(prompt, settings, { signal: req.signal, maxTokens: MAX_OUTPUT, mcpConfig: req.mcpConfig, backend: req.llm?.backend });
    const markdown = normalizeReport(out.text);
    await recordUsage({ unitId, status: 'success', provider }, dataDir);
    const report = await saveReport(unitId, markdown, dataDir);
    return { kind: 'generated', report, missing: missingSections(markdown) };
  } catch (e) {
    const aborted = e instanceof McpFailure && e.code === 'aborted';
    await recordUsage(
      {
        unitId,
        status: aborted ? 'aborted' : 'failed',
        provider,
        reason: e instanceof McpFailure ? e.code : 'unknown',
      },
      dataDir,
    ).catch(() => undefined);
    throw e;
  }
}
