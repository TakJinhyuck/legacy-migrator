/** 표준 관찰 결과 저장 (검토 시 후보를 서버에서 다시 찾기 위함 — 클라이언트가 보낸 후보 본문을 믿지 않는다) */
import path from 'node:path';
import { getUserDataDir } from '../../paths';
import { readJsonOrNull, writeJsonAtomic } from '../../store/json';
import type { Discovery } from '../standards';

const file = (standardId: string, dataDir?: string) => path.join(dataDir ?? getUserDataDir(), 'workspace', 'standards', 'discoveries', `${standardId}.json`);

export async function saveDiscovery(d: Discovery, dataDir?: string) {
  await writeJsonAtomic(file(d.standardId, dataDir), d);
}

export async function loadDiscovery(standardId: string, dataDir?: string): Promise<Discovery | null> {
  if (!/^[\w.-]{1,64}$/.test(standardId)) return null;
  return readJsonOrNull<Discovery>(file(standardId, dataDir));
}
