import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import net from 'node:net';
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import { shouldExclude } from '../scripts/portable/filter';
import { REQUIRED_PATHS, verifyDist } from '../scripts/portable/verify';

const require_ = createRequire(__filename);
const launcher = require_('../scripts/portable/launcher.cjs') as {
  isPortFree(p: number, h?: string): Promise<boolean>;
  findFreePort(start: number, tries?: number, host?: string): Promise<number>;
  DEFAULT_PORT: number;
};

const listen = (port: number) =>
  new Promise<net.Server>((resolve, reject) => {
    const s = net.createServer();
    s.once('error', reject);
    s.listen(port, '127.0.0.1', () => resolve(s));
  });

describe('실행기: 빈 포트 탐색', () => {
  it('기본 포트는 3456', () => assert.equal(launcher.DEFAULT_PORT, 3456));

  it('사용 중인 포트는 건너뛰고 다음 빈 포트를 쓴다', async () => {
    const base = 41000 + Math.floor(Math.random() * 2000);
    const a = await listen(base);
    const b = await listen(base + 1);
    try {
      assert.equal(await launcher.isPortFree(base), false);
      assert.equal(await launcher.findFreePort(base), base + 2);
    } finally {
      a.close();
      b.close();
    }
  });

  it('시도 횟수를 넘기면 한국어 오류', async () => {
    const base = 43000 + Math.floor(Math.random() * 1000);
    const a = await listen(base);
    try {
      await assert.rejects(launcher.findFreePort(base, 1), /사용 가능한 포트를 찾지 못했습니다/);
    } finally {
      a.close();
    }
  });
});

describe('실행 스크립트 원본', () => {
  const dir = path.resolve('scripts/portable');
  it('실행.bat: UTF-8 코드페이지, runtime\\node.exe 우선, 시스템 node 대체, 한국어 안내', async () => {
    const bat = await readFile(path.join(dir, '실행.bat'), 'utf8');
    assert.match(bat, /chcp 65001/);
    assert.ok(bat.indexOf('runtime\\node.exe') < bat.indexOf('where node'), 'runtime 이 시스템 node 보다 먼저여야 한다');
    assert.match(bat, /Node\.js 를 찾을 수 없어/);
    assert.match(bat, /launcher\.cjs/);
    assert.ok(bat.charCodeAt(0) !== 0xfeff, 'BOM 이 없어야 한다');
  });
  it('실행.command: bash 셰뱅, runtime/node 우선, 한국어 안내', async () => {
    const sh = await readFile(path.join(dir, '실행.command'), 'utf8');
    assert.ok(sh.startsWith('#!/bin/bash\n'));
    assert.ok(sh.indexOf('./runtime/node') < sh.indexOf('command -v node'));
    assert.match(sh, /Node\.js 를 찾을 수 없어/);
    assert.match(sh, /launcher\.cjs/);
  });
  it('실행기는 127.0.0.1 로만 바인딩하고 HOSTNAME 을 덮어쓴다', async () => {
    const js = await readFile(path.join(dir, 'launcher.cjs'), 'utf8');
    assert.match(js, /HOST = '127\.0\.0\.1'/);
    assert.match(js, /env\.HOSTNAME = HOST/);
  });
  it('배포 가이드: 3단계 실행, 토큰 등록, 데이터 위치, 업데이트 보존 안내를 포함', async () => {
    const md = await readFile(path.join(dir, 'README-배포가이드.md'), 'utf8');
    for (const s of ['3단계로 시작하기', '내 사내 MCP 토큰 등록하기', '%APPDATA%\\legacy-migrator', '~/.legacy-migrator', '통째로 새 버전 폴더로 교체', 'chmod +x 실행.command']) {
      assert.ok(md.includes(s), s);
    }
  });
});

describe('복사 제외 규칙', () => {
  it('개인 데이터·원본 소스·OS 종속 바이너리를 제외한다', () => {
    for (const p of ['src', 'src/lib/a.ts', '.env', '.env.local', 'workspace/reports/a.md', 'settings.json', 'usage.json', 'tests/a.test.ts', '.claude/settings.json', 'server.log', 'node_modules/sharp', 'node_modules/@img/sharp-win32-x64/x.node', 'node_modules/@emnapi/runtime']) {
      assert.equal(shouldExclude(p), true, p);
    }
  });
  it('실행에 필요한 파일은 제외하지 않는다 (node_modules/next/dist 포함)', () => {
    for (const p of ['server.js', 'package.json', '.next/server/app/page.js', 'node_modules/next/dist/compiled/next-server/app-page-turbo.runtime.prod.js', 'node_modules/react/index.js', 'node_modules/foo/settings.json']) {
      assert.equal(shouldExclude(p), false, p);
    }
  });
});

