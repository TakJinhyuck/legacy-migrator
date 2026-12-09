/**
 * 개인 설정 저장소 — 사용자 데이터 홈의 settings.json (0600).
 * 우선순위: 개인 설정(settings.json) > 환경변수 > 내장 기본값
 * 브라우저로는 시크릿 원문을 절대 내려주지 않는다(toPublicSettings: hasAgentSecret + 마스킹 문자열만).
 */
import path from 'node:path';
import { DEFAULT_AGENT_MAX_PROMPT_CHARS, DEFAULT_AGENT_TIMEOUT_MS } from '../agent/client';
import { getUserDataDir } from '../paths';
import { readJsonOrNull, writeJsonAtomic } from '../store/json';

/** none = 정적 분석 전용(프롬프트 복사), agent = 사내 Agent API(DevX Hub REST), mock = 시연용 예시 설계서(사내망 접속 없음) */
export type LlmProvider = 'none' | 'agent' | 'mock';

/** 파일에 저장되는 형태: 지정한 항목만 존재 */
export interface StoredSettings {
  llmProvider?: LlmProvider;
  /** 사내 Agent API 루트 주소 */
  agentUrl?: string;
  agentClientId?: string;
  agentClientSecret?: string;
  /** Agent API 요청의 user 값 */
  agentUser?: string;
}

const STRING_KEYS = ['agentUrl', 'agentClientId', 'agentClientSecret', 'agentUser'] as const;
type SourceKey = 'llmProvider' | 'agentUrl' | 'agentClientId' | 'agentClientSecret' | 'agentUser';

export type SettingSource = 'personal' | 'env' | 'default';

export interface EffectiveSettings {
  llmProvider: LlmProvider;
  agentUrl: string;
  agentClientId: string;
  agentClientSecret: string;
  agentUser: string;
  /** 환경변수 전용: DEVX_TOKEN_PATH / DEVX_AGENT_CHAT_PATH / AGENT_TIMEOUT_MS (비우면 기본값) */
  agentTokenPath: string;
  agentChatPath: string;
  agentTimeoutMs: number;
  /** 프롬프트 최대 글자 수 (0 = 제한 없음). 환경변수 AGENT_MAX_PROMPT_CHARS */
  agentMaxPromptChars: number;
  sources: Record<SourceKey, SettingSource>;
}

/** 브라우저에 내려주는 형태 — 시크릿 원문 없음 */
export interface PublicSettings {
  llmProvider: LlmProvider;
  agentUrl: string;
  agentClientId: string;
  agentUser: string;
  hasAgentSecret: boolean;
  agentSecretMasked: string;
  sources: EffectiveSettings['sources'];
}

export const SETTINGS_FILE = 'settings.json';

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
  return v === 'none' || v === 'agent' || v === 'mock';
}

/**
 * 예전 버전의 사내 MCP 설정을 읽는다: 'mcp' + Mock 모드는 시연용 Mock 으로 옮기고,
 * 'mcp' + Live(삭제된 연결 방식)는 무시한다 (→ 환경변수 또는 정적 분석 전용).
 */
function readProvider(provider: unknown, legacyMode: unknown): LlmProvider | undefined {
  const p = typeof provider === 'string' ? provider.trim().toLowerCase() : provider;
  if (isProvider(p)) return p;
  if (p === 'mcp' && (typeof legacyMode !== 'string' || legacyMode.trim().toLowerCase() !== 'live')) return 'mock';
  return undefined;
}

export async function loadStoredSettings(dataDir?: string): Promise<StoredSettings> {
  const raw = await readJsonOrNull<Record<string, unknown>>(settingsFile(dataDir));
  if (!raw || typeof raw !== 'object') return {};
  const out: StoredSettings = {};
  // 이전 버전의 'ollama' · 사내 MCP Live 등 지원하지 않는 값은 무시한다 (→ 환경변수 또는 정적 분석 전용)
  const provider = readProvider(raw.llmProvider, raw.mcpMode);
  if (provider) out.llmProvider = provider;
  for (const k of STRING_KEYS) {
    if (typeof raw[k] === 'string' && (raw[k] as string).trim()) out[k] = (raw[k] as string).trim();
  }
  return out;
}

export interface ResolveDeps {
  env?: Record<string, string | undefined>;
}

