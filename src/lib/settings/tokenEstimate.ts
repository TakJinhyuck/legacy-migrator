/**
 * 호출 전 예상 토큰 추정기 — 순수 함수(브라우저에서도 실시간 계산에 사용).
 * 정확한 토크나이저가 아닌 휴리스틱이며, 한글/영문 혼합 텍스트를 길이 기반으로 보정한다.
 *  - 한글·CJK: 1자 ≈ 1.2 토큰
 *  - 기타 비ASCII 기호: 1자 ≈ 1 토큰
 *  - ASCII 문자(코드·영문): 약 3.5자 ≈ 1 토큰
 *  - 공백/줄바꿈: 4자 ≈ 1 토큰
 * 실제 사용량은 응답의 usage 가 있으면 그 값으로 기록한다.
 */
export function estimateTokens(text: string): number {
  if (!text) return 0;
  let hangulCjk = 0;
  let otherWide = 0;
  let ascii = 0;
  let space = 0;
  for (const ch of text) {
    const c = ch.codePointAt(0)!;
    if (c === 0x20 || c === 0x09 || c === 0x0a || c === 0x0d) space++;
    else if (c < 0x80) ascii++;
    else if ((c >= 0xac00 && c <= 0xd7a3) || (c >= 0x1100 && c <= 0x11ff) || (c >= 0x3130 && c <= 0x318f) || (c >= 0x4e00 && c <= 0x9fff) || (c >= 0x3040 && c <= 0x30ff)) hangulCjk++;
    else otherWide++;
  }
  return Math.ceil(hangulCjk * 1.2 + otherWide + ascii / 3.5 + space / 4);
}

/** 출력 토큰 상한 기본값 (설계서 1건) */
export const DEFAULT_MAX_OUTPUT_TOKENS = 6000;

export interface CallEstimate {
  inputTokens: number;
  /** 설계서 길이는 입력 규모와 무관하게 대체로 비슷하므로 보수적 고정 추정치를 쓴다 */
  outputTokens: number;
  totalTokens: number;
}

export function estimateCall(prompt: string, expectedOutput = 4000): CallEstimate {
  const inputTokens = estimateTokens(prompt);
  const outputTokens = Math.min(expectedOutput, DEFAULT_MAX_OUTPUT_TOKENS);
  return { inputTokens, outputTokens, totalTokens: inputTokens + outputTokens };
}
