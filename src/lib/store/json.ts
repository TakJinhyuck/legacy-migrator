import { chmod, mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';

/** 원자적 쓰기: 임시 파일에 쓴 뒤 rename. mode 지정 시 권한을 강제한다(Windows 에서는 무시될 수 있음). */
export async function writeJsonAtomic(file: string, data: unknown, mode?: number): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  await writeFile(tmp, JSON.stringify(data, null, 2), { encoding: 'utf8', mode });
  await rename(tmp, file);
  if (mode !== undefined) {
    try {
      await chmod(file, mode);
    } catch {
      /* Windows 등 chmod 미지원 환경 */
    }
  }
}

export async function writeTextAtomic(file: string, text: string): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  await writeFile(tmp, text, 'utf8');
  await rename(tmp, file);
}

/** JSON 파일 읽기. 없거나 깨졌으면 null */
export async function readJsonOrNull<T>(file: string): Promise<T | null> {
  try {
    return JSON.parse(await readFile(file, 'utf8')) as T;
  } catch {
    return null;
  }
}
