/**
 * 이관 분석 CLI (AI 호출 0회, 네트워크 없음).
 *   npm run migrate -- <레거시 폴더> [기존 클라우드 폴더] [--profile baseline|fixture] [--standard <표준 프로필 ID>] [--export]
 * 원본·기존 대상·표준 폴더는 읽기만 한다. 결과는 사용자 데이터 홈(workspace/migration, migration-runs)에만 쓴다.
 */
import { resolveScanRoot } from '../src/lib/paths';
import { exportRun, runMigration, saveRun } from '../src/lib/migration/pipeline';
import { BASELINE_PROFILE, FIXTURE_PROFILE } from '../src/lib/migration/profile';
import { latestRevision, profileFromRevision } from '../src/lib/migration/standards';

async function main() {
  const args = process.argv.slice(2);
  const flag = (name: string) => {
    const i = args.indexOf(name);
    if (i < 0) return undefined;
    const v = args[i + 1];
    args.splice(i, 2);
    return v;
  };
  const doExport = args.includes('--export');
  if (doExport) args.splice(args.indexOf('--export'), 1);
  const profileName = flag('--profile') ?? 'baseline';
  const standardId = flag('--standard');
  if (!args[0]) {
    console.error('사용법: npm run migrate -- <레거시 폴더> [기존 클라우드 폴더] [--profile baseline|fixture] [--standard <ID>] [--export]');
    process.exit(2);
  }
  if (profileName !== 'baseline' && profileName !== 'fixture') throw new Error('--profile 은 baseline 또는 fixture 입니다. 회사 프로필은 화면에서 검증 후 사용하세요.');
  let profile = profileName === 'fixture' ? FIXTURE_PROFILE : BASELINE_PROFILE;
  const standard = standardId ? await latestRevision(standardId) : null;
  if (standardId && !standard) throw new Error(`표준 프로필 ${standardId} 의 승인 개정이 없습니다.`);
  if (standard) profile = profileFromRevision(profile, standard);

  const legacyRoot = resolveScanRoot(args[0]);
  const targetRoot = args[1] ? resolveScanRoot(args[1]) : null;
  const run = await runMigration({ legacyRoot, targetRoot, profile, standard });
  await saveRun(run);

  const inv = run.inventory;
  const m = run.ledger.metrics;
  console.log(`실행 ${run.runId} · 입력 해시 ${run.inputHash} · AI 호출 ${run.aiCalls}회`);
  console.log(`파일 ${inv.counts.files.total} (분석 ${inv.counts.files.analyzed}, 제외 ${inv.counts.files.excluded}, 실패 ${inv.counts.files.failed}) · 진입점 ${inv.counts.entrypoints} · SQL ${inv.counts.sql} · 설정 의존성 ${inv.counts.configDeps}`);
  console.log(`매핑 ${m.features.mapping.text} · 검증 ${m.features.verification.text} · 누락 없음: ${m.noMissing ? '예' : `아니오 (${m.noMissingBlockedBy.join(', ')})`}`);
  console.log(`JPA: 자동 ${run.jpa.plan.summary.auto} / 검토 ${run.jpa.plan.summary.review} / 차단 ${run.jpa.plan.summary.blocked} / 스키마 필요 ${run.jpa.plan.summary.needsSchema}`);
  console.log(`Gradle: ${run.gradle.draft ? '초안' : '검토본'} · 대상 빌드 ${run.gradle.buildable}`);
  console.log(`변경안: ${run.recipes.records.filter((r) => r.outcome === 'applied').length} 적용 / ${run.recipes.records.filter((r) => r.outcome === 'blocked').length} 차단`);
  for (const s of run.verification.stages) console.log(`  ${s.id} ${s.label}: ${s.status} — ${s.reason}`);
  if (doExport) {
    const out = await exportRun(run);
    console.log(`내보내기: ${out.dir} (${out.files.length}개 파일) · 입력 불변 원본=${out.invariance.legacy} 대상=${out.invariance.target}`);
  }
}

main().catch((e) => {
  console.error(`실패: ${(e as Error).message}`);
  process.exit(1);
});
