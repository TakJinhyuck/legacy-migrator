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

/** live / mock 이 공유하는 사내 MCP 백엔드 인터페이스 */
export interface McpBackend {
  mode: 'live' | 'mock';
  listTools(signal?: AbortSignal): Promise<McpToolInfo[]>;
  generate(prompt: string, opts?: GenerateOptions): Promise<GenerateOutput>;
}
