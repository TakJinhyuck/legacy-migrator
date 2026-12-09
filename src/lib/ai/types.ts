export interface GenerateOptions {
  signal?: AbortSignal;
}

export interface GenerateOutput {
  text: string;
}

/** 설계서 생성에 쓰는 최소 백엔드 (사내 Agent API · Mock 공통) */
export interface LlmBackend {
  generate(prompt: string, opts?: GenerateOptions): Promise<GenerateOutput>;
}
