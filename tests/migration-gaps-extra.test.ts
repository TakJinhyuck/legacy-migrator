/**
 * G01~G04 보강 시험 — 문서 A장 "추가 시험" / 5장 2·3단계 조건.
 */
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { createMockBackend } from '../src/lib/ai/mock';
import { generateReport } from '../src/lib/analyzer/generate';
import { lookupReports } from '../src/lib/analyzer/reportScope';
import { saveReport } from '../src/lib/analyzer/reportStore';
import { scanProject } from '../src/lib/scanner';
import { DEFAULT_SCANNER_CONFIG } from '../src/lib/scanner/config';
import { resolveSettings } from '../src/lib/settings/store';

const xml = (ns: string, body: string) => `<mapper namespace="${ns}">${body}</mapper>`;
async function fixture(run: (dir: string) => Promise<void>) {
  const dir = await mkdtemp(join(tmpdir(), 'legacy-gap-x-'));
  try {
    await run(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
const cfg = (extra: Partial<typeof DEFAULT_SCANNER_CONFIG> = {}) => ({ ...DEFAULT_SCANNER_CONFIG, ...extra });

describe('G01·G02 보강 — 매퍼 선언 보존과 실행 뷰', () => {
  it('같은 파일 안의 oracle/mysql 변형: 원시 목록 2개, 실행 뷰는 원본 DB 하나', () =>
    fixture(async (root) => {
      await writeFile(join(root, 'M.xml'), xml('demo.M', '<select id="find" databaseId="oracle">SELECT NVL(A,0) FROM T</select><select id="find" databaseId="mysql">SELECT IFNULL(A,0) FROM T</select>'));
      const oracle = await scanProject(root, { config: cfg({ sourceDatabaseId: 'oracle' }) });
      assert.equal(oracle.statements.length, 2);
      assert.deepEqual(oracle.statements.map((s) => `${s.uid}:${s.variant}`).sort(), ['demo.M.find@mysql:inactive', 'demo.M.find@oracle:active']);
      const unknown = await scanProject(root, { config: cfg({ sourceDatabaseId: null }) });
      assert.ok(unknown.statements.every((s) => s.variant === 'pending'), 'DB 미확정이면 어느 변형도 선택하지 않는다');
      assert.equal(unknown.statementView?.active, 0);
    }));

  it('databaseIdProvider 설정에서 원본 DB 를 찾는다', () =>
    fixture(async (root) => {
      await writeFile(join(root, 'mybatis-config.xml'), '<configuration><databaseIdProvider type="DB_VENDOR"><property name="Oracle" value="oracle"/><property name="MySQL" value="mysql"/></databaseIdProvider></configuration>');
      await writeFile(join(root, 'M.xml'), xml('demo.M', '<select id="find" databaseId="oracle">SELECT 1 FROM DUAL</select><select id="find">SELECT 1</select>'));
      const scan = await scanProject(root, { config: cfg() });
      assert.equal(scan.statementView?.databaseId, 'oracle');
      assert.equal(scan.statements.find((s) => s.variant === 'active')?.databaseId, 'oracle');
      assert.equal(scan.statements.find((s) => !s.databaseId)?.variant, 'inactive');
    }));

  it('같은 키·DB 에 본문이 다르면 CONFLICT — 경로 순서로 우승자를 고르지 않는다', () =>
    fixture(async (root) => {
      await mkdir(join(root, 'src'));
      await writeFile(join(root, 'src', 'A.xml'), xml('demo.M', '<select id="find">SELECT ID FROM MEMBER</select>'));
      await writeFile(join(root, 'B.xml'), xml('demo.M', '<select id="find">SELECT ID FROM MEMBER WHERE USE_YN = \'Y\'</select>'));
      const scan = await scanProject(root, { config: cfg() });
      assert.equal(scan.statements.length, 2);
      assert.ok(scan.statements.every((s) => s.variant === 'conflict'));
      assert.equal(scan.statementView?.conflicts, 2);
      assert.equal(scan.statementView?.active, 0);
    }));

  it('리터럴 내부 공백이 다르면 같은 본문으로 합치지 않는다 (공백 정리만으로 동일 판정 금지)', () =>
    fixture(async (root) => {
      await writeFile(join(root, 'A.xml'), xml('demo.M', "<select id=\"find\">SELECT ID FROM T WHERE NM = 'A B'</select>"));
      await writeFile(join(root, 'B.xml'), xml('demo.M', "<select id=\"find\">SELECT   ID\n FROM T WHERE NM = 'A  B'</select>"));
      const scan = await scanProject(root, { config: cfg() });
      assert.equal(scan.statements.length, 2, '리터럴이 다름');
      await writeFile(join(root, 'B.xml'), xml('demo.M', "<select id=\"find\">SELECT   ID\n FROM T WHERE NM = 'A B'</select>"));
      const same = await scanProject(root, { config: cfg() });
      assert.equal(same.statements.length, 1, '리터럴 밖 공백만 다르면 사본');
      assert.equal(same.statements[0].sources.length, 2, '두 출처 모두 보존');
    }));

  it('부분 중복 파일에만 있는 include 조각·resultMap 을 잃지 않는다', () =>
    fixture(async (root) => {
      await mkdir(join(root, 'src'));
      await writeFile(join(root, 'src', 'A.xml'), xml('demo.M', '<select id="find">SELECT ID FROM MEMBER</select>'));
      await writeFile(
        join(root, 'B.xml'),
        xml('demo.M', '<resultMap id="hist" type="map"><id column="H_ID" property="id"/></resultMap><sql id="cols">H_ID, H_DT</sql><select id="find">SELECT ID FROM MEMBER</select><select id="findHistory" resultMap="hist">SELECT <include refid="cols"/> FROM HISTORY</select>'),
      );
      const scan = await scanProject(root, { config: cfg() });
      const hist = scan.statements.find((s) => s.id === 'findHistory')!;
      assert.deepEqual(hist.includes, ['demo.M.cols']);
      assert.deepEqual(hist.unresolvedIncludes, []);
      assert.ok(scan.resultMaps.some((r) => r.key === 'demo.M.hist'));
      const find = scan.statements.filter((s) => s.id === 'find');
      assert.equal(find.length, 1);
      assert.deepEqual(find[0].sources.map((s) => s.file).sort(), ['B.xml', 'src/A.xml']);
    }));

  it('두 모듈의 같은 namespace·id 는 별개 변형이며, 호출 클래스의 모듈 SQL 로 연결한다', () =>
    fixture(async (root) => {
      for (const mod of ['member-web', 'admin-web']) {
        await mkdir(join(root, mod), { recursive: true });
        await writeFile(join(root, mod, 'pom.xml'), '<project/>');
        await writeFile(join(root, mod, 'M.xml'), xml('demo.MemberMapper', `<select id="find">SELECT ID FROM ${mod.replace('-', '_').toUpperCase()}</select>`));
        await writeFile(
          join(root, mod, 'C.java'),
          `package demo.${mod.replace('-', '')};\n@Controller\npublic class ${mod === 'member-web' ? 'Member' : 'Admin'}Controller {\n private MemberMapper mapper;\n @RequestMapping("/${mod}")\n public String find(String id) { return mapper.find(id); }\n}`,
        );
        await writeFile(join(root, mod, 'MemberMapper.java'), `package demo.${mod.replace('-', '')};\npublic interface MemberMapper { String find(String id); }`);
      }
      const scan = await scanProject(root, { config: cfg() });
      assert.equal(scan.statements.length, 2);
      assert.ok(scan.statements.every((s) => s.variant === 'active'));
      assert.deepEqual(scan.statements.map((s) => s.uid).sort(), ['admin-web:demo.MemberMapper.find', 'member-web:demo.MemberMapper.find']);
      const web = scan.apis.find((a) => a.url === '/member-web')!;
      assert.deepEqual(web.statements, ['member-web:demo.MemberMapper.find']);
    }));

  it('산출물 사본(완전 동일 파일)은 하나로 합치고 사본 파일을 제외 목록에 남긴다', () =>
    fixture(async (root) => {
      const body = xml('demo.M', '<select id="find">SELECT ID FROM MEMBER</select><select id="list">SELECT ID FROM MEMBER</select>');
      await mkdir(join(root, 'src'));
      await mkdir(join(root, 'backup'));
      await writeFile(join(root, 'src', 'M.xml'), body);
      await writeFile(join(root, 'backup', 'M.xml'), body);
      const scan = await scanProject(root, { config: cfg() });
      assert.equal(scan.statements.length, 2);
      assert.equal(scan.summary.mapperFiles, 1);
      assert.ok(scan.skipped.some((s) => s.file === 'backup/M.xml' && /중복 매퍼/.test(s.reason)));
      assert.equal(scan.statementView?.declarations, 4);
    }));
});

describe('G03 보강 — 호출 그래프 신뢰도', () => {
  const ctrl = (body: string) => `package demo;\n@Controller\npublic class MemberController {\n${body}\n}`;
  const mapperJava = `package demo;\npublic interface MemberMapper {\n String byName(String name);\n String byId(Long id);\n}`;
  const mapperXml = xml('demo.MemberMapper', '<select id="byName">SELECT NAME FROM MEMBER</select><select id="byId">SELECT ID FROM MEMBER</select>');

  it('오버로드 선언 순서를 바꿔도 각 API 의 SQL 은 같다', () =>
    fixture(async (root) => {
      await writeFile(join(root, 'MemberMapper.java'), mapperJava);
      await writeFile(join(root, 'MemberMapper.xml'), mapperXml);
      const results: string[][] = [];
      for (const order of [0, 1]) {
        const a = ' @RequestMapping("/one")\n public String find(String name) { return mapper.byName(name); }';
        const b = ' @RequestMapping("/two")\n public String find(Long id) { return mapper.byId(id); }';
        await writeFile(join(root, 'MemberController.java'), ctrl(` private MemberMapper mapper;\n${order ? b + '\n' + a : a + '\n' + b}`));
        const scan = await scanProject(root, { config: cfg() });
        results.push(scan.apis.map((x) => `${x.url}=${x.statements.join(',')}`).sort());
      }
      assert.deepEqual(results[0], ['/one=demo.MemberMapper.byName', '/two=demo.MemberMapper.byId']);
      assert.deepEqual(results[1], results[0]);
    }));

  it('서비스 오버로드를 인자 타입으로 구분한다 (String 리터럴 vs Long 파라미터)', () =>
    fixture(async (root) => {
      await writeFile(join(root, 'MemberMapper.java'), mapperJava);
      await writeFile(join(root, 'MemberMapper.xml'), mapperXml);
      await writeFile(
        join(root, 'MemberService.java'),
        'package demo;\n@Service\npublic class MemberService {\n private MemberMapper mapper;\n public String find(String name) { return mapper.byName(name); }\n public String find(Long id) { return mapper.byId(id); }\n}',
      );
      await writeFile(
        join(root, 'MemberController.java'),
        ctrl(' private MemberService memberService;\n @RequestMapping("/name")\n public String a() { return memberService.find("kim"); }\n @RequestMapping("/id")\n public String b(Long id) { return memberService.find(id); }'),
      );
      const scan = await scanProject(root, { config: cfg() });
      const byUrl = Object.fromEntries(scan.apis.map((x) => [x.url, x.statements]));
      assert.deepEqual(byUrl['/name'], ['demo.MemberMapper.byName']);
      assert.deepEqual(byUrl['/id'], ['demo.MemberMapper.byId']);
    }));

  it('타입을 알 수 없는 인자로 오버로드를 고를 수 없으면 ambiguous 이며 SQL 을 연결하지 않는다', () =>
    fixture(async (root) => {
      await writeFile(join(root, 'MemberMapper.java'), mapperJava);
      await writeFile(join(root, 'MemberMapper.xml'), mapperXml);
      await writeFile(
        join(root, 'MemberService.java'),
        'package demo;\n@Service\npublic class MemberService {\n private MemberMapper mapper;\n public String find(String name) { return mapper.byName(name); }\n public String find(Long id) { return mapper.byId(id); }\n}',
      );
      await writeFile(join(root, 'MemberController.java'), ctrl(' private MemberService memberService;\n @RequestMapping("/x")\n public String a() { return memberService.find(request.get()); }'));
      const scan = await scanProject(root, { config: cfg() });
      const api = scan.apis[0];
      assert.deepEqual(api.statements, [], '모호한 간선 아래 SQL 은 확정 연결로 세지 않는다');
      assert.equal(api.chain.children[0].edge, 'ambiguous');
      assert.equal(api.chain.children[0].candidates?.length, 2);
      assert.ok(api.unresolvedCount >= 1);
    }));

  it('구현체 2개: qualifier 가 있으면 그 Bean, 없으면 ambiguous', () =>
    fixture(async (root) => {
      await writeFile(join(root, 'MemberMapper.java'), mapperJava);
      await writeFile(join(root, 'MemberMapper.xml'), mapperXml);
      await writeFile(join(root, 'MemberService.java'), 'package demo;\npublic interface MemberService { String find(String name); }');
      await writeFile(join(root, 'NameService.java'), 'package demo;\n@Service("nameService")\npublic class NameService implements MemberService {\n private MemberMapper mapper;\n public String find(String name) { return mapper.byName(name); }\n}');
      await writeFile(join(root, 'IdService.java'), 'package demo;\n@Service("idService")\npublic class IdService implements MemberService {\n private MemberMapper mapper;\n public String find(String name) { return mapper.byId(null); }\n}');
      await writeFile(
        join(root, 'MemberController.java'),
        ctrl(' @Autowired @Qualifier("idService") private MemberService q;\n @Autowired private MemberService plain;\n @RequestMapping("/q")\n public String a(String n) { return q.find(n); }\n @RequestMapping("/plain")\n public String b(String n) { return plain.find(n); }'),
      );
      const scan = await scanProject(root, { config: cfg() });
      const byUrl = Object.fromEntries(scan.apis.map((x) => [x.url, x]));
      assert.deepEqual(byUrl['/q'].statements, ['demo.MemberMapper.byId']);
      assert.deepEqual(byUrl['/plain'].statements, []);
      assert.equal(byUrl['/plain'].chain.children[0].edge, 'ambiguous');
    }));
});

describe('G04 보강 — 프로젝트·스냅샷별 설계서 격리', () => {
  const mock = () => resolveSettings({ llmProvider: 'mock' }, { env: {} });
  const backend = createMockBackend({ delayMs: 1 });
  const find = '<select id="find">SELECT ID FROM MEMBER</select>';

  it('프로젝트 A·B 는 같은 SQL ID 라도 새 형식 캐시를 공유하지 않는다', () =>
    fixture(async (root) => {
      const dataDir = join(root, 'home');
      const scans = [];
      for (const p of ['A', 'B']) {
        await mkdir(join(root, p));
        await writeFile(join(root, p, 'M.xml'), xml('demo.MemberMapper', find.replace('FROM MEMBER', `FROM MEMBER_${p}`)));
        scans.push(await scanProject(join(root, p), { config: cfg() }));
      }
      const a = await generateReport({ scan: scans[0], unitId: scans[0].sqlUnits[0].id, settings: mock(), dataDir, llm: { backend } });
      assert.equal(a.kind, 'generated');
      const b = await generateReport({ scan: scans[1], unitId: scans[1].sqlUnits[0].id, settings: mock(), dataDir, llm: { backend } });
      assert.equal(b.kind, 'generated', '다른 프로젝트 결과를 cached 로 돌려주지 않는다');
      assert.notEqual(a.report.projectId, b.report.projectId);
    }));

  it('같은 루트: 원본 변경·include 조각 변경·소스 범위 변경·mock↔agent 전환은 자동 재사용하지 않는다', () =>
    fixture(async (root) => {
      const dataDir = join(root, 'home');
      const proj = join(root, 'P');
      await mkdir(proj);
      const write = (cols: string, where = '') => writeFile(join(proj, 'M.xml'), xml('demo.M', `<sql id="cols">${cols}</sql><select id="find">SELECT <include refid="cols"/> FROM MEMBER ${where}</select>`));
      await write('ID');
      let scan = await scanProject(proj, { config: cfg() });
      const unitId = scan.sqlUnits[0].id;
      const run = (extra: object = {}) => generateReport({ scan, unitId, settings: mock(), dataDir, llm: { backend }, ...extra });
      assert.equal((await run()).kind, 'generated');
      assert.equal((await run()).kind, 'cached');

      // include 조각만 변경 → 재스캔 후 새 revision
      await write('ID, NAME');
      scan = await scanProject(proj, { config: cfg() });
      assert.equal((await run()).kind, 'generated');

      // 소스 범위(include 선택) 변경
      assert.equal((await run({ include: [] })).kind, 'generated');

      // mock → agent 전환: 다른 provider 결과를 쓰지 않음 (agent 는 백엔드 대체 — 실제 송신 없음)
      const agent = resolveSettings({ llmProvider: 'agent', agentUrl: 'https://agent.invalid', agentClientId: 'x', agentClientSecret: 'y' }, { env: {} });
      let agentCalls = 0;
      const fake = { generate: async (p: string) => (agentCalls++, backend.generate(p, {})) };
      assert.equal((await generateReport({ scan, unitId, settings: agent, dataDir, llm: { backend: fake } })).kind, 'generated');
      assert.equal(agentCalls, 1);

      const look = await lookupReports(scan, unitId, 'mock', dataDir, cfg());
      assert.ok(look.current, '현재 원본·조건과 같은 mock 결과');
      assert.ok(look.history.length >= 2, '이전 원본·다른 조건 결과는 과거 결과로만 표시');
      assert.ok(look.history.every((h) => h.stale));
    }));

  it('스캔 이후 원본이 바뀌면 SOURCE_CHANGED 로 전송을 막는다 (AI 호출 0회)', () =>
    fixture(async (root) => {
      const proj = join(root, 'P');
      await mkdir(proj);
      await writeFile(join(proj, 'M.xml'), xml('demo.M', find));
      const scan = await scanProject(proj, { config: cfg() });
      await writeFile(join(proj, 'M.xml'), xml('demo.M', find.replace('MEMBER', 'MEMBER2')));
      let calls = 0;
      const counting = { generate: async (p: string) => (calls++, backend.generate(p, {})) };
      await assert.rejects(generateReport({ scan, unitId: scan.sqlUnits[0].id, settings: mock(), dataDir: join(root, 'home'), llm: { backend: counting } }), (e: unknown) => (e as { code?: string }).code === 'SOURCE_CHANGED');
      assert.equal(calls, 0);
    }));

  it('구형 workspace/reports 파일은 출처 미확인으로만 보이고 재사용하지 않는다', () =>
    fixture(async (root) => {
      const dataDir = join(root, 'home');
      const proj = join(root, 'P');
      await mkdir(proj);
      await writeFile(join(proj, 'M.xml'), xml('demo.M', find));
      const scan = await scanProject(proj, { config: cfg() });
      const unitId = scan.sqlUnits[0].id;
      await saveReport(unitId, 'OLD_UNSCOPED', dataDir);
      const look = await lookupReports(scan, unitId, 'mock', dataDir, cfg());
      assert.equal(look.current, null);
      assert.equal(look.legacy?.markdown, 'OLD_UNSCOPED');
      const out = await generateReport({ scan, unitId, settings: mock(), dataDir, llm: { backend } });
      assert.equal(out.kind, 'generated');
      assert.notEqual(out.report.markdown, 'OLD_UNSCOPED');
    }));

  it('구형(v1) 스캔 결과는 설계서 생성 전에 재스캔을 요구한다', () =>
    fixture(async (root) => {
      const proj = join(root, 'P');
      await mkdir(proj);
      await writeFile(join(proj, 'M.xml'), xml('demo.M', find));
      const scan = await scanProject(proj, { config: cfg() });
      delete scan.fileHashes;
      await assert.rejects(generateReport({ scan, unitId: scan.sqlUnits[0].id, settings: mock(), dataDir: join(root, 'home'), llm: { backend } }), (e: unknown) => (e as { code?: string }).code === 'SCAN_OUTDATED');
    }));
});
