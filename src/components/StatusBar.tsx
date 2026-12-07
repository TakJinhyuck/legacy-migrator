'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import type { ConnectionStatus } from '@/lib/settings/status';
import { usageBadgeText } from '@/lib/settings/status';
import type { MonthlySummary } from '@/lib/settings/usage';

interface StatusPayload {
  status: ConnectionStatus;
  usage: MonthlySummary;
}

const DOT = { none: 'bg-slate-400', ok: 'bg-emerald-500', warn: 'bg-amber-500' } as const;
const PILL = { none: 'bg-slate-100 text-slate-700', ok: 'bg-emerald-50 text-emerald-800', warn: 'bg-amber-50 text-amber-800' } as const;
const USAGE_TONE = { none: 'bg-slate-100 text-slate-600', ok: 'bg-slate-100 text-slate-700', warn: 'bg-amber-100 text-amber-800', over: 'bg-rose-100 text-rose-700' } as const;

/** 상단 바: 연결 상태 배지 + 이번 달 사용량 배지 + 설정 링크. 'lm:status-changed' 이벤트로 갱신된다. */
export function StatusBar() {
  const [data, setData] = useState<StatusPayload | null>(null);

  useEffect(() => {
    let alive = true;
    const load = () =>
      fetch('/api/status', { cache: 'no-store' })
        .then((r) => r.json())
        .then((j: StatusPayload) => alive && setData(j))
        .catch(() => undefined);
    void load();
    window.addEventListener('lm:status-changed', load);
    return () => {
      alive = false;
      window.removeEventListener('lm:status-changed', load);
    };
  }, []);

  return (
    <div className="ml-auto flex items-center gap-2">
      {data && (
        <>
          <span className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-medium ${PILL[data.status.tone]}`} title={data.status.reason ?? '연결 상태'}>
            <span className={`h-2 w-2 rounded-full ${DOT[data.status.tone]}`} />
            {data.status.label}
          </span>
          <Link
            href="/settings"
            className={`rounded-full px-3 py-1 text-xs font-medium ${USAGE_TONE[data.usage.level]}`}
            title="예상 사용 토큰은 길이 기반 추정치(또는 응답 usage)의 합계입니다. 설정에서 월간 한도를 지정할 수 있습니다."
          >
            {usageBadgeText(data.usage)}
          </Link>
        </>
      )}
      <Link href="/settings" className="rounded-md px-3 py-1.5 text-sm text-slate-600 hover:bg-slate-100 hover:text-slate-900">
        설정
      </Link>
    </div>
  );
}
