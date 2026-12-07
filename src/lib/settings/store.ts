/**
 * 개인 설정 저장소 — 사용자 데이터 홈의 settings.json (0600).
 * 우선순위: 개인 설정(settings.json) > 환경변수 > 배포판 mcp.config.json 기본값 > 내장 기본값
 * 브라우저로는 토큰 원문을 절대 내려주지 않는다(toPublicSettings: hasToken + 마스킹 문자열만).
 */
import path from 'node:path';
import { loadMcpConfig, type McpConfig } from '../mcp/config';
import { getUserDataDir } from '../paths';
import { readJsonOrNull, writeJsonAtomic } from '../store/json';

export type LlmProvider = 'none' | 'mcp' | 'ollama';
export type McpMode = 'mock' | 'live';

/** 파일에 저장되는 형태: 지정한 항목만 존재 */
export interface StoredSettings {
  llmProvider?: LlmProvider;
  mcpMode?: McpMode;
  mcpUrl?: string;
  mcpUserId?: string;
  mcpToken?: string;
  monthlyTokenBudget?: number;
  ollamaUrl?: string;
  ollamaModel?: string;
}

export type SettingSource = 'personal' | 'env' | 'default';

export interface EffectiveSettings {
  llmProvider: LlmProvider;
  mcpMode: McpMode;
  mcpUrl: string;
  mcpUserId: string;
  mcpToken: string;
  monthlyTokenBudget: number | null;
  ollamaUrl: string;
  ollamaModel: string;
  sources: Record<'llmProvider' | 'mcpMode' | 'mcpUrl' | 'mcpUserId' | 'mcpToken' | 'monthlyTokenBudget', SettingSource>;
}

/** 브라우저에 내려주는 형태 — 토큰 원문 없음 */
export interface PublicSettings {
  llmProvider: LlmProvider;
  mcpMode: McpMode;
  mcpUrl: string;
  mcpUrlDefault: string;
  mcpUserId: string;
  hasToken: boolean;
  tokenMasked: string;
  monthlyTokenBudget: number | null;
  ollamaUrl: string;
  ollamaModel: string;
  sources: EffectiveSettings['sources'];
}

export const SETTINGS_FILE = 'settings.json';
export const DEFAULT_OLLAMA_URL = 'http://127.0.0.1:11434';
export const DEFAULT_OLLAMA_MODEL = 'llama3.1';

export class SettingsError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SettingsError';
  }
}

export function settingsFile(dataDir: string = getUserDataDir()): string {
  return path.join(dataDir, SETTINGS_FILE);
}

export function maskToken(token: string): string {
  if (!token) return '';
  return token.length <= 4 ? '****' : `****${token.slice(-4)}`;
}

function isProvider(v: unknown): v is LlmProvider {
  return v === 'none' || v === 'mcp' || v === 'ollama';
}
function isMode(v: unknown): v is McpMode {
  return v === 'mock' || v === 'live';
}

export async function loadStoredSettings(dataDir?: string): Promise<StoredSettings> {
  const raw = await readJsonOrNull<Record<string, unknown>>(settingsFile(dataDir));
  if (!raw || typeof raw !== 'object') return {};
  const out: StoredSettings = {};
  if (isProvider(raw.llmProvider)) out.llmProvider = raw.llmProvider;
  if (isMode(raw.mcpMode)) out.mcpMode = raw.mcpMode;
  for (const k of ['mcpUrl', 'mcpUserId', 'mcpToken', 'ollamaUrl', 'ollamaModel'] as const) {
    if (typeof raw[k] === 'string' && (raw[k] as string).trim()) out[k] = (raw[k] as string).trim();
  }
  if (typeof raw.monthlyTokenBudget === 'number' && raw.monthlyTokenBudget > 0) out.monthlyTokenBudget = Math.floor(raw.monthlyTokenBudget);
  return out;
}

export interface ResolveDeps {
  env?: Record<string, string | undefined>;
  mcpConfig?: McpConfig;
}

export function resolveSettings(stored: StoredSettings, deps: ResolveDeps = {}): EffectiveSettings {
  const env = deps.env ?? process.env;
  const cfg = deps.mcpConfig ?? loadMcpConfig();
  const pick = <T>(personal: T | undefined, fromEnv: T | undefined, fallback: T): [T, SettingSource] => {
    if (personal !== undefined && personal !== '') return [personal, 'personal'];
    if (fromEnv !== undefined && fromEnv !== '') return [fromEnv, 'env'];
    return [fallback, 'default'];
  };
  const envProvider = env.LLM_PROVIDER?.trim().toLowerCase();
  const envMode = env.MCP_MODE?.trim().toLowerCase();
  const envBudget = Number(env.MONTHLY_TOKEN_BUDGET);
  const [llmProvider, sProvider] = pick<LlmProvider>(stored.llmProvider, isProvider(envProvider) ? envProvider : undefined, 'none');
  const [mcpMode, sMode] = pick<McpMode>(stored.mcpMode, isMode(envMode) ? envMode : undefined, 'mock');
  const [mcpUrl, sUrl] = pick<string>(stored.mcpUrl, env.MCP_URL?.trim(), cfg.defaultUrl);
  const [mcpUserId, sUser] = pick<string>(stored.mcpUserId, env.MCP_USER_ID?.trim(), '');
  const [mcpToken, sToken] = pick<string>(stored.mcpToken, env.MCP_TOKEN?.trim(), '');
  const [budget, sBudget] = pick<number | null>(stored.monthlyTokenBudget, Number.isFinite(envBudget) && envBudget > 0 ? Math.floor(envBudget) : undefined, null);
  return {
    llmProvider,
    mcpMode,
    mcpUrl,
    mcpUserId,
    mcpToken,
    monthlyTokenBudget: budget,
    ollamaUrl: stored.ollamaUrl ?? env.OLLAMA_URL?.trim() ?? DEFAULT_OLLAMA_URL,
    ollamaModel: stored.ollamaModel ?? env.OLLAMA_MODEL?.trim() ?? DEFAULT_OLLAMA_MODEL,
    sources: { llmProvider: sProvider, mcpMode: sMode, mcpUrl: sUrl, mcpUserId: sUser, mcpToken: sToken, monthlyTokenBudget: sBudget },
  };
}

