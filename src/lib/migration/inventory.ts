/**
 * Phase 5 · 전체 프로젝트 인벤토리.
 * - 모든 파일의 상대 경로·종류·해시·처리 결과를 기록한다. 제외·실패도 사유와 개수를 남긴다.
 * - 비밀 파일은 내용·해시 대신 존재·제외 사유만 기록한다. properties 의 비밀 키는 값을 보관하지 않는다.
 * - 빌드 파일·스크립트를 실행하지 않는다. 심볼릭 링크는 따라가지 않는다. 원본은 읽기 전용이다.
 * - 기존 scanProject(Java·Mapper 연결)를 재사용하고, 그 위에 설정·배치·JEUS·빌드 항목을 더한다.
 */
import { createHash } from 'node:crypto';
import { readdir, readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { toPosixRelative } from '../paths';
import { decodeSource, moduleResolver, scanProject } from '../scanner';
import { loadScannerConfig, type ScannerConfig } from '../scanner/config';
import type { ScanResult } from '../scanner/types';
import { childElements, parseXml, type XmlElement } from '../scanner/xml';
import { parseDdl } from './jpa/ddl';

export const INVENTORY_VERSION = 'inventory-1.0.0';

export type FileKind =
  | 'java' | 'mapper-xml' | 'spring-xml' | 'web-xml' | 'jeus-dd' | 'mybatis-config' | 'maven' | 'ant' | 'gradle'
  | 'jar' | 'ddl' | 'properties' | 'yaml' | 'jsp' | 'xml-other' | 'secret' | 'binary' | 'text' | 'other';

export type FileStatus = 'analyzed' | 'listed' | 'excluded' | 'failed';

export interface InventoryFile {
  path: string;
  kind: FileKind;
  module: string;
  size: number;
  /** 비밀 파일은 해시도 남기지 않는다 */
  sha256?: string;
  status: FileStatus;
  reason?: string;
}

export type ItemKind =
  | 'web-entry' | 'xml-url-mapping' | 'servlet' | 'filter' | 'listener' | 'error-page' | 'session' | 'security'
  | 'batch' | 'scheduled' | 'jms' | 'sql' | 'sql-fragment' | 'bean' | 'alias' | 'import' | 'component-scan'
  | 'jndi' | 'tx-manager' | 'tx-advice' | 'xa' | 'aop' | 'module' | 'dependency' | 'jar' | 'ddl-table'
  | 'config-key' | 'jsp' | 'javax-usage' | 'external-bean' | 'uncertain' | 'shared-library' | 'context-path' | 'entity' | 'repository';

export interface InventoryItem {
  /** 종류·모듈·심볼 기반 안정 ID (행 번호 제외) */
  stableId: string;
  kind: ItemKind;
  module: string;
  symbol: string;
  file: string;
  line: number;
  /** 이 항목 근거의 해시 (파일 또는 선언 범위) */
  sourceHash: string;
  /** 의존하는 다른 항목 stableId */
  dependencies: string[];
  details: Record<string, string | number | boolean | string[] | null>;
}

export interface Inventory {
  schemaVersion: 1;
  version: string;
  role: 'legacy' | 'target' | 'reference';
  rootName: string;
  manifestHash: string;
  files: InventoryFile[];
  items: InventoryItem[];
  excludedDirs: { path: string; reason: string; files: number }[];
  counts: {
    files: { total: number; analyzed: number; listed: number; excluded: number; failed: number; byKind: Record<string, number> };
    entrypoints: number;
    sql: number;
    configDeps: number;
  };
  unanalyzed: { file: string; reason: string }[];
  complete: boolean;
  completeReasons: string[];
  javax: { ee: string[]; se: string[] };
  scan: ScanResult;
}

const SECRET_NAME = /(^\.env(\..*)?$)|(\.(key|pem|p12|pfx|jks|keystore|kdb|sth)$)|(^id_(rsa|dsa|ecdsa|ed25519)$)|credential|secret/i;
const SECRET_KEY = /pass(word|wd)?|secret|token|credential|api[-_.]?key|private[-_.]?key/i;
const BINARY_EXT = /\.(class|war|ear|zip|gz|tar|7z|png|jpe?g|gif|ico|bmp|pdf|docx?|xlsx?|pptx?|exe|dll|so|dylib|woff2?|ttf|eot|mp[34]|avi)$/i;
const TEXT_EXT = /\.(txt|md|html?|css|js|ts|json|csv|tld|tag|vm|ftl|sh|bat|cmd|conf|cfg|ini|MF)$/i;

/** Java EE(→ Jakarta 대상) 패키지. 나머지 javax.* 는 Java SE 로 본다 (javax.transaction.xa 는 SE) */
const JAVA_EE = [
  'javax.servlet', 'javax.persistence', 'javax.transaction', 'javax.jms', 'javax.ejb', 'javax.ws.rs', 'javax.inject', 'javax.annotation',
  'javax.validation', 'javax.faces', 'javax.mail', 'javax.xml.bind', 'javax.xml.ws', 'javax.websocket', 'javax.enterprise', 'javax.batch',
  'javax.json', 'javax.resource', 'javax.security.enterprise', 'javax.el', 'javax.interceptor', 'javax.decorator', 'javax.activation',
];
const JAVA_SE_EXCEPTIONS = ['javax.transaction.xa', 'javax.annotation.processing'];

export function classifyJavax(imp: string): 'ee' | 'se' | null {
  if (!imp.startsWith('javax.')) return null;
  if (JAVA_SE_EXCEPTIONS.some((p) => imp === p || imp.startsWith(`${p}.`))) return 'se';
  return JAVA_EE.some((p) => imp === p || imp.startsWith(`${p}.`)) ? 'ee' : 'se';
}

/** 공개 저장소 좌표로 흔히 쓰이는 groupId 접두 — 일치해도 '후보'일 뿐 확정이 아니다 (회사 표준 아님) */
const PUBLIC_GROUP = /^(org\.springframework|org\.mybatis|junit|org\.junit|javax\.|jakarta\.|com\.oracle|com\.mysql|mysql|org\.mariadb|org\.apache|commons-|org\.slf4j|ch\.qos\.logback|log4j|com\.fasterxml|org\.hibernate|org\.quartz-scheduler|org\.aspectj|com\.google|org\.projectlombok|org\.mockito|org\.assertj|cglib|aopalliance|org\.codehaus|net\.sf|io\.micrometer|org\.yaml)/;
const PUBLIC_JAR = /^(spring-|mybatis|junit|commons-|log4j|slf4j|logback|jackson|hibernate|quartz|aspectj|ojdbc|mysql-connector|mariadb|cglib|aopalliance|jstl|servlet-api|jsp-api|guava|gson|poi|httpclient|httpcore|lombok|mockito|assertj|hamcrest|velocity|freemarker|tiles|jta|activation|mail)/i;

const sha = (b: Buffer | string) => createHash('sha256').update(b).digest('hex');
const short = (s: string) => createHash('sha256').update(s).digest('hex').slice(0, 16);

export function stableIdOf(kind: string, module: string, symbol: string): string {
  return `${kind}:${module || '-'}:${symbol}`;
}

function textOf(el: XmlElement): string {
  return el.children.map((c) => (c.type === 'text' ? c.text : textOf(c))).join('').trim();
}

function findAll(el: XmlElement, pred: (e: XmlElement) => boolean, out: XmlElement[] = []): XmlElement[] {
  for (const c of childElements(el)) {
    if (pred(c)) out.push(c);
    findAll(c, pred, out);
  }
  return out;
}

const local = (name: string) => name.replace(/^.*:/, '');

function classifyFile(rel: string, head: string): FileKind {
  const base = path.posix.basename(rel);
  if (SECRET_NAME.test(base)) return 'secret';
  if (/\.java$/i.test(base)) return 'java';
  if (/\.jar$/i.test(base)) return 'jar';
  if (/^pom\.xml$/i.test(base)) return 'maven';
  if (/^build\.xml$/i.test(base)) return 'ant';
  if (/^(build|settings)\.gradle(\.kts)?$/i.test(base)) return 'gradle';
  if (/^web\.xml$/i.test(base)) return 'web-xml';
  if (/^jeus-.*\.xml$/i.test(base) || /^jeus.*-dd\.xml$/i.test(base)) return 'jeus-dd';
  if (/\.sql$/i.test(base)) return 'ddl';
  if (/\.properties$/i.test(base)) return 'properties';
  if (/\.ya?ml$/i.test(base)) return 'yaml';
  if (/\.jspf?$/i.test(base)) return 'jsp';
  if (/\.xml$/i.test(base)) {
    if (/<mapper[\s>]/.test(head)) return 'mapper-xml';
    if (/<configuration[\s>]/.test(head) && /mybatis/i.test(head)) return 'mybatis-config';
    if (/<beans[\s>]/.test(head)) return 'spring-xml';
    return 'xml-other';
  }
  if (BINARY_EXT.test(base)) return 'binary';
  if (TEXT_EXT.test(base)) return 'text';
  return 'other';
}

interface WalkOut {
  files: { abs: string; rel: string }[];
  moduleDirs: string[];
  excludedDirs: { path: string; reason: string; files: number }[];
  failed: { file: string; reason: string }[];
}

async function countFiles(dir: string): Promise<number> {
  let n = 0;
  const stack = [dir];
  while (stack.length) {
    const d = stack.pop()!;
    let es;
    try {
      es = await readdir(d, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of es) {
      if (e.isSymbolicLink()) continue;
      if (e.isDirectory()) stack.push(path.join(d, e.name));
      else if (e.isFile()) n++;
    }
  }
  return n;
}

async function walkAll(root: string, cfg: ScannerConfig): Promise<WalkOut> {
  const exclude = new Set(cfg.excludeDirs.map((d) => d.toLowerCase()));
  const out: WalkOut = { files: [], moduleDirs: [], excludedDirs: [], failed: [] };
  const modules = new Set<string>();
  const stack = [root];
  while (stack.length) {
    const dir = stack.pop()!;
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      out.failed.push({ file: toPosixRelative(root, dir) || '.', reason: '폴더를 읽을 수 없습니다(권한)' });
      continue;
    }
    for (const e of entries) {
      const full = path.join(dir, e.name);
      const rel = toPosixRelative(root, full);
      if (e.isSymbolicLink()) {
        out.failed.push({ file: rel, reason: '심볼릭 링크 — 허용 루트 밖 탐색 방지를 위해 따라가지 않음' });
        continue;
      }
      if (e.isDirectory()) {
        if (exclude.has(e.name.toLowerCase())) out.excludedDirs.push({ path: rel, reason: `제외 폴더(${e.name}) — 산출물·도구 폴더`, files: await countFiles(full) });
        else stack.push(full);
      } else if (e.isFile()) {
        out.files.push({ abs: full, rel });
        if (/^(pom\.xml|build\.gradle(\.kts)?|build\.xml)$/i.test(e.name)) modules.add(toPosixRelative(root, dir));
      }
    }
  }
  out.files.sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0));
  out.moduleDirs = [...modules].sort();
  out.excludedDirs.sort((a, b) => a.path.localeCompare(b.path));
  return out;
}

