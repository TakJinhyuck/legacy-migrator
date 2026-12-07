import { NextResponse } from 'next/server';
import { testConnection } from '@/lib/llm';
import { loadStoredSettings, resolveSettings, validateUrl, SettingsError, type StoredSettings } from '@/lib/settings/store';
import { guardMutation, readJson } from '../../_guard';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

interface Draft {
  llmProvider?: string;
  mcpMode?: string;
  mcpUrl?: string;
  mcpUserId?: string;
  /** 비어 있으면 저장된 토큰을 사용한다 */
  mcpToken?: string;
  ollamaUrl?: string;
  ollamaModel?: string;
}

/** [연결 테스트]: 화면에 입력된 값(저장 전)으로 핸드셰이크와 도구 목록을 점검한다. 저장하지 않는다. */
export async function POST(req: Request) {
  const blocked = guardMutation(req);
  if (blocked) return blocked;
  const d = await readJson<Draft>(req);
  try {
    const stored = await loadStoredSettings();
    const merged: StoredSettings = { ...stored };
    if (d.llmProvider === 'none' || d.llmProvider === 'mcp' || d.llmProvider === 'ollama') merged.llmProvider = d.llmProvider;
    if (d.mcpMode === 'mock' || d.mcpMode === 'live') merged.mcpMode = d.mcpMode;
    if (typeof d.mcpUrl === 'string') {
      if (d.mcpUrl.trim()) merged.mcpUrl = validateUrl(d.mcpUrl.trim(), '사내 MCP URL');
      else delete merged.mcpUrl;
    }
    if (typeof d.mcpUserId === 'string') {
      if (d.mcpUserId.trim()) merged.mcpUserId = d.mcpUserId.trim();
      else delete merged.mcpUserId;
    }
    if (typeof d.mcpToken === 'string' && d.mcpToken.trim()) merged.mcpToken = d.mcpToken.trim();
    if (typeof d.ollamaUrl === 'string' && d.ollamaUrl.trim()) merged.ollamaUrl = validateUrl(d.ollamaUrl.trim(), 'Ollama URL');
    if (typeof d.ollamaModel === 'string' && d.ollamaModel.trim()) merged.ollamaModel = d.ollamaModel.trim();
    const result = await testConnection(resolveSettings(merged), { signal: req.signal });
    return NextResponse.json(result);
  } catch (e) {
    if (e instanceof SettingsError) return NextResponse.json({ ok: false, message: e.message, elapsedMs: 0 });
    return NextResponse.json({ ok: false, message: '연결 테스트 중 예기치 않은 오류가 발생했습니다.', elapsedMs: 0 });
  }
}
