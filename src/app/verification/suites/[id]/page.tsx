import Link from 'next/link';
import { findProject } from '@/lib/migration/projects';
import { loadSuite } from '@/lib/verification/store';

export const dynamic = 'force-dynamic';

export default async function SuitePage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ projectId?: string; revision?: string }> }) {
  const { id } = await params;
  const sp = await searchParams;
  const project = sp.projectId ? await findProject(sp.projectId) : null;
  const suite = project && /^[A-Za-z0-9_-]{1,80}$/.test(id) ? await loadSuite(project.projectId, id, Number(sp.revision) || undefined) : null;
  if (!suite) return <div className="rounded-xl border border-slate-200 bg-white p-6 text-sm text-slate-500">묶음을 찾을 수 없습니다. <Link className="underline" href="/verification">통합 테스트로</Link></div>;
  return (
    <div className="space-y-3">
      <h1 className="text-xl font-bold text-slate-900">{suite.name} <span className="text-sm font-normal text-slate-500">v{suite.revision} · {suite.mode}</span></h1>
      <table className="w-full rounded-xl border border-slate-200 bg-white text-sm">
        <thead className="text-xs text-slate-500"><tr><th className="p-2 text-left">케이스</th><th className="text-left">업무</th><th className="text-left">위험 등급</th><th className="text-left">필수 검증</th><th className="text-left">기대값 출처</th></tr></thead>
        <tbody>
          {suite.cases.map((c) => (
            <tr key={c.caseId} className="border-t border-slate-100"><td className="p-2 font-mono">{c.caseId}</td><td>{c.title ?? c.mappingId}</td><td>{c.risk ?? '미분류(blocked)'}</td><td>{c.requiredChecks.join(', ')}</td><td>{c.expectedSource ?? 'estimated'}</td></tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
