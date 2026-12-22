/**
 * Phase 5 · 스냅샷과 증분 동기화.
 * - 사용자가 확정한 기준(원본·대상 해시, 마지막 생성 결과)과 현재 두 트리를 비교한다.
 * - 대상만 바뀐 파일은 개발자 수정으로 보존한다. 원본 삭제·이름 변경은 후보만 표시하고 대상 자동 삭제는 하지 않는다.
 * - 공통 SQL 조각 변경은 include 하는 SQL → 호출 API·배치까지 영향 목록에 포함한다.
 */
import { createHash } from 'node:crypto';
import type { Inventory } from './inventory';

export interface Snapshot {
  snapshotId: string;
  role: Inventory['role'];
  rootName: string;
  takenAt: string;
  manifestHash: string;
  files: Record<string, string>;
  items: Record<string, string>;
  deps: Record<string, string[]>;
}

export function takeSnapshot(inv: Inventory, takenAt = new Date().toISOString()): Snapshot {
  const files = Object.fromEntries(inv.files.filter((f) => f.sha256).map((f) => [f.path, f.sha256!]));
  const items = Object.fromEntries(inv.items.map((i) => [i.stableId, i.sourceHash]));
  const deps = Object.fromEntries(inv.items.filter((i) => i.dependencies.length).map((i) => [i.stableId, [...i.dependencies]]));
  const snapshotId = createHash('sha256').update(JSON.stringify({ r: inv.role, m: inv.manifestHash, items })).digest('hex').slice(0, 20);
  return { snapshotId, role: inv.role, rootName: inv.rootName, takenAt, manifestHash: inv.manifestHash, files, items, deps };
}

export type FileSyncState = 'unchanged' | 'source-changed' | 'target-changed' | 'both-changed' | 'source-added' | 'source-deleted' | 'source-renamed' | 'target-added' | 'target-deleted';

export interface FileSync {
  path: string;
  side: 'source' | 'target';
  state: FileSyncState;
  action: string;
  renamedTo?: string;
}

export interface ItemImpact {
  stableId: string;
  reason: 'changed' | 'dependency-changed' | 'deleted' | 'added';
  via?: string;
}

export interface SyncResult {
  baseline: { source: string; target: string | null };
  current: { source: string; target: string | null };
  files: FileSync[];
  /** 재생성·재검증이 필요한 원본 항목 (전이 의존 포함) */
  revalidate: ItemImpact[];
  /** 개발자 수정으로 보존할 대상 파일 */
  preservedTargetEdits: string[];
  /** 양쪽 변경 — 수동 결정 */
  conflicts: { sourceItem: string; targetPath: string; reason: string }[];
  /** 자동 삭제는 항상 0 */
  autoDeletes: 0;
  summary: Record<FileSyncState, number>;
}

function diffFiles(base: Record<string, string>, cur: Record<string, string>): { changed: string[]; added: string[]; deleted: string[]; renamed: Map<string, string> } {
  const changed: string[] = [];
  const added: string[] = [];
  const deleted: string[] = [];
  for (const [p, h] of Object.entries(cur)) {
    if (!(p in base)) added.push(p);
    else if (base[p] !== h) changed.push(p);
  }
  for (const p of Object.keys(base)) if (!(p in cur)) deleted.push(p);
  // 같은 내용이 다른 경로로 나타나면 이름 변경 후보
  const renamed = new Map<string, string>();
  for (const d of deleted) {
    const to = added.find((a) => cur[a] === base[d] && ![...renamed.values()].includes(a));
    if (to) renamed.set(d, to);
  }
  return { changed: changed.sort(), added: added.sort(), deleted: deleted.sort(), renamed };
}

/** 역의존 그래프로 영향 전파 (dependency → dependents) */
export function impactOf(changedIds: string[], deps: Record<string, string[]>): ItemImpact[] {
  const reverse = new Map<string, string[]>();
  for (const [id, ds] of Object.entries(deps)) for (const d of ds) reverse.set(d, [...(reverse.get(d) ?? []), id]);
  const out = new Map<string, ItemImpact>();
  for (const id of changedIds) out.set(id, { stableId: id, reason: 'changed' });
  const queue = [...changedIds];
  while (queue.length) {
    const cur = queue.shift()!;
    for (const dep of reverse.get(cur) ?? []) {
      if (out.has(dep)) continue;
      out.set(dep, { stableId: dep, reason: 'dependency-changed', via: cur });
      queue.push(dep);
    }
  }
  return [...out.values()].sort((a, b) => a.stableId.localeCompare(b.stableId));
}

