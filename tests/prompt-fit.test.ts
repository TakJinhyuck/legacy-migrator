import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { generateReport } from '../src/lib/analyzer/generate';
import { assemblePrompt, compactSource, fitPrompt, type ContextFile } from '../src/lib/analyzer/promptTemplate';
import { promptLimitFor } from '../src/lib/llm';
import { AiFailure } from '../src/lib/ai/diagnose';
import { createMockBackend } from '../src/lib/ai/mock';
import type { LlmBackend } from '../src/lib/ai/types';
import { scanProject, type ScanResult } from '../src/lib/scanner';
import { DEFAULT_SCANNER_CONFIG } from '../src/lib/scanner/config';
import { connectionStatus } from '../src/lib/settings/status';
import { resolveSettings } from '../src/lib/settings/store';

/** n 줄짜리 가짜 소스 조각 (줄마다 번호가 있어 앞/뒤 보존을 확인할 수 있다) */
function file(id: string, layer: ContextFile['layer'], lines: number, width = 60): ContextFile {
  const body = Array.from({ length: lines }, (_, i) => `        line${String(i + 1).padStart(4, '0')} ${'x'.repeat(width)}`).join('\n');
  return { id, layer, label: `${layer} — ${id}`, file: `src/${id}.java`, startLine: 1, endLine: lines, language: layer === 'xml' ? 'xml' : 'java', content: body };
}

describe('소스 공백 정리 (compactSource)', () => {
  it('줄 수는 그대로, 공통 들여쓰기 제거 + 남은 들여쓰기 절반 + 줄 끝 공백 제거', () => {
    const src = '        public void a() {   \n            if (x) {\n\t\t\t\treturn;\n            }\n\n        }';
    const out = compactSource(src);
    assert.equal(out.split('\n').length, src.split('\n').length, '행 번호가 맞도록 줄 수를 유지한다');
    assert.equal(out, 'public void a() {\n  if (x) {\n    return;\n  }\n\n}');
    assert.ok(out.length < src.length);
  });
});

describe('길이 제한 맞추기 (fitPrompt)', () => {
  const facts = '- 분석 대상: API /order/list.do';
  const ctrl = file('Ctrl', 'controller', 40);
  const svc = file('Svc', 'service', 400);
  const dao = file('Dao', 'dao', 20);
  const xml = file('Xml', 'xml', 120);
  const all = [ctrl, svc, dao, xml];

  it('제한이 없거나(0) 안에 들어가면 그대로 둔다', () => {
    const full = assemblePrompt(facts, all);
    for (const limit of [0, full.length]) {
      const r = fitPrompt(facts, all, limit);
      assert.equal(r.prompt, full);
      assert.deepEqual([r.trimmed, r.omitted, r.overLimit], [[], [], false]);
    }
  });

  it('넘으면 SQL(XML)·DAO 를 먼저 온전히 넣고, 큰 Service 는 앞뒤만 남겨 제한 안으로 맞춘다', () => {
    const full = assemblePrompt(facts, all);
    const limit = Math.floor(full.length * 0.5);
    const r = fitPrompt(facts, all, limit);
    assert.ok(r.prompt.length <= limit, `${r.prompt.length} <= ${limit}`);
    assert.equal(r.originalLength, full.length);
    assert.equal(r.overLimit, false);
    assert.ok(r.prompt.includes(compactSource(xml.content)), 'XML 은 온전히 들어간다');
    assert.ok(r.prompt.includes(compactSource(dao.content)), 'DAO 는 온전히 들어간다');
    assert.deepEqual(r.trimmed.map((t) => t.id), ['Svc']);
    const t = r.trimmed[0];
    assert.ok(t.keptLines > 0 && t.keptLines < t.totalLines);
    assert.match(r.prompt, /line0001 .*\n/, '앞부분을 남긴다');
    assert.match(r.prompt, /line0400 /, '끝부분을 남긴다');
    assert.match(r.prompt, /\/\/ … 중략: 원본 400행 중 \d+행 생략 …/);
    assert.match(r.prompt, /길이 제한\(최대 [\d,]+자\)/);
    assert.match(r.prompt, /"확인 필요"/);
    // 원래 순서(Controller → Service → DAO → XML)를 유지한다
    const pos = ['### controller', '### service', '### dao', '### xml'].map((h) => r.prompt.indexOf(h));
    assert.deepEqual([...pos].sort((a, b) => a - b), pos);
  });

  it('자리가 거의 없으면 우선순위가 낮은 조각부터 뺀다', () => {
    const base = assemblePrompt(facts, [xml]);
    const r = fitPrompt(facts, all, base.length + 700);
    assert.ok(r.prompt.length <= base.length + 700);
    assert.ok(r.prompt.includes(compactSource(xml.content)));
    assert.ok(r.omitted.some((o) => o.id === 'Svc'));
    assert.ok(r.omitted.some((o) => o.id === 'Ctrl'));
    assert.match(r.prompt, /뺀 조각: .*service — Svc/);
  });

  it('XML 이 잘리면 XML 주석으로 중략을 표시한다', () => {
    const big = file('BigXml', 'xml', 600);
    const r = fitPrompt(facts, [big], 12_000);
    assert.ok(r.prompt.length <= 12_000);
    assert.match(r.prompt, /<!-- … 중략: 원본 600행 중 \d+행 생략 … -->/);
  });

  it('팩트만으로도 넘으면 overLimit', () => {
    const r = fitPrompt('x'.repeat(5000), all, 3000);
    assert.equal(r.overLimit, true);
  });
});

