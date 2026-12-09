/**
 * AI(사내 Agent API) 호출 실패를 한국어 운영자 언어로 바꿔 주는 진단기.
 * 사용자에게 보이는 문구에는 토큰·시크릿 값을 절대 넣지 않는다.
 */

export type AiFailureCode =
  | 'no_token'
  | 'bad_url'
  | 'auth'
  | 'forbidden'
  | 'not_found'
  | 'timeout'
  | 'network'
  | 'tls'
  | 'aborted'
  | 'tool_error'
  | 'empty'
  | 'too_long'
  | 'server'
  | 'unknown';

export class AiFailure extends Error {
  constructor(
    public code: AiFailureCode,
    message: string,
    /** 사용자에게 보여줄 조치 안내 */
    public hint?: string,
  ) {
    super(message);
    this.name = 'AiFailure';
  }
}

/** 문자열에서 비밀값을 지운다. */
export function redact(text: string, secrets: string[]): string {
  let out = text;
  for (const s of secrets) if (s && s.length >= 4) out = out.split(s).join('****');
  return out.replace(/(Bearer\s+)[A-Za-z0-9._~+/=-]{8,}/gi, '$1****');
}

const MESSAGES: Record<AiFailureCode, { message: string; hint?: string }> = {
  no_token: { message: '인증 정보가 등록되어 있지 않습니다.', hint: '[설정]에서 사내 Agent API 의 Client ID 와 Client Secret 을 입력하고 저장한 뒤 다시 시도해 주세요.' },
  bad_url: { message: 'AI 연결 주소 형식이 올바르지 않습니다.', hint: 'http:// 또는 https:// 로 시작하는 전체 주소를 입력해 주세요.' },
  auth: { message: '인증에 실패했습니다 (401). 인증 정보가 만료되었거나 잘못되었습니다.', hint: 'Client ID / Client Secret 을 확인한 뒤 [설정]에 다시 저장해 주세요.' },
  forbidden: { message: '접근 권한이 없습니다 (403).', hint: '이 클라이언트에 사용 권한이 있는지 담당자에게 확인해 주세요.' },
  not_found: { message: '서버 주소를 찾을 수 없습니다 (404).', hint: '주소와 경로가 맞는지 확인해 주세요.' },
  timeout: { message: '응답 시간이 초과되었습니다.', hint: '사내망/VPN 연결 상태를 확인하거나, 소스 조각을 줄여 다시 시도해 주세요.' },
  network: { message: '서버에 연결할 수 없습니다.', hint: 'VPN 연결, 주소의 호스트·포트, 사내 프록시 설정을 확인해 주세요.' },
  tls: { message: '보안 연결(HTTPS 인증서) 검증에 실패했습니다.', hint: '사내 인증서가 이 PC 에 등록되어 있는지 IT 담당자에게 문의해 주세요.' },
  aborted: { message: '사용자가 요청을 중단했습니다.' },
  tool_error: { message: 'AI 호출이 오류를 반환했습니다.' },
  empty: { message: 'AI 가 빈 응답을 반환했습니다.', hint: '잠시 후 다시 시도하고, 반복되면 담당자에게 문의해 주세요.' },
  too_long: { message: '프롬프트가 길이 제한을 넘습니다. 정적 분석 팩트만으로도 제한을 넘어 줄일 수 없습니다.', hint: '분석 단위가 너무 큽니다. 제한값(AGENT_MAX_PROMPT_CHARS)을 확인하거나 [분석 프롬프트 복사]로 나눠서 사용해 주세요.' },
  server: { message: 'AI 서버 내부 오류가 발생했습니다.', hint: '잠시 후 다시 시도해 주세요.' },
  unknown: { message: '알 수 없는 오류가 발생했습니다.' },
};

export function failure(code: AiFailureCode, detail?: string): AiFailure {
  const m = MESSAGES[code];
  return new AiFailure(code, detail ? `${m.message} (${detail})` : m.message, m.hint);
}

function errCode(e: unknown): string | undefined {
  const x = e as { code?: unknown; cause?: { code?: unknown } } | undefined;
  const c = x?.cause?.code ?? x?.code;
  return typeof c === 'string' ? c : undefined;
}

/** 임의의 예외를 AiFailure 로 분류한다. secrets 는 상세 문구에서 가려진다. */
export function diagnoseError(e: unknown, secrets: string[] = [], signal?: AbortSignal): AiFailure {
  if (e instanceof AiFailure) return e;
  const err = e as { name?: string; message?: string; code?: unknown };
  const raw = redact(String(err?.message ?? e ?? ''), secrets);
  const detail = raw.length > 160 ? raw.slice(0, 157) + '...' : raw;

  if (signal?.aborted || err?.name === 'AbortError') return failure('aborted');
  if (err?.name === 'TimeoutError') return failure('timeout');

  const status = typeof err?.code === 'number' ? err.code : undefined;
  if (status === 401 || /\b401\b|unauthori[sz]ed/i.test(raw)) return failure('auth');
  if (status === 403 || /\b403\b|forbidden/i.test(raw)) return failure('forbidden');
  if (status === 404 || /\b404\b/.test(raw)) return failure('not_found');
  if (status !== undefined && status >= 500 && status < 600) return failure('server', `HTTP ${status}`);
  if (/\b5\d\d\b/.test(raw) && /HTTP|status/i.test(raw)) return failure('server', detail);
  if (/timed out|timeout/i.test(raw)) return failure('timeout');

  const c = errCode(e);
  if (c && /^(ENOTFOUND|EAI_AGAIN)$/.test(c)) return failure('network', '호스트 이름을 찾을 수 없음');
  if (c && /^(ECONNREFUSED|ECONNRESET|EHOSTUNREACH|ENETUNREACH|EPIPE)$/.test(c)) return failure('network', c);
  if (c === 'ETIMEDOUT' || c === 'UND_ERR_CONNECT_TIMEOUT' || c === 'UND_ERR_HEADERS_TIMEOUT') return failure('timeout');
  if (c && /CERT|SSL|TLS|SELF_SIGNED|UNABLE_TO_VERIFY/i.test(c)) return failure('tls', c);
  if (/Invalid URL/i.test(raw)) return failure('bad_url');
  if (/fetch failed/i.test(raw)) return failure('network');
  return failure('unknown', detail);
}
