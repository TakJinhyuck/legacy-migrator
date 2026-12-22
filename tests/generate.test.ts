import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { generateReport } from '../src/lib/analyzer/generate';
import { reportFile, safeReportName, loadReport, normalizeReport, missingSections } from '../src/lib/analyzer/reportStore';
import { REPORT_SECTIONS } from '../src/lib/analyzer/promptTemplate';
import { failure, AiFailure } from '../src/lib/ai/diagnose';
import { createMockBackend } from '../src/lib/ai/mock';
import type { LlmBackend } from '../src/lib/ai/types';
import { scanProject, type ScanResult } from '../src/lib/scanner';
import { DEFAULT_SCANNER_CONFIG } from '../src/lib/scanner/config';
import { resolveSettings } from '../src/lib/settings/store';
import { loadUsage, recordUsage } from '../src/lib/settings/usage';

const mockSettings = (extra: Parameters<typeof resolveSettings>[0] = {}) => resolveSettings({ llmProvider: 'mock', ...extra }, { env: {} });
const UNIT = 'api.OrderController.orderDetail';

describe('전환 설계서 생성 (Mock)', () => {
  let scan: ScanResult;
  let dir: string;
  before(async () => {
    scan = await scanProject(path.resolve('fixtures/sample-legacy'), { config: DEFAULT_SCANNER_CONFIG });
  });
  const fresh = async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), 'lm-gen-'));
    return dir;
  };
  after(async () => {
    if (dir) await rm(dir, { recursive: true, force: true });
  });

  it('생성 → 5개 고정 섹션 + FC_* "DB 함수 본문 확인 필요" + 저장 + 원장 기록', async () => {
    const d = await fresh();
    const out = await generateReport({ scan, unitId: UNIT, settings: mockSettings(), dataDir: d, llm: { backend: createMockBackend({ delayMs: 1 }) } });
    assert.equal(out.kind, 'generated');
    if (out.kind !== 'generated') return;
    for (const s of REPORT_SECTIONS) assert.ok(out.report.markdown.includes(s), s);
    assert.deepEqual(out.missing, []);
    assert.match(out.report.markdown, /DB 함수 본문 확인 필요/);
    assert.match(out.report.markdown, /Mock 응답/);
    assert.match(out.report.markdown, /SHOP\.FC_CALC_FEE/);
    // 프로젝트·revision 범위 저장소 (G04): workspace/projects/{projectId}/reports/{unitHash}/{revision}/report.md
    assert.ok(out.report.file.startsWith(path.join(d, 'workspace', 'projects')), out.report.file);
    assert.ok(out.report.projectId && out.report.revision);
    assert.equal(out.report.manifest?.provider, 'mock');
    assert.ok(Object.keys(out.report.manifest?.sources ?? {}).length > 0, '분석에 쓴 원본 해시를 manifest 에 남긴다');
    assert.equal(await loadReport(UNIT, d), null, '구형 경로에는 쓰지 않는다');
    assert.equal((await readFile(out.report.file, 'utf8')).trim(), out.report.markdown.trim());
    const ledger = await loadUsage(d);
    assert.equal(ledger.length, 1);
    assert.equal(ledger[0].status, 'success');
    assert.equal(ledger[0].unitId, UNIT);
    assert.deepEqual(Object.keys(ledger[0]).sort(), ['at', 'provider', 'status', 'unitId'], '토큰 수 등 추정치는 기록하지 않는다');
  });

  it('이미 생성된 설계서가 있으면 재호출 없이 캐시를 돌려주고 AI 를 호출하지 않는다', async () => {
    const d = await fresh();
    let calls = 0;
    const backend: LlmBackend = { generate: async (p, o) => (calls++, createMockBackend({ delayMs: 1 }).generate(p, o)) };
    const run = (regenerate?: boolean) => generateReport({ scan, unitId: UNIT, settings: mockSettings(), dataDir: d, regenerate, llm: { backend } });
    assert.equal((await run()).kind, 'generated');
    assert.equal((await run()).kind, 'cached');
    assert.equal((await run()).kind, 'cached');
    assert.equal(calls, 1);
    assert.equal((await loadUsage(d)).length, 1);
    assert.equal((await run(true)).kind, 'generated');
    assert.equal(calls, 2);
    assert.equal((await loadUsage(d)).length, 2);
  });

  it('AI 미연결(none)이어도 캐시된 설계서는 읽을 수 있고, 새 생성은 한국어 오류', async () => {
    const d = await fresh();
    await generateReport({ scan, unitId: UNIT, settings: mockSettings(), dataDir: d, llm: { backend: createMockBackend({ delayMs: 1 }) } });
    const none = resolveSettings({}, { env: {} });
    assert.equal((await generateReport({ scan, unitId: UNIT, settings: none, dataDir: d })).kind, 'cached');
    await assert.rejects(generateReport({ scan, unitId: 'api.CodeController.codeDetail', settings: none, dataDir: d }), (e: unknown) => e instanceof AiFailure && /연결되어 있지 않/.test(e.message));
    assert.equal((await loadUsage(d)).length, 1);
  });

  it('이전 호출 기록이 많아도 확인 없이 바로 생성한다 (호출 한도 없음)', async () => {
    const d = await fresh();
    for (let i = 0; i < 50; i++) await recordUsage({ unitId: `old${i}`, status: 'success', provider: 'mcp-mock' }, d);
    const out = await generateReport({ scan, unitId: UNIT, settings: mockSettings(), dataDir: d, llm: { backend: createMockBackend({ delayMs: 1 }) } });
    assert.equal(out.kind, 'generated');
    assert.equal((await loadUsage(d)).length, 51);
  });

  it('[중단]: AbortSignal 로 취소하면 aborted 로 기록되고 설계서는 저장되지 않는다', async () => {
    const d = await fresh();
    const ac = new AbortController();
    const p = generateReport({ scan, unitId: UNIT, settings: mockSettings(), dataDir: d, signal: ac.signal, llm: { backend: createMockBackend({ delayMs: 5000 }) } });
    setTimeout(() => ac.abort(), 50);
    await assert.rejects(p, (e: unknown) => e instanceof AiFailure && e.code === 'aborted');
    assert.equal(await loadReport(UNIT, d), null);
    const [e] = await loadUsage(d);
    assert.equal(e.status, 'aborted');
    assert.equal(e.reason, 'aborted');
  });

  it('실패: 인증 오류·서버 오류 모두 failed 와 사유 코드로 기록한다', async () => {
    const d = await fresh();
    const failing = (code: Parameters<typeof failure>[0]): LlmBackend => ({ generate: async () => Promise.reject(failure(code)) });
    const run = (code: Parameters<typeof failure>[0]) => generateReport({ scan, unitId: UNIT, settings: mockSettings(), dataDir: d, llm: { backend: failing(code) } });
    await assert.rejects(run('auth'), /401/);
    await assert.rejects(run('server'), /서버 내부 오류/);
    const [a, b] = await loadUsage(d);
    assert.deepEqual([a.status, a.reason], ['failed', 'auth']);
    assert.deepEqual([b.status, b.reason], ['failed', 'server']);
    assert.equal(await loadReport(UNIT, d), null);
  });

  it('섹션이 빠진 응답은 저장하되 누락 섹션을 알려준다', async () => {
    const d = await fresh();
    const noUsage: LlmBackend = { generate: async () => ({ text: '## 1. AS-IS 호출 흐름 및 유지할 핵심 비즈니스 로직\n내용' }) };
    const out = await generateReport({ scan, unitId: 'api.CodeController.codeDetail', settings: mockSettings(), dataDir: d, llm: { backend: noUsage } });
    assert.equal(out.kind === 'generated' && out.missing.length, 4);
    assert.equal((await loadUsage(d))[0].status, 'success');
  });

  it('존재하지 않는 단위는 한국어 오류', async () => {
    const d = await fresh();
    await assert.rejects(generateReport({ scan, unitId: 'api.Nope.nope', settings: mockSettings(), dataDir: d }), /찾을 수 없습니다/);
  });

  it('SQL 단위(미연결 쿼리)도 생성할 수 있다', async () => {
    const d = await fresh();
    const out = await generateReport({ scan, unitId: 'sql.order.selectMonthlyStats', settings: mockSettings(), dataDir: d, llm: { backend: createMockBackend({ delayMs: 1 }) } });
    assert.equal(out.kind, 'generated');
  });
});