describe('연결 방식별 제한과 생성 흐름', () => {
  let scan: ScanResult;
  let dir: string;
  before(async () => {
    scan = await scanProject(path.resolve('fixtures/sample-legacy'), { config: DEFAULT_SCANNER_CONFIG });
    dir = await mkdtemp(path.join(os.tmpdir(), 'lm-fit-'));
  });
  after(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('Agent API 기본 50,000자, 환경변수로 변경, Mock·정적 분석은 제한 없음', () => {
    const agent = resolveSettings({ llmProvider: 'agent' }, { env: {} });
    assert.equal(promptLimitFor(agent), 50_000);
    assert.equal(connectionStatus(agent).maxPromptChars, 50_000);
    assert.equal(promptLimitFor(resolveSettings({ llmProvider: 'agent' }, { env: { AGENT_MAX_PROMPT_CHARS: '30000' } })), 30_000);
    assert.equal(promptLimitFor(resolveSettings({ llmProvider: 'agent' }, { env: { AGENT_MAX_PROMPT_CHARS: 'abc' } })), 50_000);
    assert.equal(promptLimitFor(resolveSettings({ llmProvider: 'mock' }, { env: { AGENT_MAX_PROMPT_CHARS: '40000' } })), 0);
    assert.equal(connectionStatus(resolveSettings({}, { env: {} })).maxPromptChars, 0);
  });

  it('제한을 넘으면 줄인 프롬프트로 호출하고, 설계서 맨 위에 줄인 내용을 남긴다', async () => {
    let sent = '';
    const mock = createMockBackend({ delayMs: 1 });
    const backend: LlmBackend = { generate: async (p, o) => ((sent = p), mock.generate(p, o)) };
    const settings = resolveSettings({ llmProvider: 'agent' }, { env: { AGENT_MAX_PROMPT_CHARS: '5200' } });
    const out = await generateReport({ scan, unitId: 'api.OrderController.orderDetail', settings, dataDir: dir, llm: { backend } });
    assert.equal(out.kind, 'generated');
    if (out.kind !== 'generated') return;
    assert.ok(sent.length <= 5200, `보낸 프롬프트 ${sent.length}자`);
    assert.ok(out.fit, '줄인 요약을 돌려준다');
    assert.ok(out.fit!.originalLength > 5200);
    assert.match(out.report.markdown, /^> ⚠️ 프롬프트 길이 제한\(5,200자\)/);
    assert.deepEqual(out.missing, [], '맨 위 안내가 있어도 5개 섹션 검사는 그대로');
  });

  it('제한 안이면 안내 없이 그대로 만든다', async () => {
    const settings = resolveSettings({ llmProvider: 'agent' }, { env: {} });
    const out = await generateReport({ scan, unitId: 'api.OrderController.orderList', settings, dataDir: dir, llm: { backend: createMockBackend({ delayMs: 1 }) } });
    assert.equal(out.kind, 'generated');
    if (out.kind !== 'generated') return;
    assert.equal(out.fit, undefined);
    assert.doesNotMatch(out.report.markdown, /프롬프트 길이 제한/);
  });

  it('팩트만으로도 넘으면 AI 를 부르지 않고 too_long 오류', async () => {
    let calls = 0;
    const backend: LlmBackend = { generate: async () => (calls++, { text: 'x' }) };
    const settings = resolveSettings({ llmProvider: 'agent' }, { env: { AGENT_MAX_PROMPT_CHARS: '500' } });
    await assert.rejects(
      generateReport({ scan, unitId: 'api.OrderController.orderDetail', settings, dataDir: dir, regenerate: true, llm: { backend } }),
      (e: unknown) => e instanceof AiFailure && e.code === 'too_long',
    );
    assert.equal(calls, 0);
  });
});
