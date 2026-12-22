import { VerificationCenter } from '@/components/VerificationCenter';

export const dynamic = 'force-dynamic';

export default async function VerificationPage({ searchParams }: { searchParams: Promise<{ unit?: string; projectId?: string; runId?: string }> }) {
  const sp = await searchParams;
  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-xl font-bold text-slate-900">통합 테스트</h1>
        <p className="text-sm text-slate-500">원본과 대상에서 같은 업무의 응답·DB 결과·외부 호출을 비교하고, 차이의 소스와 테스트를 바로 엽니다. AI 가 꺼져 있어도 계획부터 보고서까지 끝낼 수 있습니다.</p>
      </div>
      <VerificationCenter unitId={sp.unit} initialProjectId={sp.projectId} initialRunId={sp.runId} />
    </div>
  );
}
