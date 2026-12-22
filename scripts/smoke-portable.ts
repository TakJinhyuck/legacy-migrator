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

    for (const p of ['/', '/settings', '/migration', '/verification', '/favicon.svg']) {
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
    // 이관(Phase 4~6): 동봉 합성 fixture 로 전체 분석 → 내보내기 (AI 호출 0회, 원본 불변)
    const mig = await (await post('/api/migration/plan', 'POST', { legacyRoot: './fixtures/migration/member-legacy', targetRoot: './fixtures/migration/member-cloud', profile: 'fixture' })).json();
    check(mig.data?.run?.aiCalls === 0 && mig.data?.run?.inventory?.counts?.sql === 8, '이관 전체 분석 (SQL 8, AI 0회)', JSON.stringify(mig.data?.run?.inventory?.counts ?? mig).slice(0, 300));
    const exp = mig.data?.run ? await (await post('/api/migration/export', 'POST', { runId: mig.data.run.runId, inputHash: mig.data.run.inputHash })).json() : {};
    check(exp.data?.invariance?.legacy === true && exp.data?.invariance?.target === true && String(exp.data?.dir ?? '').startsWith(home), '이관 내보내기는 사용자 홈에만 · 원본/대상 불변', JSON.stringify(exp.data?.invariance ?? exp).slice(0, 300));
    const std = await (await post('/api/migration/standards/discover', 'POST', { standardId: 'standard-a', runId: mig.data?.run?.runId })).json();
    check((std.data?.discovery?.candidates?.length ?? 0) > 0, '가상 표준 A 관찰 (승인 전 후보만)');
    // 통합 테스트(Phase 7): Agent 없이 샘플 → 전체 비교 → 보고서·JUnit (AI 0회)
    const vs = await (await post('/api/verification/sample', 'POST', {})).json();
    const vpid = vs.data?.projectId;
    const vrun = await (await post('/api/verification/runs', 'POST', { projectId: vpid, suiteId: 'member-demo', requestId: 'smoke-verify-0001' })).json();
    let vov: { data?: { manifest?: { state?: string; summary?: { counts?: Record<string, number> } }; aiAnalyses?: number } } = {};
    for (let i = 0; i < 40; i++) {
      vov = await (await fetch(`${base}/api/verification/runs/${vrun.data?.runId}?projectId=${vpid}`)).json();
      if (vov.data?.manifest?.state && !['QUEUED', 'RUNNING'].includes(vov.data.manifest.state)) break;
      await new Promise((r) => setTimeout(r, 250));
    }
    const vc = vov.data?.manifest?.summary?.counts;
    check(vc?.PASS === 2 && vc?.DIFF === 2 && vc?.ERROR === 1 && vc?.BLOCKED === 1 && vov.data?.aiAnalyses === 0, '통합 테스트 시연: 일치 2 / 불일치 2 / 오류 1 / 보류 1 · AI 0회', JSON.stringify(vc ?? vov).slice(0, 200));
    const vexp = await (await post('/api/verification/exports', 'POST', { projectId: vpid, runId: vrun.data?.runId, formats: ['markdown', 'junit'] })).json();
    check(String(vexp.data?.dir ?? '').startsWith(home) && vexp.data?.junit?.stages?.generate === '완료', '검증 보고서·JUnit 초안은 사용자 홈에만 (컴파일은 별도 단계)', JSON.stringify(vexp.data?.junit ?? vexp).slice(0, 200));
    const evil = await fetch(base + '/api/settings', { method: 'PUT', headers: { 'content-type': 'application/json', origin: 'https://evil.example' }, body: '{}' });
    check(evil.status === 403, '다른 Origin 요청 차단', String(evil.status));

    const homeFiles = (await readdir(home, { recursive: true })).map((f) => String(f).replace(/\\/g, '/'));
    // 설계서는 G03 이후 프로젝트·리비전 범위 경로(workspace/projects/{id}/reports/.../report.md)에 저장된다
    check(['settings.json', 'usage.json'].every((f) => homeFiles.includes(f)) && homeFiles.some((f) => /^workspace\/projects\/[^/]+\/reports\/.+\/report\.md$/.test(f)), '개인 데이터는 사용자 홈에만 생성', homeFiles.filter((f) => !f.includes('scans') && !f.startsWith('migration-runs/')).slice(0, 20).join(', '));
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
