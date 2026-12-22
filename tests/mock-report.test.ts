import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { generateReport } from '../src/lib/analyzer/generate';
import { buildChecklist, createMockBackend, dtoClassName, type Facts } from '../src/lib/ai/mock';
import { scanProject, type ScanResult } from '../src/lib/scanner';
import { DEFAULT_SCANNER_CONFIG } from '../src/lib/scanner/config';
import { resolveSettings } from '../src/lib/settings/store';

const mockSettings = () => resolveSettings({ llmProvider: 'mock' }, { env: {} });

/** 체크리스트 섹션(5번)만 잘라 낸다 */
const checklistOf = (md: string) => md.slice(md.indexOf('## 5.'));

describe('Mock 설계서 — DTO 이름', () => {
  it('camelCase URL 조각의 대소문자를 지킨다', () => {
    assert.equal(dtoClassName('categoryTree'), 'CategoryTree');
    assert.equal(dtoClassName('syncStock'), 'SyncStock');
  });
  it('소문자 한 단어, -, _ 구분 이름도 PascalCase 로 만든다', () => {
    assert.equal(dtoClassName('list'), 'List');
    assert.equal(dtoClassName('sync-stock'), 'SyncStock');
    assert.equal(dtoClassName('order_detail'), 'OrderDetail');
    assert.equal(dtoClassName('--'), 'Sample');
  });
});

describe('Mock 설계서 — 체크리스트', () => {
  const base: Facts = { target: '', queries: [], functions: [], dollar: [], selectKeys: [], callable: [], oracle: [] };

  it('팩트에 없는 항목은 넣지 않고, 비교 테스트 항목은 항상 넣는다', () => {
    const items = buildChecklist(base);
    assert.equal(items.length, 1);
    assert.match(items[0], /비교 테스트/);
  });

  it('시퀀스는 selectKey 또는 .NEXTVAL 이 있을 때만 넣는다', () => {
    assert.ok(!buildChecklist({ ...base, oracle: ['NVL'] }).some((x) => /AUTO_INCREMENT/.test(x)));
    assert.ok(buildChecklist({ ...base, oracle: ['.NEXTVAL'] }).some((x) => /AUTO_INCREMENT/.test(x)));
  });
});

describe('Mock 설계서 — 샘플 레거시', () => {
  let scan: ScanResult;
  let dir: string;
  before(async () => {
    scan = await scanProject(path.resolve('fixtures/sample-legacy'), { config: DEFAULT_SCANNER_CONFIG });
    dir = await mkdtemp(path.join(os.tmpdir(), 'lm-mock-'));
  });
  after(async () => {
    if (dir) await rm(dir, { recursive: true, force: true });
  });

  const generate = async (unitId: string) => {
    const out = await generateReport({ scan, unitId, settings: mockSettings(), dataDir: dir, regenerate: true, llm: { backend: createMockBackend({ delayMs: 1 }) } });
    assert.equal(out.kind, 'generated');
    if (out.kind !== 'generated') throw new Error('unreachable');
    return out.report.markdown;
  };

  it('categoryTree: CategoryTreeRequest, 계층 쿼리 항목, 해당 없는 시퀀스·${} 항목 없음', async () => {
    const md = await generate('api.ProductController.categoryTree');
    assert.match(md, /public class CategoryTreeRequest \{/);
    const list = checklistOf(md);
    for (const kw of ['WITH RECURSIVE', 'START WITH', 'CONNECT BY', 'ORDER SIBLINGS BY', 'SYS_CONNECT_BY_PATH', 'FC_GET_CODE_NM']) assert.ok(list.includes(kw), kw);
    assert.doesNotMatch(list, /AUTO_INCREMENT/);
    assert.doesNotMatch(list, /\$\{\}/);
    assert.doesNotMatch(list, /ROWNUM/);
  });

  it('order/list: ROWNUM·(+)·${sortColumn} 항목은 넣고 시퀀스·계층 쿼리 항목은 넣지 않는다', async () => {
    const md = await generate('api.OrderController.orderList');
    assert.match(md, /public class ListRequest \{/);
    const list = checklistOf(md);
    assert.match(list, /ROWNUM/);
    assert.match(list, /\(\+\)/);
    assert.match(list, /sortColumn/);
    assert.match(list, /옵티마이저 힌트/);
    assert.doesNotMatch(list, /AUTO_INCREMENT/);
    assert.doesNotMatch(list, /WITH RECURSIVE/);
  });

  it('order/save: 시퀀스·MERGE·|| 항목을 넣는다', async () => {
    const list = checklistOf(await generate('api.OrderController.saveOrder'));
    assert.match(list, /AUTO_INCREMENT/);
    assert.match(list, /MERGE INTO/);
    assert.match(list, /CONCAT/);
  });
});