export interface SyncInput {
  baseline: { source: Snapshot; target: Snapshot | null; /** 마지막 생성 결과(대상 경로 → 해시) */ generated?: Record<string, string> };
  current: { source: Snapshot; target: Snapshot | null };
  /** 원본 항목 → 대상 파일 (대장 targetRefs) */
  targetRefs?: Record<string, string[]>;
}

export function compareSync(input: SyncInput): SyncResult {
  const { baseline, current } = input;
  const files: FileSync[] = [];
  const s = diffFiles(baseline.source.files, current.source.files);
  const t = baseline.target && current.target ? diffFiles(baseline.target.files, current.target.files) : { changed: [], added: [], deleted: [], renamed: new Map<string, string>() };
  const targetChanged = new Set(t.changed);
  for (const p of s.changed) files.push({ path: p, side: 'source', state: 'source-changed', action: '변경안 재생성 · 연결된 호출자·SQL·테스트 재검증' });
  for (const p of s.deleted) {
    const to = s.renamed.get(p);
    files.push(to ? { path: p, side: 'source', state: 'source-renamed', action: '이동 후보 표시 — 대상 자동 변경 없음', renamedTo: to } : { path: p, side: 'source', state: 'source-deleted', action: '삭제 후보만 표시 — 대상 자동 삭제 금지' });
  }
  for (const p of s.added) if (![...s.renamed.values()].includes(p)) files.push({ path: p, side: 'source', state: 'source-added', action: '신규 원본 — 미매핑으로 대장에 추가' });
  const preserved: string[] = [];
  for (const p of t.changed) {
    files.push({ path: p, side: 'target', state: 'target-changed', action: '개발자 수정으로 보존 · 기준 동작과 다시 대조' });
    preserved.push(p);
  }
  // 생성본과 현재 대상이 다르면(대상 파일을 직접 고침) 덮어쓰지 않는다
  for (const [p, h] of Object.entries(baseline.generated ?? {})) {
    const cur = current.target?.files[p];
    if (cur && cur !== h && !preserved.includes(p)) preserved.push(p);
  }
  for (const p of t.added) files.push({ path: p, side: 'target', state: 'target-added', action: '대상에만 있는 신규 파일 — 독립 목록' });
  for (const p of t.deleted) files.push({ path: p, side: 'target', state: 'target-deleted', action: '대상에서 삭제됨 — 의도 확인' });

  const changedItems = Object.entries(current.source.items).filter(([id, h]) => baseline.source.items[id] !== undefined && baseline.source.items[id] !== h).map(([id]) => id);
  const deletedItems = Object.keys(baseline.source.items).filter((id) => !(id in current.source.items));
  const revalidate = [...impactOf(changedItems, current.source.deps), ...deletedItems.map((id) => ({ stableId: id, reason: 'deleted' as const }))];
  const conflicts: SyncResult['conflicts'] = [];
  for (const imp of revalidate) {
    for (const tp of input.targetRefs?.[imp.stableId] ?? []) {
      if (targetChanged.has(tp) || preserved.includes(tp)) conflicts.push({ sourceItem: imp.stableId, targetPath: tp, reason: '원본과 대상이 모두 바뀜 — 겹치는 수정은 수동 결정 (텍스트 3방향 병합을 강제하지 않음)' });
    }
  }
  for (const c of conflicts) {
    const f = files.find((x) => x.side === 'target' && x.path === c.targetPath);
    if (f) {
      f.state = 'both-changed';
      f.action = '양쪽 변경 — 기준·원본·대상 차이 3개를 보여 주고 수동 결정';
    }
  }
  const summary = Object.fromEntries((['unchanged', 'source-changed', 'target-changed', 'both-changed', 'source-added', 'source-deleted', 'source-renamed', 'target-added', 'target-deleted'] as FileSyncState[]).map((k) => [k, files.filter((f) => f.state === k).length])) as Record<FileSyncState, number>;
  summary.unchanged = Object.keys(current.source.files).filter((p) => baseline.source.files[p] === current.source.files[p]).length;
  return {
    baseline: { source: baseline.source.snapshotId, target: baseline.target?.snapshotId ?? null },
    current: { source: current.source.snapshotId, target: current.target?.snapshotId ?? null },
    files,
    revalidate,
    preservedTargetEdits: preserved.sort(),
    conflicts,
    autoDeletes: 0,
    summary,
  };
}
