import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { createMockBackend } from '../src/lib/ai/mock';
import type { LlmBackend } from '../src/lib/ai/types';
import { generateReport } from '../src/lib/analyzer/generate';
import { buildFactsMarkdown, collectContextFiles } from '../src/lib/analyzer/promptBuilder';
import { assembleFinalPrompt, assemblePrompt, MEMO_MARK, planGroups, type ContextFile } from '../src/lib/analyzer/promptTemplate';
import { findUnit } from '../src/lib/analyzer/units';
import { scanProject, type ScanResult } from '../src/lib/scanner';
import { DEFAULT_SCANNER_CONFIG } from '../src/lib/scanner/config';
import { resolveSettings } from '../src/lib/settings/store';
import { loadUsage } from '../src/lib/settings/usage';

const DETAIL = 'api.OrderController.orderDetail';

/** n 줄짜리 가짜 소스 조각 */
function file(id: string, layer: ContextFile['layer'], lines: number, branches: number[]): ContextFile {
  const body = Array.from({ length: lines }, (_, i) => `line${i + 1} ${'x'.repeat(60)}`).join('\n');
  return { id, layer, label: `${layer} — ${id}`, file: `src/${id}`, startLine: 1, endLine: lines, language: layer === 'xml' ? 'xml' : 'java', content: body, branches };
}

