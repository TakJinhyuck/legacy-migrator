'use client';

import Link from 'next/link';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { assemblePrompt, type ContextFile } from '@/lib/analyzer/promptTemplate';
import { projectBudget } from '@/lib/settings/budget';
import type { ConnectionStatus } from '@/lib/settings/status';
import type { MonthlySummary } from '@/lib/settings/usage';
import { estimateCall } from '@/lib/settings/tokenEstimate';
import { MarkdownView } from './MarkdownView';
import { LocalTime } from './LocalTime';

export interface ReportView {
  markdown: string;
  updatedAt: string;
  missing: string[];
}

interface ConfirmInfo {
  level: 'warn' | 'over';
  percent: number;
  used: number;
  budget: number;
  regenerate: boolean;
}

const fmt = (n: number) => n.toLocaleString('ko-KR');

/**
 * 우측 분석 패널
 * - 컨텍스트 파일 선택 → 프롬프트·예상 입력 토큰 실시간 갱신
 * - [분석 프롬프트 복사]는 토큰을 쓰지 않는다 (AI 미연결이어도 100% 동작)
 * - 저장된 설계서가 있으면 재호출 없이 캐시를 표시하고, 명시적 [다시 생성]에서만 토큰을 사용한다
 */
export function AnalysisPanel({ unitId, facts, files, initialReport }: { unitId: string; facts: string; files: ContextFile[]; initialReport: ReportView | null }) {
  const [selected, setSelected] = useState<Set<string>>(() => new Set(files.map((f) => f.id)));
  const [copied, setCopied] = useState<'idle' | 'ok' | 'fail'>('idle');
  const [status, setStatus] = useState<ConnectionStatus | null>(null);
  const [usage, setUsage] = useState<MonthlySummary | null>(null);
  const [report, setReport] = useState<ReportView | null>(initialReport);
  const [fromCache, setFromCache] = useState<boolean>(!!initialReport);
  const [generating, setGenerating] = useState(false);
  const [error, setError] = useState<{ message: string; hint?: string } | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<ConfirmInfo | null>(null);
  const [tab, setTab] = useState<'report' | 'prompt'>(initialReport ? 'report' : 'prompt');
  const abortRef = useRef<AbortController | null>(null);

  const prompt = useMemo(() => assemblePrompt(facts, files.filter((f) => selected.has(f.id))), [facts, files, selected]);
  const estimate = useMemo(() => estimateCall(prompt), [prompt]);
  const projected = usage ? projectBudget(usage, estimate.totalTokens) : null;

  const refreshStatus = useCallback(async () => {
    try {
      const j = (await (await fetch('/api/status', { cache: 'no-store' })).json()) as { status: ConnectionStatus; usage: MonthlySummary };
      setStatus(j.status);
      setUsage(j.usage);
    } catch {
      /* 상태 조회 실패는 치명적이지 않음 */
    }
  }, []);

  useEffect(() => {
    void refreshStatus();
  }, [refreshStatus]);

  const toggle = (id: string) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  async function copy() {
    try {
      if (navigator.clipboard && window.isSecureContext) await navigator.clipboard.writeText(prompt);
      else {
        const ta = document.createElement('textarea');
        ta.value = prompt;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        const ok = document.execCommand('copy');
        ta.remove();
        if (!ok) throw new Error('copy failed');
      }
      setCopied('ok');
    } catch {
      setCopied('fail');
    }
    setTimeout(() => setCopied('idle'), 2500);
  }

  async function run(regenerate: boolean, confirmOverBudget: boolean) {
    const ac = new AbortController();
    abortRef.current = ac;
    setGenerating(true);
    setError(null);
    setInfo(null);
    setConfirm(null);
    try {
      const res = await fetch('/api/generate', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ unitId, include: [...selected], regenerate, confirmOverBudget }),
        signal: ac.signal,
      });
      const json = await res.json();
      if (json.usage) setUsage(json.usage);
      if (res.status === 409 && json.kind === 'confirm') {
        setConfirm({ level: json.level, percent: json.percent, used: json.used, budget: json.budget, regenerate });
        return;
      }
      if (!res.ok) {
        setError({ message: json.error ?? '설계서 생성에 실패했습니다.', hint: json.hint });
        return;
      }
      setReport({ markdown: json.report.markdown, updatedAt: json.report.updatedAt, missing: json.missing ?? [] });
      setFromCache(json.kind === 'cached');
      setTab('report');
      setInfo(json.kind === 'cached' ? '저장된 설계서를 불러왔습니다. 토큰은 사용하지 않았습니다.' : '설계서를 생성해 저장했습니다.');
    } catch (e) {
      if ((e as Error).name === 'AbortError') setInfo('생성을 중단했습니다. 이미 전송된 요청의 토큰은 사용 기록에 추정치로 남습니다.');
      else setError({ message: '서버와 통신하지 못했습니다. 앱이 실행 중인지 확인해 주세요.' });
    } finally {
      abortRef.current = null;
      setGenerating(false);
      void refreshStatus();
      window.dispatchEvent(new Event('lm:status-changed'));
    }
  }

  function download() {
    if (!report) return;
    const blob = new Blob([report.markdown], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${unitId.replace(/[^A-Za-z0-9._~-]/g, '_')}.md`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }

  const canGenerate = status?.canGenerate ?? false;

  return (
    <div className="space-y-4">
      <section className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
        <h3 className="mb-2 text-sm font-semibold text-slate-800">프롬프트에 포함할 소스</h3>
        <ul className="space-y-1.5">
          {files.map((f) => (
            <li key={f.id}>
              <label className="flex cursor-pointer items-start gap-2 text-sm">
                <input type="checkbox" className="mt-1" checked={selected.has(f.id)} onChange={() => toggle(f.id)} disabled={generating} />
                <span className="min-w-0">
                  <span className="block truncate text-slate-800">{f.label}</span>
                  <span className="block truncate font-mono text-[11px] text-slate-400">
                    {f.file}:{f.startLine}-{f.endLine} · {fmt(f.content.length)}자
                  </span>
                </span>
              </label>
            </li>
          ))}
        </ul>
        <div className="mt-3 grid grid-cols-3 gap-2 rounded-lg bg-slate-50 px-3 py-2 text-xs text-slate-600">
          <div>
            <div className="text-slate-400">예상 입력 토큰</div>
            <div className="text-base font-bold tabular-nums text-slate-900">≈ {fmt(estimate.inputTokens)}</div>
          </div>
          <div>
            <div className="text-slate-400">예상 출력 토큰</div>
            <div className="text-base font-bold tabular-nums text-slate-700">≈ {fmt(estimate.outputTokens)}</div>
          </div>
          <div>
            <div className="text-slate-400">이번 달 사용</div>
            <div className="text-base font-bold tabular-nums text-slate-700">
              {usage ? `${fmt(usage.totalTokens)}${usage.percent !== null ? ` (${usage.percent}%)` : ''}` : '-'}
            </div>
          </div>
        </div>
        <p className="mt-1.5 text-[11px] text-slate-400">길이 기반 추정치이며 실제와 다를 수 있습니다. 프롬프트 {fmt(prompt.length)}자.</p>
        {projected && projected.level !== 'none' && projected.level !== 'ok' && (
          <p className={`mt-2 rounded-md px-3 py-2 text-xs ${projected.level === 'over' ? 'bg-rose-50 text-rose-700' : 'bg-amber-50 text-amber-800'}`}>
            {projected.level === 'over' ? '이번 호출을 실행하면 월간 한도를 초과합니다' : '이번 호출을 실행하면 월간 한도의 80%를 넘습니다'} (예상 {projected.percent}%). 생성 전에 한 번 더 확인합니다.
          </p>
        )}
      </section>

      <section className="flex flex-wrap items-center gap-2">
        {generating ? (
          <button onClick={() => abortRef.current?.abort()} className="rounded-lg bg-rose-600 px-3 py-2 text-sm font-semibold text-white hover:bg-rose-500">
            중단
          </button>
        ) : report ? (
          <button
            onClick={() => void run(true, false)}
            disabled={!canGenerate}
            title={canGenerate ? '토큰을 사용해 설계서를 다시 생성합니다' : status?.reason}
            className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-semibold text-slate-800 hover:bg-slate-50 disabled:cursor-not-allowed disabled:text-slate-400"
          >
            다시 생성 (토큰 사용)
          </button>
        ) : (
          <button
            onClick={() => void run(false, false)}
            disabled={!canGenerate}
            title={canGenerate ? undefined : status?.reason}
            className="rounded-lg bg-sky-600 px-3 py-2 text-sm font-semibold text-white hover:bg-sky-500 disabled:cursor-not-allowed disabled:bg-slate-200 disabled:text-slate-500"
          >
            AI 전환 설계서 생성
          </button>
        )}
        <button onClick={copy} className="rounded-lg bg-slate-900 px-3 py-2 text-sm font-semibold text-white hover:bg-slate-700">
          {copied === 'ok' ? '복사됨 ✓' : copied === 'fail' ? '복사 실패 — 미리보기에서 직접 선택' : '분석 프롬프트 복사'}
        </button>
        <button onClick={download} disabled={!report} className="rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:border-slate-200 disabled:text-slate-400">
          MD 다운로드
        </button>
      </section>
      {generating && <p className="text-xs text-slate-500">AI 가 설계서를 작성 중입니다… 최대 2분 정도 걸릴 수 있습니다.</p>}
      {status && !status.canGenerate && (
        <p className="text-xs text-slate-500">
          {status.reason} <Link href="/settings" className="text-sky-700 underline">설정으로 이동</Link>
        </p>
      )}
      {status?.tone === 'warn' && (
        <p className="text-xs text-amber-700">
          Live 모드인데 토큰이 없습니다. <Link href="/settings" className="underline">설정</Link>에서 개인 토큰을 등록해 주세요.
        </p>
      )}

      {confirm && (
        <div className={`rounded-xl border p-4 text-sm ${confirm.level === 'over' ? 'border-rose-300 bg-rose-50' : 'border-amber-300 bg-amber-50'}`}>
          <p className="font-semibold">{confirm.level === 'over' ? '월간 토큰 한도를 초과하게 됩니다.' : '월간 토큰 한도의 80%를 넘게 됩니다.'}</p>
          <p className="mt-1 text-slate-700">
            지금까지 약 {fmt(confirm.used)} / {fmt(confirm.budget)} 토큰 사용 · 이번 호출 포함 시 예상 {confirm.percent}%
          </p>
          <div className="mt-3 flex gap-2">
            <button onClick={() => void run(confirm.regenerate, true)} className="rounded-lg bg-slate-900 px-3 py-1.5 text-white hover:bg-slate-700">
              계속 생성
            </button>
            <button onClick={() => setConfirm(null)} className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-slate-700">
              취소
            </button>
          </div>
        </div>
      )}
      {error && (
        <div className="rounded-xl border border-rose-200 bg-rose-50 p-3 text-sm text-rose-800">
          <p className="font-medium">{error.message}</p>
          {error.hint && <p className="mt-1 text-xs">{error.hint}</p>}
        </div>
      )}
      {info && <div className="rounded-xl border border-sky-200 bg-sky-50 px-3 py-2 text-sm text-sky-800">{info}</div>}

      <section className="rounded-xl border border-slate-200 bg-white shadow-sm">
        <div className="flex items-center border-b border-slate-100 px-2">
          <button onClick={() => setTab('report')} className={`-mb-px border-b-2 px-3 py-2.5 text-sm font-medium ${tab === 'report' ? 'border-slate-900 text-slate-900' : 'border-transparent text-slate-500'}`}>
            전환 설계서
          </button>
          <button onClick={() => setTab('prompt')} className={`-mb-px border-b-2 px-3 py-2.5 text-sm font-medium ${tab === 'prompt' ? 'border-slate-900 text-slate-900' : 'border-transparent text-slate-500'}`}>
            프롬프트 미리보기
          </button>
          {tab === 'report' && report && (
            <span className="ml-auto pr-3 text-[11px] text-slate-400">
              {fromCache ? '저장본 · ' : ''}
              <LocalTime value={report.updatedAt} />
            </span>
          )}
        </div>
        {tab === 'report' ? (
          report ? (
            <div className="max-h-[720px] overflow-auto px-4 py-3">
              {report.missing.length > 0 && (
                <div className="mb-3 rounded-md bg-amber-50 px-3 py-2 text-xs text-amber-800">
                  고정 섹션 {report.missing.length}개가 누락되었습니다. 필요하면 [다시 생성] 하거나 직접 보완해 주세요: {report.missing.map((m) => m.replace('## ', '')).join(' / ')}
                </div>
              )}
              <MarkdownView markdown={report.markdown} />
            </div>
          ) : (
            <p className="px-4 py-10 text-center text-sm text-slate-400">아직 생성된 설계서가 없습니다. [AI 전환 설계서 생성]을 누르거나 프롬프트를 복사해 사내 AI 채팅에 붙여넣어 주세요.</p>
          )
        ) : (
          <pre className="max-h-[560px] overflow-auto whitespace-pre-wrap px-4 py-3 font-mono text-[11.5px] leading-5 text-slate-700">{prompt}</pre>
        )}
      </section>
    </div>
  );
}
