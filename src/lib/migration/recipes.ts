/**
 * Phase 5·6 · 허용 목록 레시피와 변경안(patch).
 * - 01-compatibility: 기능 보존 변경 (Java EE javax → jakarta, 대상이 Jakarta 로 확정된 경우만)
 * - 02-modernize: 최신 Java 간소화 (Objects.equals, Stream.toList — 반례·호출부 조건을 만족할 때만)
 * - 03-company: 승인된 회사 표준 규칙이 있을 때만 생성
 * 원본·대상 파일을 직접 고치지 않고, 메모리 사본에 적용한 diff 만 만든다. 같은 입력에 두 번 적용하면 추가 패치는 0건이다.
 */
import { createHash } from 'node:crypto';
import { classifyJavax } from './inventory';

export const RECIPE_VERSION = 'recipes-1.0.0';

export type PatchGroup = '01-compatibility' | '02-modernize' | '03-company';

export interface ChangeRecord {
  candidateId: string;
  group: PatchGroup;
  recipe: string;
  ruleId: string | null;
  sourceSymbol: string;
  file: string;
  sourceRange: { start: number; end: number };
  beforeHash: string;
  afterHash: string | null;
  targetSymbol: string | null;
  recipeVersion: string;
  profileRevision: number;
  evidence: string[];
  preconditions: string[];
  blockedBy: string[];
  affectedCallers: string[];
  verificationIds: string[];
  outcome: 'applied' | 'blocked' | 'skipped';
}

export interface Patch {
  group: PatchGroup;
  file: string;
  diff: string;
  changes: string[];
}

export interface CompanyReplacement {
  ruleId: string;
  revision: number;
  /** 레거시 정적 메서드 FQCN#name(...) */
  from: string;
  /** 회사 함수 FQCN#name(...) */
  to: string;
}

export interface RecipeContext {
  targetJava: number | null;
  jpaPackage: 'jakarta' | 'javax' | null;
  profileRevision: number;
  company: CompanyReplacement[];
}

export interface RecipeResult {
  patches: Patch[];
  records: ChangeRecord[];
  /** 그룹 누적 결과: 01 → 01+02 → 01+02+03 */
  outputs: Record<PatchGroup, Record<string, string>>;
}

const h = (s: string) => createHash('sha256').update(s).digest('hex').slice(0, 16);
const lineAt = (src: string, idx: number) => src.slice(0, idx).split('\n').length;

/** 간단한 LCS 기반 unified diff (문맥 3줄) */
export function unifiedDiff(file: string, before: string, after: string): string {
  if (before === after) return '';
  const a = before.split('\n');
  const b = after.split('\n');
  const n = a.length;
  const m = b.length;
  const dp: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
  const ops: { t: ' ' | '-' | '+'; line: string; ai: number; bi: number }[] = [];
  let i = 0;
  let j = 0;
  while (i < n || j < m) {
    if (i < n && j < m && a[i] === b[j]) ops.push({ t: ' ', line: a[i], ai: i++, bi: j++ });
    else if (i < n && (j >= m || dp[i + 1][j] >= dp[i][j + 1])) ops.push({ t: '-', line: a[i], ai: i++, bi: j });
    else ops.push({ t: '+', line: b[j], ai: i, bi: j++ });
  }
  const out = [`--- a/${file}`, `+++ b/${file}`];
  let k = 0;
  while (k < ops.length) {
    if (ops[k].t === ' ') {
      k++;
      continue;
    }
    const start = Math.max(0, k - 3);
    let end = k;
    while (end < ops.length) {
      if (ops[end].t !== ' ') {
        end++;
        continue;
      }
      let run = 0;
      while (end + run < ops.length && ops[end + run].t === ' ') run++;
      if (run > 6 || end + run >= ops.length) {
        end = Math.min(ops.length, end + 3);
        break;
      }
      end += run;
    }
    const hunk = ops.slice(start, end);
    const aStart = hunk[0].ai + 1;
    const bStart = hunk[0].bi + 1;
    const aLen = hunk.filter((o) => o.t !== '+').length;
    const bLen = hunk.filter((o) => o.t !== '-').length;
    out.push(`@@ -${aStart},${aLen} +${bStart},${bLen} @@`);
    for (const o of hunk) out.push(`${o.t}${o.line}`);
    k = end;
  }
  return out.join('\n') + '\n';
}

function addImport(src: string, imp: string): string {
  if (new RegExp(`^import\\s+${imp.replace(/\./g, '\\.')}\\s*;`, 'm').test(src)) return src;
  const lines = src.split('\n');
  const lastImport = lines.reduce((acc, l, idx) => (/^import\s/.test(l) ? idx : acc), -1);
  const pkg = lines.findIndex((l) => /^package\s/.test(l));
  const at = lastImport >= 0 ? lastImport + 1 : pkg >= 0 ? pkg + 1 : 0;
  lines.splice(at, 0, `${lastImport < 0 && pkg >= 0 ? '\n' : ''}import ${imp};`);
  return lines.join('\n');
}

