import { NextResponse } from 'next/server';
import { checkLocalRequest } from '@/lib/security/guard';

/** 변경/비용 발생 API 공통 보호. 통과 못하면 403 응답을 돌려준다. */
export function guardMutation(req: Request): NextResponse | null {
  const g = checkLocalRequest(req);
  if (g.ok) return null;
  return NextResponse.json({ error: g.message }, { status: 403 });
}

export async function readJson<T>(req: Request): Promise<T> {
  try {
    return (await req.json()) as T;
  } catch {
    return {} as T;
  }
}
