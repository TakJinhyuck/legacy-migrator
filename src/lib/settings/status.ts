import type { EffectiveSettings } from './store';
import type { MonthlySummary } from './usage';

export interface ConnectionStatus {
  provider: EffectiveSettings['llmProvider'];
  mode: EffectiveSettings['mcpMode'];
  /** 상단 바 배지 문구 */
  label: string;
  tone: 'none' | 'ok' | 'warn';
  /** AI 생성 버튼 사용 가능 여부 */
  canGenerate: boolean;
  /** 사용 불가 사유(한국어) */
  reason?: string;
}

export function connectionStatus(
  s: Pick<EffectiveSettings, 'llmProvider' | 'mcpMode' | 'mcpToken'> & Partial<Pick<EffectiveSettings, 'agentUrl' | 'agentClientId' | 'agentClientSecret'>>,
): ConnectionStatus {
  if (s.llmProvider === 'none') {
    return { provider: 'none', mode: s.mcpMode, label: '정적 분석 전용', tone: 'none', canGenerate: false, reason: 'AI 가 연결되어 있지 않습니다. [설정]에서 사내 MCP 또는 사내 Agent API 를 연결하거나 [분석 프롬프트 복사]를 이용해 주세요.' };
  }
  if (s.llmProvider === 'agent') {
    if (!s.agentUrl || !s.agentClientId || !s.agentClientSecret) {
      return { provider: 'agent', mode: s.mcpMode, label: '사내 Agent API · 설정 필요', tone: 'warn', canGenerate: true };
    }
    return { provider: 'agent', mode: s.mcpMode, label: '사내 Agent API 연결됨', tone: 'ok', canGenerate: true };
  }
  if (s.mcpMode === 'mock') return { provider: 'mcp', mode: 'mock', label: '사내 MCP 연결됨 (Mock)', tone: 'ok', canGenerate: true };
  if (!s.mcpToken) {
    return { provider: 'mcp', mode: 'live', label: '사내 MCP (Live) · 인증 토큰 필요', tone: 'warn', canGenerate: true };
  }
  return { provider: 'mcp', mode: 'live', label: '사내 MCP 연결됨 (Live)', tone: 'ok', canGenerate: true };
}

export function usageBadgeText(m: MonthlySummary): string {
  return `이번 달 AI 호출 ${m.calls}회`;
}
