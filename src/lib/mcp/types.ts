export interface TokenUsage {
  inputTokens: number;
  outputTokens: number;
}

export interface McpToolInfo {
  name: string;
  description?: string;
}

export interface GenerateOptions {
  signal?: AbortSignal;
  maxTokens?: number;
}

export interface GenerateOutput {
  text: string;
  /** 응답에 usage 가 있을 때만 존재 — 없으면 호출 측이 길이 기반으로 추정 */
  usage?: TokenUsage;
}

/** live / mock 이 공유하는 사내 MCP 백엔드 인터페이스 */
export interface McpBackend {
  mode: 'live' | 'mock';
  listTools(signal?: AbortSignal): Promise<McpToolInfo[]>;
  generate(prompt: string, opts?: GenerateOptions): Promise<GenerateOutput>;
}
