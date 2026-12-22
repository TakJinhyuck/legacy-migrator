/**
 * 이관 API 의 폴더 입력 검증. 등록된 루트로만 다루며 URL·셸 명령은 받지 않는다. 폴더는 읽기 전용으로 사용한다.
 */
import { stat } from 'node:fs/promises';
import path from 'node:path';
import { PathInputError, resolveScanRoot } from '../../paths';
import { ensureProject, type ProjectRole } from '../projects';
import { fixtureStandards } from '../standards';
import { InputError } from './validate';

export async function resolveRoot(input: unknown, role: ProjectRole): Promise<{ root: string; projectId: string }> {
  if (typeof input !== 'string' || !input.trim()) throw new InputError('폴더 경로가 필요합니다.');
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(input.trim()) || /[|;&`$<>]/.test(input)) throw new InputError('URL·명령은 입력할 수 없습니다. 로컬 폴더 경로만 입력해 주세요.');
  let root: string;
  try {
    root = resolveScanRoot(input);
  } catch (e) {
    if (e instanceof PathInputError) throw new InputError(e.message);
    throw e;
  }
  const st = await stat(root).catch(() => null);
  if (!st?.isDirectory()) throw new InputError(`폴더를 찾을 수 없습니다: ${root}`);
  const p = await ensureProject(root, role, undefined, path.basename(root));
  return { root, projectId: p.projectId };
}

/** 표준 입력: 합성 fixture ID 또는 등록할 폴더 */
export async function resolveStandard(input: { standardId?: unknown; root?: unknown }): Promise<{ standardId: string; label: string; kind: 'fixture' | 'registered'; root: string }> {
  if (typeof input.standardId === 'string' && input.standardId) {
    const f = fixtureStandards().find((s) => s.standardId === input.standardId);
    if (f) return f;
  }
  const r = await resolveRoot(input.root, 'reference');
  return { standardId: `ref-${r.projectId.slice(0, 8)}`, label: `등록 표준 ${path.basename(r.root)}`, kind: 'registered', root: r.root };
}
