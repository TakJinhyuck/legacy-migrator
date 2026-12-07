import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { maskJava, parseJavaFile, parseMappingArgs } from '../src/lib/scanner/java';
import { classifyXml } from '../src/lib/scanner/mybatis';
import { parseXml, XmlParseError } from '../src/lib/scanner/xml';

describe('parseXml', () => {
  it('라인 번호·엔티티·CDATA 를 보존하고 DTD 를 내려받지 않는다', () => {
    const src = [
      '<?xml version="1.0"?>',
      '<!DOCTYPE mapper PUBLIC "-//mybatis.org//DTD Mapper 3.0//EN" "http://mybatis.org/dtd/mybatis-3-mapper.dtd">',
      '<mapper namespace="a">',
      '  <select id="x" test="a > b">',
      '    A &gt;= 1 <![CDATA[ AND B < 2 ]]>',
      '  </select>',
      '</mapper>',
    ].join('\n');
    const doc = parseXml(src);
    assert.match(doc.doctype!, /DTD Mapper 3\.0/);
    const sel = doc.root!.children.find((c) => c.type === 'element')!;
    assert.equal(sel.type === 'element' && sel.line, 4);
    assert.equal(sel.type === 'element' && sel.endLine, 6);
    assert.equal(sel.type === 'element' && sel.attrs.test, 'a > b');
    const texts = sel.type === 'element' ? sel.children.map((c) => (c.type === 'text' ? c.text : '')).join('') : '';
    assert.match(texts, /A >= 1/);
    assert.match(texts, /AND B < 2/);
  });
  it('짝이 맞지 않는 태그는 라인 번호와 함께 오류를 낸다', () => {
    assert.throws(
      () => parseXml('<mapper>\n<select>\n</mapper>'),
      (e: unknown) => e instanceof XmlParseError && e.line === 3,
    );
  });
});

describe('classifyXml', () => {
  it('MyBatis 3.0 / iBatis 2.x / 기타 XML 을 구분한다', () => {
    assert.equal(classifyXml('<!DOCTYPE mapper PUBLIC "-//mybatis.org//DTD Mapper 3.0//EN" ""><mapper namespace="a"/>'), 'mapper3');
    assert.equal(classifyXml('<!DOCTYPE sqlMap PUBLIC "-//ibatis.apache.org//DTD SQL Map 2.0//EN" ""><sqlMap/>'), 'ibatis2');
    assert.equal(classifyXml('<beans/>'), 'other');
  });
});

describe('Java 파서', () => {
  it('문자열은 토큰으로 보존하고 주석은 제거하며 줄 수를 유지한다', () => {
    const src = 'a("x.y"); // FC_A()\n/* b\nc */ d("z")';
    const m = maskJava(src);
    assert.deepEqual(m.strings, ['x.y', 'z']);
    assert.equal(m.code.split('\n').length, 3);
    assert.ok(!m.code.includes('FC_A'));
  });

  it('@RequestMapping 인자(단일/배열/method 배열)를 해석한다', () => {
    const { code, strings } = maskJava('value = {"/a.do", "/b.do"}, method = {RequestMethod.GET, RequestMethod.POST}');
    assert.deepEqual(parseMappingArgs('RequestMapping', code, strings), { urls: ['/a.do', '/b.do'], httpMethods: ['GET', 'POST'] });
    const p = maskJava('"/x.do"');
    assert.deepEqual(parseMappingArgs('RequestMapping', p.code, p.strings), { urls: ['/x.do'], httpMethods: [] });
  });

  it('컨트롤러 매핑·필드·Map 키·sqlSession 상수 연결을 추출한다', () => {
    const src = `package a.b;
@Controller
@RequestMapping("/base")
public class FooController {
    private static final String NS = "foo.";
    @Autowired
    private FooService fooService;
    @Autowired
    private SqlSessionTemplate sqlSession;

    @RequestMapping(value = "/list.do", method = RequestMethod.POST)
    public String list(HttpServletRequest req) {
        Map p = new HashMap();
        p.put("k1", req.getParameter("k1"));
        Object v = p.get("k2");
        fooService.find(p);
        return (String) sqlSession.selectOne(NS + "selectFoo", p);
    }
}`;
    const [cls] = parseJavaFile('Foo.java', src);
    assert.equal(cls.role, 'controller');
    assert.equal(cls.fqcn, 'a.b.FooController');
    assert.deepEqual(cls.classMapping, ['/base']);
    assert.equal(cls.stringConstants.NS, 'foo.');
    const m = cls.methods.find((x) => x.name === 'list')!;
    assert.deepEqual(m.mapping, { urls: ['/base/list.do'], httpMethods: ['POST'] });
    assert.equal(m.line, 12);
    assert.equal(m.startLine, 11);
    assert.deepEqual(m.calls.map((c) => `${c.target}.${c.method}`), ['fooService.find']);
    assert.deepEqual(m.sqlCalls.map((c) => [c.op, c.statementKey, c.resolved]), [['selectOne', 'foo.selectFoo', true]]);
    assert.deepEqual(m.mapKeys.map((k) => `${k.op}:${k.key}`), ['put:k1', 'get:k2']);
  });

  it('인터페이스 메서드 선언과 implements 를 인식한다', () => {
    const [cls] = parseJavaFile('S.java', 'public interface OrderService extends Base {\n  List getList(Map p);\n  void save(OrderVO vo);\n}');
    assert.equal(cls.isInterface, true);
    assert.equal(cls.role, 'service');
    assert.deepEqual(cls.methods.map((m) => [m.name, m.hasBody]), [
      ['getList', false],
      ['save', false],
    ]);
  });
});
