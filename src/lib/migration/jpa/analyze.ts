/**
 * Phase 4 · 입력 처리와 계획 저장/내보내기.
 * - XML 단독·복수 업로드와 기존 폴더 스캔 결과를 같은 계획기로 처리한다 (Phase 5 전체 이관기의 부분 실행).
 * - 파일마다 따로 처리해 깨진 XML 이 정상 파일의 결과를 취소하지 않는다.
 * - 외부 엔티티·DTD 는 읽지 않는다. 사용자 입력 XML·DDL·Java 를 실행하지 않는다.
 */
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { getUserDataDir } from '../../paths';
import { decodeSource, PARSER_VERSION } from '../../scanner';
import { DEFAULT_SCANNER_CONFIG, type ScannerConfig } from '../../scanner/config';
import { parseJavaFile } from '../../scanner/java';
import { buildStatements, parseMapperFile, type ParsedMapper } from '../../scanner/mybatis';
import type { JavaClass, ScanResult } from '../../scanner/types';
import { readJsonOrNull, writeJsonAtomic } from '../../store/json';
import { buildZip } from '../zip';
import { parseDdl, type DdlTable } from './ddl';
import { buildJpaPlan, planInputHash, type ExistingEntity, type JpaPlan, type JpaPlanInput, type JpaStatementInput, type JpaTarget, type ManualTableMapping } from './planner';
import { renderPlanFiles, type GeneratedFile } from './render';

export type UploadRole = 'auto' | 'mapper' | 'targetDdl' | 'sourceDdl' | 'java';

export interface UploadFile {
  name: string;
  /** UTF-8 문자열 또는 base64 (encoding='base64') */
  content: string;
  encoding?: 'utf8' | 'base64';
  role?: UploadRole;
}

export interface FileResult {
  name: string;
  role: Exclude<UploadRole, 'auto'> | 'ignored';
  status: 'ok' | 'error' | 'ignored';
  message?: string;
}

export interface JpaAnalysis {
  analysisId: string;
  input: Omit<JpaPlanInput, 'target'>;
  files: FileResult[];
  warnings: string[];
}

/** 업로드 파일명 검증: 경로 구분자·상위 이동·제어 문자·과도한 길이 차단 */
export function sanitizeUploadName(name: string): string {
  if (typeof name !== 'string' || !name || name.length > 200 || /[\x00-\x1f]/.test(name)) throw new Error(`허용되지 않는 파일명입니다: ${String(name).slice(0, 40)}`);
  if (/[\\/]/.test(name) || name === '.' || name === '..' || /^[A-Za-z]:/.test(name)) throw new Error(`파일명에 경로를 포함할 수 없습니다: ${name}`);
  return name;
}

/** Java 소스에서 기존 @Entity 를 읽는다 (실행하지 않음) */
export function readExistingEntities(file: string, src: string): ExistingEntity[] {
  if (!/@Entity\b/.test(src)) return [];
  const cls = /\bclass\s+(\w+)/.exec(src)?.[1];
  if (!cls) return [];
  const table = /@Table\s*\(\s*(?:name\s*=\s*)?"([^"]+)"/.exec(src)?.[1] ?? cls.toUpperCase();
  const columns = [...src.matchAll(/@Column\s*\(\s*(?:name\s*=\s*)?"([^"]+)"/g)].map((m) => m[1].toUpperCase());
  const idType = /@Id[\s\S]*?private\s+([\w<>]+)\s+\w+\s*;/.exec(src)?.[1];
  return [{ className: cls, table: table.toUpperCase(), file, columns, ...(idType ? { idType } : {}) }];
}

