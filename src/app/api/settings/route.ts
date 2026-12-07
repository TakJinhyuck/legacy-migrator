import { NextResponse } from 'next/server';
import { getUserDataDir, getWorkspaceDir } from '@/lib/paths';
import { loadEffectiveSettings, saveSettings, SettingsError, toPublicSettings, type SettingsPatch } from '@/lib/settings/store';
import { connectionStatus } from '@/lib/settings/status';
import { loadMonthlySummary } from '@/lib/settings/usage';
import { guardMutation, readJson } from '../_guard';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

async function snapshot() {
  const eff = await loadEffectiveSettings();
  return {
    settings: toPublicSettings(eff),
    status: connectionStatus(eff),
    usage: await loadMonthlySummary(eff.monthlyTokenBudget),
    paths: { dataDir: getUserDataDir(), workspace: getWorkspaceDir(), reports: `${getWorkspaceDir()}/reports` },
  };
}

/** 토큰 원문은 응답에 포함되지 않는다 (hasToken + 마스킹 문자열만). */
export async function GET() {
  return NextResponse.json(await snapshot());
}

export async function PUT(req: Request) {
  const blocked = guardMutation(req);
  if (blocked) return blocked;
  try {
    await saveSettings(await readJson<SettingsPatch>(req));
    return NextResponse.json(await snapshot());
  } catch (e) {
    if (e instanceof SettingsError) return NextResponse.json({ error: e.message }, { status: 400 });
    console.error('[settings] 저장 실패', (e as Error).name);
    return NextResponse.json({ error: '설정을 저장하지 못했습니다. 사용자 데이터 폴더의 쓰기 권한을 확인해 주세요.' }, { status: 500 });
  }
}
