import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { DEFAULT_SCANNER_CONFIG } from '../src/lib/scanner/config';
import { buildFunctionMatchers, detectFunctions, detectOracle, detectParams, detectTables, findHighlightSpans, lexSql } from '../src/lib/scanner/sql';

const loc = (sql: string) => (i: number) => ({ file: 't.xml', line: sql.slice(0, i).split('\n').length });
const matchers = () => buildFunctionMatchers(DEFAULT_SCANNER_CONFIG);

describe('lexSql', () => {
  it('문자열·주석을 같은 길이로 마스킹하고 줄바꿈을 보존한다', () => {
    const sql = "SELECT 'FC_X(1)' /* FC_Y(2) */ -- FC_Z(3)\nFROM T";
    const r = lexSql(sql);
    assert.equal(r.masked.length, sql.length);
    assert.equal(r.masked.split('\n').length, 2);
    assert.ok(!/FC_/.test(r.masked));
  });
  it("'' 이스케이프와 힌트를 처리한다", () => {
    const r = lexSql("SELECT /*+ INDEX(A IDX) */ 'it''s' FROM A");
    assert.equal(r.hints.length, 1);
    assert.match(r.hints[0].text, /INDEX/);
    assert.ok(r.masked.includes('FROM A'));
  });
});

describe('detectFunctions (FC_*)', () => {
  it('스키마 접두·소문자·여러 줄 인자를 탐지하고 주석/문자열은 제외한다', () => {
    const sql = [
      'SELECT FC_GET_PRICE(A.ID, B.ID),',
      '       SHOP.FC_CALC_FEE(A.AMT,',
      "                        'X'),",
      '       fc_get_code_nm(A.CD) /* FC_COMMENT(1) */',
      "  FROM T WHERE X <> 'FC_IN_STRING(1)' -- FC_LINE(1)",
      '   AND MY_FC_NOT(1) = 1',
    ].join('\n');
    const r = detectFunctions(sql, lexSql(sql), loc(sql), matchers());
    assert.deepEqual(
      r.map((f) => [f.name, f.schema, f.line]),
      [
        ['FC_GET_PRICE', undefined, 1],
        ['FC_CALC_FEE', 'SHOP', 2],
        ['FC_GET_CODE_NM', undefined, 4],
      ],
    );
    assert.equal(r[1].args, "A.AMT, 'X'");
    assert.equal(r[1].raw, 'SHOP.FC_CALC_FEE');
  });
  it('scanner.config 의 접두사/패턴으로 확장할 수 있다', () => {
    const sql = 'SELECT FN_A(1), SF_B(2), PKG_ORDER.GET_X(3), FC_C(4) FROM DUAL';
    const ms = buildFunctionMatchers({ functionPrefixes: ['FC_', 'FN_', 'SF_'], extraFunctionPatterns: ['PKG_\\w+\\.\\w+'] });
    const names = detectFunctions(sql, lexSql(sql), loc(sql), ms).map((f) => `${f.schema ? f.schema + '.' : ''}${f.name}`);
    assert.deepEqual(names.sort(), ['FC_C', 'FN_A', 'PKG_ORDER.GET_X', 'SF_B']);
  });
});

describe('detectOracle', () => {
  it('주요 Oracle 전용 문법을 태깅한다', () => {
    const sql = [
      'SELECT /*+ INDEX(A) */ ROWNUM, NVL(A.X, 0), NVL2(A.Y, 1, 0), DECODE(A.Z, 1, 2),',
      "       TO_CHAR(SYSDATE, 'YYYY'), TO_DATE('2024', 'YYYY'), SEQ_A.NEXTVAL, SEQ_A.CURRVAL, A.N || 'x'",
      '  FROM A, B WHERE A.ID = B.ID(+)',
      ' START WITH A.P IS NULL CONNECT BY PRIOR A.ID = A.P',
    ].join('\n');
    const rules = new Set(detectOracle(sql, lexSql(sql), loc(sql)).map((f) => f.rule));
    for (const r of ['hint', 'rownum', 'nvl', 'nvl2', 'decode', 'toChar', 'sysdate', 'toDate', 'nextval', 'currval', 'concat', 'outerJoinPlus', 'startWith', 'connectBy']) {
      assert.ok(rules.has(r), `${r} 탐지 실패`);
    }
  });
  it('NVL2 를 NVL 로 중복 집계하지 않고, MERGE / DUAL 을 탐지한다', () => {
    const sql = 'MERGE INTO T USING (SELECT NVL2(1,2,3) FROM DUAL) S ON (1=1)';
    const f = detectOracle(sql, lexSql(sql), loc(sql));
    assert.deepEqual(f.map((x) => x.rule).sort(), ['dual', 'merge', 'nvl2']);
  });
});

describe('detectTables', () => {
  it('콤마 조인/ANSI 조인/서브쿼리에서 R 테이블을 추출한다', () => {
    const sql = 'SELECT * FROM (SELECT * FROM TB_A A, TB_B B WHERE 1=1) X LEFT JOIN TB_C C ON 1=1 WHERE X.ID = #{id}';
    assert.deepEqual(detectTables(lexSql(sql)), [
      { table: 'TB_A', crud: ['R'] },
      { table: 'TB_B', crud: ['R'] },
      { table: 'TB_C', crud: ['R'] },
    ]);
  });
  it('INSERT / UPDATE / DELETE / MERGE 를 구분한다', () => {
    const t = (sql: string) => detectTables(lexSql(sql));
    assert.deepEqual(t('INSERT INTO TB_A (X) VALUES (1)'), [{ table: 'TB_A', crud: ['C'] }]);
    assert.deepEqual(t('UPDATE TB_A SET X = (SELECT Y FROM TB_B)'), [
      { table: 'TB_A', crud: ['U'] },
      { table: 'TB_B', crud: ['R'] },
    ]);
    assert.deepEqual(t('DELETE FROM TB_A WHERE ID = 1'), [{ table: 'TB_A', crud: ['D'] }]);
    assert.deepEqual(t('MERGE INTO TB_S S USING (SELECT 1 AS ID FROM DUAL) T ON (1=1) WHEN MATCHED THEN UPDATE SET S.X = 1'), [
      { table: 'TB_S', crud: ['MERGE'] },
    ]);
    assert.deepEqual(t('SELECT * FROM TB_A FOR UPDATE'), [{ table: 'TB_A', crud: ['R'] }]);
  });
});

describe('detectParams', () => {
  it('#{} / ${} 키를 추출하고 jdbcType 등 옵션은 제거한다', () => {
    const sql = 'WHERE A = #{a} AND B = #{b, jdbcType=VARCHAR} ORDER BY ${sort}';
    const p = detectParams(lexSql(sql), loc(sql));
    assert.deepEqual(
      p.map((x) => x.kind + x.name),
      ['#a', '#b', '$sort'],
    );
  });
});

describe('findHighlightSpans', () => {
  it('XML 주석 속 FC_ 는 하이라이트하지 않는다', () => {
    const text = '<!-- FC_X(1) -->\nSELECT FC_Y(1), NVL(A,0) FROM T ORDER BY ${s}';
    const spans = findHighlightSpans(text, matchers());
    const kinds = spans.map((s) => `${s.kind}:${text.slice(s.start, s.end)}`);
    assert.deepEqual(kinds, ['fn:FC_Y', 'oracle:NVL', 'dollar:${s}']);
  });
});
