import { VerificationCenter } from '@/components/VerificationCenter';

export const dynamic = 'force-dynamic';

export default async function RunPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ projectId?: string }> }) {
  const { id } = await params;
  const { projectId } = await searchParams;
  return (
    <div className="space-y-4">
      <h1 className="text-xl font-bold text-slate-900">통합 테스트 실행 {id}</h1>
      <VerificationCenter initialRunId={id} initialProjectId={projectId} />
    </div>
  );
}
