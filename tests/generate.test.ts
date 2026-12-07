import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { generateReport } from '../src/lib/analyzer/generate';
import { reportFile, safeReportName, loadReport, normalizeReport, missingSections } from '../src/lib/analyzer/reportStore';
import { REPORT_SECTIONS } from '../src/lib/analyzer/promptTemplate';
import { failure, McpFailure } from '../src/lib/mcp/diagnose';
import { createMockBackend } from '../src/lib/mcp/mock';
import type { McpBackend } from '../src/lib/mcp/types';
import { scanProject, type ScanResult } from '../src/lib/scanner';
import { DEFAULT_SCANNER_CONFIG } from '../src/lib/scanner/config';
import { resolveSettings } from '../src/lib/settings/store';
import { loadUsage, recordUsage } from '../src/lib/settings/usage';
import { mergeMcpConfig } from '../src/lib/mcp/config';

const mcpConfig = mergeMcpConfig({});
const mockSettings = (extra: Parameters<typeof resolveSettings>[0] = {}) => resolveSettings({ llmProvider: 'mcp', mcpMode: 'mock', ...extra }, { env: {}, mcpConfig });
const UNIT = 'api.OrderController.orderDetail';

describe('전환 설계서 생성 (Mock MCP)', () => {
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
    const out = await generateReport({ scan, unitId: UNIT, settings: mockSettings(), dataDir: d, mcpConfig, llm: { backend: createMockBackend({ delayMs: 1 }) } });
    assert.equal(out.kind, 'generated');
    if (out.kind !== 'generated') return;
    for (const s of REPORT_SECTIONS) assert.ok(out.report.markdown.includes(s), s);
    assert.deepEqual(out.missing, []);
    assert.match(out.report.markdown, /DB 함수 본문 확인 필요/);
    assert.match(out.report.markdown, /Mock 응답/);
    assert.match(out.report.markdown, /SHOP\.FC_CALC_FEE/);
    assert.equal(out.report.file, reportFile(UNIT, d));
    assert.equal((await readFile(out.report.file, 'utf8')).trim(), out.report.markdown.trim());
    const ledger = await loadUsage(d);
    assert.equal(ledger.length, 1);
    assert.equal(ledger[0].status, 'success');
    assert.equal(ledger[0].unitId, UNIT);
    assert.ok(ledger[0].inputTokens > 500 && ledger[0].outputTokens > 100);
  });

  it('이미 생성된 설계서가 있으면 재호출 없이 캐시를 돌려주고 토큰을 쓰지 않는다', async () => {
    const d = await fresh();
    let calls = 0;
    const backend: McpBackend = { ...createMockBackend({ delayMs: 1 }), generate: async (p, o) => (calls++, createMockBackend({ delayMs: 1 }).generate(p, o)) };
    const run = (regenerate?: boolean) => generateReport({ scan, unitId: UNIT, settings: mockSettings(), dataDir: d, mcpConfig, regenerate, llm: { backend } });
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
    await generateReport({ scan, unitId: UNIT, settings: mockSettings(), dataDir: d, mcpConfig, llm: { backend: createMockBackend({ delayMs: 1 }) } });
    const none = resolveSettings({}, { env: {}, mcpConfig });
    assert.equal((await generateReport({ scan, unitId: UNIT, settings: none, dataDir: d, mcpConfig })).kind, 'cached');
    await assert.rejects(generateReport({ scan, unitId: 'api.CodeController.codeDetail', settings: none, dataDir: d, mcpConfig }), (e: unknown) => e instanceof McpFailure && /연결되어 있지 않/.test(e.message));
    assert.equal((await loadUsage(d)).length, 1);
  });

  it('예산 80%/100% 에 도달하면 확인 없이는 호출하지 않는다', async () => {
    const d = await fresh();
    await recordUsage({ unitId: 'old', inputTokens: 60000, outputTokens: 10000, estimated: false, status: 'success', provider: 'mcp-mock' }, d);
    let calls = 0;
    const backend: McpBackend = { ...createMockBackend({ delayMs: 1 }), generate: async (p, o) => (calls++, createMockBackend({ delayMs: 1 }).generate(p, o)) };
    const base = { scan, unitId: UNIT, dataDir: d, mcpConfig, llm: { backend } };

    const warn = await generateReport({ ...base, settings: mockSettings({ monthlyTokenBudget: 90000 }) });
    assert.equal(warn.kind, 'confirm');
    if (warn.kind === 'confirm') {
      assert.equal(warn.level, 'warn');
      assert.equal(warn.used, 70000);
      assert.ok(warn.estimate.inputTokens > 0);
    }
    const over = await generateReport({ ...base, settings: mockSettings({ monthlyTokenBudget: 72000 }) });
    assert.equal(over.kind === 'confirm' && over.level, 'over');
    assert.equal(calls, 0);

    const ok = await generateReport({ ...base, settings: mockSettings({ monthlyTokenBudget: 72000 }), confirmOverBudget: true });
    assert.equal(ok.kind, 'generated');
    assert.equal(calls, 1);
  });

  it('[중단]: AbortSignal 로 취소하면 aborted 로 기록되고 설계서는 저장되지 않는다', async () => {
    const d = await fresh();
    const ac = new AbortController();
    const p = generateReport({ scan, unitId: UNIT, settings: mockSettings(), dataDir: d, mcpConfig, signal: ac.signal, llm: { backend: createMockBackend({ delayMs: 5000 }) } });
    setTimeout(() => ac.abort(), 50);
    await assert.rejects(p, (e: unknown) => e instanceof McpFailure && e.code === 'aborted');
    assert.equal(await loadReport(UNIT, d), null);
    const [e] = await loadUsage(d);
    assert.equal(e.status, 'aborted');
    assert.equal(e.outputTokens, 0);
    assert.ok(e.estimated);
  });

  it('실패: 인증 오류는 failed 로 기록하되 토큰 0, 서버 오류는 입력 추정치 기록', async () => {
    const d = await fresh();
    const failing = (code: Parameters<typeof failure>[0]): McpBackend => ({ mode: 'live', listTools: async () => [], generate: async () => Promise.reject(failure(code)) });
    const run = (code: Parameters<typeof failure>[0]) => generateReport({ scan, unitId: UNIT, settings: mockSettings(), dataDir: d, mcpConfig, llm: { backend: failing(code) } });
    await assert.rejects(run('auth'), /401/);
    await assert.rejects(run('server'), /서버 내부 오류/);
    const [a, b] = await loadUsage(d);
    assert.deepEqual([a.status, a.inputTokens, a.reason], ['failed', 0, 'auth']);
    assert.deepEqual([b.status, b.reason], ['failed', 'server']);
    assert.ok(b.inputTokens > 0);
    assert.equal(await loadReport(UNIT, d), null);
  });

  it('응답 usage 가 있으면 그 값을, 없으면 길이 기반 추정(estimated)을 기록한다', async () => {
    const d = await fresh();
    const withUsage: McpBackend = { mode: 'live', listTools: async () => [], generate: async () => ({ text: REPORT_SECTIONS.join('\n\n'), usage: { inputTokens: 4321, outputTokens: 876 } }) };
    await generateReport({ scan, unitId: UNIT, settings: mockSettings(), dataDir: d, mcpConfig, llm: { backend: withUsage } });
    const noUsage: McpBackend = { mode: 'live', listTools: async () => [], generate: async () => ({ text: '## 1. AS-IS 호출 흐름 및 유지할 핵심 비즈니스 로직\n내용' }) };
    const out = await generateReport({ scan, unitId: 'api.CodeController.codeDetail', settings: mockSettings(), dataDir: d, mcpConfig, llm: { backend: noUsage } });
    const [u1, u2] = await loadUsage(d);
    assert.deepEqual([u1.inputTokens, u1.outputTokens, u1.estimated], [4321, 876, false]);
    assert.equal(u2.estimated, true);
    assert.equal(out.kind === 'generated' && out.missing.length, 4);
  });

  it('존재하지 않는 단위는 한국어 오류', async () => {
    const d = await fresh();
    await assert.rejects(generateReport({ scan, unitId: 'api.Nope.nope', settings: mockSettings(), dataDir: d, mcpConfig }), /찾을 수 없습니다/);
  });

  it('SQL 단위(미연결 쿼리)도 생성할 수 있다', async () => {
    const d = await fresh();
    const out = await generateReport({ scan, unitId: 'sql.order.selectMonthlyStats', settings: mockSettings(), dataDir: d, mcpConfig, llm: { backend: createMockBackend({ delayMs: 1 }) } });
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
