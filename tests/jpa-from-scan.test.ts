/**
 * 분석 화면의 "MyBatis 단일 테이블 SQL → JPA 함수" 표시.
 * 가상 레거시만 쓴다. AI·네트워크·DB 접속이 없고 레거시 폴더는 읽기만 한다.
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { toDashboardData } from '../src/lib/analyzer/dashboard';
import { inferCandidate, jpaViewForScan, loadJpaViewForScan, simpleParamType, type JpaScanView } from '../src/lib/migration/jpa/fromScan';
import { analyzeSql } from '../src/lib/migration/jpa/sqlStructure';
import { scanProject } from '../src/lib/scanner';
import type { ScanResult } from '../src/lib/scanner/types';

const find = (v: JpaScanView, sqlId: string) => {
  const hit = [...v.byUid.values()].find((x) => x.sqlId === sqlId);
  assert.ok(hit, `${sqlId} 없음`);
  return hit;
};

describe('JPA 함수 표시 — 샘플 레거시 (DDL 없음)', () => {
  let scan: ScanResult;
  let view: JpaScanView;
  before(async () => {
    scan = await scanProject(resolve('fixtures/sample-legacy'));
    view = await loadJpaViewForScan(scan);
  });

  it('DDL 이 없으면 스키마 없음으로 표시하고 단일 테이블 SELECT 는 후보 메서드를 보여 준다', () => {
    assert.equal(view.hasSchema, false);
    const v = find(view, 'common.code.selectCode');
    assert.equal(v.singleTable, true);
    assert.equal(v.table, 'TB_CODE');
    assert.equal(v.label, 'CANDIDATE');
    assert.equal(v.inferred, true);
    assert.equal(v.repositoryClass, 'TbCodeRepository');
    assert.equal(v.methodName, 'findTbCodeViewByGroupCdAndCodeCd');
    assert.deepEqual(v.params.map((p) => p.name), ['groupCd', 'codeCd']);
    assert.match(v.signature ?? '', /findTbCodeViewByGroupCdAndCodeCd\(타입확인 groupCd, 타입확인 codeCd\)/);
    assert.ok(v.preconditions.some((p) => p.includes('DDL')), '스키마 확인 필요 안내');
  });

  it('parameterType 이 단순 타입이면 인자 타입을 채운다', () => {
    assert.equal(simpleParamType('string'), 'String');
    assert.equal(simpleParamType('hashmap'), undefined);
    const v = find(view, 'order.selectOrderDetail');
    assert.equal(v.label, 'CANDIDATE');
    assert.match(v.signature ?? '', /findTbOrderViewByOrderNo\(String orderNo\)/);
  });

  it('상수 조건은 파생 메서드 대신 @Query(JPQL) 후보로 보여 준다', () => {
    const v = find(view, 'common.code.selectCodeList');
    assert.equal(v.label, 'REVIEW');
    assert.equal(v.jpql, "select e from TbCode e where e.groupCd = :groupCd and e.useYn = 'Y' order by e.sortSeq asc");
    assert.ok(v.preconditions.some((p) => /FC_GET_CODE_NM/i.test(p)), '계산식 컬럼 경고');
  });

  it('조인·MERGE·프로시저는 MyBatis 유지, 메서드를 만들지 않는다', () => {
    for (const id of ['order.selectOrderList', 'order.mergeOrderSummary', 'order.callSettleProc', 'com.acme.shop.dao.ProductMapper.selectProductList']) {
      const v = find(view, id);
      assert.equal(v.singleTable, false, id);
      assert.equal(v.label, 'KEEP', id);
      assert.equal(v.methodName, undefined, id);
      assert.ok(v.reasons[0], `${id} 사유`);
    }
    assert.deepEqual(find(view, 'order.selectOrderList').tables.sort(), ['TB_CUSTOMER', 'TB_ORDER']);
  });

  it('쓰기 SQL 은 검토 판정을 유지하고 참고 후보만 덧붙인다', () => {
    const del = find(view, 'com.acme.shop.dao.ProductMapper.deleteProduct');
    assert.equal(del.label, 'REVIEW');
    assert.match(del.signature ?? '', /long deleteByProductId\(String productId\)/);
    assert.ok(del.annotations.includes('@Modifying'));
    assert.match(del.reasons[0], /DELETE/);
    const ins = find(view, 'order.insertOrder');
    assert.equal(ins.label, 'REVIEW');
    assert.equal(ins.methodName, 'save');
    // foreach·함수 SET 은 메서드 이름을 만들지 않는다
    const upd = find(view, 'com.acme.shop.dao.ProductMapper.updateStockSync');
    assert.equal(upd.label, 'REVIEW');
    assert.equal(upd.methodName, undefined);
  });

  it('복잡한 단일 테이블(GROUP BY·계층)은 검토로 두고 이름을 만들지 않는다', () => {
    for (const id of ['order.selectMonthlyStats', 'com.acme.shop.dao.ProductMapper.selectCategoryTree']) {
      const v = find(view, id);
      assert.equal(v.singleTable, true, id);
      assert.equal(v.label, 'REVIEW', id);
      assert.equal(v.methodName, undefined, id);
    }
  });

  it('대시보드 데이터의 각 행에 JPA 함수 요약이 붙는다', () => {
    const d = toDashboardData(scan, view);
    const all = d.units.flatMap((u) => u.jpa ?? []);
    assert.ok(all.some((j) => j.methodName === 'findTbCodeViewByGroupCdAndCodeCd' && j.label === 'CANDIDATE'));
    assert.ok(all.some((j) => j.sqlId === 'order.selectOrderList' && j.label === 'KEEP' && !j.methodName));
    // 뷰를 주지 않아도(스키마 없이) 만들어진다
    assert.ok(toDashboardData(scan).units.every((u) => Array.isArray(u.jpa)));
  });

  it('구형(v1) 스캔이어도 대시보드는 깨지지 않는다', () => {
    const old = { ...scan, statements: scan.statements.map((s) => ({ ...s, tables: undefined, uid: undefined })) } as unknown as ScanResult;
    assert.doesNotThrow(() => toDashboardData(old));
  });

  it('동적 SQL 은 후보를 만들지 않는다', () => {
    const s = analyzeSql('SELECT * FROM TB_A WHERE A = #{a} AND B = #{b}', { dynamicTags: 2 });
    const c = inferCandidate({ kind: 'select' }, s, 'TB_A');
    assert.equal(c.label, 'REVIEW');
    assert.equal(c.methodName, undefined);
  });

  it('전체 컬럼(*) 단일 테이블은 Entity 반환 후보, 정렬이 이름에 들어간다', () => {
    const s = analyzeSql('SELECT * FROM TB_MEMBER WHERE STATUS_CD = #{statusCd} ORDER BY JOIN_DT DESC');
    const c = inferCandidate({ kind: 'select', callerReturnType: 'List<MemberVO>' }, s, 'TB_MEMBER');
    assert.equal(c.methodName, 'findByStatusCdOrderByJoinDtDesc');
    assert.equal(c.returnType, 'List<TbMember>');
    assert.equal(c.label, 'CANDIDATE');
  });
});

describe('JPA 함수 표시 — 루트 안 DDL 이 있으면 확정 판정', () => {
  let root: string;
  let view: JpaScanView;
  const hashTree = async (dir: string): Promise<string> => {
    const h = createHash('sha256');
    const walk = async (d: string) => {
      for (const e of (await readdir(d, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
        const p = join(d, e.name);
        if (e.isDirectory()) await walk(p);
        else h.update(p).update(await readFile(p));
      }
    };
    await walk(dir);
    return h.digest('hex');
  };
  let before0 = '';
  before(async () => {
    root = await mkdtemp(join(tmpdir(), 'lm-jpa-view-'));
    await mkdir(join(root, 'src/main/resources/mapper'), { recursive: true });
    await mkdir(join(root, 'db'), { recursive: true });
    await writeFile(
      join(root, 'db/schema.sql'),
      `CREATE TABLE TB_MEMBER (\n  MEMBER_ID BIGINT NOT NULL,\n  EMAIL VARCHAR(100) NOT NULL,\n  NAME VARCHAR(50),\n  PRIMARY KEY (MEMBER_ID)\n);\n`,
    );
    await writeFile(
      join(root, 'src/main/resources/mapper/MemberMapper.xml'),
      `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE mapper PUBLIC "-//mybatis.org//DTD Mapper 3.0//EN" "http://mybatis.org/dtd/mybatis-3-mapper.dtd">
<mapper namespace="member">
  <select id="selectMember" resultType="map">SELECT * FROM TB_MEMBER WHERE MEMBER_ID = #{memberId}</select>
  <select id="selectByEmail" resultType="map">SELECT * FROM TB_MEMBER WHERE EMAIL = #{email}</select>
</mapper>
`,
    );
    before0 = await hashTree(root);
    const scan = await scanProject(root);
    view = await loadJpaViewForScan(scan);
  });
  after(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it('DDL 을 찾아 계획기의 확정 결과(자동 변환)를 쓴다', () => {
    assert.equal(view.hasSchema, true);
    assert.deepEqual(view.ddlFiles, ['db/schema.sql']);
    const byId = find(view, 'member.selectMember');
    assert.equal(byId.label, 'AUTO');
    assert.equal(byId.inferred, false);
    assert.equal(byId.methodName, 'findById');
    assert.match(byId.signature ?? '', /^Optional<TbMember> findById\(Long id\)$/);
    const byEmail = find(view, 'member.selectByEmail');
    assert.equal(byEmail.methodName, 'findByEmail');
    assert.deepEqual(byEmail.params.map((p) => p.type), ['String']);
    assert.equal(view.summary.singleTable, 2);
  });

  it('레거시 폴더는 바뀌지 않는다 (읽기 전용)', async () => {
    assert.equal(await hashTree(root), before0);
  });

  it('순수 함수는 DDL 없이도 같은 SQL 을 판정한다', async () => {
    const v = jpaViewForScan(await scanProject(root));
    assert.equal(find(v, 'member.selectMember').label, 'CANDIDATE');
    assert.equal(find(v, 'member.selectMember').methodName, 'findByMemberId');
  });
});
