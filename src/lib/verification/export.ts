/**
 * 결과물 — 정형 Markdown·CSV·HTML 보고서, JUnit 초안 ZIP. 모두 마스킹 후 사용자 데이터 홈 exports/ 에만 쓴다.
 * 코드 생성·컴파일·실행·원본 대조를 독립 상태로 표시한다. 생성기가 만든 기대값만 있으면 ‘회귀 기준 부족’.
 */
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { buildZip } from '../migration/zip';
import { probeTools, type ToolProbe } from '../migration/verify';
import type { RunSummary } from './engine';
import { findLeaks, maskDeep, maskText } from './mask';
import { getPointer } from './compare/layers';
import { newId, verificationDir, type RunManifest, type Suite } from './store';
import type { CaseResult, TestCase } from './types';

export type ExportFormat = 'markdown' | 'csv' | 'html' | 'junit' | 'json';
export const EXPORT_FORMATS: ExportFormat[] = ['markdown', 'csv', 'html', 'junit', 'json'];

const STATUS_KO: Record<string, string> = { PASS: '일치', DIFF: '불일치', ERROR: '실행 오류', BLOCKED: '검증 보류', NOT_RUN: '미실행', CANCELLED: '중지' };

export interface ReportInput {
  manifest: RunManifest;
  suite: Suite;
  results: CaseResult[];
  summary: RunSummary;
  aiAnalyses: number;
}

const esc = (s: unknown) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
const csvCell = (v: unknown) => {
  let s = typeof v === 'string' ? v : JSON.stringify(v ?? '');
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`; // CSV 수식 주입 방지
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

function diffText(r: CaseResult): string {
  return r.differences.map((d) => `${d.id} ${d.path} ${d.kind}${d.beforeType || d.afterType ? ` (${d.beforeType ?? '?'}→${d.afterType ?? '?'})` : ''}`).join('; ');
}

export function reportMarkdown(x: ReportInput): string {
  const s = x.summary;
  const lines = [
    `# 통합 테스트 검증 보고서 — ${x.suite.name}`,
    '',
    `- 실행 ID: ${x.manifest.runId}${x.manifest.parentRunId ? ` (부모 ${x.manifest.parentRunId})` : ''}`,
    `- 원본 ${x.manifest.environment.sourceAlias} · 대상 ${x.manifest.environment.targetAlias} · 데이터 ${x.manifest.hashes.fixtureVersion} · 기준 ${x.manifest.hashes.baseline ?? '케이스 내장'}`,
    `- 비교 규칙 ${x.manifest.ruleVersion} · 실행 상태 ${x.manifest.state} (실행 완료와 시험 통과는 별개)`,
    `- 대상 요청 ${x.manifest.targetRequests}회 · **AI 분석 ${x.aiAnalyses}회**`,
    '',
    '## 요약',
    '',
    `| 계획 | 일치 | 불일치 | 실행 오류 | 검증 보류 | 미실행 | 중지 | 승인 예외 통과 |`,
    `|---|---|---|---|---|---|---|---|`,
    `| ${s.total} | ${s.counts.PASS} | ${s.counts.DIFF} | ${s.counts.ERROR} | ${s.counts.BLOCKED} | ${s.counts.NOT_RUN} | ${s.counts.CANCELLED} | ${s.passedWithException} |`,
    '',
    `- 완전 통과율(PASS/계획 전체): ${s.fullPassRate}`,
    `- 비교 일치율(PASS/(PASS+DIFF)): ${s.compareMatchRate}`,
    s.excluded.length ? `- 제외: ${s.excluded.join(', ')}` : '- 제외: 없음',
    '',
    '## 케이스',
    '',
    '| 결과 | 케이스 | 업무 | 발견 내용 | 사유 | 기대값 출처 |',
    '|---|---|---|---|---|---|',
    ...x.results.map((r) => {
      const tc = x.suite.cases.find((c) => c.caseId === r.caseId);
      return `| ${STATUS_KO[r.status]}${r.passedWithException ? '(승인 예외)' : ''} | ${r.caseId} | ${tc?.title ?? tc?.mappingId ?? ''} | ${diffText(r).replace(/\|/g, '\\|') || '-'} | ${(r.reason ?? '').replace(/\|/g, '\\|')} | ${r.expectedSource} |`;
    }),
    '',
    '## 한계',
    '',
    '- 파일 비교·샘플 모드는 실제 서비스를 실행하지 않았습니다. 실제 요청과 DB 변경은 확인하지 않았습니다.',
    '- 생성한 JUnit 초안의 컴파일·실행은 이 도구가 하지 않습니다 (별도 단계로 표시).',
  ];
  return maskText(lines.join('\n'));
}

