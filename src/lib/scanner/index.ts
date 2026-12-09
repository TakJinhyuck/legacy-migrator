/**
 * 정적 스캐너 진입점 (AI 호출 없음).
 * 레거시 폴더는 읽기 전용으로만 접근한다: 이 모듈은 readdir/stat/readFile 만 사용한다.
 */
import { readdir, readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { toPosixRelative } from '../paths';
import { loadScannerConfig, type ScannerConfig } from './config';
import { parseJavaFile } from './java';
import { linkProject } from './linker';
import { buildStatements, dedupeMappers, parseMapperFile, type ParsedMapper } from './mybatis';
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

async function walk(root: string, cfg: ScannerConfig, skipped: SkippedFile[]): Promise<string[]> {
  const out: string[] = [];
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
      } else if (e.isFile() && /\.(java|xml)$/i.test(e.name)) {
        out.push(full);
      }
    }
  }
  return out.sort();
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
  const files = await walk(root, cfg, skipped);
  const classes: JavaClass[] = [];
  const mappers: ParsedMapper[] = [];
  let javaFiles = 0;
  let xmlFiles = 0;
  const maxBytes = cfg.maxFileSizeKb * 1024;

  for (const abs of files) {
    const rel = toPosixRelative(root, abs);
    const s = await stat(abs);
    if (s.size > maxBytes) {
      skipped.push({ file: rel, reason: `파일 크기 초과 (${Math.round(s.size / 1024)}KB > ${cfg.maxFileSizeKb}KB)` });
      continue;
    }
    const src = await readSource(abs);
    if (/\.java$/i.test(abs)) {
      javaFiles++;
      try {
        classes.push(...parseJavaFile(rel, src));
      } catch (e) {
        skipped.push({ file: rel, reason: `Java 파싱 오류: ${(e as Error).message}` });
      }
    } else {
      xmlFiles++;
      const r = parseMapperFile(rel, src);
      if (r.ok) mappers.push(r.mapper);
      else if (r.kind !== 'other') skipped.push({ file: rel, reason: r.reason });
    }
  }

  const deduped = dedupeMappers(mappers);
  skipped.push(...deduped.dropped);
  const built = buildStatements(deduped.kept, cfg);
  const linked = linkProject(classes, built.statements, cfg);
  if (javaFiles === 0 && xmlFiles === 0) {
    throw new ScanError('EMPTY', `Java/XML 파일이 없습니다: ${root}`);
  }

  return {
    version: 1,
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
      mapperFiles: deduped.kept.length,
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
