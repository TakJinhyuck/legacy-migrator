/**
 * 경로 유틸 — 사용자 데이터 홈과 스캔 대상 경로 정규화.
 * 배포 폴더와 개인 데이터(설정·인증 토큰·호출 기록·설계서)를 분리하기 위해 모든 개인 데이터는 getUserDataDir() 아래에만 쓴다.
 */
import os from 'node:os';
import path from 'node:path';

export interface PlatformEnv {
  env?: Record<string, string | undefined>;
  platform?: NodeJS.Platform;
  homedir?: string;
}

/**
 * 사용자 데이터 홈
 * - LEGACY_MIGRATOR_HOME 이 있으면 최우선
 * - Windows: %APPDATA%\legacy-migrator (APPDATA 가 없으면 ~\AppData\Roaming\legacy-migrator)
 * - macOS/Linux: ~/.legacy-migrator
 */
export function getUserDataDir(opts: PlatformEnv = {}): string {
  const env = opts.env ?? process.env;
  const platform = opts.platform ?? process.platform;
  const home = opts.homedir ?? os.homedir();
  const override = env.LEGACY_MIGRATOR_HOME?.trim();
  const p = platform === 'win32' ? path.win32 : path.posix;
  if (override) return p.resolve(override);
  if (platform === 'win32') {
    const appData = env.APPDATA?.trim() || p.join(home, 'AppData', 'Roaming');
    return p.join(appData, 'legacy-migrator');
  }
  return p.join(home, '.legacy-migrator');
}

export function getWorkspaceDir(opts?: PlatformEnv): string {
  return path.join(getUserDataDir(opts), 'workspace');
}

export class PathInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PathInputError';
  }
}

/**
 * 사용자가 입력한 레거시 폴더 경로를 절대 경로로 정규화한다.
 * Windows(C:\..., \\server\share) 와 POSIX(/...) 경로를 모두 받으며, 상대 경로는 baseDir 기준.
 */
export function resolveScanRoot(input: string, baseDir: string = process.cwd(), platform: NodeJS.Platform = process.platform): string {
  let s = (input ?? '').trim();
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) s = s.slice(1, -1).trim();
  if (!s) throw new PathInputError('레거시 폴더 경로를 입력해 주세요.');
  if (s.startsWith('~')) s = path.join(os.homedir(), s.slice(1));
  const winAbs = /^[A-Za-z]:[\\/]/.test(s) || /^\\\\/.test(s);
  if (platform !== 'win32' && winAbs) {
    throw new PathInputError(`Windows 경로(${s})는 이 OS(${platform})에서 사용할 수 없습니다. 현재 PC의 경로를 입력해 주세요.`);
  }
  const p = platform === 'win32' ? path.win32 : path.posix;
  return p.resolve(baseDir, s);
}

/** 루트 기준 POSIX 상대 경로 */
export function toPosixRelative(root: string, file: string): string {
  return path.relative(root, file).split(path.sep).join('/');
}
