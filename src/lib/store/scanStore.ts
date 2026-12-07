/**
 * 스캔 결과 캐시 — 사용자 데이터 홈의 workspace/scans/ 아래에만 쓴다(레거시 폴더에는 절대 쓰지 않음).
 */
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { getWorkspaceDir } from '../paths';
import type { ScanResult } from '../scanner/types';

export function scansDir(workspaceDir: string = getWorkspaceDir()): string {
  return path.join(workspaceDir, 'scans');
}

export function scanCacheFile(root: string, workspaceDir?: string): string {
  const hash = createHash('sha1').update(root.toLowerCase()).digest('hex').slice(0, 16);
  return path.join(scansDir(workspaceDir), `${hash}.json`);
}

/** 원자적 쓰기: 임시 파일에 쓴 뒤 rename */
export async function writeJsonAtomic(file: string, data: unknown, mode?: number): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  await writeFile(tmp, JSON.stringify(data, null, 2), { encoding: 'utf8', mode });
  await rename(tmp, file);
}

interface LatestPointer {
  root: string;
  file: string;
  scannedAt: string;
}

export async function saveScan(result: ScanResult, workspaceDir?: string): Promise<string> {
  const file = scanCacheFile(result.root, workspaceDir);
  await writeJsonAtomic(file, result);
  const pointer: LatestPointer = { root: result.root, file: path.basename(file), scannedAt: result.scannedAt };
  await writeJsonAtomic(path.join(scansDir(workspaceDir), 'latest.json'), pointer);
  return file;
}

export async function loadLatestScan(workspaceDir?: string): Promise<ScanResult | null> {
  const pointerFile = path.join(scansDir(workspaceDir), 'latest.json');
  if (!existsSync(pointerFile)) return null;
  try {
    const pointer = JSON.parse(await readFile(pointerFile, 'utf8')) as LatestPointer;
    const data = JSON.parse(await readFile(path.join(scansDir(workspaceDir), pointer.file), 'utf8')) as ScanResult;
    return data.version === 1 ? data : null;
  } catch {
    return null;
  }
}
