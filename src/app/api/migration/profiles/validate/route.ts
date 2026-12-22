import { NextResponse } from 'next/server';
import { BASELINE_PROFILE, FIXTURE_PROFILE, validateProfile } from '@/lib/migration/profile';
import { guardMutation, readJson } from '../../../_guard';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** 프로필 검증: { profile } → 적용 가능 기능·미결정 값. 불가능한 설정은 422 */
export async function POST(req: Request) {
  const blocked = guardMutation(req);
  if (blocked) return blocked;
  const body = await readJson<{ profile?: unknown }>(req);
  const v = validateProfile(body.profile === 'baseline' ? BASELINE_PROFILE : body.profile === 'fixture' ? FIXTURE_PROFILE : body.profile);
  return NextResponse.json({ data: v }, { status: v.impossible ? 422 : v.ok ? 200 : 400 });
}

/** 기본 프로필 예시 (baseline·fixture) */
export async function GET() {
  return NextResponse.json({ data: { baseline: BASELINE_PROFILE, fixture: FIXTURE_PROFILE } });
}
