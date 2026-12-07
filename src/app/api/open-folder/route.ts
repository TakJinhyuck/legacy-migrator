import { execFile } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { NextResponse } from 'next/server';
import { getUserDataDir } from '@/lib/paths';
import { guardMutation, readJson } from '../_guard';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** 사용자 데이터 폴더(또는 reports/)를 OS 파일 탐색기로 연다. 임의 경로는 허용하지 않는다. */
export async function POST(req: Request) {
  const blocked = guardMutation(req);
  if (blocked) return blocked;
  const { target } = await readJson<{ target?: string }>(req);
  const base = getUserDataDir();
  const dir = target === 'reports' ? path.join(base, 'workspace', 'reports') : base;
  await mkdir(dir, { recursive: true });
  const cmd = process.platform === 'win32' ? 'explorer.exe' : process.platform === 'darwin' ? 'open' : 'xdg-open';
  execFile(cmd, [dir], () => undefined); // explorer 는 성공해도 종료 코드 1 을 반환하므로 결과는 무시
  return NextResponse.json({ ok: true, path: dir });
}