export interface InventoryOptions {
  role?: Inventory['role'];
  config?: ScannerConfig;
  /** 이미 만든 스캔 결과 (없으면 scanProject 실행) */
  scan?: ScanResult;
}

/** 프로젝트 전체 인벤토리를 만든다 (읽기 전용) */
export async function buildInventory(root: string, opts: InventoryOptions = {}): Promise<Inventory> {
  const cfg = opts.config ?? loadScannerConfig();
  const scan = opts.scan ?? (await scanProject(root, { config: cfg }));
  const w = await walkAll(root, cfg);
  const moduleOf = moduleResolver(w.moduleDirs);
  const files: InventoryFile[] = [];
  const items: InventoryItem[] = [];
  const unanalyzed: { file: string; reason: string }[] = [...w.failed];
  const javaxEe = new Set<string>();
  const javaxSe = new Set<string>();
  const add = (kind: ItemKind, module: string, symbol: string, file: string, line: number, sourceHash: string, details: InventoryItem['details'] = {}, dependencies: string[] = []) => {
    const stableId = stableIdOf(kind, module, symbol);
    if (items.some((i) => i.stableId === stableId)) return stableId;
    items.push({ stableId, kind, module, symbol, file, line, sourceHash, dependencies, details });
    return stableId;
  };
  const projectClasses = new Set(scan.classes.map((c) => c.fqcn));
  const fileText = new Map<string, string>();

  for (const f of w.files) {
    let st;
    try {
      st = await stat(f.abs);
    } catch {
      files.push({ path: f.rel, kind: 'other', module: moduleOf(f.rel), size: 0, status: 'failed', reason: '파일 정보를 읽을 수 없음' });
      unanalyzed.push({ file: f.rel, reason: '파일 정보를 읽을 수 없음' });
      continue;
    }
    const module = moduleOf(f.rel);
    const base = path.posix.basename(f.rel);
    if (SECRET_NAME.test(base)) {
      files.push({ path: f.rel, kind: 'secret', module, size: st.size, status: 'excluded', reason: '비밀 파일로 추정 — 내용·해시를 보관하지 않음' });
      continue;
    }
    if (st.size > cfg.maxFileSizeKb * 1024 * 4 && !/\.jar$/i.test(base)) {
      files.push({ path: f.rel, kind: 'other', module, size: st.size, status: 'excluded', reason: `크기 초과(${Math.round(st.size / 1024)}KB) — 미분석` });
      unanalyzed.push({ file: f.rel, reason: '크기 초과' });
      continue;
    }
    let buf: Buffer;
    try {
      buf = await readFile(f.abs);
    } catch {
      files.push({ path: f.rel, kind: 'other', module, size: st.size, status: 'failed', reason: '읽기 실패' });
      unanalyzed.push({ file: f.rel, reason: '읽기 실패' });
      continue;
    }
    const hash = sha(buf);
    const isText = !BINARY_EXT.test(base) && !/\.jar$/i.test(base);
    const text = isText ? decodeSource(buf) : '';
    const kind = classifyFile(f.rel, text.slice(0, 4000));
    const rec: InventoryFile = { path: f.rel, kind, module, size: st.size, sha256: hash, status: 'listed' };
    files.push(rec);
    if (isText) fileText.set(f.rel, text);
    try {
      const analyzed = analyzeFile(f.rel, kind, text, module, hash, add, projectClasses);
      if (analyzed) rec.status = 'analyzed';
    } catch (e) {
      rec.status = 'failed';
      rec.reason = `파싱 실패: ${(e as Error).message}`;
      unanalyzed.push({ file: f.rel, reason: rec.reason });
    }
  }

  // Java: 스캔 결과 재사용 + 배치·JMS·javax·불확실 경로
  const scanSkipped = new Map(scan.skipped.map((s) => [s.file, s.reason]));
  for (const rec of files) {
    if (rec.kind === 'java' || rec.kind === 'mapper-xml') {
      const reason = scanSkipped.get(rec.path);
      if (reason && !/중복 매퍼/.test(reason)) {
        rec.status = 'failed';
        rec.reason = reason;
        unanalyzed.push({ file: rec.path, reason });
      } else if (rec.status !== 'failed') rec.status = 'analyzed';
    }
  }
  for (const c of scan.classes) {
    const module = moduleOf(c.file);
    const h = files.find((f) => f.path === c.file)?.sha256 ?? '';
    for (const imp of c.imports) {
      const k = classifyJavax(imp);
      if (k === 'ee') javaxEe.add(imp);
      else if (k === 'se') javaxSe.add(imp);
    }
    const eeImports = c.imports.filter((i) => classifyJavax(i) === 'ee');
    if (eeImports.length) add('javax-usage', module, c.fqcn, c.file, c.line, h, { ee: eeImports, se: c.imports.filter((i) => classifyJavax(i) === 'se') });
    const impl = [...c.implementsNames, c.extendsName ?? ''];
    // 배치·JMS 가 직접 부르는 Mapper SQL (필드 타입 → namespace, 호출 메서드 → id)
    const sqlDeps = (methods: typeof c.methods) => {
      const out = new Set<string>();
      for (const m of methods) {
        for (const call of m.calls) {
          const field = c.fields.find((f) => f.name === call.target);
          if (!field) continue;
          const fq = c.imports.find((i) => i.endsWith(`.${field.type}`)) ?? (c.packageName ? `${c.packageName}.${field.type}` : field.type);
          for (const st of scan.statements) if (st.namespace === fq && st.id === call.method && (st.variant === 'active' || st.variant === 'pending')) out.add(stableIdOf('sql', st.module, st.uid ?? st.key));
        }
        for (const sc of m.sqlCalls) {
          const st = scan.statements.find((x) => x.key === sc.statementKey && (x.variant === 'active' || x.variant === 'pending'));
          if (st) out.add(stableIdOf('sql', st.module, st.uid ?? st.key));
        }
      }
      return [...out].sort();
    };
    if (impl.some((n) => /(^|\.)(Job|QuartzJobBean|StatefulJob)$/.test(n))) add('batch', module, c.fqcn, c.file, c.line, h, { trigger: 'quartz', schedule: null }, sqlDeps(c.methods));
    if (impl.some((n) => /(^|\.)(MessageListener|SessionAwareMessageListener)$/.test(n))) add('jms', module, c.fqcn, c.file, c.line, h, { destination: null }, sqlDeps(c.methods));
    for (const m of c.methods) {
      const sched = m.annotations.find((a) => a.name === 'Scheduled');
      if (sched) add('scheduled', module, `${c.fqcn}#${m.signature}`, c.file, m.line, h, { schedule: sched.args.replace(/\s+/g, ' ').slice(0, 120) }, sqlDeps([m]));
      const jms = m.annotations.find((a) => a.name === 'JmsListener');
      if (jms) add('jms', module, `${c.fqcn}#${m.signature}`, c.file, m.line, h, { destination: jms.args.slice(0, 120) });
    }
    if (c.annotations.some((a) => a.name === 'Entity')) add('entity', module, c.fqcn, c.file, c.line, h, { table: /name\s*=\s*"([^"]+)"/.exec(c.annotations.find((a) => a.name === 'Table')?.args ?? '')?.[1] ?? null });
    if (c.isInterface && /Repository$/.test(c.name) && (c.extendsName ?? '').match(/Repository/)) add('repository', module, c.fqcn, c.file, c.line, h, { extends: c.extendsName ?? null });
    const src = fileText.get(c.file) ?? '';
    const reflective: string[] = [];
    if (/Class\.forName\s*\(/.test(src)) reflective.push('Class.forName');
    if (/\.getBean\s*\(\s*[a-z]\w*\s*\)/.test(src)) reflective.push('문자열 변수로 Bean 조회(getBean)');
    if (/\.lookup\s*\(/.test(src)) reflective.push('JNDI lookup');
    if (/\.invoke\s*\(/.test(src) && /java\.lang\.reflect/.test(src)) reflective.push('reflection invoke');
    if (reflective.length) add('uncertain', module, `${c.fqcn}:dynamic`, c.file, c.line, h, { reason: reflective, need: '실행 기록 또는 설정 자료로 실제 대상 확인' });
  }
  // 웹 진입점 (Controller 연결 단위 유지)
  for (const a of scan.apis) {
    const module = moduleOf(a.file);
    add('web-entry', module, `${(a.httpMethods ?? []).join('|') || 'ANY'} ${a.url ?? a.title}`, a.file, a.line, short(`${a.id}:${a.statements.join(',')}`), {
      url: a.url ?? null,
      httpMethods: a.httpMethods ?? [],
      handler: `${a.className}#${a.method}`,
      statements: a.statements,
      unresolved: a.unresolvedCount,
    }, a.statements.map((s) => stableIdOf('sql', moduleOfStatement(scan, s), s)));
    if (a.unresolvedCount > 0) add('uncertain', module, `${a.id}:edges`, a.file, a.line, short(a.id), { reason: [`호출 경로 미해결·모호 ${a.unresolvedCount}건`], need: '오버로드·구현체 선택 확인' });
  }
  // SQL — 연결되지 않은 SQL 도 독립 항목
  const used = new Set(scan.apis.flatMap((a) => a.statements));
  for (const s of scan.statements) {
    const fragDeps = s.includes.map((k) => stableIdOf('sql-fragment', s.module, k));
    add('sql', s.module, s.uid ?? s.key, s.file, s.line, s.structureHash, {
      key: s.key,
      kind: s.kind,
      databaseId: s.databaseId ?? null,
      variant: s.variant,
      linked: used.has(s.uid ?? s.key),
      tables: s.tables.map((t) => t.table),
      includes: s.includes,
    }, fragDeps);
  }
  for (const fr of scan.sqlFragments) {
    const text = fileText.get(fr.file) ?? '';
    const lines = text.split(/\r?\n/).slice(fr.line - 1, fr.endLine).join('\n');
    add('sql-fragment', moduleOf(fr.file), fr.key, fr.file, fr.line, short(lines), {});
  }
  // 같은 프로젝트의 모듈 의존은 사내 라이브러리가 아니다
  const ownArtifacts = new Set(items.filter((i) => i.kind === 'module' && i.symbol.startsWith('maven:')).map((i) => i.symbol.slice(6)));
  for (const it of items) {
    if (it.kind === 'dependency' && ownArtifacts.has(String(it.details.artifactId))) {
      it.details.coordinate = 'project-module';
      it.details.note = '같은 프로젝트의 모듈';
    }
  }
  // 같은 Job 클래스의 XML·Java 배치 항목 병합: XML 에서 얻은 주기를 Java 항목에 반영
  for (const it of items.filter((i) => i.kind === 'batch' && i.details.trigger === 'quartz-xml')) {
    const java = items.find((j) => j !== it && j.kind === 'batch' && j.symbol === it.symbol);
    if (java) {
      java.details.schedule = it.details.schedule;
      java.details.jobDetail = it.details.jobDetail;
      java.dependencies.push(it.stableId);
    }
  }

  // 완료 판정 — 미분석·불확실·미확정 좌표가 남으면 '누락 없음'을 금지한다
  const completeReasons: string[] = [];
  if (unanalyzed.length) completeReasons.push(`미분석 파일 ${unanalyzed.length}개`);
  const uncertain = items.filter((i) => i.kind === 'uncertain').length;
  if (uncertain) completeReasons.push(`미해결 동적 경로 ${uncertain}건`);
  const unconfirmed = items.filter((i) => (i.kind === 'jar' || i.kind === 'dependency') && i.details.coordinate === 'unconfirmed').length;
  if (unconfirmed) completeReasons.push(`좌표 미확정 라이브러리 ${unconfirmed}건`);
  const external = items.filter((i) => i.kind === 'external-bean').length;
  if (external) completeReasons.push(`프로젝트에 없는 클래스를 쓰는 Bean ${external}건`);

  const byKind: Record<string, number> = {};
  for (const f of files) byKind[f.kind] = (byKind[f.kind] ?? 0) + 1;
  const count = (st: FileStatus) => files.filter((f) => f.status === st).length;
  const entryKinds: ItemKind[] = ['web-entry', 'xml-url-mapping', 'batch', 'scheduled', 'jms'];
  const configKinds: ItemKind[] = ['jndi', 'tx-manager', 'tx-advice', 'xa', 'aop', 'shared-library', 'security', 'session', 'filter', 'listener', 'dependency', 'jar'];
  const manifestHash = sha(files.map((f) => `${f.path}\t${f.sha256 ?? 'secret'}\t${f.status}`).join('\n'));
  items.sort((a, b) => (a.stableId < b.stableId ? -1 : a.stableId > b.stableId ? 1 : 0));
  return {
    schemaVersion: 1,
    version: INVENTORY_VERSION,
    role: opts.role ?? 'legacy',
    rootName: path.basename(root),
    manifestHash,
    files,
    items,
    excludedDirs: w.excludedDirs,
    counts: {
      files: { total: files.length + w.excludedDirs.reduce((n, d) => n + d.files, 0), analyzed: count('analyzed'), listed: count('listed'), excluded: count('excluded') + w.excludedDirs.reduce((n, d) => n + d.files, 0), failed: count('failed'), byKind },
      entrypoints: items.filter((i) => entryKinds.includes(i.kind)).length,
      sql: items.filter((i) => i.kind === 'sql').length,
      configDeps: items.filter((i) => configKinds.includes(i.kind)).length,
    },
    unanalyzed,
    complete: completeReasons.length === 0,
    completeReasons,
    javax: { ee: [...javaxEe].sort(), se: [...javaxSe].sort() },
    scan,
  };
}

function moduleOfStatement(scan: ScanResult, uid: string): string {
  return scan.statements.find((s) => (s.uid ?? s.key) === uid)?.module ?? '';
}

type AddFn = (kind: ItemKind, module: string, symbol: string, file: string, line: number, sourceHash: string, details?: InventoryItem['details'], deps?: string[]) => string;

/** 파일 종류별 설정 분석. true = 분석 완료 */
function analyzeFile(rel: string, kind: FileKind, text: string, module: string, hash: string, add: AddFn, projectClasses: Set<string>): boolean {
  switch (kind) {
    case 'web-xml':
      return analyzeWebXml(rel, text, module, hash, add);
    case 'jeus-dd':
      return analyzeJeus(rel, text, module, hash, add);
    case 'spring-xml':
      return analyzeSpringXml(rel, text, module, hash, add, projectClasses);
    case 'maven':
      return analyzePom(rel, text, module, hash, add);
    case 'ant':
      return analyzeAnt(rel, text, module, hash, add);
    case 'gradle':
      add('module', module, `gradle:${rel}`, rel, 1, hash, { tool: 'gradle', boot: /org\.springframework\.boot'\s*version\s*'([^']+)'/.exec(text)?.[1] ?? null, toolchain: /languageVersion\s*=\s*JavaLanguageVersion\.of\((\d+)\)/.exec(text)?.[1] ?? null });
      return true;
    case 'jar': {
      const name = path.posix.basename(rel).replace(/\.jar$/i, '');
      const m = /^(.*?)-(\d[\w.-]*)$/.exec(name);
      const pub = PUBLIC_JAR.test(name);
      add('jar', module, path.posix.basename(rel), rel, 1, hash, { artifact: m?.[1] ?? name, version: m?.[2] ?? null, coordinate: pub ? 'public-candidate' : 'unconfirmed', note: pub ? '공개 라이브러리 후보 — 좌표·버전은 실제 저장소에서 확인' : '좌표 미확정(사내·외부 제공 가능) — 차단 목록' });
      return true;
    }
    case 'ddl': {
      const d = parseDdl(text, rel, /VARCHAR2|NUMBER\s*\(|NVARCHAR2/i.test(text) ? 'oracle' : 'mysql');
      for (const t of d.tables) add('ddl-table', module, `${t.name}@${rel}`, rel, t.line, hash, { table: t.name, dialect: t.dialect, columns: t.columns.length, pk: t.primaryKey });
      return true;
    }
    case 'properties': {
      text.split(/\r?\n/).forEach((ln, i) => {
        const m = /^\s*([^#!=:\s][^=:]*?)\s*[=:]\s*(.*)$/.exec(ln);
        if (!m) return;
        const secret = SECRET_KEY.test(m[1]);
        add('config-key', module, `${path.posix.basename(rel)}:${m[1]}`, rel, i + 1, short(secret ? m[1] : ln), { key: m[1], secret, value: secret ? null : m[2].slice(0, 200) });
      });
      return true;
    }
    case 'jsp': {
      const taglibs = [...text.matchAll(/taglib\s+prefix="(\w+)"\s+uri="([^"]+)"/g)].map((m) => `${m[1]}=${m[2]}`);
      add('jsp', module, rel, rel, 1, hash, { taglibs, encoding: /charset=([\w-]+)/i.exec(text)?.[1] ?? null });
      return true;
    }
    case 'mapper-xml':
    case 'java':
    case 'mybatis-config':
      return true;
    case 'xml-other':
      parseXml(text);
      return true;
    default:
      return false;
  }
}

function analyzeWebXml(rel: string, text: string, module: string, hash: string, add: AddFn): boolean {
  const root = parseXml(text).root;
  if (!root) throw new Error('루트 요소 없음');
  const val = (el: XmlElement, name: string) => {
    const c = childElements(el, name)[0];
    return c ? textOf(c) : '';
  };
  const servlets = new Map<string, string>();
  for (const s of childElements(root, 'servlet')) {
    servlets.set(val(s, 'servlet-name'), val(s, 'servlet-class'));
    add('servlet', module, val(s, 'servlet-name'), rel, s.line, hash, { class: val(s, 'servlet-class') });
  }
  for (const m of childElements(root, 'servlet-mapping')) {
    const name = val(m, 'servlet-name');
    const urls = childElements(m, 'url-pattern').map(textOf);
    add('servlet', module, `${name}:mapping`, rel, m.line, hash, { class: servlets.get(name) ?? null, urlPatterns: urls, dispatcher: /DispatcherServlet/.test(servlets.get(name) ?? '') });
  }
  const filterOrder = childElements(root, 'filter-mapping').map((m) => val(m, 'filter-name'));
  for (const f of childElements(root, 'filter')) {
    const name = val(f, 'filter-name');
    const params = childElements(f, 'init-param').map((p) => `${val(p, 'param-name')}=${val(p, 'param-value')}`);
    add('filter', module, name, rel, f.line, hash, { class: val(f, 'filter-class'), order: filterOrder.indexOf(name), params, urlPatterns: childElements(root, 'filter-mapping').filter((m) => val(m, 'filter-name') === name).flatMap((m) => childElements(m, 'url-pattern').map(textOf)) });
  }
  for (const l of childElements(root, 'listener')) add('listener', module, val(l, 'listener-class'), rel, l.line, hash, {});
  for (const s of childElements(root, 'session-config')) add('session', module, 'web.xml:session-config', rel, s.line, hash, { timeoutMinutes: Number(val(s, 'session-timeout')) || null });
  for (const e of childElements(root, 'error-page')) add('error-page', module, `${val(e, 'error-code') || val(e, 'exception-type')}`, rel, e.line, hash, { location: val(e, 'location') });
  for (const r of childElements(root, 'resource-ref')) add('jndi', module, val(r, 'res-ref-name'), rel, r.line, hash, { type: val(r, 'res-type'), source: 'web.xml resource-ref' });
  for (const s of childElements(root, 'security-constraint')) {
    const urls = findAll(s, (e) => e.name === 'url-pattern').map(textOf);
    const roles = findAll(s, (e) => e.name === 'role-name').map(textOf);
    add('security', module, `container:${urls.join(',')}`, rel, s.line, hash, { urlPatterns: urls, roles, note: '컨테이너 인증 — 회사 표준 인증 연동 지점 결정 필요' });
  }
  return true;
}

function analyzeJeus(rel: string, text: string, module: string, hash: string, add: AddFn): boolean {
  const root = parseXml(text).root;
  if (!root) throw new Error('루트 요소 없음');
  const cp = findAll(root, (e) => e.name === 'context-path')[0];
  if (cp) add('context-path', module, textOf(cp), rel, cp.line, hash, { source: 'JEUS' });
  for (const j of findAll(root, (e) => e.name === 'jndi-info')) {
    const ref = textOf(childElements(j, 'ref-name')[0] ?? j);
    const exp = childElements(j, 'export-name')[0];
    add('jndi', module, ref, rel, j.line, hash, { exportName: exp ? textOf(exp) : null, source: 'JEUS 서술자', xaHint: /XA/i.test(exp ? textOf(exp) : '') });
  }
  for (const l of findAll(root, (e) => e.name === 'library-ref')) add('shared-library', module, textOf(childElements(l, 'library-name')[0] ?? l), rel, l.line, hash, { note: 'JEUS 공유 라이브러리 — 실제 제공자·좌표 확인 필요' });
  const shared = findAll(root, (e) => e.name === 'shared')[0];
  if (shared) add('session', module, 'jeus:session', rel, shared.line, hash, { shared: textOf(shared) === 'true', note: '컨테이너 세션 공유 — 다중 인스턴스 세션 구조 결정 필요' });
  return true;
}

const WELL_KNOWN_CLASS = /^(org\.springframework|org\.apache|org\.mybatis|java\.|javax\.|jakarta\.|org\.quartz|com\.zaxxer|org\.hibernate|oracle\.)/;

function analyzeSpringXml(rel: string, text: string, module: string, hash: string, add: AddFn, projectClasses: Set<string>): boolean {
  const root = parseXml(text).root;
  if (!root) throw new Error('루트 요소 없음');
  const beans = findAll(root, () => true);
  const triggers = new Map<string, string>();
  for (const b of beans) {
    if (local(b.name) !== 'bean' || !/CronTriggerFactoryBean|CronTriggerBean|SimpleTriggerFactoryBean/.test(b.attrs.class ?? '')) continue;
    const prop = (name: string) => findAll(b, (e) => local(e.name) === 'property' && e.attrs.name === name)[0];
    triggers.set(prop('jobDetail')?.attrs.ref ?? '', prop('cronExpression')?.attrs.value ?? prop('repeatInterval')?.attrs.value ?? '');
  }
  for (const b of beans) {
    const n = local(b.name);
    const cls = b.attrs.class ?? '';
    const id = b.attrs.id ?? b.attrs.name ?? '';
    if (n === 'bean') {
      if (id || cls) add('bean', module, id || cls, rel, b.line, hash, { class: cls || null });
      if (/JtaTransactionManager|WebLogicJtaTransactionManager|XADataSource|AtomikosDataSourceBean/.test(cls)) add('xa', module, id || cls, rel, b.line, hash, { class: cls, note: 'JTA/XA — 단일 로컬 트랜잭션으로 자동 대체 금지' });
      if (/TransactionManager$/.test(cls)) add('tx-manager', module, id || cls, rel, b.line, hash, { class: cls });
      if (/SimpleUrlHandlerMapping|BeanNameUrlHandlerMapping/.test(cls)) {
        for (const p of findAll(b, (e) => local(e.name) === 'prop')) add('xml-url-mapping', module, p.attrs.key ?? '', rel, p.line, hash, { bean: textOf(p) });
      }
      if (/JobDetailFactoryBean|JobDetailBean|MethodInvokingJobDetailFactoryBean/.test(cls)) {
        const jobClass = findAll(b, (e) => local(e.name) === 'property' && e.attrs.name === 'jobClass')[0]?.attrs.value;
        if (jobClass) add('batch', module, jobClass, rel, b.line, hash, { trigger: 'quartz-xml', jobDetail: id, schedule: triggers.get(id) || null });
      }
      if (cls && !WELL_KNOWN_CLASS.test(cls) && !projectClasses.has(cls)) add('external-bean', module, `${id || cls}`, rel, b.line, hash, { class: cls, note: '프로젝트·공개 라이브러리에서 찾지 못한 클래스 — 공급 JAR 확인' });
    } else if (n === 'alias') add('alias', module, `${b.attrs.alias}→${b.attrs.name}`, rel, b.line, hash, {});
    else if (n === 'import') add('import', module, b.attrs.resource ?? '', rel, b.line, hash, {});
    else if (n === 'component-scan') add('component-scan', module, b.attrs['base-package'] ?? '', rel, b.line, hash, {});
    else if (n === 'jndi-lookup') add('jndi', module, b.attrs['jndi-name'] ?? id, rel, b.line, hash, { bean: id, source: 'Spring jee:jndi-lookup' });
    else if (n === 'advice') {
      const methods = findAll(b, (e) => local(e.name) === 'method').map((m) => Object.entries(m.attrs).map(([k, v]) => `${k}=${v}`).join(' '));
      add('tx-advice', module, id, rel, b.line, hash, { transactionManager: b.attrs['transaction-manager'] ?? null, methods });
    } else if (n === 'advisor') add('aop', module, `${b.attrs['advice-ref'] ?? ''}@${b.attrs.pointcut ?? b.attrs['pointcut-ref'] ?? ''}`, rel, b.line, hash, { pointcut: b.attrs.pointcut ?? null });
    else if (n === 'scheduled') add('scheduled', module, `${b.attrs.ref}#${b.attrs.method}`, rel, b.line, hash, { schedule: b.attrs.cron ?? b.attrs['fixed-delay'] ?? b.attrs['fixed-rate'] ?? null });
    else if (n === 'listener' && /jms/.test(b.name)) add('jms', module, `${b.attrs.destination}→${b.attrs.ref}`, rel, b.line, hash, { destination: b.attrs.destination ?? null, ref: b.attrs.ref ?? null });
  }
  return true;
}

function analyzePom(rel: string, text: string, module: string, hash: string, add: AddFn): boolean {
  const root = parseXml(text).root;
  if (!root) throw new Error('루트 요소 없음');
  const val = (el: XmlElement | undefined, name: string) => {
    const c = el ? childElements(el, name)[0] : undefined;
    return c ? textOf(c) : '';
  };
  const propsEl = childElements(root, 'properties')[0];
  const props: Record<string, string> = {};
  if (propsEl) for (const p of childElements(propsEl)) props[p.name] = textOf(p);
  const artifact = val(root, 'artifactId');
  add('module', module, `maven:${artifact}`, rel, root.line, hash, {
    tool: 'maven',
    packaging: val(root, 'packaging') || 'jar',
    parent: val(childElements(root, 'parent')[0], 'artifactId') || null,
    modules: childElements(childElements(root, 'modules')[0] ?? root, 'module').map(textOf),
    profiles: findAll(root, (e) => e.name === 'profile').map((p) => val(p, 'id')),
    encoding: props['project.build.sourceEncoding'] ?? null,
    source: props['maven.compiler.source'] ?? null,
    target: props['maven.compiler.target'] ?? null,
  });
  const deps = childElements(root, 'dependencies')[0];
  for (const d of deps ? childElements(deps, 'dependency') : []) {
    const g = val(d, 'groupId');
    const a = val(d, 'artifactId');
    const v = val(d, 'version');
    const unresolvedVersion = /\$\{([^}]+)\}/.exec(v);
    const versionKnown = !unresolvedVersion || props[unresolvedVersion[1]] !== undefined || unresolvedVersion[1] === 'project.version';
    const pub = PUBLIC_GROUP.test(g);
    add('dependency', module, `${g}:${a}`, rel, d.line, hash, {
      groupId: g,
      artifactId: a,
      version: v || null,
      scope: val(d, 'scope') || 'compile',
      coordinate: pub && versionKnown ? 'public-candidate' : 'unconfirmed',
      note: !pub ? '공개 저장소 좌표로 확인되지 않음(사내 라이브러리 가능) — 차단 목록' : !versionKnown ? `버전 속성 ${unresolvedVersion?.[1]} 미정의` : '공개 좌표 후보 — 실제 저장소·버전 확인 필요',
    });
  }
  return true;
}

function analyzeAnt(rel: string, text: string, module: string, hash: string, add: AddFn): boolean {
  const root = parseXml(text).root;
  if (!root) throw new Error('루트 요소 없음');
  const javac = findAll(root, (e) => e.name === 'javac')[0];
  add('module', module, `ant:${root.attrs.name ?? rel}`, rel, root.line, hash, {
    tool: 'ant',
    encoding: javac?.attrs.encoding ?? null,
    source: javac?.attrs.source ?? null,
    target: javac?.attrs.target ?? null,
    classpathDirs: findAll(root, (e) => e.name === 'fileset').map((f) => f.attrs.dir ?? ''),
    targets: childElements(root, 'target').map((t) => t.attrs.name ?? ''),
  });
  return true;
}

/** 두 인벤토리 사이 같은 경로 파일의 해시 비교에 쓰는 맵 */
export function fileHashMap(inv: Inventory): Record<string, string> {
  return Object.fromEntries(inv.files.filter((f) => f.sha256).map((f) => [f.path, f.sha256!]));
}

/** 루트 아래 모든 파일 해시 (원본 불변 확인용). 비밀 파일은 크기만 사용 */
export async function hashTree(root: string, cfg: ScannerConfig = loadScannerConfig()): Promise<string> {
  const w = await walkAll(root, cfg);
  const h = createHash('sha256');
  for (const f of w.files) {
    const buf = await readFile(f.abs).catch(() => Buffer.from('<unreadable>'));
    h.update(`${f.rel}\0${sha(buf)}\n`);
  }
  return h.digest('hex');
}