describe('설계서 저장소', () => {
  it('unitId 를 안전한 파일명으로 변환한다 (경로 이탈·Windows 금지 문자·한글)', () => {
    assert.equal(safeReportName('api.OrderController.orderList'), 'api.OrderController.orderList');
    assert.equal(safeReportName('api.A.m~2'), 'api.A.m~2');
    for (const bad of ['../../etc/passwd', 'a/b\\c:d*e?f"g<h>i|j', '..', '.hidden']) {
      const n = safeReportName(bad);
      assert.ok(!/[\\/:*?"<>|]/.test(n), n);
      assert.ok(!n.startsWith('.'), n);
    }
    assert.notEqual(safeReportName('api.주문.목록'), safeReportName('api.상품.목록'));
    assert.ok(path.resolve(reportFile('../../x', '/data')).startsWith(path.resolve('/data')));
  });
  it('전체를 감싼 markdown 코드펜스를 벗기고, 누락 섹션을 찾는다', () => {
    const body = `${REPORT_SECTIONS[0]}\n내용`;
    assert.equal(normalizeReport('```markdown\n' + body + '\n```'), body + '\n');
    assert.equal(normalizeReport('일반 문서\r\n'), '일반 문서\n');
    assert.equal(missingSections(body).length, 4);
    assert.equal(missingSections(REPORT_SECTIONS.join('\n')).length, 0);
  });
});