export function reportCsv(x: ReportInput): string {
  const head = ['caseId', 'mappingId', 'status', 'passedWithException', 'differences', 'reason', 'expectedSource', 'targetRequests', 'finishedAt'];
  const rows = x.results.map((r) => [r.caseId, x.suite.cases.find((c) => c.caseId === r.caseId)?.mappingId ?? '', r.status, r.passedWithException ? 'Y' : '', diffText(r), r.reason ?? '', r.expectedSource, r.targetRequests, r.finishedAt]);
  return maskText(`﻿${[head, ...rows].map((row) => row.map(csvCell).join(',')).join('\r\n')}\r\n`);
}

export function reportHtml(x: ReportInput): string {
  const s = x.summary;
  const rows = x.results
    .map((r) => `<tr><td>${esc(STATUS_KO[r.status])}</td><td>${esc(r.caseId)}</td><td>${esc(diffText(r) || '-')}</td><td>${esc(r.reason ?? '')}</td></tr>`)
    .join('');
  return maskText(
    `<!DOCTYPE html><html lang="ko"><head><meta charset="utf-8"><title>${esc(x.suite.name)} 검증 보고서</title><style>body{font-family:sans-serif;margin:24px}table{border-collapse:collapse}td,th{border:1px solid #ccc;padding:4px 8px;font-size:13px}</style></head><body>` +
      `<h1>${esc(x.suite.name)} — 검증 보고서</h1><p>실행 ${esc(x.manifest.runId)} · 원본 ${esc(x.manifest.environment.sourceAlias)} · 대상 ${esc(x.manifest.environment.targetAlias)} · AI 분석 ${x.aiAnalyses}회</p>` +
      `<p>계획 ${s.total} · 일치 ${s.counts.PASS} · 불일치 ${s.counts.DIFF} · 실행 오류 ${s.counts.ERROR} · 보류 ${s.counts.BLOCKED} · 미실행 ${s.counts.NOT_RUN} · 중지 ${s.counts.CANCELLED}</p>` +
      `<p>완전 통과율 ${esc(s.fullPassRate)} · 비교 일치율 ${esc(s.compareMatchRate)}</p>` +
      `<table><thead><tr><th>결과</th><th>케이스</th><th>발견 내용</th><th>사유</th></tr></thead><tbody>${rows}</tbody></table></body></html>`,
  );
}

// ── JUnit ──────────────────────────────────────────
export interface TargetBuildInfo {
  buildTool: 'gradle' | 'maven' | null;
  javaVersion: string | null;
  springBoot: string | null;
  junit: 'junit5' | 'junit4' | null;
  template: 'junit5-spring-boot3' | 'junit5-spring-boot2' | 'junit4-spring' | 'design-only';
  reasons: string[];
}