const simpleName = (fq: string) => fq.replace(/^.*\./, '');

/** 호출부가 반환 목록을 수정하는지 (add/remove/set/clear/sort …) */
export function callersMutating(method: string, files: Record<string, string>): string[] {
  const out: string[] = [];
  for (const [file, src] of Object.entries(files)) {
    for (const m of src.matchAll(new RegExp(`(\\w+)\\s*=\\s*(?:[\\w.]+\\.)?${method}\\s*\\(`, 'g'))) {
      if (new RegExp(`\\b${m[1]}\\s*\\.\\s*(add|addAll|remove|removeIf|removeAll|set|clear|sort|replaceAll|retainAll)\\s*\\(`).test(src)) out.push(`${file}:${lineAt(src, m.index ?? 0)}`);
    }
    for (const m of src.matchAll(new RegExp(`\\b${method}\\s*\\([^;]*?\\)\\s*\\.\\s*(add|addAll|remove|set|clear|sort)\\s*\\(`, 'g'))) out.push(`${file}:${lineAt(src, m.index ?? 0)}`);
  }
  return out;
}

const OBJ_EQ = /(\b[a-z]\w*)\s*==\s*null\s*\?\s*(\b[a-z]\w*)\s*==\s*null\s*:\s*\1\s*\.\s*equals\s*\(\s*\2\s*\)/g;
const LOOP_TOLIST = /List<([\w<>, ]+)>\s+(\w+)\s*=\s*new\s+ArrayList<[\w<>, ]*>\(\s*\)\s*;\s*for\s*\(\s*([\w<>]+)\s+(\w+)\s*:\s*(\w+)\s*\)\s*\{\s*if\s*\(([^{}]+?)\)\s*\{\s*\2\.add\(([^;]+?)\)\s*;\s*\}\s*\}\s*return\s+\2\s*;/g;

