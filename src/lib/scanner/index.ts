/**
 * 정적 스캐너 진입점 (AI 호출 없음).
 * 레거시 폴더는 읽기 전용으로만 접근한다: 이 모듈은 readdir/stat/readFile 만 사용한다.
 */
import { createHash } from 'node:crypto';
import { readdir, readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { toPosixRelative } from '../paths';
import { loadScannerConfig, type ScannerConfig } from './config';
import { parseJavaFile } from './java';
import { linkProject } from './linker';
import { buildStatements, parseMapperFile, type ParsedMapper } from './mybatis';
import type { JavaClass, ScanResult, SkippedFile } from './types';

export * from './types';
export { loadScannerConfig, type ScannerConfig } from './config';

export class ScanError extends Error {
  constructor(
    public code: 'NOT_FOUND' | 'NOT_DIRECTORY' | 'NO_ACCESS' | 'EMPTY',
    message: string,
  ) {
    super(message);
    this.name = 'ScanError';
  }
}

/** UTF-8 우선, 실패 시 EUC-KR(MS949) 로 디코딩. BOM 제거. */
export function decodeSource(buf: Buffer): string {
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(buf);
  } catch {
    try {
      text = new TextDecoder('euc-kr').decode(buf);
    } catch {
      text = buf.toString('latin1');
    }
  }
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  return text.replace(/\r\n?/g, '\n');
}

export async function readSource(absPath: string): Promise<string> {
  return decodeSource(await readFile(absPath));
}

/** 스캐너 규칙 버전 — 캐시·보고서 재사용 판단(revisionHash)에 포함된다 */
export const PARSER_VERSION = 'scanner-2.0.0';

const BUILD_FILES = /^(pom\.xml|build\.gradle|build\.gradle\.kts|build\.xml)$/i;

interface WalkResult {
  files: string[];
  /** 빌드 파일이 있는 폴더 (루트 기준 POSIX 상대 경로, 루트는 '') */
  moduleDirs: string[];
}

async function walk(root: string, cfg: ScannerConfig, skipped: SkippedFile[]): Promise<WalkResult> {
  const out: string[] = [];
  const moduleDirs = new Set<string>();
  const exclude = new Set(cfg.excludeDirs.map((d) => d.toLowerCase()));
  const stack = [root];
  while (stack.length) {
    const dir = stack.pop()!;
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      skipped.push({ file: toPosixRelative(root, dir) || '.', reason: '폴더를 읽을 수 없습니다(권한)' });
      continue;
    }
    for (const e of entries) {
      if (e.isSymbolicLink()) continue;
      const full = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (!exclude.has(e.name.toLowerCase())) stack.push(full);
      } else if (e.isFile()) {
        if (/\.(java|xml)$/i.test(e.name)) out.push(full);
        if (BUILD_FILES.test(e.name)) moduleDirs.add(toPosixRelative(root, dir));
      }
    }
  }
  return { files: out.sort(), moduleDirs: [...moduleDirs].sort() };
}

/** 파일이 속한 가장 가까운 하위 모듈 (루트 빌드 파일만 있으면 '') */
export function moduleResolver(moduleDirs: string[]): (file: string) => string {
  const dirs = moduleDirs.filter((d) => d !== '').sort((a, b) => b.length - a.length);
  return (file: string) => dirs.find((d) => file === d || file.startsWith(`${d}/`)) ?? '';
}

/**
 * MyBatis databaseIdProvider 설정에서 원본 실행 DB 의 databaseId 를 찾는다.
 * 예) <databaseIdProvider type="DB_VENDOR"><property name="Oracle" value="oracle"/></databaseIdProvider>
 * Spring XML 의 VendorDatabaseIdProvider Bean 도 같은 방식으로 읽는다.
 */
export function detectDatabaseId(xmlSources: { file: string; src: string }[], vendorHint = 'Oracle'): { databaseId: string | null; evidence?: string } {
  for (const { file, src } of xmlSources) {
    if (!/databaseIdProvider|VendorDatabaseIdProvider/.test(src)) continue;
    // <property name="Oracle" value="oracle"/> 또는 Spring <prop key="Oracle">oracle</prop>
    const re = /<(property|prop)\b([^>]*?)(\/?)>(?:([^<]*)<\/prop>)?/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(src))) {
      const attrs = Object.fromEntries([...m[2].matchAll(/([\w:-]+)\s*=\s*"([^"]*)"/g)].map((a) => [a[1], a[2]]));
      const name = attrs.name ?? attrs.key ?? '';
      const value = (attrs.value ?? m[4] ?? '').trim();
      if (name.toLowerCase().includes(vendorHint.toLowerCase()) && value) {
        return { databaseId: value, evidence: `${file}: ${name} → ${value}` };
      }
    }
  }
  return { databaseId: null };
}

