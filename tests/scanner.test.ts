/**
 * 가상 샘플(fixtures/sample-legacy) 전체 스캔 회귀 테스트.
 * 샘플을 수정하면 이 기대값도 함께 갱신해야 한다.
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { before, describe, it } from 'node:test';
import { DEFAULT_SCANNER_CONFIG } from '../src/lib/scanner/config';
import { scanProject, ScanError, type ScanResult } from '../src/lib/scanner';

const FIXTURE = path.resolve('fixtures/sample-legacy');

function snapshot(dir: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (d: string) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const f = path.join(d, e.name);
      if (e.isDirectory()) walk(f);
      else out[f] = `${statSync(f).mtimeMs}:${createHash('sha1').update(readFileSync(f)).digest('hex')}`;
    }
  };
  walk(dir);
  return out;
}

describe('scanProject (가상 샘플)', () => {
  let scan: ScanResult;
  let before1: Record<string, string>;

  before(async () => {
    before1 = snapshot(FIXTURE);
    scan = await scanProject(FIXTURE, { config: DEFAULT_SCANNER_CONFIG });
  });

  it('요약 수치', () => {
    assert.equal(scan.summary.apiCount, 10);
    assert.equal(scan.summary.statementCount, 14);
    assert.equal(scan.summary.mapperFiles, 3);
    assert.equal(scan.summary.functionUnique, 4);
    assert.equal(scan.summary.functionTotal, 9);
    assert.ok(scan.summary.oracleCount > 20);
  });

  it('레거시 폴더를 전혀 수정하지 않는다 (읽기 전용)', () => {
    assert.deepEqual(snapshot(FIXTURE), before1);
  });

  it('iBatis 2.x 파일은 제외 목록에 사유와 함께 남고, 일반 XML 은 조용히 무시한다', () => {
    assert.deepEqual(
      scan.skipped.map((s) => s.file),
      ['src/main/resources/sqlmap/LegacyBoard.xml'],
    );
    assert.match(scan.skipped[0].reason, /iBatis 2\.x/);
  });

  it('FC_* 인벤토리: 고유 함수별 호출 위치·사용 쿼리·영향 API', () => {
    const inv = Object.fromEntries(scan.functions.map((f) => [f.name, f]));
    assert.deepEqual(Object.keys(inv).sort(), ['FC_CALC_FEE', 'FC_CALC_STOCK', 'FC_GET_CODE_NM', 'FC_GET_PRICE']);
    assert.equal(inv.FC_GET_PRICE.callCount, 4);
    assert.equal(inv.FC_GET_CODE_NM.callCount, 3);
    assert.deepEqual(inv.FC_CALC_FEE.schemas, ['SHOP']);
    // include 된 <sql> 조각의 1개 호출 위치를 2개 쿼리가 공유
    const shared = inv.FC_GET_CODE_NM.locations.find((l) => l.file.endsWith('OrderMapper.xml'))!;
    assert.deepEqual(shared.statements.sort(), ['order.selectOrderDetail', 'order.selectOrderList']);
    assert.ok(inv.FC_GET_PRICE.apis.includes('api.OrderController.orderList'));
    // 함정: 주석·문자열·iBatis 파일 속 FC_ 는 없어야 한다
    const all = scan.functions.flatMap((f) => f.locations.map((l) => l.raw.toUpperCase()));
    assert.ok(!all.some((n) => /COMMENTED_OUT|IN_STRING|LINE_COMMENT|NOT_A_FUNCTION/.test(n)));
  });

  it('호출 체인: Controller → ServiceImpl → DAO(sqlSession 문자열) → XML', () => {
    const api = scan.apis.find((a) => a.id === 'api.OrderController.orderList')!;
    assert.equal(api.url, '/order/list.do');
    assert.deepEqual(api.httpMethods, ['GET']);
    const svc = api.chain.children[0];
    assert.equal(svc.label, 'OrderService.getOrderList() → OrderServiceImpl');
    const dao = svc.children[0];
    assert.equal(dao.layer, 'dao');
    assert.equal(dao.children[0].statementKey, 'order.selectOrderList');
    assert.equal(api.unresolvedCount, 0);
  });

  it('호출 체인: Mapper 인터페이스(namespace 일치) 와 상수 연결(NS + "id") 패턴', () => {
    const tree = scan.apis.find((a) => a.id === 'api.ProductController.categoryTree')!;
    assert.deepEqual(tree.statements, ['com.acme.shop.dao.ProductMapper.selectCategoryTree']);
    const code = scan.apis.find((a) => a.id === 'api.CodeController.codeList')!;
    assert.deepEqual(code.statements, ['common.code.selectCodeList']);
    assert.equal(code.url, '/code/list.do, /code/list.json');
    const save = scan.apis.find((a) => a.id === 'api.OrderController.saveOrder')!;
    assert.deepEqual(save.statements, ['order.insertOrder', 'order.insertOrderItem', 'order.mergeOrderSummary']);
  });

  it('API 에서 도달하지 않는 쿼리는 SQL 단위로 분리된다', () => {
    assert.deepEqual(
      scan.sqlUnits.map((u) => u.id),
      ['sql.order.selectMonthlyStats'],
    );
  });

  it('쿼리 팩트: include 펼침, #{}/${}, 조건 키, foreach item 제외, resultMap', () => {
    const st = scan.statements.find((s) => s.key === 'order.selectOrderList')!;
    assert.deepEqual(st.includes, ['order.orderColumns']);
    assert.deepEqual(
      st.params.map((p) => p.kind + p.name),
      ['#custId', '#startDate', '$sortColumn', '#pageNo'],
    );
    assert.deepEqual(st.conditionKeys, ['custId', 'startDate', 'statusList', 'sortColumn']);
    assert.deepEqual(st.tables, [
      { table: 'TB_CUSTOMER', crud: ['R'] },
      { table: 'TB_ORDER', crud: ['R'] },
    ]);
    assert.equal(st.recommendation, 'QueryDSL');
    assert.equal(st.difficulty, '상');
    const rm = scan.resultMaps.find((r) => r.key === 'order.orderResultMap')!;
    assert.equal(rm.mappings.length, 6);
    assert.deepEqual(rm.mappings[0], { column: 'ORDER_NO', property: 'orderNo', kind: 'id' });
  });

  it('<selectKey> 시퀀스, CALLABLE, MERGE, CONNECT BY 탐지와 권장 방식', () => {
    const by = (k: string) => scan.statements.find((s) => s.key === k)!;
    const ins = by('order.insertOrder');
    assert.deepEqual(ins.selectKey?.sequences, ['SEQ_ORDER']);
    assert.equal(ins.selectKey?.usesDual, true);
    assert.deepEqual(ins.tables, [{ table: 'TB_ORDER', crud: ['C'] }]);

    const proc = by('order.callSettleProc');
    assert.equal(proc.callable, true);
    assert.deepEqual(proc.procedures, ['PKG_SETTLE.PR_MONTHLY_SETTLE']);
    assert.equal(proc.recommendation, 'Java 이관');

    assert.deepEqual(by('order.mergeOrderSummary').tables, [{ table: 'TB_ORDER_SUMMARY', crud: ['MERGE'] }]);
    assert.equal(by('com.acme.shop.dao.ProductMapper.selectCategoryTree').recommendation, 'Native Query');
    assert.equal(by('com.acme.shop.dao.ProductMapper.deleteProduct').recommendation, 'JPA');
    assert.equal(by('com.acme.shop.dao.ProductMapper.deleteProduct').difficulty, '하');
    assert.deepEqual(by('com.acme.shop.dao.ProductMapper.updateStockSync').conditionKeys, ['productIds']);
  });

  it('다른 파일의 <sql> include(namespace.id)를 해석하고 원본 파일 라인을 유지한다', () => {
    const st = scan.statements.find((s) => s.key === 'com.acme.shop.dao.ProductMapper.selectProductList')!;
    assert.deepEqual(st.includes, ['common.code.auditColumns']);
    const toChar = st.oracle.find((o) => o.rule === 'toChar')!;
    assert.equal(toChar.file, 'src/main/resources/mapper/common/CodeMapper.xml');
    assert.equal(toChar.line, 6);
  });

  it('존재하지 않는 폴더는 한국어 오류', async () => {
    await assert.rejects(scanProject(path.join(FIXTURE, '__없음__'), { config: DEFAULT_SCANNER_CONFIG }), (e: unknown) => {
      return e instanceof ScanError && e.code === 'NOT_FOUND' && /찾을 수 없습니다/.test(e.message);
    });
  });
});

describe('중복 매퍼 처리', () => {
  it('빌드 산출물 등에 복사된 같은 매퍼는 원본(src/) 하나만 남기고 제외 목록에 기록한다', async () => {
    const { cpSync, mkdirSync, mkdtempSync, rmSync } = await import('node:fs');
    const os = await import('node:os');
    const tmp = mkdtempSync(path.join(os.tmpdir(), 'lm-dup-'));
    try {
      cpSync(FIXTURE, tmp, { recursive: true });
      const src = path.join(tmp, 'src/main/resources/mapper/order/OrderMapper.xml');
      // excludeDirs 에 걸리지 않는 폴더명으로 복사본 2개 생성
      for (const d of ['backup/mapper', 'copy/x/y']) {
        const dir = path.join(tmp, d);
        mkdirSync(dir, { recursive: true });
        cpSync(src, path.join(dir, 'OrderMapper.xml'));
      }
      const dup = await scanProject(tmp, { config: DEFAULT_SCANNER_CONFIG });
      const base = await scanProject(FIXTURE, { config: DEFAULT_SCANNER_CONFIG });

      const ids = [...dup.apis, ...dup.sqlUnits].map((u) => u.id);
      assert.equal(new Set(ids).size, ids.length, '유닛 id 중복 없음');
      const keys = dup.statements.map((s) => s.key);
      assert.equal(new Set(keys).size, keys.length, 'statement key 중복 없음');
      assert.equal(dup.summary.statementCount, base.summary.statementCount);
      assert.equal(dup.summary.mapperFiles, base.summary.mapperFiles);
      assert.ok(dup.statements.filter((s) => s.namespace.includes('Order')).every((s) => s.file.startsWith('src/')));
      const dropped = dup.skipped.filter((s) => /중복 매퍼/.test(s.reason)).map((s) => s.file).sort();
      assert.deepEqual(dropped, ['backup/mapper/OrderMapper.xml', 'copy/x/y/OrderMapper.xml']);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('classes 폴더는 기본 제외 대상이다', () => {
    assert.ok(DEFAULT_SCANNER_CONFIG.excludeDirs.includes('classes'));
  });
});