function enclosingMethod(src: string, idx: number): string {
  const before = src.slice(0, idx);
  const m = [...before.matchAll(/(?:public|protected|private|static|\s)+[\w<>\[\], ]+\s+(\w+)\s*\([^)]*\)\s*(?:throws[^{]+)?\{/g)].pop();
  return m?.[1] ?? '?';
}

/** 레시피 실행 — files: 상대경로 → 내용 (생성 작업 사본) */
export function runRecipes(files: Record<string, string>, ctx: RecipeContext): RecipeResult {
  const records: ChangeRecord[] = [];
  const patches: Patch[] = [];
  const outputs = {} as Record<PatchGroup, Record<string, string>>;
  let current = { ...files };
  const base = (group: PatchGroup, recipe: string, file: string, src: string, idx: number, len: number, extra: Partial<ChangeRecord>): ChangeRecord => ({
    candidateId: `${recipe}:${file}:${lineAt(src, idx)}`,
    group,
    recipe,
    ruleId: null,
    sourceSymbol: `${file}#${enclosingMethod(src, idx)}`,
    file,
    sourceRange: { start: lineAt(src, idx), end: lineAt(src, idx + len) },
    beforeHash: h(src),
    afterHash: null,
    targetSymbol: null,
    recipeVersion: RECIPE_VERSION,
    profileRevision: ctx.profileRevision,
    evidence: [],
    preconditions: [],
    blockedBy: [],
    affectedCallers: [],
    verificationIds: [],
    outcome: 'skipped',
    ...extra,
  });

  const groups: [PatchGroup, (file: string, src: string) => string][] = [
    [
      '01-compatibility',
      (file, src) => {
        let out = src;
        for (const m of src.matchAll(/^import\s+(javax\.[\w.]+)\s*;/gm)) {
          if (classifyJavax(m[1]) !== 'ee') continue;
          const rec = base('01-compatibility', 'jakarta-import', file, src, m.index ?? 0, m[0].length, { ruleId: null, evidence: [m[1]], preconditions: ['대상 Boot 3 이상(Jakarta EE)'], verificationIds: ['P5-04'] });
          if (ctx.jpaPackage !== 'jakarta') {
            rec.blockedBy.push(ctx.jpaPackage === 'javax' ? '대상 Boot 2 — javax 유지' : '대상 Boot 버전 미정');
            rec.outcome = 'blocked';
          } else {
            out = out.replace(m[0], m[0].replace('javax.', 'jakarta.'));
            rec.targetSymbol = m[1].replace(/^javax\./, 'jakarta.');
            rec.outcome = 'applied';
          }
          records.push(rec);
        }
        return out;
      },
    ],
    [
      '02-modernize',
      (file, src) => {
        let out = src;
        for (const m of src.matchAll(OBJ_EQ)) {
          const [whole, a, b] = m;
          const rec = base('02-modernize', 'objects-equals', file, src, m.index ?? 0, whole.length, { ruleId: 'JDK-OBJECTS-EQUALS', evidence: [whole.trim()], preconditions: ['두 피연산자가 부작용 없는 지역 변수·파라미터', 'null/null → true 계약 동일'], verificationIds: ['S19'] });
          const arrayDecl = new RegExp(`\\w+\\[\\]\\s+(${a}|${b})\\b`).test(src);
          const conflicting = /^import\s+(?!java\.util\.Objects;)[\w.]+\.Objects\s*;/m.test(out);
          if (arrayDecl) {
            rec.blockedBy.push('배열 피연산자 — 참조 동일성 비교 차이 검토');
            rec.outcome = 'blocked';
          } else if (ctx.targetJava !== null && ctx.targetJava < 7) {
            rec.blockedBy.push(`대상 Java ${ctx.targetJava} < 7`);
            rec.outcome = 'blocked';
          } else {
            out = out.replace(whole, `${conflicting ? 'java.util.Objects' : 'Objects'}.equals(${a}, ${b})`);
            if (!conflicting) out = addImport(out, 'java.util.Objects');
            rec.targetSymbol = 'java.util.Objects#equals(Object,Object)';
            rec.outcome = 'applied';
          }
          records.push(rec);
        }
        for (const m of out.matchAll(LOOP_TOLIST)) {
          const [whole, , , elemType, v, src2, cond, expr] = m;
          const method = enclosingMethod(out, m.index ?? 0);
          const mutating = callersMutating(method, current);
          const rec = base('02-modernize', 'stream-tolist', file, out, m.index ?? 0, whole.length, { ruleId: 'JDK-STREAM-TOLIST', evidence: [`${method}: for-each + add`], preconditions: ['호출부가 반환 목록을 수정하지 않음', 'Java 16 이상', '반복문에 break·예외·부작용 없음'], affectedCallers: mutating, verificationIds: ['P5-14', 'S04'] });
          if (mutating.length) {
            rec.blockedBy.push(`호출부가 반환 목록을 수정합니다 (${mutating.join(', ')}) — 변경 불가 목록(Stream.toList)으로 자동 치환 금지`);
            rec.outcome = 'blocked';
          } else if (ctx.targetJava === null || ctx.targetJava < 16) {
            rec.blockedBy.push(ctx.targetJava === null ? '대상 Java 미정' : `대상 Java ${ctx.targetJava} < 16`);
            rec.outcome = 'blocked';
          } else {
            out = out.replace(whole, `return ${src2}.stream()\n                .filter((${elemType} ${v}) -> ${cond.trim()})\n                .map((${elemType} ${v}) -> ${expr.trim()})\n                .toList();`);
            rec.targetSymbol = 'java.util.stream.Stream#toList()';
            rec.outcome = 'applied';
          }
          records.push(rec);
        }
        return out;
      },
    ],
    [
      '03-company',
      (file, src) => {
        let out = src;
        for (const r of ctx.company) {
          const [fromCls, fromRest] = r.from.split('#');
          const [toCls, toRest] = r.to.split('#');
          const fromMethod = fromRest.replace(/\(.*/, '');
          const toMethod = toRest.replace(/\(.*/, '');
          const fromSimple = simpleName(fromCls);
          if (file.endsWith(`/${fromSimple}.java`) || file === `${fromSimple}.java`) continue; // 원래 정의 파일은 유지
          const re = new RegExp(`\\b(?:${fromCls.replace(/\./g, '\\.')}|${fromSimple})\\.${fromMethod}\\s*\\(`, 'g');
          for (const m of src.matchAll(re)) {
            const rec = base('03-company', 'company-call-static', file, src, m.index ?? 0, m[0].length, { ruleId: r.ruleId, evidence: [`승인 규칙 ${r.ruleId}@${r.revision}`], preconditions: ['계약 반례 결과 동일', '회사 승인'], targetSymbol: r.to, verificationIds: ['S07'] });
            rec.outcome = 'applied';
            records.push(rec);
          }
          if (re.test(out)) {
            out = out.replace(re, `${simpleName(toCls)}.${toMethod}(`);
            out = addImport(out, toCls);
          }
        }
        return out;
      },
    ],
  ];

  for (const [group, fn] of groups) {
    const next: Record<string, string> = {};
    for (const [file, src] of Object.entries(current).sort(([x], [y]) => x.localeCompare(y))) {
      if (!file.endsWith('.java')) {
        next[file] = src;
        continue;
      }
      const after = group === '03-company' && !ctx.company.length ? src : fn(file, src);
      next[file] = after;
      if (after !== src) {
        for (const r of records.filter((x) => x.file === file && x.group === group && x.outcome === 'applied')) r.afterHash = h(after);
        patches.push({ group, file, diff: unifiedDiff(file, src, after), changes: records.filter((x) => x.file === file && x.group === group && x.outcome === 'applied').map((x) => x.recipe) });
      }
    }
    outputs[group] = next;
    current = next;
  }
  return { patches, records, outputs };
}
