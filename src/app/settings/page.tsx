import { getUserDataDir, getWorkspaceDir } from '@/lib/paths';

export const dynamic = 'force-dynamic';

export default function SettingsPage() {
  const dataDir = getUserDataDir();
  const workspace = getWorkspaceDir();
  return (
    <div className="mx-auto max-w-3xl space-y-4">
      <h1 className="text-xl font-bold text-slate-900">개인 연동 설정</h1>
      <section className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
        <h2 className="text-sm font-semibold text-slate-800">사용자 데이터 폴더</h2>
        <p className="mt-1 text-xs text-slate-500">개인 설정·토큰 사용량·스캔 캐시·전환 설계서는 배포 폴더가 아닌 아래 폴더에 저장됩니다. 배포판을 새 버전으로 교체해도 유지됩니다.</p>
        <dl className="mt-3 grid grid-cols-[140px_minmax(0,1fr)] gap-y-2 text-sm">
          <dt className="text-slate-500">데이터 홈</dt>
          <dd className="break-all font-mono">{dataDir}</dd>
          <dt className="text-slate-500">스캔 캐시</dt>
          <dd className="break-all font-mono">{workspace}/scans</dd>
          <dt className="text-slate-500">전환 설계서</dt>
          <dd className="break-all font-mono">{workspace}/reports</dd>
        </dl>
        <p className="mt-3 text-xs text-slate-400">환경변수 LEGACY_MIGRATOR_HOME 으로 위치를 바꿀 수 있습니다.</p>
      </section>
      <section className="rounded-xl border border-dashed border-slate-300 bg-white/60 p-5 text-sm text-slate-500">
        사내 MCP 계정·토큰 연동, 연결 테스트, 월간 토큰 한도 및 사용 내역은 Phase 2에서 이 화면에 추가됩니다.
      </section>
    </div>
  );
}
