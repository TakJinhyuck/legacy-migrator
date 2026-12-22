/**
 * 사내 Agent API (DevX Hub Agent Chat) 백엔드 — MCP 가 아닌 순수 REST 호출.
 * - OAuth2 Client Credentials 로 토큰을 받아 캐싱하고(만료 전 갱신, 동시 발급 병합) 401 이면 1회 재발급·재시도한다.
 * - POST {baseUrl}{chatPath} 에 { query, user } 를 보내고, JSON(.answer / .data.answer) 또는 SSE(data: 라인) 응답을 읽는다.
 * - 오류 문구에는 client_secret·토큰 값이 절대 들어가지 않는다.
 * 연동 근거: docs/mcp-integration-source.md
 */
import os from 'node:os';
import { createTokenProvider, TokenError, type TokenProvider } from './token';
import { diagnoseError, AiFailure, redact } from '../ai/diagnose';
import type { GenerateOptions, GenerateOutput, LlmBackend } from '../ai/types';

/** base 와 경로를 슬래시 중복 없이 잇는다. 경로가 절대 URL 이면 그대로 쓴다. */
export function joinUrl(base: string, p: string): string {
  if (/^https?:\/\//i.test(p)) return p;
  return `${base.replace(/\/+$/, '')}/${p.replace(/^\/+/, '')}`;
}

export const DEFAULT_AGENT_TOKEN_PATH = '/api/v1/auth/token';
export const DEFAULT_AGENT_CHAT_PATH = '/api/v1/agent/chat';
export const DEFAULT_AGENT_TIMEOUT_MS = 120_000;
/** 사내 Agent API 가 받는 프롬프트 최대 글자 수 ("Prompt too long: … (max: 50000)") */
export const DEFAULT_AGENT_MAX_PROMPT_CHARS = 50_000;

export interface AgentSettings {
  /** 사내 Agent API 루트 주소 (DEVX_API_BASE_URL) */
  baseUrl: string;
  clientId: string;
  clientSecret: string;
  /** 요청 바디 user 필드 (비우면 OS 사용자명) */
  user: string;
  tokenPath?: string;
  chatPath?: string;
  timeoutMs?: number;
}

export interface AgentBackend extends LlmBackend {
  mode: 'agent';
  /** 연결 테스트: 토큰을 새로 발급받아 주소·자격 증명을 확인한다 (AI 호출 없음) */
  checkAuth(signal?: AbortSignal): Promise<void>;
}

const HINT_CREDENTIALS = '[설정]의 Client ID / Client Secret 이 올바른지, 클라이언트가 만료·비활성화되지 않았는지 확인해 주세요.';
const HINT_URL = '[설정]의 Agent API 주소(DEVX_API_BASE_URL)가 맞는지 확인해 주세요.';

/** JSON(.answer / .data.answer) 또는 SSE(data: 라인의 answer 조각 이어 붙이기) 응답에서 본문을 꺼낸다. */
export function extractAnswer(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  try {
    const json = JSON.parse(trimmed) as { answer?: unknown; data?: { answer?: unknown } } | null;
    const a = json?.answer ?? json?.data?.answer;
    return typeof a === 'string' ? a : '';
  } catch {
    /* JSON 이 아니면 SSE 로 본다 */
  }
  let out = '';
  for (const line of trimmed.split(/\r?\n/)) {
    if (!line.startsWith('data:')) continue;
    const payload = line.slice(5).trim();
    if (!payload || payload === '[DONE]') continue;
    try {
      const evt = JSON.parse(payload) as { answer?: unknown; data?: { answer?: unknown } } | null;
      const piece = evt?.answer ?? evt?.data?.answer;
      if (typeof piece === 'string') out += piece;
    } catch {
      /* 파싱할 수 없는 라인은 무시 */
    }
  }
  return out;
}

export function defaultAgentUser(): string {
  try {
    return os.userInfo().username || 'legacy-migrator';
  } catch {
    return 'legacy-migrator';
  }
}

// 같은 주소·자격 증명이면 토큰 캐시를 요청 간에 재사용한다 (메모리에만 보관)
const providers = new Map<string, TokenProvider>();

function tokenProviderFor(tokenUrl: string, s: AgentSettings, fetchImpl?: typeof fetch): TokenProvider {
  if (fetchImpl) return createTokenProvider({ tokenUrl, clientId: s.clientId, clientSecret: s.clientSecret, fetch: fetchImpl });
  const key = JSON.stringify([tokenUrl, s.clientId, s.clientSecret]);
  let p = providers.get(key);
  if (!p) {
    if (providers.size > 8) providers.clear();
    p = createTokenProvider({ tokenUrl, clientId: s.clientId, clientSecret: s.clientSecret });
    providers.set(key, p);
  }
  return p;
}

function fromTokenError(e: TokenError): AiFailure {
  const st = e.status;
  if (st === 400 || st === 401) return new AiFailure('auth', `사내 Agent API ${e.message}`, HINT_CREDENTIALS);
  if (st === 403) return new AiFailure('forbidden', `사내 Agent API ${e.message}`, '이 클라이언트에 Agent API 사용 권한이 있는지 담당자에게 확인해 주세요.');
  if (st === 404) return new AiFailure('not_found', `사내 Agent API ${e.message}`, `${HINT_URL} 토큰 경로는 DEVX_TOKEN_PATH 로 바꿀 수 있습니다.`);
  if (st !== undefined && st >= 500) return new AiFailure('server', `사내 Agent API ${e.message}`, '잠시 후 다시 시도해 주세요.');
  if (/시간이 초과/.test(e.message)) return new AiFailure('timeout', e.message, '사내망/VPN 연결 상태를 확인해 주세요.');
  if (/연결할 수 없습니다/.test(e.message)) return new AiFailure('network', e.message, `VPN 연결 상태와 ${HINT_URL}`);
  return new AiFailure('unknown', e.message, e.hint);
}

export interface AgentBackendOptions {
  fetch?: typeof fetch;
  /**
   * 401 응답 시 토큰 재발급 후 1회 재전송 (기본 true — 기존 설계서 생성 동작).
   * Phase 7 단건 분석은 false: 분석 POST 이후 어떤 오류에도 자동 재전송 0회.
   */
  retryOn401?: boolean;
}

export function createAgentBackend(s: AgentSettings, opts: AgentBackendOptions = {}): AgentBackend {
  const doFetch = opts.fetch ?? fetch;
  const timeoutMs = s.timeoutMs ?? DEFAULT_AGENT_TIMEOUT_MS;
  const secrets = [s.clientSecret];
  let ownTokens: TokenProvider | undefined;

  function ready(): { tokens: TokenProvider; chatUrl: string } {
    if (!s.baseUrl) throw new AiFailure('bad_url', '사내 Agent API 주소가 설정되어 있지 않습니다.', HINT_URL);
    let chatUrl: string;
    let tokenUrl: string;
    try {
      chatUrl = new URL(joinUrl(s.baseUrl, s.chatPath || DEFAULT_AGENT_CHAT_PATH)).toString();
      tokenUrl = new URL(joinUrl(s.baseUrl, s.tokenPath || DEFAULT_AGENT_TOKEN_PATH)).toString();
      if (!/^https?:/i.test(chatUrl) || !/^https?:/i.test(tokenUrl)) throw new Error('protocol');
    } catch {
      throw new AiFailure('bad_url', '사내 Agent API 주소 형식이 올바르지 않습니다.', 'http:// 또는 https:// 로 시작하는 전체 주소를 입력해 주세요.');
    }
    if (!s.clientId || !s.clientSecret) throw new AiFailure('no_token', '사내 Agent API 인증 정보(Client ID / Client Secret)가 없습니다.', '[설정]에서 Client ID 와 Client Secret 을 입력하고 저장해 주세요.');
    ownTokens ??= tokenProviderFor(tokenUrl, s, opts.fetch);
    return { tokens: ownTokens, chatUrl };
  }

  async function token(tokens: TokenProvider, force = false, stale?: string): Promise<string> {
    try {
      return await tokens.getAccessToken(force, stale);
    } catch (e) {
      if (e instanceof TokenError) throw fromTokenError(e);
      throw diagnoseError(e, secrets);
    }
  }

  return {
    mode: 'agent',

    async checkAuth(signal) {
      const { tokens } = ready();
      if (signal?.aborted) throw new AiFailure('aborted', '사용자가 요청을 중단했습니다.');
      await token(tokens, true);
    },

    async generate(prompt: string, o: GenerateOptions = {}): Promise<GenerateOutput> {
      const { tokens, chatUrl } = ready();
      const timeout = AbortSignal.timeout(timeoutMs);
      const signal = o.signal ? AbortSignal.any([o.signal, timeout]) : timeout;
      const body = JSON.stringify({ query: prompt, user: s.user || defaultAgentUser() });

      const send = async (tok: string): Promise<Response> => {
        try {
          return await doFetch(chatUrl, {
            method: 'POST',
            headers: { Authorization: `Bearer ${tok}`, 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
            body,
            signal,
          });
        } catch (e) {
          if (o.signal?.aborted) throw new AiFailure('aborted', '사용자가 요청을 중단했습니다.');
          if (timeout.aborted) throw new AiFailure('timeout', `사내 Agent API 응답 시간이 초과되었습니다 (${Math.round(timeoutMs / 1000)}초).`, '사내망/VPN 연결 상태를 확인하거나, 소스 조각을 줄여 다시 시도해 주세요. 제한 시간은 AGENT_TIMEOUT_MS 로 바꿀 수 있습니다.');
          throw diagnoseError(e, [...secrets, tok], o.signal);
        }
      };

      let tok = await token(tokens);
      let res = await send(tok);
      if (res.status === 401 && opts.retryOn401 !== false) {
        await res.body?.cancel().catch(() => undefined);
        tok = await token(tokens, true, tok);
        res = await send(tok);
      }

      let text: string;
      try {
        text = await res.text();
      } catch (e) {
        if (o.signal?.aborted) throw new AiFailure('aborted', '사용자가 요청을 중단했습니다.');
        if (timeout.aborted) throw new AiFailure('timeout', `사내 Agent API 응답 시간이 초과되었습니다 (${Math.round(timeoutMs / 1000)}초).`);
        throw diagnoseError(e, [...secrets, tok], o.signal);
      }

      if (!res.ok) {
        const st = res.status;
        if (st === 401) throw new AiFailure('auth', opts.retryOn401 === false ? '사내 Agent API 인증에 실패했습니다 (401). 자동 재전송하지 않았습니다.' : '사내 Agent API 인증에 실패했습니다 (401). 새로 발급한 토큰도 거부되었습니다.', HINT_CREDENTIALS);
        if (st === 403) throw new AiFailure('forbidden', '사내 Agent API 접근 권한이 없습니다 (403).', '이 클라이언트에 Agent API 사용 권한이 있는지 담당자에게 확인해 주세요.');
        if (st === 404) throw new AiFailure('not_found', '사내 Agent API 주소를 찾을 수 없습니다 (404).', `${HINT_URL} 호출 경로는 DEVX_AGENT_CHAT_PATH 로 바꿀 수 있습니다.`);
        if (st >= 500) throw new AiFailure('server', `사내 Agent API 서버 오류가 발생했습니다 (HTTP ${st}).`, '잠시 후 다시 시도해 주세요.');
        const detail = redact(text, [...secrets, tok]).replace(/\s+/g, ' ').slice(0, 160);
        throw new AiFailure('tool_error', `사내 Agent API 호출에 실패했습니다 (HTTP ${st})${detail ? `: ${detail}` : ''}`);
      }

      const answer = extractAnswer(text).trim();
      if (!answer) throw new AiFailure('empty', '사내 Agent API 가 빈 응답을 반환했습니다.', '응답 형식(answer 필드)이 바뀌지 않았는지, 잠시 후 다시 시도해도 같은지 확인해 주세요.');
      return { text: answer };
    },
  };
}