export function resolveSettings(stored: StoredSettings, deps: ResolveDeps = {}): EffectiveSettings {
  const env = deps.env ?? process.env;
  const pick = <T>(personal: T | undefined, fromEnv: T | undefined, fallback: T): [T, SettingSource] => {
    if (personal !== undefined && personal !== '') return [personal, 'personal'];
    if (fromEnv !== undefined && fromEnv !== '') return [fromEnv, 'env'];
    return [fallback, 'default'];
  };
  const [llmProvider, sProvider] = pick<LlmProvider>(stored.llmProvider, readProvider(env.LLM_PROVIDER, env.MCP_MODE), 'none');
  // 사내 Agent API — 환경변수 이름은 연동 샘플(DevX)과 같게 맞춰 .env 값을 그대로 옮겨 쓸 수 있게 한다
  const [agentUrl, sAgentUrl] = pick<string>(stored.agentUrl, env.DEVX_API_BASE_URL?.trim(), '');
  const [agentClientId, sAgentId] = pick<string>(stored.agentClientId, env.DEVX_CLIENT_ID?.trim(), '');
  const [agentClientSecret, sAgentSecret] = pick<string>(stored.agentClientSecret, env.DEVX_CLIENT_SECRET?.trim(), '');
  const [agentUser, sAgentUser] = pick<string>(stored.agentUser, env.DEVX_USER?.trim(), '');
  const timeout = Number(env.AGENT_TIMEOUT_MS);
  const nonNegInt = (v: string | undefined, fallback: number) => {
    if (v === undefined || v.trim() === '') return fallback;
    const n = Number(v);
    return Number.isFinite(n) && n >= 0 ? Math.floor(n) : fallback;
  };
  return {
    llmProvider,
    agentUrl,
    agentClientId,
    agentClientSecret,
    agentUser,
    agentTokenPath: env.DEVX_TOKEN_PATH?.trim() ?? '',
    agentChatPath: env.DEVX_AGENT_CHAT_PATH?.trim() ?? '',
    agentTimeoutMs: Number.isFinite(timeout) && timeout > 0 ? Math.floor(timeout) : DEFAULT_AGENT_TIMEOUT_MS,
    agentMaxPromptChars: nonNegInt(env.AGENT_MAX_PROMPT_CHARS, DEFAULT_AGENT_MAX_PROMPT_CHARS),
    sources: {
      llmProvider: sProvider,
      agentUrl: sAgentUrl,
      agentClientId: sAgentId,
      agentClientSecret: sAgentSecret,
      agentUser: sAgentUser,
    },
  };
}

export async function loadEffectiveSettings(dataDir?: string, deps?: ResolveDeps): Promise<EffectiveSettings> {
  return resolveSettings(await loadStoredSettings(dataDir), deps);
}

export function toPublicSettings(eff: EffectiveSettings): PublicSettings {
  return {
    llmProvider: eff.llmProvider,
    agentUrl: eff.agentUrl,
    agentClientId: eff.agentClientId,
    agentUser: eff.agentUser,
    hasAgentSecret: !!eff.agentClientSecret,
    agentSecretMasked: maskToken(eff.agentClientSecret),
    sources: eff.sources,
  };
}

/** 저장 요청: 비어 있는 agentClientSecret 은 "변경 없음", clearAgentSecret 이면 삭제 */
export interface SettingsPatch {
  llmProvider?: string;
  agentUrl?: string;
  agentClientId?: string;
  agentUser?: string;
  agentClientSecret?: string;
  clearAgentSecret?: boolean;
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
  // JSON 의 null / 문자열이 아닌 값은 "변경 없음"으로 취급한다.
  const patch: SettingsPatch = { ...rawPatch };
  for (const k of ['llmProvider', ...STRING_KEYS] as const) {
    if (typeof patch[k] !== 'string') delete patch[k];
  }

  if (patch.llmProvider !== undefined) {
    if (!isProvider(patch.llmProvider)) throw new SettingsError('연결 방식은 none(정적 분석 전용) / agent(사내 Agent API) / mock(시연용) 중 하나여야 합니다.');
    next.llmProvider = patch.llmProvider;
  }
  const setStr = (k: 'agentUrl' | 'agentClientId' | 'agentUser', v: string | undefined, urlLabel?: string) => {
    if (v === undefined) return;
    const t = v.trim();
    if (!t) delete next[k];
    else next[k] = urlLabel ? validateUrl(t, urlLabel) : t;
  };
  setStr('agentUrl', patch.agentUrl, '사내 Agent API 주소');
  setStr('agentClientId', patch.agentClientId);
  setStr('agentUser', patch.agentUser);

  if (patch.clearAgentSecret) delete next.agentClientSecret;
  else if (typeof patch.agentClientSecret === 'string' && patch.agentClientSecret.trim()) {
    const t = patch.agentClientSecret.trim();
    if (/\s/.test(t)) throw new SettingsError('Client Secret 에 공백이나 줄바꿈이 포함되어 있습니다. 복사한 값을 다시 확인해 주세요.');
    next.agentClientSecret = t;
  }

  await writeJsonAtomic(settingsFile(dataDir), next, 0o600);
  return next;
}