describe('배포판 검증기 (비밀값 미포함)', () => {
  const made: string[] = [];
  after(async () => {
    await Promise.all(made.map((d) => rm(d, { recursive: true, force: true })));
  });

  /** 필수 항목을 모두 갖춘 깨끗한 가짜 배포판 */
  async function cleanDist(): Promise<string> {
    const d = await mkdtemp(path.join(os.tmpdir(), 'lm-dist-'));
    made.push(d);
    for (const f of REQUIRED_PATHS) {
      const p = path.join(d, f);
      if (!path.extname(f) || f === '.next/static' || f === 'public' || f === 'fixtures/sample-legacy') await mkdir(p, { recursive: true });
      else {
        await mkdir(path.dirname(p), { recursive: true });
        await writeFile(p, '');
      }
    }
    await cp(path.resolve('mcp.config.json'), path.join(d, 'mcp.config.json'));
    await cp(path.resolve('scanner.config.json'), path.join(d, 'scanner.config.json'));
    return d;
  }

  it('저장소의 실제 mcp.config.json / scanner.config.json 으로 구성한 배포판은 통과', async () => {
    const r = await verifyDist(await cleanDist());
    assert.deepEqual(r.problems, []);
    assert.equal(r.ok, true);
  });

  it('필수 파일이 빠지면 실패', async () => {
    const d = await cleanDist();
    await rm(path.join(d, '실행.bat'));
    const r = await verifyDist(d);
    assert.equal(r.ok, false);
    assert.ok(r.problems.some((p) => p.includes('실행.bat')));
  });

  it('.env / settings.json / usage.json / workspace 가 있으면 실패', async () => {
    const d = await cleanDist();
    await writeFile(path.join(d, '.env.local'), 'MCP_TOKEN=abc');
    await writeFile(path.join(d, 'settings.json'), '{}');
    await writeFile(path.join(d, 'usage.json'), '{}');
    await mkdir(path.join(d, 'workspace', 'reports'), { recursive: true });
    const r = await verifyDist(d);
    for (const name of ['.env.local', 'settings.json', 'usage.json', 'workspace/']) {
      assert.ok(r.problems.some((p) => p.includes(name)), `${name} 를 잡아야 한다: ${r.problems.join(' | ')}`);
    }
  });

  it('개인 토큰 원문이 어떤 텍스트 파일에든 있으면 실패 (node_modules 안도 검사)', async () => {
    const d = await cleanDist();
    await mkdir(path.join(d, 'node_modules', 'x'), { recursive: true });
    await writeFile(path.join(d, 'node_modules', 'x', 'index.js'), 'const t="my-personal-token-98765";');
    const r = await verifyDist(d, { secrets: ['my-personal-token-98765'] });
    assert.equal(r.ok, false);
    assert.ok(r.problems.some((p) => p.includes('node_modules/x/index.js')));
    assert.equal((await verifyDist(d, { secrets: ['short'] })).ok, true, '6자 미만 값은 오탐 방지를 위해 무시');
  });

  it('Bearer 실제 값·고정 헤더·자격 증명 JSON 을 잡고, ${} 자리표시자는 허용', async () => {
    const d = await cleanDist();
    await writeFile(path.join(d, 'README-배포가이드.md'), 'Authorization: Bearer ${MCP_TOKEN}');
    assert.equal((await verifyDist(d)).ok, true);
    await writeFile(path.join(d, 'README-배포가이드.md'), 'curl -H "Authorization: Bearer abcdef1234567890XYZ"');
    assert.ok((await verifyDist(d)).problems.some((p) => p.includes('Bearer')));
    await writeFile(path.join(d, 'README-배포가이드.md'), 'ok');
    await writeFile(path.join(d, 'mcp.config.json'), JSON.stringify({ defaultUrl: 'https://x', headers: { Authorization: 'Bearer ${MCP_TOKEN}', 'X-Api-Key': 'hardcoded-key-123456' } }));
    assert.ok((await verifyDist(d)).problems.some((p) => p.includes('X-Api-Key')));
    await writeFile(path.join(d, 'mcp.config.json'), '{}');
    await writeFile(path.join(d, 'extra.json'), '{"mcpToken":"real-secret-value"}');
    assert.ok((await verifyDist(d)).problems.some((p) => p.includes('extra.json')));
  });

  it('원본 소스 폴더(src)와 테스트 폴더가 있으면 실패, node_modules 안의 같은 이름은 허용', async () => {
    const d = await cleanDist();
    await mkdir(path.join(d, 'node_modules', 'pkg', 'src'), { recursive: true });
    await mkdir(path.join(d, 'node_modules', 'pkg', 'tests'), { recursive: true });
    assert.equal((await verifyDist(d)).ok, true);
    await mkdir(path.join(d, 'src'), { recursive: true });
    await mkdir(path.join(d, 'tests'), { recursive: true });
    const r = await verifyDist(d);
    assert.ok(r.problems.some((p) => p.includes('src/')) && r.problems.some((p) => p.includes('tests/')));
  });
});
