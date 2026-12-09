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
}

/** 설계서 생성에 쓰는 최소 백엔드 (사내 MCP · 사내 Agent API 공통) */
export interface LlmBackend {
  generate(prompt: string, opts?: GenerateOptions): Promise<GenerateOutput>;
}

/** live / mock 이 공유하는 사내 MCP 백엔드 인터페이스 */
export interface McpBackend extends LlmBackend {
  mode: 'live' | 'mock';
  listTools(signal?: AbortSignal): Promise<McpToolInfo[]>;
}
