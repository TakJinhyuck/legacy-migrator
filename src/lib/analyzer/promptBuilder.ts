/**
 * API 1건 전환 설계서 프롬프트 생성기.
 * 대상 API 에 연결된 소스 조각 + 1단계 정적 분석 팩트만 조합한다(전체 소스를 보내지 않음).
 */
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { decodeSource } from '../scanner';
import type { ChainNode, ScanResult } from '../scanner/types';
import { assemblePrompt, fitPrompt, type ContextFile, type ContextLayer, type FitResult } from './promptTemplate';
import { collectJavaKeys, flattenChain, type ResolvedUnit } from './units';

export { REPORT_SECTIONS, assemblePrompt, assembleFinalPrompt, compactSource, fitPrompt, planGroups, type ContextFile, type ContextLayer, type FitResult, type GroupPlan } from './promptTemplate';

const LAYER_LABEL: Record<ContextLayer, string> = {
  controller: 'Controller',
  service: 'Service',
  dao: 'DAO',
  mapper: 'Mapper',
  xml: 'MyBatis XML',
};

/** 루트 밖 경로 접근 차단 후 읽기 전용으로 줄 범위를 잘라 온다. */
export async function readLines(root: string, rel: string, start: number, end: number): Promise<string> {
  const abs = path.resolve(root, rel);
  const relCheck = path.relative(root, abs);
  if (relCheck.startsWith('..') || path.isAbsolute(relCheck)) throw new Error(`스캔 루트 밖의 파일은 읽을 수 없습니다: ${rel}`);
  const lines = decodeSource(await readFile(abs)).split('\n');
  return lines.slice(Math.max(0, start - 1), Math.min(lines.length, end)).join('\n');
}

export async function collectContextFiles(scan: ScanResult, unit: ResolvedUnit): Promise<ContextFile[]> {
  const out: ContextFile[] = [];
  const seen = new Set<string>();
  const push = async (f: Omit<ContextFile, 'content'>) => {
    const k = `${f.file}:${f.startLine}-${f.endLine}`;
    if (seen.has(k)) return;
    seen.add(k);
    try {
      out.push({ ...f, content: await readLines(scan.root, f.file, f.startLine, f.endLine) });
    } catch {
      out.push({ ...f, content: '// (원본 파일을 읽지 못했습니다 — 재스캔 필요)' });
    }
  };

  for (const { node } of flattenChain(unit.chain)) {
    if (node.layer === 'sql' || !node.file || !node.resolved || !node.line) continue;
    await push({
      id: `${node.layer}:${node.className}.${node.method}`,
      layer: node.layer as ContextLayer,
      label: `${LAYER_LABEL[node.layer as ContextLayer]} — ${node.className}.${node.method}()`,
      file: node.file,
      startLine: node.startLine ?? node.line,
      endLine: node.endLine ?? node.line,
      language: 'java',
    });
  }
  for (const st of unit.statements) {
    await push({ id: `xml:${st.key}`, layer: 'xml', label: `XML — ${st.key}`, file: st.file, startLine: st.line, endLine: st.endLine, language: 'xml' });
    for (const inc of st.includes) {
      const frag = scan.sqlFragments.find((f) => f.key === inc);
      if (frag) await push({ id: `xml:sql:${frag.key}`, layer: 'xml', label: `XML <sql> — ${frag.key}`, file: frag.file, startLine: frag.line, endLine: frag.endLine, language: 'xml' });
    }
  }
  for (const rm of unit.resultMaps) {
    await push({ id: `xml:resultMap:${rm.key}`, layer: 'xml', label: `XML <resultMap> — ${rm.key}`, file: rm.file, startLine: rm.line, endLine: rm.endLine, language: 'xml' });
  }
  return withBranches(out, unit);
}

/** 체인의 루트 → 끝 경로 목록 */
function leafPaths(node: ChainNode, trail: ChainNode[] = [], out: ChainNode[][] = []): ChainNode[][] {
  const path = [...trail, node];
  if (node.children.length === 0) out.push(path);
  for (const c of node.children) leafPaths(c, path, out);
  return out;
}

/**
 * 각 소스 조각이 어느 호출 경로에 속하는지 표시한다 (그룹 분석용).
 * 경로에 걸리지 않은 조각(예: 경로를 특정할 수 없는 resultMap)은 모든 경로에 넣는다.
 */
function withBranches(files: ContextFile[], unit: ResolvedUnit): ContextFile[] {
  const paths = leafPaths(unit.chain);
  const member = new Map<string, Set<number>>();
  const add = (id: string, b: number) => {
    if (!member.has(id)) member.set(id, new Set());
    member.get(id)!.add(b);
  };
  paths.forEach((path, b) => {
    for (const node of path) {
      if (node.layer !== 'sql') {
        if (node.className && node.method) add(`${node.layer}:${node.className}.${node.method}`, b);
        continue;
      }
      const st = unit.statements.find((x) => x.key === node.statementKey);
      if (!st) continue;
      add(`xml:${st.key}`, b);
      for (const inc of st.includes) add(`xml:sql:${inc}`, b);
      if (st.resultMap) {
        for (const rm of unit.resultMaps) if (rm.key === st.resultMap || rm.key.endsWith(`.${st.resultMap}`)) add(`xml:resultMap:${rm.key}`, b);
      }
    }
  });
  const all = paths.map((_, i) => i);
  return files.map((f) => ({ ...f, branches: member.has(f.id) ? [...member.get(f.id)!].sort((a, b) => a - b) : all }));
}

