import { NextResponse } from 'next/server';
import { loadJob } from '@/lib/migration/jobs';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const job = await loadJob(id);
  if (!job) return NextResponse.json({ error: '작업을 찾을 수 없습니다.' }, { status: 404 });
  return NextResponse.json({ data: job });
}