export async function loadEffectiveSettings(dataDir?: string, deps?: ResolveDeps): Promise<EffectiveSettings> {
  return resolveSettings(await loadStoredSettings(dataDir), deps);
}

export function toPublicSettings(eff: EffectiveSettings, deps: ResolveDeps = {}): PublicSettings {
  const cfg = deps.mcpConfig ?? loadMcpConfig();
  return {
    llmProvider: eff.llmProvider,
    mcpMode: eff.mcpMode,
    mcpUrl: eff.mcpUrl,
    mcpUrlDefault: cfg.defaultUrl,
    mcpUserId: eff.mcpUserId,
    hasToken: !!eff.mcpToken,
    tokenMasked: maskToken(eff.mcpToken),
    monthlyTokenBudget: eff.monthlyTokenBudget,
    ollamaUrl: eff.ollamaUrl,
    ollamaModel: eff.ollamaModel,
    sources: eff.sources,
  };
}

/** 저장 요청: 비어 있는 mcpToken 은 "변경 없음", clearToken 이면 삭제 */
export interface SettingsPatch {
  llmProvider?: string;
  mcpMode?: string;
  mcpUrl?: string;
  mcpUserId?: string;
  mcpToken?: string;
  clearToken?: boolean;
  monthlyTokenBudget?: number | string | null;
  ollamaUrl?: string;
  ollamaModel?: string;
}

export function validateUrl(url: string, label: string): string {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    throw new SettingsError(`${label} 형식이 올바르지 않습니다: ${url}`);
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new SettingsError(`${label} 은(는) http:// 또는 https:// 로 시작해야 합니다.`);
  return u.toString();
}

export async function saveSettings(rawPatch: SettingsPatch, dataDir: string = getUserDataDir()): Promise<StoredSettings> {
  const cur = await loadStoredSettings(dataDir);
  const next: StoredSettings = { ...cur };
  // JSON 의 null / 문자열이 아닌 값은 "변경 없음"으로 취급한다 (monthlyTokenBudget 의 null 은 "해제").
  const patch: SettingsPatch = { ...rawPatch };
  for (const k of ['llmProvider', 'mcpMode', 'mcpUrl', 'mcpUserId', 'mcpToken', 'ollamaUrl', 'ollamaModel'] as const) {
    if (typeof patch[k] !== 'string') delete patch[k];
  }

  if (patch.llmProvider !== undefined) {
    if (!isProvider(patch.llmProvider)) throw new SettingsError('연결 방식은 none / mcp / ollama 중 하나여야 합니다.');
    next.llmProvider = patch.llmProvider;
  }
  if (patch.mcpMode !== undefined) {
    if (!isMode(patch.mcpMode)) throw new SettingsError('MCP 모드는 mock / live 중 하나여야 합니다.');
    next.mcpMode = patch.mcpMode;
  }
  const setStr = (k: 'mcpUrl' | 'mcpUserId' | 'ollamaUrl' | 'ollamaModel', v: string | undefined, urlLabel?: string) => {
    if (v === undefined) return;
    const t = v.trim();
    if (!t) delete next[k];
    else next[k] = urlLabel ? validateUrl(t, urlLabel) : t;
  };
  setStr('mcpUrl', patch.mcpUrl, '사내 MCP URL');
  setStr('mcpUserId', patch.mcpUserId);
  setStr('ollamaUrl', patch.ollamaUrl, 'Ollama URL');
  setStr('ollamaModel', patch.ollamaModel);

  if (patch.clearToken) delete next.mcpToken;
  else if (typeof patch.mcpToken === 'string' && patch.mcpToken.trim()) {
    const t = patch.mcpToken.trim();
    if (/\s/.test(t)) throw new SettingsError('토큰에 공백이나 줄바꿈이 포함되어 있습니다. 복사한 값을 다시 확인해 주세요.');
    next.mcpToken = t;
  }

  if (patch.monthlyTokenBudget !== undefined) {
    if (patch.monthlyTokenBudget === null || patch.monthlyTokenBudget === '') delete next.monthlyTokenBudget;
    else {
      const n = Number(patch.monthlyTokenBudget);
      if (!Number.isFinite(n) || n <= 0) throw new SettingsError('월간 토큰 한도는 0보다 큰 숫자여야 합니다.');
      next.monthlyTokenBudget = Math.floor(n);
    }
  }
  await writeJsonAtomic(settingsFile(dataDir), next, 0o600);
  return next;
}
