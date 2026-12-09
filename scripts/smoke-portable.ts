/**
 * npm run dist:smoke [-- <배포 폴더>]
 * 배포판을 저장소 밖 임시 폴더로 복사(= 개발 node_modules 없이)해 launcher.cjs 로 실제 기동하고 검증한다.
 *  - 시작 포트가 점유돼 있으면 자동으로 다음 포트를 쓰는지
 *  - 화면/API 가 응답하고 샘플 스캔·설정 저장이 되는지
 *  - 개인 데이터는 LEGACY_MIGRATOR_HOME 쪽에만 생기고 배포 폴더는 깨끗한 채로 남는지
 */
import { spawn } from 'node:child_process';
import { cp, mkdtemp, readdir, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { verifyDist } from './portable/verify';

const SRC = path.resolve(process.argv[2] ?? path.join(__dirname, '..', 'dist', 'legacy-migrator'));
let failed = 0;
const check = (ok: boolean, label: string, extra = '') => {
  console.log(`${ok ? '  ✓' : '  ✕'} ${label}${extra ? ' — ' + extra : ''}`);
  if (!ok) failed++;
};

async function main() {
  if (!existsSync(path.join(SRC, 'launcher.cjs'))) throw new Error(`배포판이 없습니다: ${SRC} (먼저 npm run dist:portable)`);
  const tmp = await mkdtemp(path.join(os.tmpdir(), 'lm-smoke-'));
  const dist = path.join(tmp, 'legacy-migrator');
  const home = path.join(tmp, 'user-home');
  console.log(`▶ 배포판 복사: ${dist}`);
  await cp(SRC, dist, { recursive: true });

  // 시작 포트를 일부러 점유
  const startPort = 3600 + Math.floor(Math.random() * 300);
  const blocker = net.createServer();
  await new Promise<void>((r) => blocker.listen(startPort, '127.0.0.1', r));

  let out = '';
  const child = spawn(process.execPath, [path.join(dist, 'launcher.cjs'), '--no-open'], {
    cwd: tmp, // 배포 폴더가 아닌 곳에서 실행해도 동작해야 한다
    env: { ...process.env, LEGACY_MIGRATOR_HOME: home, LEGACY_MIGRATOR_PORT: String(startPort) },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.on('data', (d) => (out += d));
  child.stderr.on('data', (d) => (out += d));

  try {
    console.log(`▶ 실행 (시작 포트 ${startPort} 점유 상태)`);
    let port = 0;
    for (let i = 0; i < 120 && !port; i++) {
      const m = /실행 중: http:\/\/127\.0\.0\.1:(\d+)/.exec(out);
      if (m) port = Number(m[1]);
      else if (child.exitCode !== null) throw new Error('실행기가 조기 종료됨:\n' + out);
      else await new Promise((r) => setTimeout(r, 500));
    }
    check(port === startPort + 1, '점유된 포트를 건너뛰고 다음 포트 사용', `${startPort} → ${port}`);
    check(/사용 중이어서/.test(out), '포트 변경 안내 메시지 출력');
    const base = `http://127.0.0.1:${port}`;
    const post = (p: string, method: string, body: unknown) =>
      fetch(base + p, { method, headers: { 'content-type': 'application/json', origin: base }, body: JSON.stringify(body) });

    for (const p of ['/', '/settings', '/favicon.svg']) {
      const r = await fetch(base + p);
      check(r.status === 200, `GET ${p}`, String(r.status));
    }
    const css = /\/_next\/static\/[^"']+\.css/.exec(await (await fetch(base + '/')).text())?.[0];
    check(!!css && (await fetch(base + css)).status === 200, '정적 CSS(.next/static) 서빙');

    const scan = await (await post('/api/scan', 'POST', { root: './fixtures/sample-legacy' })).json();
    check(scan.data?.summary?.apiCount === 10 && scan.data?.summary?.functionUnique === 4, '동봉 샘플 스캔 (API 10, FC_* 4종)', JSON.stringify(scan.data?.summary ?? scan));
    const detail = await fetch(`${base}/units/${encodeURIComponent('api.OrderController.orderDetail')}`);
    check(detail.status === 200, '상세 화면');

    const put = await (await post('/api/settings', 'PUT', { llmProvider: 'mock', agentClientSecret: 'smoke-secret-token-7777' })).json();
    check(put.settings?.agentSecretMasked === '****7777' && !JSON.stringify(put).includes('smoke-secret'), '설정 저장 + 시크릿 마스킹 응답');
    const gen = await (await post('/api/generate', 'POST', { unitId: 'api.OrderController.orderDetail' })).json();
    check(gen.kind === 'generated' && gen.missing?.length === 0, 'Mock 설계서 생성 (5개 섹션)');
    const evil = await fetch(base + '/api/settings', { method: 'PUT', headers: { 'content-type': 'application/json', origin: 'https://evil.example' }, body: '{}' });
    check(evil.status === 403, '다른 Origin 요청 차단', String(evil.status));

    const homeFiles = (await readdir(home, { recursive: true })).map((f) => String(f).replace(/\\/g, '/'));
    check(['settings.json', 'usage.json', 'workspace/reports/api.OrderController.orderDetail.md'].every((f) => homeFiles.includes(f)), '개인 데이터는 사용자 홈에만 생성', homeFiles.filter((f) => !f.includes('scans')).join(', '));
    const after = await verifyDist(dist, { secrets: ['smoke-secret-token-7777'] });
    check(after.ok, '실행 후에도 배포 폴더에 개인 데이터/토큰 없음', after.problems.join('; '));
  } finally {
    child.kill();
    blocker.close();
    await new Promise((r) => setTimeout(r, 500));
    await rm(tmp, { recursive: true, force: true }).catch(() => undefined);
  }
  console.log(failed === 0 ? '\n✓ 스모크 테스트 통과' : `\n✕ 실패 ${failed}건`);
  process.exit(failed === 0 ? 0 : 1);
}

main().catch((e) => {
  console.error('✕', e instanceof Error ? e.message : e);
  process.exit(1);
});