/** 기존 목표 프로젝트의 JDK·Gradle·JUnit·Spring 버전 탐지 (읽기만) */
export function detectTargetBuild(root: string | null): TargetBuildInfo {
  const reasons: string[] = [];
  if (!root || !existsSync(root)) return { buildTool: null, javaVersion: null, springBoot: null, junit: null, template: 'design-only', reasons: ['대상 프로젝트 미지정 — 설계 목록과 의존성 요구만 내보냄'] };
  const read = (f: string) => (existsSync(path.join(root, f)) ? readFileSync(path.join(root, f), 'utf8') : '');
  const gradle = read('build.gradle') || read('build.gradle.kts');
  const pom = read('pom.xml');
  const text = gradle || pom;
  const buildTool = gradle ? 'gradle' : pom ? 'maven' : null;
  const boot = /org\.springframework\.boot['"]?\s*version\s*['"]([\d.]+)/.exec(text)?.[1] ?? /<artifactId>spring-boot-starter-parent<\/artifactId>\s*<version>([\d.]+)/.exec(text)?.[1] ?? null;
  const java = /languageVersion\s*=\s*JavaLanguageVersion\.of\((\d+)\)/.exec(text)?.[1] ?? /sourceCompatibility\s*=\s*['"]?(?:JavaVersion\.VERSION_)?([\d_.]+)/.exec(text)?.[1]?.replace('_', '.') ?? /<java\.version>([\d.]+)</.exec(text)?.[1] ?? null;
  const junit = /junit-jupiter|spring-boot-starter-test|useJUnitPlatform/.test(text) ? 'junit5' : /junit:junit:4|<artifactId>junit<\/artifactId>/.test(text) ? 'junit4' : null;
  if (!buildTool) reasons.push('빌드 파일 없음');
  if (!boot) reasons.push('Spring Boot 버전 미확정');
  if (!java) reasons.push('Java 버전 미확정');
  if (!junit) reasons.push('JUnit 버전 미확정');
  let template: TargetBuildInfo['template'] = 'design-only';
  if (boot && junit === 'junit5') template = Number(boot.split('.')[0]) >= 3 ? 'junit5-spring-boot3' : 'junit5-spring-boot2';
  else if (junit === 'junit4') template = 'junit4-spring';
  if (template === 'design-only') reasons.push('버전 미확정 — 설계 목록과 의존성 요구부터 내보냄');
  return { buildTool, javaVersion: java, springBoot: boot, junit, template, reasons };
}

const javaStr = (s: string) => `"${s.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n')}"`;
const className = (id: string) => `${id.replace(/[^A-Za-z0-9]+(.)?/g, (_, c: string | undefined) => (c ? c.toUpperCase() : '')).replace(/^[^A-Za-z]+/, '').replace(/^./, (c) => c.toUpperCase()) || 'Case'}ContractTest`;

function jsonPathAsserts(body: unknown, base = '$', out: string[] = [], depth = 0): string[] {
  if (depth > 4 || out.length > 30) return out;
  if (body && typeof body === 'object' && !Array.isArray(body)) {
    for (const [k, v] of Object.entries(body as Record<string, unknown>)) jsonPathAsserts(v, `${base}.${k}`, out, depth + 1);
  } else if (Array.isArray(body)) {
    out.push(`.andExpect(jsonPath(${javaStr(base)}, hasSize(${body.length})))`);
  } else if (typeof body === 'string') out.push(`.andExpect(jsonPath(${javaStr(base)}).value(${javaStr(body)}))`);
  else if (typeof body === 'number' || typeof body === 'boolean') out.push(`.andExpect(jsonPath(${javaStr(base)}).value(${String(body)}))`);
  else if (body === null) out.push(`.andExpect(jsonPath(${javaStr(base)}).value(nullValue()))`);
  return out;
}

export interface JunitBundle {
  files: { path: string; content: string }[];
  stages: { generate: '완료'; compile: '미실행' | '환경 차단'; run: '미실행' | '환경 차단'; compareWithOriginal: string };
  regressionBasis: '충분' | '회귀 기준 부족';
  build: TargetBuildInfo;
}

export function generateJunit(suite: Suite, results: CaseResult[], targetRoot: string | null, tools: ToolProbe = probeTools(), basePackage = 'verification.generated'): JunitBundle {
  const build = detectTargetBuild(targetRoot);
  const files: { path: string; content: string }[] = [];
  const pkgPath = basePackage.replace(/\./g, '/');
  const boot3 = build.template === 'junit5-spring-boot3';
  let weak = 0;
  for (const tc of suite.cases) {
    const r = results.find((x) => x.caseId === tc.caseId);
    const exp = maskDeep(tc.baseline);
    if (!exp || tc.expectedSource === 'estimated' || !tc.expectedSource) weak++;
    files.push({ path: `fixtures/${tc.caseId}.json`, content: JSON.stringify({ caseId: tc.caseId, mappingId: tc.mappingId, input: maskDeep(tc.input), expected: exp ?? null, expectedSource: tc.expectedSource ?? 'estimated', approved: tc.expectedSource === 'reviewed-baseline' || tc.expectedSource === 'business-rule', compareRule: r ? 'verify-engine' : null, lastStatus: r?.status ?? 'NOT_RUN' }, null, 2) });
    if (build.template === 'design-only' || !tc.target) continue;
    const cls = className(tc.caseId);
    const req = tc.target.request;
    const asserts = jsonPathAsserts(exp?.body);
    files.push({
      path: `src/test/java/${pkgPath}/${cls}.java`,
      content: [
        `package ${basePackage};`,
        '',
        '// 생성 초안 — 컴파일·실행하지 않았습니다. 기대값 출처: ' + (tc.expectedSource ?? 'estimated'),
        build.junit === 'junit4' ? 'import org.junit.Test;' : 'import org.junit.jupiter.api.Test;',
        'import org.springframework.beans.factory.annotation.Autowired;',
        'import org.springframework.boot.test.autoconfigure.web.servlet.AutoConfigureMockMvc;',
        'import org.springframework.boot.test.context.SpringBootTest;',
        'import org.springframework.test.web.servlet.MockMvc;',
        'import static org.hamcrest.Matchers.*;',
        'import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.*;',
        'import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.*;',
        '',
        '@SpringBootTest',
        '@AutoConfigureMockMvc',
        `class ${cls} {`,
        '    @Autowired',
        '    MockMvc mvc;',
        '',
        '    @Test',
        `    void ${tc.caseId.replace(/[^A-Za-z0-9]/g, '_')}_matchesBaseline() throws Exception {`,
        `        mvc.perform(${req.method.toLowerCase() === 'post' ? 'post' : req.method.toLowerCase() === 'put' ? 'put' : req.method.toLowerCase() === 'delete' ? 'delete' : 'get'}(${javaStr(req.path)}))`,
        `            .andExpect(status().is(${exp?.status ?? 200}))`,
        ...asserts.map((a) => `            ${a}`),
        '            ;',
        '    }',
        '}',
        '',
      ].join('\n'),
    });
  }
  // 파일 비교 케이스(대상 요청 정의 없음)는 기준 응답 fixture + 계약 목록으로
  const contractList = suite.cases.map((c) => `| ${c.caseId} | ${c.mappingId} | ${c.target ? `${c.target.request.method} ${c.target.request.path}` : '요청 정의 없음(파일 비교)'} | ${c.requiredChecks.join(', ')} | ${c.expectedSource ?? 'estimated'} |`);
  const compile = tools.java && (tools.gradle || tools.maven) ? '미실행' : '환경 차단';
  const allResults = results.length ? `${results.filter((r) => r.status === 'PASS').length}/${results.length} 일치 (로컬 비교 엔진, 실제 실행 아님)` : '미실행';
  files.push({
    path: 'VERIFICATION.md',
    content: maskText(
      [
        `# JUnit 초안 — ${suite.name}`,
        '',
        `- 템플릿: ${build.template} (빌드 ${build.buildTool ?? '미확정'}, Java ${build.javaVersion ?? '미확정'}, Spring Boot ${build.springBoot ?? '미확정'}, ${build.junit ?? 'JUnit 미확정'})`,
        ...build.reasons.map((r) => `- ${r}`),
        '',
        '| 단계 | 상태 |',
        '|---|---|',
        '| 코드 생성 | 완료 |',
        `| 컴파일 | ${compile}${compile === '환경 차단' ? ` (${tools.details.join(', ')})` : ' (이 도구는 실행하지 않음)'} |`,
        `| 실행 | ${compile} |`,
        `| 원본과 대조 | ${allResults} |`,
        '',
        weak ? `> 회귀 기준 부족: ${weak}개 케이스의 기대값이 승인된 원본 관측·기준 응답이 아닙니다. 생성한 테스트가 스스로 계산한 기대값만 확인하면 회귀를 잡지 못합니다.` : '> 모든 케이스 기대값이 원본 관측 또는 검토된 기준 응답입니다.',
        '',
        '## 필요한 테스트 의존성',
        '',
        '- spring-boot-starter-test (JUnit 5, MockMvc, Hamcrest)',
        '',
        '## 계약 목록',
        '',
        '| 케이스 | 매핑 | 요청 | 필수 검증 | 기대값 출처 |',
        '|---|---|---|---|---|',
        ...contractList,
        '',
      ].join('\n'),
    ),
  });
  void boot3;
  return { files, stages: { generate: '완료', compile, run: compile, compareWithOriginal: allResults }, regressionBasis: weak ? '회귀 기준 부족' : '충분', build };
}

export class LeakError extends Error {
  readonly status = 422;
  constructor(public leaks: string[]) {
    super(`내보내기 전 검사에서 민감 정보 흔적이 발견되어 중단했습니다: ${leaks.join(', ')}`);
    this.name = 'LeakError';
  }
}

export interface ExportResult {
  exportId: string;
  dir: string;
  files: string[];
  zip: Buffer;
  junit?: JunitBundle;
}

export async function writeExport(x: ReportInput, formats: ExportFormat[], opts: { dataDir?: string; targetRoot?: string | null; tools?: ToolProbe; secrets?: string[] } = {}): Promise<ExportResult> {
  const bad = formats.filter((f) => !EXPORT_FORMATS.includes(f));
  if (bad.length || !formats.length) throw new Error(`허용된 형식: ${EXPORT_FORMATS.join(', ')}`);
  const entries: { path: string; content: string }[] = [];
  if (formats.includes('markdown')) entries.push({ path: 'report.md', content: reportMarkdown(x) });
  if (formats.includes('csv')) entries.push({ path: 'results.csv', content: reportCsv(x) });
  if (formats.includes('html')) entries.push({ path: 'report.html', content: reportHtml(x) });
  if (formats.includes('json')) entries.push({ path: 'results.json', content: JSON.stringify(maskDeep({ manifest: x.manifest, summary: x.summary, results: x.results }), null, 2) });
  let junit: JunitBundle | undefined;
  if (formats.includes('junit')) {
    junit = generateJunit(x.suite, x.results, opts.targetRoot ?? null, opts.tools);
    for (const f of junit.files) entries.push({ path: `junit/${f.path}`, content: f.content });
  }
  const leaks = entries.flatMap((e) => findLeaks(e.content, opts.secrets ?? []).map((l) => `${e.path}: ${l}`));
  if (leaks.length) throw new LeakError(leaks);
  const exportId = newId();
  const dir = path.join(verificationDir(x.manifest.projectId, opts.dataDir), 'exports', exportId);
  for (const e of entries) {
    const p = path.join(dir, ...e.path.split('/'));
    await mkdir(path.dirname(p), { recursive: true });
    await writeFile(p, e.content, 'utf8');
  }
  const zip = buildZip(entries.map((e) => ({ path: e.path, content: e.content })));
  await writeFile(path.join(dir, `verification-${x.manifest.runId}.zip`), zip);
  return { exportId, dir, files: entries.map((e) => e.path), zip, junit };
}

export { getPointer };
