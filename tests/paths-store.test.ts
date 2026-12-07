import assert from 'node:assert/strict';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import { getUserDataDir, PathInputError, resolveScanRoot } from '../src/lib/paths';
import { decodeSource, scanProject } from '../src/lib/scanner';
import { DEFAULT_SCANNER_CONFIG } from '../src/lib/scanner/config';
import { loadLatestScan, saveScan } from '../src/lib/store/scanStore';

const WIN_HOME = 'C:\\Users\\tester';
const WIN_APPDATA = `${WIN_HOME}\\AppData\\Roaming`;

describe('getUserDataDir', () => {
  it('Windows: APPDATA 아래 legacy-migrator', () => {
    assert.equal(getUserDataDir({ platform: 'win32', env: { APPDATA: WIN_APPDATA }, homedir: WIN_HOME }), `${WIN_APPDATA}\\legacy-migrator`);
    assert.equal(getUserDataDir({ platform: 'win32', env: {}, homedir: WIN_HOME }), `${WIN_APPDATA}\\legacy-migrator`);
  });
  it('macOS/Linux: 홈 아래 .legacy-migrator', () => {
    assert.equal(getUserDataDir({ platform: 'darwin', env: {}, homedir: '/Users/tester' }), '/Users/tester/.legacy-migrator');
    assert.equal(getUserDataDir({ platform: 'linux', env: {}, homedir: '/home/tester' }), '/home/tester/.legacy-migrator');
  });
  it('LEGACY_MIGRATOR_HOME 이 최우선', () => {
    assert.equal(getUserDataDir({ platform: 'darwin', env: { LEGACY_MIGRATOR_HOME: '/data/lm' }, homedir: '/Users/tester' }), '/data/lm');
  });
});

describe('resolveScanRoot', () => {
  it('Windows·POSIX 절대 경로와 따옴표·상대 경로를 정규화한다', () => {
    assert.equal(resolveScanRoot('"C:\\work\\legacy"', 'C:\\app', 'win32'), 'C:\\work\\legacy');
    assert.equal(resolveScanRoot('C:/work/legacy/', 'C:\\app', 'win32'), 'C:\\work\\legacy');
    assert.equal(resolveScanRoot('./fixtures/sample-legacy', 'C:\\app', 'win32'), 'C:\\app\\fixtures\\sample-legacy');
    assert.equal(resolveScanRoot('/Users/tester/legacy', '/app', 'darwin'), '/Users/tester/legacy');
    assert.equal(resolveScanRoot('fixtures/x', '/app', 'darwin'), '/app/fixtures/x');
  });
  it('빈 값, macOS 에서의 Windows 경로는 한국어 오류', () => {
    assert.throws(() => resolveScanRoot('  ', '/app', 'darwin'), PathInputError);
    assert.throws(() => resolveScanRoot('C:\\work', '/app', 'darwin'), /Windows 경로/);
  });
});

describe('decodeSource', () => {
  it('UTF-8 BOM·CRLF 를 정리하고, EUC-KR(MS949) 소스도 읽는다', () => {
    assert.equal(decodeSource(Buffer.from('\uFEFFa\r\nb', 'utf8')), 'a\nb');
    // "한글" (EUC-KR 바이트)
    assert.equal(decodeSource(Buffer.from([0xc7, 0xd1, 0xb1, 0xdb])), '한글');
  });
});

describe('scanStore (사용자 데이터 홈)', () => {
  let dir: string;
  after(async () => {
    if (dir) await rm(dir, { recursive: true, force: true });
  });
  it('스캔 결과를 workspace/scans 아래에만 저장하고 다시 읽는다', async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), 'lm-test-'));
    const ws = path.join(dir, 'workspace');
    assert.equal(await loadLatestScan(ws), null);
    const scan = await scanProject(path.resolve('fixtures/sample-legacy'), { config: DEFAULT_SCANNER_CONFIG });
    await saveScan(scan, ws);
    const files = await readdir(path.join(ws, 'scans'));
    assert.ok(files.includes('latest.json'));
    assert.ok(!files.some((f) => f.endsWith('.tmp')));
    const loaded = await loadLatestScan(ws);
    assert.equal(loaded?.summary.apiCount, scan.summary.apiCount);
    assert.equal(loaded?.root, scan.root);
  });
});
