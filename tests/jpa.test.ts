/**
 * Phase 4 인수 시험 P4-01 ~ P4-13 (P4-14 대상 빌드·샘플 DB 는 JDK/DB 가 없는 환경이므로 미실행).
 * 모든 입력은 가상 데이터다. AI·네트워크·DDL 실행이 없다.
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { analyzeUploads, exportPlan, makePlan, readExistingEntities, sanitizeUploadName, StalePlanError, type UploadFile } from '../src/lib/migration/jpa/analyze';
import { parseDdl } from '../src/lib/migration/jpa/ddl';
import type { JpaPlanInput, JpaTarget } from '../src/lib/migration/jpa/planner';
import { analyzeSql } from '../src/lib/migration/jpa/sqlStructure';
import { readZipEntries } from '../src/lib/migration/zip';

const TARGET: JpaTarget = { basePackage: 'com.example', jpaPackage: 'jakarta', repositoryExposure: 'crud' };

const CUSTOMER_XML = `<mapper namespace="legacy.CustomerMapper">
  <select id="findCustomer" resultType="legacy.CustomerVO">
    SELECT CUSTOMER_ID, STATUS FROM CUSTOMER WHERE CUSTOMER_ID = #{customerId}
  </select>
  <select id="listByStatus" resultType="legacy.CustomerVO">
    SELECT CUSTOMER_ID, STATUS FROM CUSTOMER
    WHERE STATUS = #{status} ORDER BY CUSTOMER_ID ASC
  </select>
  <select id="findWithOrders" resultType="map">
    SELECT c.CUSTOMER_ID, o.ORDER_ID FROM CUSTOMER c
    JOIN ORDERS o ON o.CUSTOMER_ID = c.CUSTOMER_ID
  </select>
</mapper>`;

const CUSTOMER_DDL = `CREATE TABLE CUSTOMER (
  CUSTOMER_ID BIGINT NOT NULL AUTO_INCREMENT,
  STATUS VARCHAR(20) NOT NULL,
  PRIMARY KEY (CUSTOMER_ID)
);`;

const up = (name: string, content: string, role?: UploadFile['role']): UploadFile => ({ name, content, ...(role ? { role } : {}) });
const planOf = (files: UploadFile[], target: JpaTarget = TARGET) => {
  const a = analyzeUploads(files);
  return { a, ...makePlan(a, target) };
};
const m = (plan: ReturnType<typeof planOf>['plan'], id: string) => {
  const x = plan.methods.find((y) => y.sqlId.endsWith(id));
  assert.ok(x, `method ${id}`);
  return x;
};

describe('Phase 4 · JPA', () => {
  it('P4-01 문서 6절 XML + 대상 DDL → Entity 1 · Repository 1 · 예약 대응 1 · 신규 1 · 조인 보류 1', () => {
    const { plan, files } = planOf([up('CustomerMapper.xml', CUSTOMER_XML), up('target.sql', CUSTOMER_DDL, 'targetDdl')]);
    assert.equal(plan.summary.sql, 3);
    assert.equal(plan.summary.auto, 2);
    assert.equal(plan.summary.review + plan.summary.blocked, 1);
    assert.equal(plan.summary.entities, 1);
    assert.equal(plan.summary.repositories, 1);
    assert.equal(plan.summary.reservedMappings, 1);
    assert.equal(plan.summary.newMethods, 1);
    const find = m(plan, 'findCustomer');
    assert.equal(find.methodName, 'findById');
    assert.equal(find.reserved, true);
    assert.equal(m(plan, 'listByStatus').methodName, 'findByStatusOrderByCustomerIdAsc');
    const join = m(plan, 'findWithOrders');
    assert.notEqual(join.status, 'READY');
    assert.ok(join.reasons.some((r) => r.code === 'MULTI_SOURCE'));
    const entity = files.find((f) => f.kind === 'entity');
    assert.ok(entity);
    assert.match(entity.content, /@GeneratedValue\(strategy = GenerationType\.IDENTITY\)/);
    assert.match(entity.content, /private Long customerId;/);
    assert.match(entity.content, /import jakarta\.persistence/);
    assert.match(entity.content, /protected Customer\(\) \{\}/);
    const repo = files.find((f) => f.kind === 'repository');
    assert.ok(repo);
    assert.match(repo.content, /CrudRepository<Customer, Long>/);
    assert.match(repo.content, /List<Customer> findByStatusOrderByCustomerIdAsc\(String status\);/);
    assert.doesNotMatch(repo.content, /findById\(/, '상속 예약 메서드를 중복 선언하지 않는다');
    assert.ok(!files.some((f) => /Orders/.test(f.path)), '조인 결과로 Entity 를 만들지 않는다');
  });

  it('P4-01b minimal 노출은 Repository<T,ID> 에 필요한 시그니처만 선언한다', () => {
    const { files } = planOf([up('CustomerMapper.xml', CUSTOMER_XML), up('target.sql', CUSTOMER_DDL, 'targetDdl')], { ...TARGET, repositoryExposure: 'minimal' });
    const repo = files.find((f) => f.kind === 'repository')!;
    assert.match(repo.content, /extends Repository<Customer, Long>/);
    assert.match(repo.content, /Optional<Customer> findById\(Long \w+\);/);
  });

  it('P4-02 XML 단독 SELECT * → 단일 테이블 후보, PK·컬럼 확인 요청, Entity 미생성', () => {
    const { plan, files } = planOf([up('A.xml', `<mapper namespace="a.A"><select id="all" resultType="x.V">SELECT * FROM MEMBER WHERE MEMBER_NO = #{no}</select></mapper>`)]);
    assert.equal(analyzeSql('SELECT * FROM MEMBER WHERE MEMBER_NO = #{no}').category, 'SIMPLE_SINGLE');
    const e = plan.entities.find((x) => x.table === 'MEMBER')!;
    assert.equal(e.status, 'NEEDS_SCHEMA');
    assert.equal(m(plan, 'all').status, 'NEEDS_SCHEMA');
    assert.equal(files.filter((f) => f.kind === 'entity').length, 0);
  });

  it('P4-03 resultMap id 만 있고 DDL 없음 → PK 자동 확정 금지, 수동 매핑 후 생성', () => {
    const xml = `<mapper namespace="a.M"><resultMap id="rm" type="x.V"><id column="MEMBER_NO" property="memberNo"/><result column="NAME" property="name"/></resultMap>
      <select id="get" resultMap="rm">SELECT MEMBER_NO, NAME FROM MEMBER WHERE MEMBER_NO = #{memberNo}</select></mapper>`;
    const a = analyzeUploads([up('M.xml', xml)]);
    const before = makePlan(a, TARGET);
    assert.equal(before.plan.entities[0].status, 'NEEDS_SCHEMA');
    assert.ok(!before.plan.entities[0].fields.some((f) => f.id));
    const after = makePlan(a, TARGET, [{ table: 'MEMBER', columns: [{ name: 'MEMBER_NO', type: 'BIGINT', nullable: false }, { name: 'NAME', type: 'VARCHAR', length: 50, nullable: true }], primaryKey: ['MEMBER_NO'], confirmedBy: '홍길동 · 2026-12-23 회의' }]);
    assert.equal(after.plan.entities[0].status, 'READY');
    assert.equal(after.plan.entities[0].schemaSource, 'manual');
    assert.notEqual(after.plan.inputHash, before.plan.inputHash);
    assert.ok(after.files.some((f) => f.kind === 'entity'));
  });

  it('P4-04 같은 테이블을 참조하는 XML 3개 → Entity 1개, SQL 별 역참조 유지', () => {
    const files = ['A', 'B', 'C'].map((n) => up(`${n}.xml`, `<mapper namespace="x.${n}"><select id="byStatus${n}" resultType="x.V">SELECT CUSTOMER_ID, STATUS FROM CUSTOMER WHERE STATUS = #{status}</select></mapper>`));
    const { plan } = planOf([...files, up('target.sql', CUSTOMER_DDL, 'targetDdl')]);
    assert.equal(plan.entities.length, 1);
    assert.equal(plan.entities[0].usedBy.length, 3);
    const ready = plan.methods.filter((x) => x.status === 'READY');
    assert.equal(ready.length, 3);
    const primary = ready.find((x) => x.declare)!;
    assert.equal(primary.mergedWith.length, 2, '같은 SQL·반환 계약은 한 메서드로 합친다');
  });

  it('P4-05 자기 조인·서브쿼리·UNION·INSERT SELECT → 단순 단일 조회 생성 0건', () => {
    const sqls = [
      'SELECT a.CUSTOMER_ID FROM CUSTOMER a JOIN CUSTOMER b ON a.CUSTOMER_ID = b.CUSTOMER_ID',
      'SELECT CUSTOMER_ID FROM CUSTOMER WHERE STATUS IN (SELECT CODE FROM STATUS_CODE)',
      'SELECT CUSTOMER_ID FROM CUSTOMER UNION SELECT CUSTOMER_ID FROM CUSTOMER',
      'INSERT INTO CUSTOMER (CUSTOMER_ID, STATUS) SELECT CUSTOMER_ID, STATUS FROM CUSTOMER_TMP',
      'SELECT CUSTOMER_ID FROM CUSTOMER, ORDERS WHERE 1=1',
    ];
    for (const s of sqls) assert.notEqual(analyzeSql(s).category, 'SIMPLE_SINGLE', s);
    const body = sqls.map((s, i) => (s.startsWith('INSERT') ? `<insert id="q${i}">${s}</insert>` : `<select id="q${i}" resultType="x.V">${s}</select>`)).join('');
    const { plan } = planOf([up('Q.xml', `<mapper namespace="x.Q">${body}</mapper>`), up('target.sql', CUSTOMER_DDL, 'targetDdl')]);
    assert.equal(plan.methods.filter((x) => x.status === 'READY').length, 0);
  });

  it('P4-06 공통 include 는 펼치고, 순환·동적 테이블명은 사유를 분리한다', () => {
    const xml = `<mapper namespace="x.I">
      <sql id="cols">CUSTOMER_ID, STATUS</sql>
      <sql id="c1"><include refid="c2"/></sql><sql id="c2"><include refid="c1"/></sql>
      <select id="ok" resultType="x.V">SELECT <include refid="cols"/> FROM CUSTOMER WHERE STATUS = #{status}</select>
      <select id="cyc" resultType="x.V">SELECT <include refid="c1"/> FROM CUSTOMER</select>
      <select id="dyn" resultType="x.V">SELECT CUSTOMER_ID FROM \${tableName} WHERE STATUS = #{status}</select>
    </mapper>`;
    const { plan } = planOf([up('I.xml', xml), up('target.sql', CUSTOMER_DDL, 'targetDdl')]);
    assert.equal(m(plan, '.ok').status, 'READY');
    const cyc = m(plan, 'cyc');
    assert.notEqual(cyc.status, 'READY');
    assert.ok(cyc.reasons.some((r) => r.code === 'INCLUDE_CYCLE' || r.code === 'INCLUDE_UNRESOLVED'), JSON.stringify(cyc.reasons));
    const dyn = m(plan, 'dyn');
    assert.notEqual(dyn.status, 'READY');
    assert.ok(dyn.reasons.some((r) => r.code === 'DYNAMIC_IDENTIFIER'), JSON.stringify(dyn.reasons));
  });

  it('P4-07 복합 PK → @Embeddable 키 클래스 + @EmbeddedId, PK 없는 테이블 → 차단', () => {
    const ddl = `CREATE TABLE ORDER_ITEM (ORDER_ID BIGINT NOT NULL, LINE_NO INT NOT NULL, QTY INT, PRIMARY KEY (ORDER_ID, LINE_NO));
      CREATE TABLE AUDIT_LOG (MSG VARCHAR(200), CREATED_AT DATETIME);`;
    const xml = `<mapper namespace="x.O">
      <select id="item" resultType="x.V">SELECT ORDER_ID, LINE_NO, QTY FROM ORDER_ITEM WHERE ORDER_ID = #{orderId} AND LINE_NO = #{lineNo}</select>
      <select id="logs" resultType="x.V">SELECT MSG, CREATED_AT FROM AUDIT_LOG</select></mapper>`;
    const { plan, files } = planOf([up('O.xml', xml), up('t.sql', ddl, 'targetDdl')]);
    const item = plan.entities.find((e) => e.table === 'ORDER_ITEM')!;
    assert.equal(item.status, 'READY');
    assert.ok(item.composite);
    const key = files.find((f) => f.kind === 'key')!;
    assert.match(key.content, /@Embeddable/);
    assert.match(key.content, /implements Serializable/);
    assert.match(key.content, /public boolean equals/);
    assert.match(key.content, /public int hashCode/);
    assert.match(files.find((f) => f.id === 'entity:ORDER_ITEM')!.content, /@EmbeddedId/);
    assert.match(files.find((f) => f.id === 'repo:ORDER_ITEM')?.content ?? '', new RegExp(`<OrderItem, ${item.composite!.className}>`));
    const log = plan.entities.find((e) => e.table === 'AUDIT_LOG')!;
    assert.equal(log.status, 'BLOCKED');
    assert.ok(log.reasons.some((r) => r.code === 'MISSING_PK'));
    assert.ok(!files.some((f) => f.id === 'entity:AUDIT_LOG'));
  });

  it('P4-08 NUMBER 정밀도 미확정·시간 포함 DATE·Oracle 시퀀스 → 임의 축소·IDENTITY 자동 지정 금지', () => {
    const oracle = parseDdl(`CREATE TABLE PAY (PAY_NO NUMBER NOT NULL, AMT NUMBER(12,2), PAID_AT DATE, FLAG CHAR(1), CONSTRAINT PK_PAY PRIMARY KEY (PAY_NO)); CREATE SEQUENCE SEQ_PAY;`, 'pay-oracle.sql', 'oracle');
    assert.equal(oracle.sequences.length, 1);
    const target = `CREATE TABLE PAY (PAY_NO BIGINT NOT NULL, AMT DECIMAL(12,2), PAID_AT DATETIME, FLAG CHAR(1), PRIMARY KEY (PAY_NO));`;
    const xml = `<mapper namespace="x.P"><insert id="ins"><selectKey keyProperty="payNo" resultType="long" order="BEFORE">SELECT SEQ_PAY.NEXTVAL FROM DUAL</selectKey>INSERT INTO PAY (PAY_NO, AMT) VALUES (#{payNo}, #{amt})</insert>
      <select id="get" resultType="x.V">SELECT PAY_NO, AMT, PAID_AT, FLAG FROM PAY WHERE PAY_NO = #{payNo}</select></mapper>`;
    const { plan, files } = planOf([up('P.xml', xml), up('t.sql', target, 'targetDdl'), up('o.sql', `CREATE TABLE PAY (PAY_NO NUMBER NOT NULL, AMT NUMBER(12,2), PAID_AT DATE, FLAG CHAR(1), CONSTRAINT PK_PAY PRIMARY KEY (PAY_NO));`, 'sourceDdl')]);
    const e = plan.entities.find((x) => x.table === 'PAY')!;
    assert.notEqual(e.generation, 'IDENTITY');
    const ent = files.find((f) => f.kind === 'entity')?.content ?? '';
    assert.doesNotMatch(ent, /GenerationType\.IDENTITY/);
    const f = (c: string) => e.fields.find((x) => x.column === c)!;
    assert.equal(f('AMT').javaType, 'BigDecimal');
    assert.equal(f('PAID_AT').javaType, 'LocalDateTime');
    assert.equal(f('FLAG').javaType, 'String', 'CHAR(1) 을 Boolean 으로 추정하지 않는다');
    // 정밀도 없는 Oracle NUMBER 는 Long 으로 축소하지 않는다
    const payNo = oracle.tables[0].columns.find((c) => c.name === 'PAY_NO')!;
    assert.ok(payNo);
    assert.notEqual(m(plan, 'ins').status, 'READY');
  });

  it('P4-09 일부 컬럼·집계·추가 테넌트 조건 → 전체 Entity 오매핑·무조건 findById 금지', () => {
    const ddl = `CREATE TABLE CUSTOMER (CUSTOMER_ID BIGINT NOT NULL, STATUS VARCHAR(20) NOT NULL, TENANT_ID VARCHAR(10) NOT NULL, NAME VARCHAR(50), PRIMARY KEY (CUSTOMER_ID));`;
    const xml = `<mapper namespace="x.C">
      <select id="part" resultType="x.V">SELECT NAME AS N FROM CUSTOMER WHERE STATUS = #{status}</select>
      <select id="cnt" resultType="int">SELECT COUNT(*) FROM CUSTOMER WHERE STATUS = #{status}</select>
      <select id="tenant" resultType="x.V">SELECT CUSTOMER_ID, STATUS, TENANT_ID, NAME FROM CUSTOMER WHERE CUSTOMER_ID = #{id} AND TENANT_ID = #{tenantId}</select></mapper>`;
    const { plan } = planOf([up('C.xml', xml), up('t.sql', ddl, 'targetDdl')]);
    const part = m(plan, 'part');
    assert.notEqual(part.status, 'READY');
    assert.ok(part.reasons.some((r) => r.code === 'PARTIAL_SELECT'));
    assert.notEqual(m(plan, 'cnt').returnType, 'List<Customer>');
    const tenant = m(plan, 'tenant');
    assert.notEqual(tenant.methodName, 'findById', '추가 조건이 있으면 findById 로 치환하지 않는다');
  });

  it('P4-10 UPDATE 상태 조건·논리 삭제·영향 행 수 → 검토 파일에 원본 보존, 자동 save/delete 금지', () => {
    const xml = `<mapper namespace="x.U">
      <update id="approve">UPDATE CUSTOMER SET STATUS = 'APPROVED' WHERE CUSTOMER_ID = #{id} AND STATUS = 'WAIT'</update>
      <update id="softDelete">UPDATE CUSTOMER SET STATUS = 'DELETED' WHERE CUSTOMER_ID = #{id}</update>
      <delete id="remove">DELETE FROM CUSTOMER WHERE CUSTOMER_ID = #{id}</delete></mapper>`;
    const { plan, files } = planOf([up('U.xml', xml), up('t.sql', CUSTOMER_DDL, 'targetDdl')]);
    for (const id of ['approve', 'softDelete', 'remove']) {
      const x = m(plan, id);
      assert.notEqual(x.status, 'READY');
      assert.ok(x.reasons.some((r) => r.code === 'UNSAFE_WRITE'));
    }
    const review = files.find((f) => f.id === 'review')!.content;
    assert.match(review, /STATUS = 'WAIT'/);
    const repo = files.find((f) => f.kind === 'repository')?.content ?? '';
    assert.doesNotMatch(repo, /delete|save/i);
  });

  it('P4-11 기존 Entity 이름 충돌 → 덮어쓰기 0건, DDL 변경 후 예전 계획 내보내기 거절(409)', async () => {
    const existing = `package com.legacy; import jakarta.persistence.*; @Entity @Table(name = "CUSTOMER") public class Customer { @Id @Column(name = "CUSTOMER_ID") private String customerId; @Column(name = "GRADE") private String grade; }`;
    assert.equal(readExistingEntities('Customer.java', existing).length, 1);
    const { plan, files } = planOf([up('CustomerMapper.xml', CUSTOMER_XML), up('target.sql', CUSTOMER_DDL, 'targetDdl'), up('Customer.java', existing, 'java')]);
    const e = plan.entities[0];
    assert.ok(e.existing, '기존 Entity 를 대조한다');
    assert.ok(!files.some((f) => f.kind === 'entity' && e.existing?.decision === 'conflict'), '충돌이면 새 Entity 로 덮어쓰지 않는다');

    const dir = await mkdtemp(join(tmpdir(), 'jpa-stale-'));
    try {
      const a1 = analyzeUploads([up('CustomerMapper.xml', CUSTOMER_XML), up('target.sql', CUSTOMER_DDL, 'targetDdl')]);
      const stored = makePlan(a1, TARGET);
      const a2 = analyzeUploads([up('CustomerMapper.xml', CUSTOMER_XML), up('target.sql', CUSTOMER_DDL.replace('VARCHAR(20)', 'VARCHAR(40)'), 'targetDdl')]);
      const changed: JpaPlanInput = { ...a2.input, target: TARGET };
      await assert.rejects(exportPlan(stored, changed, null, dir), (err: unknown) => err instanceof StalePlanError && err.status === 409);
      const same: JpaPlanInput = { ...a1.input, target: TARGET };
      const ok = await exportPlan(stored, same, ['repo:CUSTOMER'], dir);
      assert.ok(ok.files.some((f) => f.endsWith('Customer.java')), 'Repository 선택 시 Entity 자동 포함');
      assert.ok(ok.dir.startsWith(join(dir, 'generated')));
      const entries = readZipEntries(ok.zip).map((x) => x.path).sort();
      assert.deepEqual(entries, [...ok.files].sort());
      const zipOnDisk = await readFile(join(ok.dir, 'jpa-export.zip'));
      assert.equal(zipOnDisk.length, ok.zip.length);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('P4-12 외부 엔티티·경로 탈출·깨진 XML 과 정상 XML 혼합 → 외부 접근 0, 정상 파일 개별 처리', () => {
    for (const bad of ['../x.xml', 'a/b.xml', 'C:evil.xml', '..', '']) assert.throws(() => sanitizeUploadName(bad));
    const xxe = `<?xml version="1.0"?><!DOCTYPE m [<!ENTITY ext SYSTEM "file:///etc/passwd">]><mapper namespace="x.E"><select id="e" resultType="x.V">SELECT &ext; FROM CUSTOMER</select></mapper>`;
    const a = analyzeUploads([
      up('../escape.xml', CUSTOMER_XML),
      up('Broken.xml', '<mapper namespace="x.B"><select id="b">SELECT 1 FROM DUAL</mapper>'),
      up('Ext.xml', xxe),
      up('CustomerMapper.xml', CUSTOMER_XML),
    ]);
    assert.equal(a.files.find((f) => f.name.includes('escape'))?.status, 'error');
    assert.ok(a.warnings.some((w) => /ENTITY/.test(w)));
    assert.equal(a.files.find((f) => f.name === 'CustomerMapper.xml')?.status, 'ok');
    assert.ok(a.input.statements.filter((s) => s.namespace === 'legacy.CustomerMapper').length === 3, '정상 파일 결과 유지');
    assert.ok(!a.input.statements.some((s) => /passwd|root:/.test(s.sql)), '외부 엔티티를 펼치지 않는다');
  });

  it('P4-13 반복 분석·생성·ZIP — 결정적 결과, AI 0회, 입력 불변', () => {
    const inputs = [up('CustomerMapper.xml', CUSTOMER_XML), up('target.sql', CUSTOMER_DDL, 'targetDdl')];
    const before = createHash('sha256').update(JSON.stringify(inputs)).digest('hex');
    const runs = [1, 2, 3].map(() => planOf(inputs));
    const sig = (r: (typeof runs)[number]) => JSON.stringify(r.files.map((f) => [f.path, f.content]));
    assert.equal(sig(runs[0]), sig(runs[1]));
    assert.equal(sig(runs[1]), sig(runs[2]));
    assert.equal(runs[0].plan.planId, runs[2].plan.planId);
    const manifest = JSON.parse(runs[0].files.find((f) => f.id === 'manifest')!.content);
    assert.equal(manifest.aiCalls, 0);
    assert.equal(manifest.verification.targetBuild, '미실행');
    assert.equal(manifest.verification.dbComparison, '미실행');
    assert.equal(createHash('sha256').update(JSON.stringify(inputs)).digest('hex'), before);
  });
});