export interface ScanOptions {
  config?: ScannerConfig;
}

export async function scanProject(root: string, opts: ScanOptions = {}): Promise<ScanResult> {
  const started = Date.now();
  const cfg = opts.config ?? loadScannerConfig();
  let st;
  try {
    st = await stat(root);
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (code === 'EACCES' || code === 'EPERM') throw new ScanError('NO_ACCESS', `폴더에 접근할 권한이 없습니다: ${root}`);
    throw new ScanError('NOT_FOUND', `폴더를 찾을 수 없습니다: ${root}`);
  }
  if (!st.isDirectory()) throw new ScanError('NOT_DIRECTORY', `폴더가 아닙니다: ${root}`);

  const skipped: SkippedFile[] = [];
  const { files, moduleDirs } = await walk(root, cfg, skipped);
  const moduleOf = moduleResolver(moduleDirs);
  const classes: JavaClass[] = [];
  const mappers: ParsedMapper[] = [];
  const otherXml: { file: string; src: string }[] = [];
  const fileHashes: Record<string, string> = {};
  let javaFiles = 0;
  let xmlFiles = 0;
  const maxBytes = cfg.maxFileSizeKb * 1024;

  for (const abs of files) {
    const rel = toPosixRelative(root, abs);
    let buf: Buffer;
    try {
      const s = await stat(abs);
      if (s.size > maxBytes) {
        skipped.push({ file: rel, reason: `파일 크기 초과 (${Math.round(s.size / 1024)}KB > ${cfg.maxFileSizeKb}KB)` });
        continue;
      }
      buf = await readFile(abs);
    } catch (e) {
      skipped.push({ file: rel, reason: `파일을 읽을 수 없습니다: ${(e as NodeJS.ErrnoException).code ?? (e as Error).message}` });
      continue;
    }
    fileHashes[rel] = createHash('sha256').update(buf).digest('hex');
    const src = decodeSource(buf);
    if (/\.java$/i.test(abs)) {
      javaFiles++;
      try {
        for (const c of parseJavaFile(rel, src)) classes.push({ ...c, module: moduleOf(rel) });
      } catch (e) {
        skipped.push({ file: rel, reason: `Java 파싱 오류: ${(e as Error).message}` });
      }
    } else {
      xmlFiles++;
      const r = parseMapperFile(rel, src);
      if (r.ok) mappers.push(r.mapper);
      else if (r.kind !== 'other') skipped.push({ file: rel, reason: r.reason });
      else otherXml.push({ file: rel, src });
    }
  }

  const db = cfg.sourceDatabaseId !== undefined ? { databaseId: cfg.sourceDatabaseId, evidence: cfg.sourceDatabaseId ? 'scanner.config.json sourceDatabaseId' : undefined } : detectDatabaseId(otherXml);
  const built = buildStatements(mappers, cfg, { moduleOf, databaseId: db.databaseId });
  skipped.push(...built.copies);
  const linked = linkProject(classes, built.statements, cfg);
  if (javaFiles === 0 && xmlFiles === 0) {
    throw new ScanError('EMPTY', `Java/XML 파일이 없습니다: ${root}`);
  }
  const manifestHash = createHash('sha256')
    .update(Object.keys(fileHashes).sort().map((k) => `${k}\0${fileHashes[k]}`).join('\n'))
    .digest('hex');

  return {
    version: 1,
    schemaVersion: 2,
    parserVersion: PARSER_VERSION,
    fileHashes,
    manifestHash,
    statementView: { ...built.view, ...(db.evidence ? { databaseIdEvidence: db.evidence } : {}) },
    root,
    scannedAt: new Date().toISOString(),
    durationMs: Date.now() - started,
    summary: {
      apiCount: linked.apis.length,
      statementCount: built.statements.length,
      // include 로 공유되는 조각은 물리적 위치 기준으로 한 번만 센다
      oracleCount: new Set(built.statements.flatMap((s) => s.oracle.map((o) => `${o.file}:${o.line}:${o.rule}`))).size,
      functionUnique: linked.functions.length,
      functionTotal: linked.functions.reduce((s, f) => s + f.callCount, 0),
      javaFiles,
      xmlFiles,
      mapperFiles: built.files.length,
    },
    skipped,
    classes,
    mappers: built.files,
    statements: built.statements,
    resultMaps: built.resultMaps,
    sqlFragments: built.sqlFragments,
    apis: linked.apis,
    sqlUnits: linked.sqlUnits,
    functions: linked.functions,
  };
}
