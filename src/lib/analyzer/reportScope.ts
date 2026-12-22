/**
 * 설계서 캐시 범위 계산 (G04).
 * 프로젝트(등록 UUID + 실제 루트), 분석에 쓴 원본 파일 내용(include·조각·resultMap 포함), 소스 범위 선택,
 * 연결 방식, 생성 모드, 파서·템플릿 버전으로 revision 을 만든다. 인증값은 포함하지 않는다.
 */
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { ensureProject } from '../migration/projects';
import { PARSER_VERSION } from '../scanner';
import type { ScannerConfig } from '../scanner/config';
import type { ScanResult } from '../scanner/types';
import { collectContextFiles } from './promptBuilder';
import { REPORT_SECTIONS } from './promptTemplate';
import { listUnitRevisions, loadReport, loadScopedReport, revisionHash, type ReportScope, type StoredReport } from './reportStore';
import { findUnit, flattenChain, type ResolvedUnit } from './units';

/** 설계서 템플릿·Mock 규칙 버전 — 바뀌면 과거 결과는 자동 재사용하지 않는다 */
export const TEMPLATE_VERSION = `report-${createHash('sha256').update(REPORT_SECTIONS.join('|')).digest('hex').slice(0, 8)}+mock-2`;

export class SourceChangedError extends Error {
  readonly code = 'SOURCE_CHANGED';
  constructor(public files: string[]) {
    super(`스캔 이후 원본이 바뀌었습니다: ${files.slice(0, 5).join(', ')}${files.length > 5 ? ` 외 ${files.length - 5}개` : ''}. 다시 스캔한 뒤 요청해 주세요.`);
    this.name = 'SourceChangedError';
  }
}

export class ScanOutdatedError extends Error {
  readonly code = 'SCAN_OUTDATED';
  constructor() {
    super('이전 버전 형식의 스캔 결과입니다(원본 해시 없음). 열람만 가능하며, 설계서를 만들려면 다시 스캔해 주세요.');
    this.name = 'ScanOutdatedError';
  }
}

/** 단위 분석에 영향을 주는 원본 파일 (호출 체인, SQL 모든 출처, include 조각, resultMap) */
export function unitSourceFiles(scan: ScanResult, unit: ResolvedUnit): string[] {
  const files = new Set<string>();
  for (const { node } of flattenChain(unit.chain)) if (node.file) files.add(node.file);
  for (const st of unit.statements) {
    files.add(st.file);
    for (const s of st.sources ?? []) files.add(s.file);
    for (const inc of st.includes) {
      const frag = scan.sqlFragments.find((f) => f.key === inc);
      if (frag) files.add(frag.file);
    }
  }
  for (const rm of unit.resultMaps) files.add(rm.file);
  return [...files].sort();
}

/** 루트 밖 접근을 막고 파일 전체의 sha256 을 계산한다 (없으면 MISSING) */
export async function hashFiles(root: string, files: string[]): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const rel of files) {
    const abs = path.resolve(root, rel);
    const check = path.relative(root, abs);
    if (check.startsWith('..') || path.isAbsolute(check)) {
      out[rel] = 'OUTSIDE_ROOT';
      continue;
    }
    try {
      out[rel] = createHash('sha256').update(await readFile(abs)).digest('hex');
    } catch {
      out[rel] = 'MISSING';
    }
  }
  return out;
}

export function changedFiles(scan: ScanResult, current: Record<string, string>): string[] {
  return Object.keys(current).filter((f) => scan.fileHashes?.[f] !== current[f]);
}

export interface ResolvedScope {
  scope: ReportScope;
  sources: Record<string, string>;
  provider: string;
  mode: 'fit' | 'group';
  include: string[] | null;
}

export async function resolveReportScope(args: {
  scan: ScanResult;
  unitId: string;
  include?: string[];
  mode?: 'fit' | 'group';
  provider: string;
  dataDir?: string;
  scannerConfig?: ScannerConfig;
}): Promise<ResolvedScope> {
  const { scan, unitId } = args;
  if (!scan.fileHashes) throw new ScanOutdatedError();
  const unit = findUnit(scan, unitId, args.scannerConfig);
  if (!unit) throw new Error(`분석 대상을 찾을 수 없습니다: ${unitId}`);
  const sources = await hashFiles(scan.root, unitSourceFiles(scan, unit));
  const changed = changedFiles(scan, sources);
  if (changed.length) throw new SourceChangedError(changed);
  const project = await ensureProject(scan.root, 'legacy', args.dataDir);
  const mode = args.mode === 'group' ? 'group' : 'fit';
  // 전체 소스 조각을 고른 경우는 "선택 없음"과 같은 범위로 본다 (화면 기본값과 저장 키 일치)
  let include = args.include ? [...new Set(args.include)].sort() : null;
  if (include) {
    const all = (await collectContextFiles(scan, unit)).map((c) => c.id).sort();
    if (all.length === include.length && all.every((id, i) => id === include![i])) include = null;
  }
  const revision = revisionHash({
    unitId,
    sources,
    include,
    provider: args.provider,
    mode,
    parserVersion: scan.parserVersion ?? PARSER_VERSION,
    templateVersion: TEMPLATE_VERSION,
  });
  return { scope: { projectId: project.projectId, unitId, revision }, sources, provider: args.provider, mode, include };
}

export interface ReportLookup {
  /** 현재 원본·조건과 정확히 일치하는 설계서 */
  current: StoredReport | null;
  /** 같은 프로젝트·단위의 다른 조건/원본 버전 결과 (자동 재사용 금지, 비교·열람용) */
  history: StoredReport[];
  /** 구형 workspace/reports 의 같은 단위 파일 — 출처 미확인 */
  legacy: StoredReport | null;
  /** 범위를 계산하지 못한 이유 (구형 스캔·원본 변경 등) */
  blocked?: { code: string; message: string };
}

/** 화면 표시용 조회 — AI 를 호출하지 않는다 */
export async function lookupReports(scan: ScanResult, unitId: string, provider: string, dataDir?: string, scannerConfig?: ScannerConfig): Promise<ReportLookup> {
  const legacy = await loadReport(unitId, dataDir);
  let resolved: ResolvedScope;
  try {
    resolved = await resolveReportScope({ scan, unitId, provider, mode: 'fit', dataDir, scannerConfig });
  } catch (e) {
    const code = (e as { code?: string }).code ?? 'ERROR';
    return { current: null, history: [], legacy, blocked: { code, message: (e as Error).message } };
  }
  // AI 미연결(none)은 생성할 수 없으므로 같은 원본·범위로 다른 연결 방식이 만든 설계서를 열람용으로 보여 준다
  const providers = provider === 'none' ? ['agent', 'mock'] : [provider];
  let current: StoredReport | null = null;
  for (const p of providers) {
    for (const mode of ['fit', 'group'] as const) {
      if (current) break;
      const r = p === provider && mode === 'fit' ? resolved : await resolveReportScope({ scan, unitId, provider: p, mode, dataDir, scannerConfig });
      current = await loadScopedReport(r.scope, dataDir);
    }
  }
  const history = (await listUnitRevisions(resolved.scope.projectId, unitId, dataDir))
    .filter((r) => r.revision !== current?.revision)
    .map((r) => ({ ...r, stale: true }));
  return { current, history, legacy };
}
