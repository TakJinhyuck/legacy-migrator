import { NextResponse } from 'next/server';
import { testConnection } from '@/lib/llm';
import { loadStoredSettings, resolveSettings, validateUrl, SettingsError, type StoredSettings } from '@/lib/settings/store';
import { guardMutation, readJson } from '../../_guard';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

interface Draft {
  llmProvider?: string;
  agentUrl?: string;
  agentClientId?: string;
  agentUser?: string;
  /** 비어 있으면 저장된 Client Secret 을 사용한다 */
  agentClientSecret?: string;
}

/**
 * [연결 테스트]: 화면에 입력된 값(저장 전)으로 점검한다. 저장하지 않는다.
 * 사내 Agent API 는 토큰 발급을 확인하고, Mock 은 사내망에 접속하지 않는다.
 */
export async function POST(req: Request) {
  const blocked = guardMutation(req);
  if (blocked) return blocked;
  const d = await readJson<Draft>(req);
  try {
    const stored = await loadStoredSettings();
    const merged: StoredSettings = { ...stored };
    if (d.llmProvider === 'none' || d.llmProvider === 'agent' || d.llmProvider === 'mock') merged.llmProvider = d.llmProvider;
    if (typeof d.agentUrl === 'string') {
      if (d.agentUrl.trim()) merged.agentUrl = validateUrl(d.agentUrl.trim(), '사내 Agent API 주소');
      else delete merged.agentUrl;
    }
    for (const k of ['agentClientId', 'agentUser'] as const) {
      const v = d[k];
      if (typeof v !== 'string') continue;
      if (v.trim()) merged[k] = v.trim();
      else delete merged[k];
    }
    if (typeof d.agentClientSecret === 'string' && d.agentClientSecret.trim()) merged.agentClientSecret = d.agentClientSecret.trim();
    const result = await testConnection(resolveSettings(merged), { signal: req.signal });
    return NextResponse.json(result);
  } catch (e) {
    if (e instanceof SettingsError) return NextResponse.json({ ok: false, message: e.message, elapsedMs: 0 });
    return NextResponse.json({ ok: false, message: '연결 테스트 중 예기치 않은 오류가 발생했습니다.', elapsedMs: 0 });
  }
}