function chainText(node: ChainNode, depth = 0): string {
  const pad = '  '.repeat(depth);
  const loc = node.file ? ` (${node.file}:${node.line})` : '';
  const flag = node.resolved ? '' : ` [미연결: ${node.note ?? '확인 필요'}]`;
  return [`${pad}- [${node.layer}] ${node.label}${loc}${flag}`, ...node.children.map((c) => chainText(c, depth + 1))].join('\n');
}

export function buildFactsMarkdown(scan: ScanResult, unit: ResolvedUnit): string {
  const s = unit.summary;
  const lines: string[] = [];
  lines.push(`- 분석 대상: ${s.kind === 'api' ? `API ${s.title}` : `SQL ${s.title}`}`);
  if (s.className && s.method) lines.push(`- 진입 메서드: ${s.className}.${s.method}() (${s.file}:${s.line})`);
  lines.push(`- 전환 난이도(정적 산출): ${s.difficulty} (점수 ${s.difficultyScore})`);
  lines.push('', '### 호출 체인', chainText(unit.chain));

  if (unit.api) {
    const jk = collectJavaKeys(scan, unit.chain);
    if (jk.mapKeys.length) {
      lines.push('', '### Java Map 키 (get/put)');
      for (const k of jk.mapKeys) lines.push(`- \`${k.key}\` (${k.ops.join('/')}) — ${k.where.join(', ')}`);
    }
    if (jk.voProps.length) lines.push('', `### VO 속성 접근 (getter/setter)`, jk.voProps.map((p) => `\`${p}\``).join(', '));
  }

  for (const st of unit.statements) {
    lines.push('', `### 쿼리 \`${st.key}\` (${st.kind}, ${st.file}:${st.line}-${st.endLine})`);
    lines.push(`- 난이도: ${st.difficulty} (점수 ${st.difficultyScore}) — ${st.difficultyReasons.join(', ') || '특이사항 없음'}`);
    lines.push(`- 권장 전환 방식: ${st.recommendation} — ${st.recommendationReason}`);
    if (st.parameterType) lines.push(`- parameterType: ${st.parameterType}`);
    if (st.resultType) lines.push(`- resultType: ${st.resultType}`);
    if (st.resultMap) lines.push(`- resultMap: ${st.resultMap}`);
    lines.push(`- 테이블 CRUD: ${st.tables.map((t) => `${t.table}(${t.crud.join(',')})`).join(', ') || '없음'}`);
    const hash = st.params.filter((p) => p.kind === '#').map((p) => p.name);
    const dollar = st.params.filter((p) => p.kind === '$').map((p) => p.name);
    lines.push(`- #{} 파라미터: ${hash.join(', ') || '없음'}`);
    if (dollar.length) lines.push(`- ⚠ \${} 동적 치환: ${dollar.join(', ')} (SQL Injection 주의 — 화이트리스트/Sort 객체로 전환)`);
    if (st.conditionKeys.length) lines.push(`- 동적 조건 키: ${st.conditionKeys.join(', ')}`);
    lines.push(`- 동적 태그: if ${st.dynamic.if}, choose ${st.dynamic.choose}, foreach ${st.dynamic.foreach}, where ${st.dynamic.where}, set ${st.dynamic.set}, trim ${st.dynamic.trim}`);
    if (st.includes.length) lines.push(`- include: ${st.includes.join(', ')}`);
    if (st.selectKey) {
      lines.push(`- <selectKey> (${st.selectKey.order ?? ''}, keyProperty=${st.selectKey.keyProperty ?? '?'}): \`${st.selectKey.sql}\` → 시퀀스 ${st.selectKey.sequences.join(', ') || '없음'}, DUAL ${st.selectKey.usesDual ? '사용' : '미사용'} — MySQL AUTO_INCREMENT / GenerationType.IDENTITY 전환 대상`);
    }
    if (st.callable) lines.push(`- ⚠ statementType=CALLABLE — 프로시저 호출: ${st.procedures.join(', ') || '확인 필요'} (DB 프로시저 본문 확인 필요)`);
    if (st.functions.length) {
      lines.push('- 사용자 정의 함수 호출:');
      for (const f of st.functions) lines.push(`  - ${f.raw}(${f.args}) — ${f.file}:${f.line}`);
    }
    if (st.oracle.length) {
      lines.push('- Oracle 전용 문법:');
      for (const o of st.oracle) lines.push(`  - ${o.label} — ${o.file}:${o.line} \`${o.snippet}\``);
    }
  }
  for (const rm of unit.resultMaps) {
    lines.push('', `### resultMap \`${rm.key}\` (type=${rm.type ?? '?'})`);
    for (const m of rm.mappings) lines.push(`- ${m.column} → ${m.property} (${m.kind})`);
  }
  return lines.join('\n');
}

export interface BuildPromptOptions {
  /** 포함할 ContextFile id 목록 (미지정 시 전체) */
  include?: string[];
}

export function buildPrompt(scan: ScanResult, unit: ResolvedUnit, files: ContextFile[], opts: BuildPromptOptions = {}): string {
  const selected = opts.include ? files.filter((f) => opts.include!.includes(f.id)) : files;
  return assemblePrompt(buildFactsMarkdown(scan, unit), selected);
}

/** 길이 제한(limit 글자, 0 = 없음)에 맞춘 프롬프트 — 넘으면 우선순위대로 소스 조각을 줄이거나 뺀다 */
export function buildFittedPrompt(scan: ScanResult, unit: ResolvedUnit, files: ContextFile[], opts: BuildPromptOptions & { limit?: number } = {}): FitResult {
  const selected = opts.include ? files.filter((f) => opts.include!.includes(f.id)) : files;
  return fitPrompt(buildFactsMarkdown(scan, unit), selected, opts.limit ?? 0);
}
