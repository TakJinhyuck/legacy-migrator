import type { EffectiveSettings } from './store';
import type { MonthlySummary } from './usage';

export interface ConnectionStatus {
  provider: EffectiveSettings['llmProvider'];
  /** 상단 바 배지 문구 */
  label: string;
  tone: 'none' | 'ok' | 'warn';
  /** AI 생성 버튼 사용 가능 여부 */
  canGenerate: boolean;
  /** 사용 불가 사유(한국어) */
  reason?: string;
  /** 이 연결 방식의 프롬프트 최대 글자 수 (0 = 제한 없음) — 넘으면 생성 시 자동으로 줄인다 */
  maxPromptChars: number;
}

type StatusInput = Pick<EffectiveSettings, 'llmProvider'> &
  Partial<Pick<EffectiveSettings, 'agentUrl' | 'agentClientId' | 'agentClientSecret' | 'agentMaxPromptChars'>>;

export function connectionStatus(s: StatusInput): ConnectionStatus {
  const maxPromptChars = s.llmProvider === 'agent' ? (s.agentMaxPromptChars ?? 0) : 0;
  return { ...baseStatus(s), maxPromptChars };
}

function baseStatus(s: StatusInput): Omit<ConnectionStatus, 'maxPromptChars'> {
  if (s.llmProvider === 'agent') {
    if (!s.agentUrl || !s.agentClientId || !s.agentClientSecret) {
      return { provider: 'agent', label: '사내 Agent API · 설정 필요', tone: 'warn', canGenerate: true };
    }
    return { provider: 'agent', label: '사내 Agent API 연결됨', tone: 'ok', canGenerate: true };
  }
  if (s.llmProvider === 'mock') return { provider: 'mock', label: '시연용 Mock (AI 아님)', tone: 'ok', canGenerate: true };
  return { provider: 'none', label: '정적 분석 전용', tone: 'none', canGenerate: false, reason: 'AI 가 연결되어 있지 않습니다. [설정]에서 사내 Agent API 를 연결하거나 [분석 프롬프트 복사]를 이용해 주세요.' };
}

export function usageBadgeText(m: MonthlySummary): string {
  return `이번 달 AI 호출 ${m.calls}회`;
}
