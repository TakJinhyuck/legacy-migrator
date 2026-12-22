/**
 * 전환 설계서 저장소.
 * - 현재 형식: workspace/projects/{projectId}/reports/{unitHash}/{revisionHash}/report.md + manifest.json
 *   프로젝트·원본 내용·생성 조건(revision)이 모두 같을 때만 캐시로 재사용한다(G04).
 * - 구형 형식: workspace/reports/{unitId}.md — 출처(프로젝트·원본 버전)를 알 수 없으므로 읽기 전용 "출처 미확인"으로만 보여 주고
 *   자동 재사용하지 않는다. saveReport/loadReport 는 구형 파일 열람·이전 호환용으로만 남긴다.
 */
import { createHash } from 'node:crypto';
import { readdir, readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { getUserDataDir } from '../paths';
import { writeTextAtomic } from '../store/json';
import { REPORT_SECTIONS } from './promptTemplate';

export interface StoredReport {
  unitId: string;
  markdown: string;
  /** ISO — 파일 수정 시각 */
  updatedAt: string;
  file: string;
  /** 프로젝트 범위 보고서일 때 */
  projectId?: string;
  revision?: string;
  /** 현재 원본·조건과 다른 과거 결과 (비교·열람만 가능) */
  stale?: boolean;
  /** 구형 workspace/reports — 출처 미확인 */
  legacy?: boolean;
  manifest?: ReportManifest;
}

/** 보고서가 어떤 입력으로 만들어졌는지 — 인증값·프롬프트 원문은 넣지 않는다 */
export interface ReportManifest {
  schemaVersion: 1;
  projectId: string;
  unitId: string;
  revision: string;
  createdAt: string;
  provider: string;
  mode: 'fit' | 'group';
  include: string[] | null;
  parserVersion: string;
  templateVersion: string;
  /** 분석에 쓴 원본 파일과 sha256 (include·조각 포함) */
  sources: Record<string, string>;
  /** 생성하는 동안 원본이 바뀌었으면 true — 이 보고서는 생성 시작 시점 스냅샷에만 연결된다 */
  sourceChangedDuringGeneration?: boolean;
}

export interface ReportScope {
  projectId: string;
  unitId: string;
  revision: string;
}

/** revision 입력 — 같은 입력이면 같은 해시 */
export interface RevisionInput {
  unitId: string;
  sources: Record<string, string>;
  include: string[] | null;
  provider: string;
  mode: 'fit' | 'group';
  parserVersion: string;
  templateVersion: string;
}

export function revisionHash(input: RevisionInput): string {
  const canon = {
    unitId: input.unitId,
    sources: Object.keys(input.sources)
      .sort()
      .map((k) => [k, input.sources[k]]),
    include: input.include ? [...input.include].sort() : null,
    provider: input.provider,
    mode: input.mode,
    parserVersion: input.parserVersion,
    templateVersion: input.templateVersion,
  };
  return createHash('sha256').update(JSON.stringify(canon)).digest('hex').slice(0, 24);
}

export function unitHash(unitId: string): string {
  return createHash('sha256').update(unitId).digest('hex').slice(0, 20);
}

export function scopedUnitDir(projectId: string, unitId: string, dataDir: string = getUserDataDir()): string {
  if (!/^[0-9a-f-]{36}$/i.test(projectId)) throw new Error('잘못된 projectId 입니다');
  return path.join(dataDir, 'workspace', 'projects', projectId, 'reports', unitHash(unitId));
}

export function scopedReportDir(scope: ReportScope, dataDir?: string): string {
  if (!/^[0-9a-f]{24}$/.test(scope.revision)) throw new Error('잘못된 revision 입니다');
  return path.join(scopedUnitDir(scope.projectId, scope.unitId, dataDir), scope.revision);
}

async function readScoped(dir: string, unitId: string): Promise<StoredReport | null> {
  const file = path.join(dir, 'report.md');
  try {
    const [markdown, st, manifestText] = await Promise.all([readFile(file, 'utf8'), stat(file), readFile(path.join(dir, 'manifest.json'), 'utf8')]);
    const manifest = JSON.parse(manifestText) as ReportManifest;
    if (manifest.unitId !== unitId) return null; // 해시 충돌·손상 방어
    return { unitId, markdown, updatedAt: st.mtime.toISOString(), file, projectId: manifest.projectId, revision: manifest.revision, manifest };
  } catch {
    return null;
  }
}

export async function loadScopedReport(scope: ReportScope, dataDir?: string): Promise<StoredReport | null> {
  return readScoped(scopedReportDir(scope, dataDir), scope.unitId);
}

export async function saveScopedReport(manifest: ReportManifest, markdown: string, dataDir?: string): Promise<StoredReport> {
  const dir = scopedReportDir({ projectId: manifest.projectId, unitId: manifest.unitId, revision: manifest.revision }, dataDir);
  await writeTextAtomic(path.join(dir, 'manifest.json'), JSON.stringify(manifest, null, 2));
  await writeTextAtomic(path.join(dir, 'report.md'), markdown);
  const loaded = await readScoped(dir, manifest.unitId);
  if (!loaded) throw new Error('설계서를 저장하지 못했습니다');
  return loaded;
}

/** 같은 프로젝트·단위의 다른 revision 결과 (최신 순) — 과거 결과 배지·비교용, 자동 재사용 금지 */
export async function listUnitRevisions(projectId: string, unitId: string, dataDir?: string): Promise<StoredReport[]> {
  const base = scopedUnitDir(projectId, unitId, dataDir);
  let names: string[] = [];
  try {
    names = (await readdir(base, { withFileTypes: true })).filter((e) => e.isDirectory() && /^[0-9a-f]{24}$/.test(e.name)).map((e) => e.name);
  } catch {
    return [];
  }
  const out: StoredReport[] = [];
  for (const n of names) {
    const r = await readScoped(path.join(base, n), unitId);
    if (r) out.push(r);
  }
  return out.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

/** 구형 workspace/reports/*.md — 출처 미확인 목록 (읽기 전용) */
export async function listLegacyReports(dataDir?: string): Promise<{ file: string; name: string; updatedAt: string }[]> {
  const dir = reportsDir(dataDir);
  try {
    const entries = (await readdir(dir, { withFileTypes: true })).filter((e) => e.isFile() && e.name.endsWith('.md'));
    const out = [];
    for (const e of entries) {
      const st = await stat(path.join(dir, e.name));
      out.push({ file: path.join(dir, e.name), name: e.name, updatedAt: st.mtime.toISOString() });
    }
    return out.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  } catch {
    return [];
  }
}

export function reportsDir(dataDir: string = getUserDataDir()): string {
  return path.join(dataDir, 'workspace', 'reports');
}

/** unitId → 안전한 파일명 (경로 구분자·Windows 금지 문자·한글 등은 _uXXXX_ 로 이스케이프) */
export function safeReportName(unitId: string): string {
  const name = Array.from(unitId)
    .map((ch) => (/[A-Za-z0-9._~-]/.test(ch) ? ch : `_u${ch.codePointAt(0)!.toString(16)}_`))
    .join('');
  return name.replace(/^\.+/, (m) => '_u2e_'.repeat(m.length)).slice(0, 180) || '_';
}

export function reportFile(unitId: string, dataDir?: string): string {
  return path.join(reportsDir(dataDir), `${safeReportName(unitId)}.md`);
}

/** 구형 보고서 열람 (출처 미확인 — 자동 재사용하지 않는다) */
export async function loadReport(unitId: string, dataDir?: string): Promise<StoredReport | null> {
  const file = reportFile(unitId, dataDir);
  try {
    const [markdown, st] = await Promise.all([readFile(file, 'utf8'), stat(file)]);
    return { unitId, markdown, updatedAt: st.mtime.toISOString(), file, legacy: true };
  } catch {
    return null;
  }
}

/** 구형 경로 저장 — 이전 호환·테스트용. 새 설계서는 saveScopedReport 를 쓴다 */
export async function saveReport(unitId: string, markdown: string, dataDir?: string): Promise<StoredReport> {
  const file = reportFile(unitId, dataDir);
  await writeTextAtomic(file, markdown);
  const st = await stat(file);
  return { unitId, markdown, updatedAt: st.mtime.toISOString(), file };
}

/** 모델이 문서 전체를 ```markdown 코드펜스로 감싼 경우 벗겨낸다. */
export function normalizeReport(text: string): string {
  let t = text.replace(/\r\n?/g, '\n').trim();
  const m = /^```(?:markdown|md)?\n([\s\S]*?)\n```$/i.exec(t);
  if (m && m[1].includes('## 1.')) t = m[1].trim();
  return t + '\n';
}

/** 5개 고정 섹션 중 빠진 제목 목록 */
export function missingSections(markdown: string): string[] {
  return REPORT_SECTIONS.filter((h) => !markdown.includes(h));
}
