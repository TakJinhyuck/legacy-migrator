/**
 * 프로젝트 등록부 — 원본·대상·회사 표준 루트를 서버 소유 projectId(UUID)로 구분한다.
 * 저장 위치: 사용자 데이터 홈 workspace/projects/index.json (분석 대상 폴더에는 쓰지 않는다)
 *
 * - 같은 projectId 는 "등록 UUID + 정규화한 실제 루트"가 모두 맞을 때만 재사용한다.
 * - 폴더를 옮기거나 복사하면 다른 루트이므로 새 projectId 가 된다(결과 자동 승계 없음).
 */
import { randomUUID } from 'node:crypto';
import { realpathSync } from 'node:fs';
import path from 'node:path';
import { getUserDataDir } from '../paths';
import { readJsonOrNull, writeJsonAtomic } from '../store/json';

export type ProjectRole = 'legacy' | 'target' | 'reference';

export interface ProjectEntry {
  projectId: string;
  /** 정규화된 실제 루트 (Windows 는 소문자 비교) */
  root: string;
  role: ProjectRole;
  name: string;
  registeredAt: string;
}

interface Registry {
  schemaVersion: 1;
  projects: ProjectEntry[];
}

export function projectsDir(dataDir: string = getUserDataDir()): string {
  return path.join(dataDir, 'workspace', 'projects');
}

function registryFile(dataDir?: string): string {
  return path.join(projectsDir(dataDir), 'index.json');
}

/** 심볼릭 링크·대소문자·후행 구분자를 정리한 실제 루트 */
export function normalizeRoot(root: string): string {
  let real = path.resolve(root);
  try {
    real = realpathSync.native(real);
  } catch {
    /* 없는 폴더는 그대로 (등록은 가능, 스캔 단계에서 오류) */
  }
  real = real.replace(/[\\/]+$/, '');
  return process.platform === 'win32' ? real.toLowerCase() : real;
}

export async function loadRegistry(dataDir?: string): Promise<Registry> {
  const r = await readJsonOrNull<Registry>(registryFile(dataDir));
  return r && Array.isArray(r.projects) ? r : { schemaVersion: 1, projects: [] };
}

// 같은 프로세스에서 동시 등록 시 UUID 가 둘 생기지 않도록 직렬화
let chain: Promise<unknown> = Promise.resolve();
function serialize<T>(fn: () => Promise<T>): Promise<T> {
  const next = chain.then(fn, fn);
  chain = next.catch(() => undefined);
  return next;
}

/** 루트의 projectId 를 찾고, 없으면 새로 등록한다 */
export function ensureProject(root: string, role: ProjectRole = 'legacy', dataDir?: string, name?: string): Promise<ProjectEntry> {
  return serialize(async () => {
    const reg = await loadRegistry(dataDir);
    const norm = normalizeRoot(root);
    const found = reg.projects.find((p) => p.root === norm && p.role === role);
    if (found) return found;
    const entry: ProjectEntry = { projectId: randomUUID(), root: norm, role, name: name ?? path.basename(norm), registeredAt: new Date().toISOString() };
    reg.projects.push(entry);
    await writeJsonAtomic(registryFile(dataDir), reg);
    return entry;
  });
}

export async function findProject(projectId: string, dataDir?: string): Promise<ProjectEntry | null> {
  if (!/^[0-9a-f-]{36}$/i.test(projectId)) return null;
  const reg = await loadRegistry(dataDir);
  return reg.projects.find((p) => p.projectId === projectId) ?? null;
}

/** 등록 UUID 와 현재 실제 루트가 일치하는지 (이동·복사 감지) */
export async function verifyProjectRoot(projectId: string, root: string, dataDir?: string): Promise<boolean> {
  const p = await findProject(projectId, dataDir);
  return !!p && p.root === normalizeRoot(root);
}
