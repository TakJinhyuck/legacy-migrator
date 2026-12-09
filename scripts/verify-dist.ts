/** npm run dist:verify [-- <배포 폴더>] : 이미 만든 배포판을 다시 검증한다. */
import path from 'node:path';
import { getUserDataDir } from '../src/lib/paths';
import { loadStoredSettings } from '../src/lib/settings/store';
import { verifyDist } from './portable/verify';

async function main() {
  const dir = path.resolve(process.argv[2] ?? path.join(__dirname, '..', 'dist', 'legacy-migrator'));
  const stored = await loadStoredSettings(getUserDataDir()).catch(() => ({}) as { agentClientSecret?: string });
  const secrets = [stored.agentClientSecret, process.env.DEVX_CLIENT_SECRET].filter((s): s is string => !!s);
  const r = await verifyDist(dir, { secrets });
  if (r.ok) console.log(`✓ 검증 통과: ${dir} (파일 ${r.fileCount}개, ${(r.totalBytes / 1024 / 1024).toFixed(1)}MB)`);
  else {
    console.error(`✕ 검증 실패: ${dir}`);
    for (const p of r.problems) console.error('  - ' + p);
    process.exit(1);
  }
}
main();