function classifyUpload(name: string, text: string, role: UploadRole): Exclude<UploadRole, 'auto'> | 'ignored' {
  if (role !== 'auto') return role;
  if (/\.xml$/i.test(name)) return 'mapper';
  if (/\.java$/i.test(name)) return 'java';
  if (/\.sql$/i.test(name) || /\bCREATE\s+TABLE\b/i.test(text)) return /\bVARCHAR2\b|\bNUMBER\s*\(/i.test(text) ? 'sourceDdl' : 'targetDdl';
  return 'ignored';
}

/** Mapper 인터페이스 메서드 반환형 (namespace.id → 반환형) */
function callerReturnTypes(classes: JavaClass[], namespaces: Set<string>): Map<string, string> {
  const out = new Map<string, string>();
  for (const c of classes) {
    if (!c.isInterface) continue;
    const ns = namespaces.has(c.fqcn) ? c.fqcn : [...namespaces].find((n) => n.endsWith(`.${c.name}`) || n === c.name);
    if (!ns) continue;
    for (const m of c.methods) out.set(`${ns}.${m.name}`, m.returnType);
  }
  return out;
}

function stmtInputs(statements: ScanResult['statements'], classes: JavaClass[], callers: Map<string, string[]>): JpaStatementInput[] {
  const rt = callerReturnTypes(classes, new Set(statements.map((s) => s.namespace)));
  return statements.map((s) => ({
    uid: s.uid ?? s.key,
    key: s.key,
    namespace: s.namespace,
    id: s.id,
    kind: s.kind,
    file: s.file,
    line: s.line,
    sql: s.sql,
    ...(s.resultType ? { resultType: s.resultType } : {}),
    ...(s.resultMap ? { resultMap: s.resultMap.includes('.') ? s.resultMap : `${s.namespace}.${s.resultMap}` } : {}),
    unresolvedIncludes: s.unresolvedIncludes,
    dynamicTags: s.dynamic.if + s.dynamic.choose + s.dynamic.foreach + s.dynamic.trim,
    callable: s.callable,
    ...(s.databaseId ? { databaseId: s.databaseId } : {}),
    variant: s.variant ?? 'active',
    ...(s.variantReason ? { variantReason: s.variantReason } : {}),
    hasSelectKey: !!s.selectKey,
    callers: callers.get(s.uid ?? s.key) ?? [],
    ...(rt.get(s.key) ? { callerReturnType: rt.get(s.key) } : {}),
  }));
}

/** 업로드 파일 분석 — 각 파일을 독립 처리한다 */
export function analyzeUploads(uploads: UploadFile[], cfg: ScannerConfig = DEFAULT_SCANNER_CONFIG, sourceDatabaseId: string | null = 'oracle'): JpaAnalysis {
  const files: FileResult[] = [];
  const warnings: string[] = [];
  const mappers: ParsedMapper[] = [];
  const targetDdl: DdlTable[] = [];
  const sourceDdl: DdlTable[] = [];
  const classes: JavaClass[] = [];
  const existingEntities: ExistingEntity[] = [];
  const seen = new Set<string>();
  for (const u of uploads) {
    let name: string;
    try {
      name = sanitizeUploadName(u.name);
    } catch (e) {
      files.push({ name: String(u.name).slice(0, 80), role: 'ignored', status: 'error', message: (e as Error).message });
      continue;
    }
    if (seen.has(name)) {
      files.push({ name, role: 'ignored', status: 'error', message: '같은 이름의 파일이 이미 있습니다' });
      continue;
    }
    seen.add(name);
    const text = decodeSource(u.encoding === 'base64' ? Buffer.from(u.content, 'base64') : Buffer.from(u.content, 'utf8'));
    const role = classifyUpload(name, text, u.role ?? 'auto');
    try {
      if (role === 'mapper') {
        if (/<!ENTITY\b/i.test(text)) warnings.push(`${name}: <!ENTITY> 선언을 발견했습니다 — 외부·내부 엔티티는 펼치지 않습니다(차단)`);
        const r = parseMapperFile(name, text);
        if (!r.ok) {
          files.push({ name, role, status: 'error', message: r.reason });
          continue;
        }
        mappers.push(r.mapper);
        files.push({ name, role, status: 'ok' });
      } else if (role === 'targetDdl' || role === 'sourceDdl') {
        const d = parseDdl(text, name, role === 'sourceDdl' ? 'oracle' : 'mysql');
        warnings.push(...d.warnings);
        (role === 'targetDdl' ? targetDdl : sourceDdl).push(...d.tables);
        files.push({ name, role, status: d.tables.length ? 'ok' : 'error', message: d.tables.length ? `테이블 ${d.tables.length}개` : 'CREATE TABLE 을 찾지 못했습니다' });
      } else if (role === 'java') {
        classes.push(...parseJavaFile(name, text).map((c) => ({ ...c, module: '' })));
        existingEntities.push(...readExistingEntities(name, text));
        files.push({ name, role, status: 'ok' });
      } else files.push({ name, role: 'ignored', status: 'ignored', message: '지원하지 않는 형식' });
    } catch (e) {
      files.push({ name, role, status: 'error', message: (e as Error).message });
    }
  }
  const built = buildStatements(mappers, cfg, { databaseId: sourceDatabaseId });
  for (const c of built.fragmentConflicts) warnings.push(`sql 조각 충돌: ${c}`);
  const input: Omit<JpaPlanInput, 'target'> = {
    statements: stmtInputs(built.statements, classes, new Map()),
    targetDdl,
    sourceDdl,
    existingEntities,
    resultMaps: built.resultMaps.map((r) => ({ key: r.key, mappings: r.mappings })),
  };
  const analysisId = createHash('sha256').update(JSON.stringify({ PARSER_VERSION, input })).digest('hex').slice(0, 20);
  return { analysisId, input, files, warnings };
}

/** 기존 스캔 결과 + DDL 로 입력을 만든다 (SQL 별 API 역참조 포함) */
export function inputFromScan(scan: ScanResult, ddl: { targetDdl: DdlTable[]; sourceDdl: DdlTable[] }, existingEntities: ExistingEntity[] = []): Omit<JpaPlanInput, 'target'> {
  const callers = new Map<string, string[]>();
  for (const a of scan.apis) for (const u of a.statements) callers.set(u, [...(callers.get(u) ?? []), `${a.title}`]);
  return {
    statements: stmtInputs(scan.statements, scan.classes, callers),
    targetDdl: ddl.targetDdl,
    sourceDdl: ddl.sourceDdl,
    existingEntities,
    resultMaps: scan.resultMaps.map((r) => ({ key: r.key, mappings: r.mappings })),
  };
}

export interface StoredPlan {
  plan: JpaPlan;
  manualMappings?: ManualTableMapping[];
  files: GeneratedFile[];
  analysisId: string;
  createdAt: string;
}

const jpaDir = (dataDir = getUserDataDir()) => path.join(dataDir, 'workspace', 'jpa');

export async function saveAnalysis(a: JpaAnalysis, dataDir?: string): Promise<void> {
  await writeJsonAtomic(path.join(jpaDir(dataDir), 'analyses', `${a.analysisId}.json`), a);
  // 가장 최근 분석 = "현재 입력". 예전 계획을 내보낼 때 이것과 비교해 409 를 판정한다.
  await writeJsonAtomic(path.join(jpaDir(dataDir), 'latest.json'), { analysisId: a.analysisId, at: new Date().toISOString() });
}

export async function loadLatestAnalysis(dataDir?: string): Promise<JpaAnalysis | null> {
  const l = await readJsonOrNull<{ analysisId: string }>(path.join(jpaDir(dataDir), 'latest.json'));
  return l ? loadAnalysis(l.analysisId, dataDir) : null;
}

/** 기존 폴더 스캔 결과 + 업로드한 DDL·Entity 로 분석한다 (스캔은 읽기 전용) */
export function analyzeScan(scan: ScanResult, uploads: UploadFile[]): JpaAnalysis {
  const extra = analyzeUploads(uploads.filter((u) => !/\.xml$/i.test(u.name)));
  const input = inputFromScan(scan, { targetDdl: extra.input.targetDdl, sourceDdl: extra.input.sourceDdl }, extra.input.existingEntities ?? []);
  const analysisId = createHash('sha256').update(JSON.stringify({ PARSER_VERSION, scan: scan.manifestHash ?? scan.scannedAt, input })).digest('hex').slice(0, 20);
  return { analysisId, input, files: extra.files, warnings: extra.warnings };
}

export async function loadAnalysis(analysisId: string, dataDir?: string): Promise<JpaAnalysis | null> {
  if (!/^[0-9a-f]{20}$/.test(analysisId)) return null;
  return readJsonOrNull<JpaAnalysis>(path.join(jpaDir(dataDir), 'analyses', `${analysisId}.json`));
}

export function makePlan(analysis: Pick<JpaAnalysis, 'analysisId' | 'input'>, target: JpaTarget, manualMappings?: ManualTableMapping[]): StoredPlan {
  const input: JpaPlanInput = { ...analysis.input, target, ...(manualMappings?.length ? { manualMappings } : {}) };
  const plan = buildJpaPlan(input);
  const sources = Object.fromEntries(
    [...new Set([...input.statements.map((s) => s.file), ...input.targetDdl.map((t) => t.file), ...input.sourceDdl.map((t) => t.file)])].sort().map((f) => [f, 'input']),
  );
  return { plan, files: renderPlanFiles(plan, sources), ...(manualMappings?.length ? { manualMappings } : {}), analysisId: analysis.analysisId, createdAt: new Date().toISOString() };
}

export async function savePlan(p: StoredPlan, dataDir?: string): Promise<void> {
  await writeJsonAtomic(path.join(jpaDir(dataDir), 'plans', `${p.plan.planId}.json`), p);
}

export async function loadPlan(planId: string, dataDir?: string): Promise<StoredPlan | null> {
  if (!/^[0-9a-f]{20}$/.test(planId)) return null;
  return readJsonOrNull<StoredPlan>(path.join(jpaDir(dataDir), 'plans', `${planId}.json`));
}

export class StalePlanError extends Error {
  readonly status = 409;
  constructor(message: string) {
    super(message);
    this.name = 'StalePlanError';
  }
}

/**
 * 선택한 파일을 내보낸다. 입력이 바뀌었으면(현재 입력 해시 ≠ 계획 입력 해시) 409.
 * 필요한 Entity·키 클래스가 빠지면 자동 포함한다. 결과는 사용자 데이터 홈 generated/{runId}/ 에만 쓴다.
 */
export async function exportPlan(stored: StoredPlan, currentInput: JpaPlanInput, selectedIds: string[] | null, dataDir?: string): Promise<{ runId: string; dir: string; zip: Buffer; files: string[] }> {
  const currentHash = planInputHash(currentInput);
  if (currentHash !== stored.plan.inputHash) throw new StalePlanError('입력(XML·DDL·매핑·대상 설정)이 계획 이후 바뀌었습니다. 다시 분석·계획한 뒤 내보내 주세요.');
  const byId = new Map(stored.files.map((f) => [f.id, f]));
  const want = new Set(selectedIds ?? stored.files.map((f) => f.id));
  for (const id of [...want]) for (const d of byId.get(id)?.dependsOn ?? []) want.add(d);
  for (const id of ['mapping', 'review', 'manifest']) want.add(id);
  const chosen = stored.files.filter((f) => want.has(f.id));
  const runId = `${new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14)}-${randomUUID().slice(0, 8)}`;
  const dir = path.join(dataDir ?? getUserDataDir(), 'generated', runId);
  for (const f of chosen) {
    const abs = path.join(dir, f.path);
    if (!abs.startsWith(dir + path.sep)) throw new Error(`경로 이탈: ${f.path}`);
    await mkdir(path.dirname(abs), { recursive: true });
    await writeFile(abs, f.content, 'utf8');
  }
  const zip = buildZip(chosen.map((f) => ({ path: f.path, content: f.content })));
  await writeFile(path.join(dir, 'jpa-export.zip'), zip);
  return { runId, dir, zip, files: chosen.map((f) => f.path) };
}