describe('그룹 분석 계획 (planGroups)', () => {
  const facts = '- 분석 대상: API /x.do';
  // Controller·Service 는 세 경로 공통, DAO·XML 은 경로별
  const files = [
    file('ctrl', 'controller', 20, [0, 1, 2]),
    file('svc', 'service', 60, [0, 1, 2]),
    file('daoA', 'dao', 10, [0]),
    file('daoB', 'dao', 10, [1]),
    file('daoC', 'dao', 10, [2]),
    file('xmlA', 'xml', 120, [0]),
    file('xmlB', 'xml', 120, [1]),
    file('xmlC', 'xml', 120, [2]),
  ];

  it('제한이 없거나 전체가 제한 안이면 나누지 않는다', () => {
    assert.equal(planGroups(facts, files, 0), null);
    assert.equal(planGroups(facts, files, 10_000_000), null);
  });

  it('경로별로 묶고, 공통 상위 코드는 모든 그룹에 넣고, 각 그룹은 제한 안에 든다', () => {
    const limit = 16_000;
    assert.ok(assemblePrompt(facts, files).length > limit);
    const plan = planGroups(facts, files, limit)!;
    assert.ok(plan, '계획이 나와야 한다');
    assert.ok(plan.groups.length >= 2);
    assert.equal(plan.calls, plan.groups.length + 1);
    for (const g of plan.groups) {
      assert.ok(g.fit.prompt.length <= limit, `그룹 ${g.index} ${g.fit.prompt.length}자`);
      assert.ok(g.fileIds.includes('ctrl') && g.fileIds.includes('svc'), '공통 상위 코드가 빠지면 흐름이 끊긴다');
      assert.ok(g.fit.prompt.includes(MEMO_MARK));
      assert.match(g.fit.prompt, new RegExp(`그룹 ${g.index}/${plan.groups.length}`));
    }
    // 모든 경로 전용 조각이 어느 그룹엔가 들어간다
    for (const id of ['xmlA', 'xmlB', 'xmlC', 'daoA', 'daoB', 'daoC']) assert.ok(plan.groups.some((g) => g.fileIds.includes(id)), id);
  });

  it('제한 안에서 이웃 경로를 합쳐 호출 횟수를 줄인다', () => {
    const loose = planGroups(facts, files, 26_000)!;
    const tight = planGroups(facts, files, 16_000)!;
    assert.ok(loose && tight);
    assert.ok(loose.groups.length < tight.groups.length, `${loose.groups.length} < ${tight.groups.length}`);
  });

  it('경로가 하나뿐이면 나눌 수 없다 (null)', () => {
    const single = files.map((f) => ({ ...f, branches: [0] }));
    assert.equal(planGroups(facts, single, 16_000), null);
    assert.equal(planGroups(facts, files.map((f) => ({ ...f, branches: undefined })), 16_000), null);
  });

  it('마지막 단계: 메모가 넘치면 뒷부분을 똑같이 나눠 자른다', () => {
    const memos = ['a'.repeat(5000), 'b'.repeat(5000)];
    const ok = assembleFinalPrompt(facts, ['A', 'B'], memos, 0);
    assert.equal(ok.truncated, 0);
    assert.match(ok.prompt, /\[그룹별 분석 메모\]만 근거로/);
    assert.match(ok.prompt, /## \[그룹 2\/2\] B/);
    const cut = assembleFinalPrompt(facts, ['A', 'B'], memos, ok.prompt.length - 3000);
    assert.equal(cut.truncated, 2);
    assert.equal(cut.overLimit, false);
    assert.ok(cut.prompt.length <= ok.prompt.length - 3000);
    assert.match(cut.prompt, /메모 뒷부분 생략/);
  });
});

describe('그룹 분석 생성 흐름 (샘플 /order/detail.do)', () => {
  let scan: ScanResult;
  let dir: string;
  before(async () => {
    scan = await scanProject(path.resolve('fixtures/sample-legacy'), { config: DEFAULT_SCANNER_CONFIG });
  });
  after(async () => {
    if (dir) await rm(dir, { recursive: true, force: true });
  });
  const fresh = async () => (dir = await mkdtemp(path.join(os.tmpdir(), 'lm-group-')));
  const agent = (limit: number) => resolveSettings({ llmProvider: 'agent' }, { env: { AGENT_MAX_PROMPT_CHARS: String(limit) } });

  it('소스 조각마다 속한 호출 경로를 표시한다 (Controller·Service 는 두 경로 공통)', async () => {
    const files = await collectContextFiles(scan, findUnit(scan, DETAIL, DEFAULT_SCANNER_CONFIG)!);
    const br = (id: string) => files.find((f) => f.id === id)?.branches;
    assert.deepEqual(br('controller:OrderController.orderDetail'), [0, 1]);
    assert.deepEqual(br('service:OrderServiceImpl.getOrderDetail'), [0, 1]);
    assert.deepEqual(br('xml:order.selectOrderDetail'), [0]);
    assert.deepEqual(br('xml:sql:order.orderColumns'), [0], '<include> 조각은 그 쿼리의 경로를 따른다');
    assert.deepEqual(br('xml:resultMap:order.orderResultMap'), [0], 'resultMap 도 그 쿼리의 경로를 따른다');
    assert.deepEqual(br('xml:order.selectOrderItems'), [1]);
  });

  it('mode=group: 그룹마다 메모를 받고 마지막에 합쳐 설계서를 쓴다 (호출 기록도 횟수만큼)', async () => {
    const d = await fresh();
    const unit = findUnit(scan, DETAIL, DEFAULT_SCANNER_CONFIG)!;
    const files = await collectContextFiles(scan, unit);
    const facts = buildFactsMarkdown(scan, unit);
    const limit = assemblePrompt(facts, files).length - 1000;
    const plan = planGroups(facts, files, limit)!;
    assert.ok(plan, '샘플은 두 경로로 나눌 수 있어야 한다');

    const sent: string[] = [];
    const mock = createMockBackend({ delayMs: 1 });
    const backend: LlmBackend = { generate: async (p, o) => (sent.push(p), mock.generate(p, o)) };
    const out = await generateReport({ scan, unitId: DETAIL, settings: agent(limit), dataDir: d, mode: 'group', llm: { backend } });
    assert.equal(out.kind, 'generated');
    if (out.kind !== 'generated') return;

    assert.equal(sent.length, plan.calls);
    assert.ok(sent.slice(0, -1).every((p) => p.includes(MEMO_MARK) && p.length <= limit));
    const last = sent.at(-1)!;
    assert.ok(!last.includes(MEMO_MARK));
    assert.match(last, /# \[그룹별 분석 메모\]/);
    assert.match(last, /\(Mock\) 그룹 1\/2/, '마지막 단계에 그룹 메모가 들어간다');
    assert.ok(last.length <= limit);

    assert.ok(out.group);
    assert.equal(out.group!.calls, plan.calls);
    assert.match(out.report.markdown, /^> ℹ️ 그룹 분석: .*호출 경로별 2개 그룹/);
    assert.deepEqual(out.missing, [], '맨 위 안내가 있어도 5개 섹션 검사는 그대로');
    assert.equal((await loadUsage(d)).length, plan.calls, '호출마다 1회씩 기록');
  });

  it('mode=fit(기본)이면 그대로 1번만 호출한다', async () => {
    const d = await fresh();
    const unit = findUnit(scan, DETAIL, DEFAULT_SCANNER_CONFIG)!;
    const limit = assemblePrompt(buildFactsMarkdown(scan, unit), await collectContextFiles(scan, unit)).length - 1000;
    let calls = 0;
    const mock = createMockBackend({ delayMs: 1 });
    const backend: LlmBackend = { generate: async (p, o) => (calls++, mock.generate(p, o)) };
    const out = await generateReport({ scan, unitId: DETAIL, settings: agent(limit), dataDir: d, llm: { backend } });
    assert.equal(calls, 1);
    assert.ok(out.kind === 'generated' && out.fit && !out.group);
  });

  it('mode=group 이어도 제한 안이면 1번만 호출한다', async () => {
    const d = await fresh();
    let calls = 0;
    const mock = createMockBackend({ delayMs: 1 });
    const backend: LlmBackend = { generate: async (p, o) => (calls++, mock.generate(p, o)) };
    const out = await generateReport({ scan, unitId: DETAIL, settings: agent(50_000), dataDir: d, mode: 'group', llm: { backend } });
    assert.equal(calls, 1);
    assert.ok(out.kind === 'generated' && !out.group && !out.fit);
  });

  it('중간 그룹에서 실패하면 멈추고, 그때까지의 호출은 기록된다', async () => {
    const d = await fresh();
    const unit = findUnit(scan, DETAIL, DEFAULT_SCANNER_CONFIG)!;
    const limit = assemblePrompt(buildFactsMarkdown(scan, unit), await collectContextFiles(scan, unit)).length - 1000;
    let n = 0;
    const backend: LlmBackend = {
      generate: async () => {
        n++;
        if (n === 2) throw new Error('fetch failed');
        return { text: 'memo' };
      },
    };
    await assert.rejects(generateReport({ scan, unitId: DETAIL, settings: agent(limit), dataDir: d, mode: 'group', regenerate: true, llm: { backend } }));
    assert.equal(n, 2, '실패 뒤에는 더 부르지 않는다');
    const ledger = await loadUsage(d);
    assert.deepEqual(
      ledger.map((e) => e.status),
      ['success', 'failed'],
    );
  });
});
