import assert from 'node:assert/strict';
import path from 'node:path';
import { before, describe, it } from 'node:test';
import { buildPrompt, collectContextFiles, readLines, REPORT_SECTIONS } from '../src/lib/analyzer/promptBuilder';
import { findUnit } from '../src/lib/analyzer/units';
import { scanProject, type ScanResult } from '../src/lib/scanner';
import { DEFAULT_SCANNER_CONFIG } from '../src/lib/scanner/config';

describe('프롬프트 빌더', () => {
  let scan: ScanResult;
  before(async () => {
    scan = await scanProject(path.resolve('fixtures/sample-legacy'), { config: DEFAULT_SCANNER_CONFIG });
  });

  it('API 1건의 관련 소스 조각만 Controller → Service → DAO → XML 순서로 수집한다', async () => {
    const unit = findUnit(scan, 'api.OrderController.orderList', DEFAULT_SCANNER_CONFIG)!;
    const files = await collectContextFiles(scan, unit);
    assert.deepEqual(
      files.map((f) => f.id),
      ['controller:OrderController.orderList', 'service:OrderServiceImpl.getOrderList', 'dao:OrderDAO.selectOrderList', 'xml:order.selectOrderList', 'xml:sql:order.orderColumns'],
    );
    const ctrl = files[0];
    assert.match(ctrl.content, /@RequestMapping\(value = "\/list\.do"/);
    assert.match(ctrl.content, /return "order\/list";\s*}$/);
    assert.ok(!files.some((f) => f.content.includes('orderDetail')), '다른 API 소스가 섞이면 안 된다');
  });

  it('5개 고정 섹션·FC_* 추측 금지 규칙·팩트를 포함하고, 선택 해제한 파일은 제외한다', async () => {
    const unit = findUnit(scan, 'api.OrderController.orderDetail', DEFAULT_SCANNER_CONFIG)!;
    const files = await collectContextFiles(scan, unit);
    const full = buildPrompt(scan, unit, files);
    for (const s of REPORT_SECTIONS) assert.ok(full.includes(s), s);
    assert.match(full, /DB 함수 본문 확인 필요/);
    assert.match(full, /SHOP\.FC_CALC_FEE\(O\.TOTAL_AMT, O\.PAY_TYPE\)/);
    assert.match(full, /resultMap `order\.orderResultMap`/);
    const partial = buildPrompt(scan, unit, files, { include: ['xml:order.selectOrderDetail'] });
    assert.ok(partial.length < full.length);
    assert.ok(!partial.includes('### Controller'));
  });

  it('SQL 단위도 분석할 수 있다', async () => {
    const unit = findUnit(scan, 'sql.order.selectMonthlyStats', DEFAULT_SCANNER_CONFIG)!;
    assert.equal(unit.statements.length, 1);
    const files = await collectContextFiles(scan, unit);
    assert.deepEqual(files.map((f) => f.layer), ['xml']);
  });

  it('스캔 루트 밖 파일은 읽지 않는다', async () => {
    await assert.rejects(readLines(scan.root, '../../package.json', 1, 2), /스캔 루트 밖/);
  });
});
