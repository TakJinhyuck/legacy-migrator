/**
 * npm run dist:portable
 * Next.js standalone 빌드 결과를 ./dist/legacy-migrator/ 에 배포 가능한 형태로 묶는다.
 *   옵션: --skip-build (기존 .next 재사용), --out <폴더>
 * 배포판에는 앱 코드 + 사내 공통 기본값(scanner.config.json) + 샘플만 포함하고,
 * .env / 개인 settings.json / usage.json / workspace 는 절대 포함하지 않는다(마지막에 검증).
 */
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, readFileSync } from 'node:fs';
import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { getUserDataDir } from '../src/lib/paths';
import { loadStoredSettings } from '../src/lib/settings/store';
import { shouldExclude } from './portable/filter';
import { verifyDist } from './portable/verify';

const ROOT = path.resolve(__dirname, '..');
const PORTABLE_SRC = path.join(ROOT, 'scripts', 'portable');

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

function run(cmd: string, args: string[]) {
  const r = spawnSync(cmd, args, { cwd: ROOT, stdio: 'inherit', env: { ...process.env, NEXT_TELEMETRY_DISABLED: '1' } });
  if (r.status !== 0) throw new Error(`${cmd} ${args.join(' ')} 실패 (종료 코드 ${r.status})`);
}

async function safeClean(out: string) {
  if (!existsSync(out)) return;
  const distRoot = path.join(ROOT, 'dist') + path.sep;
  const marker = path.join(out, 'version.json');
  let ours = false;
  try {
    ours = JSON.parse(readFileSync(marker, 'utf8')).name === 'legacy-migrator';
  } catch {
    /* 마커 없음 */
  }
  if (!(out + path.sep).startsWith(distRoot) && !ours) {
    throw new Error(`출력 폴더가 비어 있지 않고 이전 빌드 결과도 아닙니다. 다른 --out 을 지정해 주세요: ${out}`);
  }
  await rm(out, { recursive: true, force: true });
}

async function main() {
  const out = path.resolve(arg('--out') ?? path.join(ROOT, 'dist', 'legacy-migrator'));
  const pkg = JSON.parse(await readFile(path.join(ROOT, 'package.json'), 'utf8')) as { name: string; version: string };

  if (!process.argv.includes('--skip-build')) {
    console.log('▶ next build (standalone)');
    run(process.execPath, [path.join(ROOT, 'node_modules', 'next', 'dist', 'bin', 'next'), 'build']);
  }
  const standalone = path.join(ROOT, '.next', 'standalone');
  if (!existsSync(path.join(standalone, 'server.js'))) {
    throw new Error('.next/standalone/server.js 가 없습니다. next.config 의 output: "standalone" 설정과 빌드 결과를 확인해 주세요.');
  }

  console.log(`▶ 배포 폴더 생성: ${out}`);
  await safeClean(out);
  await mkdir(out, { recursive: true });

  // 1) standalone 서버 (개인 데이터·원본 소스·OS 종속 바이너리 제외)
  await cp(standalone, out, {
    recursive: true,
    filter: (src) => !shouldExclude(path.relative(standalone, src).split(path.sep).join('/')),
  });
  // 2) 정적 자원 + public
  await cp(path.join(ROOT, '.next', 'static'), path.join(out, '.next', 'static'), { recursive: true });
  await cp(path.join(ROOT, 'public'), path.join(out, 'public'), { recursive: true });
  // 3) 가상 샘플 + 사내 공통 기본값
  await cp(path.join(ROOT, 'fixtures', 'sample-legacy'), path.join(out, 'fixtures', 'sample-legacy'), { recursive: true });
  // 통합 테스트(Phase 7) 합성 샘플 — 응답 쌍 6개·가짜 대상 정의 (네트워크 없음)
  await cp(path.join(ROOT, 'fixtures', 'verification'), path.join(out, 'fixtures', 'verification'), { recursive: true });
  // 이관(Phase 4~6) 합성 fixture — 가상 표준 A/B·예제 레거시/클라우드 (가짜 비밀 파일 *.key 는 배포 제외)
  await cp(path.join(ROOT, 'fixtures', 'migration'), path.join(out, 'fixtures', 'migration'), {
    recursive: true,
    filter: (src) => !/\.(key|pem|p12|pfx|log|tmp)$/i.test(src),
  });
  await cp(path.join(ROOT, 'scanner.config.json'), path.join(out, 'scanner.config.json'));

  // 4) 실행기 / 안내
  await cp(path.join(PORTABLE_SRC, 'launcher.cjs'), path.join(out, 'launcher.cjs'));
  const crlf = (s: string) => s.replace(/\r?\n/g, '\r\n');
  const lf = (s: string) => s.replace(/\r\n/g, '\n');
  await writeFile(path.join(out, '실행.bat'), crlf(await readFile(path.join(PORTABLE_SRC, '실행.bat'), 'utf8')), 'utf8'); // UTF-8(BOM 없음) + chcp 65001
  const cmdFile = path.join(out, '실행.command');
  await writeFile(cmdFile, lf(await readFile(path.join(PORTABLE_SRC, '실행.command'), 'utf8')), 'utf8');
  try {
    chmodSync(cmdFile, 0o755);
  } catch {
    /* Windows 에서는 실행 권한 비트를 지정할 수 없다 — README 에 chmod 안내 */
  }
  const guide = (await readFile(path.join(PORTABLE_SRC, 'README-배포가이드.md'), 'utf8')).replace(/\{\{VERSION\}\}/g, pkg.version);
  await writeFile(path.join(out, 'README-배포가이드.md'), lf(guide), 'utf8');
  await mkdir(path.join(out, 'runtime'), { recursive: true });
  await cp(path.join(PORTABLE_SRC, 'runtime-README.txt'), path.join(out, 'runtime', 'README.txt'));
  await writeFile(path.join(out, 'version.json'), JSON.stringify({ name: 'legacy-migrator', version: pkg.version, builtAt: new Date().toISOString() }, null, 2), 'utf8');

  // 5) 검증: 빌드 PC 사용자의 개인 토큰/환경변수 값이 배포판 어디에도 없어야 한다
  console.log('▶ 배포판 비밀값 미포함 검증');
  const stored = await loadStoredSettings(getUserDataDir()).catch(() => ({}) as { agentClientSecret?: string });
  const secrets = [stored.agentClientSecret, process.env.DEVX_CLIENT_SECRET].filter((s): s is string => !!s);
  const result = await verifyDist(out, { secrets });
  if (!result.ok) {
    console.error('\n✕ 검증 실패 — 배포하지 마세요:');
    for (const p of result.problems) console.error('  - ' + p);
    await rm(out, { recursive: true, force: true });
    console.error('(검증에 실패한 출력 폴더는 삭제했습니다.)');
    process.exit(1);
  }
  console.log(`\n✓ 배포판 생성 완료: ${out}`);
  console.log(`  파일 ${result.fileCount.toLocaleString()}개, ${(result.totalBytes / 1024 / 1024).toFixed(1)}MB (버전 ${pkg.version})`);
  console.log('  이 폴더를 압축해 팀원에게 전달하세요. README-배포가이드.md 가 포함되어 있습니다.');
}

main().catch((e) => {
  console.error('\n✕ 배포판 생성 실패:', e instanceof Error ? e.message : e);
  process.exit(1);
});
