/** 예산 계산 — Node API 비의존 순수 모듈 (브라우저에서도 사용) */

export type BudgetLevel = 'none' | 'ok' | 'warn' | 'over';

export interface MonthlySummary {
  /** YYYY-MM (로컬 시간) */
  month: string;
  calls: number;
  success: number;
  aborted: number;
  failed: number;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  budget: number | null;
  /** 예산 대비 % (예산 없으면 null) */
  percent: number | null;
  level: BudgetLevel;
}

export function levelFor(percent: number | null): BudgetLevel {
  if (percent === null) return 'none';
  if (percent >= 100) return 'over';
  if (percent >= 80) return 'warn';
  return 'ok';
}

/** 이번 호출 예상치를 더했을 때의 예산 상태 (생성 전 확인 경고용) */
export function projectBudget(summary: Pick<MonthlySummary, 'budget' | 'totalTokens'>, additionalTokens: number): { percent: number | null; level: BudgetLevel } {
  if (!summary.budget) return { percent: null, level: 'none' };
  const percent = Math.round(((summary.totalTokens + additionalTokens) / summary.budget) * 1000) / 10;
  return { percent, level: levelFor(percent) };
}
