'use client';

import Link from 'next/link';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { assemblePrompt, fitPrompt, planGroups, type ContextFile } from '@/lib/analyzer/promptTemplate';
import type { ConnectionStatus } from '@/lib/settings/status';
import type { MonthlySummary } from '@/lib/settings/usage';
import { MarkdownView } from './MarkdownView';
import { LocalTime } from './LocalTime';

export interface ReportView {
  markdown: string;
  updatedAt: string;
  missing: string[];
}

/** 자동 재사용하지 않는 저장본 안내 (과거 revision · 구형 출처 미확인 · 범위 계산 불가) */
export interface ReportNotice {
  historyCount: number;
  legacyAt: string | null;
  legacyMarkdown: string | null;
  blocked: string | null;
}

const fmt = (n: number) => n.toLocaleString('ko-KR');

/**
 * 우측 분석 패널
 * - 컨텍스트 파일 선택 → 프롬프트 실시간 갱신
 * - [분석 프롬프트 복사]는 AI 를 호출하지 않는다 (AI 미연결이어도 100% 동작)
 * - 저장된 설계서가 있으면 재호출 없이 캐시를 표시하고, 명시적 [다시 생성]에서만 AI 를 다시 호출한다
 */
export function AnalysisPanel({ unitId, facts, files, initialReport, reportNotice }: { unitId: string; facts: string; files: ContextFile[]; initialReport: ReportView | null; reportNotice?: ReportNotice }) {
  const [showLegacy, setShowLegacy] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(() => new Set(files.map((f) => f.id)));
  const [copied, setCopied] = useState<'idle' | 'ok' | 'fail'>('idle');
  const [status, setStatus] = useState<ConnectionStatus | null>(null);
  const [usage, setUsage] = useState<MonthlySummary | null>(null);
  const [report, setReport] = useState<ReportView | null>(initialReport);
  const [fromCache, setFromCache] = useState<boolean>(!!initialReport);
  const [generating, setGenerating] = useState(false);
  const [error, setError] = useState<{ message: string; hint?: string } | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const [tab, setTab] = useState<'report' | 'prompt'>(initialReport ? 'report' : 'prompt');
  const abortRef = useRef<AbortController | null>(null);

  const chosen = useMemo(() => files.filter((f) => selected.has(f.id)), [files, selected]);
  const prompt = useMemo(() => assemblePrompt(facts, chosen), [facts, chosen]);
  // 연결 방식의 길이 제한 — 넘으면 서버가 생성 시 같은 규칙(fitPrompt)으로 소스 조각을 줄이거나 뺀다
  const limit = status?.maxPromptChars ?? 0;
  const fit = useMemo(() => fitPrompt(facts, chosen, limit), [facts, chosen, limit]);
  const over = limit > 0 && prompt.length > limit;
  // 길이 제한을 넘을 때 고르는 방식: fit = 줄여서 1번 호출, group = 호출 경로별 그룹으로 나눠 여러 번 호출
  const [mode, setMode] = useState<'fit' | 'group'>('fit');
  const plan = useMemo(() => (over && !fit.overLimit ? planGroups(facts, chosen, limit) : null), [over, fit.overLimit, facts, chosen, limit]);
  const grouped = !!plan && mode === 'group';
  const fitMark = useMemo(() => {
    const m = new Map<string, string>();
    if (grouped) {
      for (const g of plan!.groups) {
        for (const t of g.fit.trimmed) m.set(t.id, `그룹 ${g.index}에서 앞뒤만 ${t.keptLines}/${t.totalLines}행`);
        for (const o of g.fit.omitted) m.set(o.id, `그룹 ${g.index}에서 제외됨`);
      }
      return m;
    }
    for (const t of fit.trimmed) m.set(t.id, `앞뒤만 ${t.keptLines}/${t.totalLines}행`);
    for (const o of fit.omitted) m.set(o.id, '제외됨');
    return m;
  }, [fit, plan, grouped]);
  const groupOf = useMemo(() => {
    const m = new Map<string, number[]>();
    if (grouped) for (const g of plan!.groups) for (const id of g.fileIds) m.set(id, [...(m.get(id) ?? []), g.index]);
    return m;
  }, [plan, grouped]);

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

  const allChecked = files.length > 0 && selected.size === files.length;
  const someChecked = selected.size > 0 && !allChecked;
  const selectAllRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (selectAllRef.current) selectAllRef.current.indeterminate = someChecked;
  }, [someChecked]);
  const toggleAll = () => setSelected(allChecked ? new Set() : new Set(files.map((f) => f.id)));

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

  async function run(regenerate: boolean) {
    const ac = new AbortController();
    abortRef.current = ac;
    setGenerating(true);
    setError(null);
    setInfo(null);
    try {
      const res = await fetch('/api/generate', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ unitId, include: [...selected], regenerate, mode: grouped ? 'group' : 'fit' }),
        signal: ac.signal,
      });
      const json = await res.json();
      if (json.usage) setUsage(json.usage);
      if (!res.ok) {
        setError({ message: json.error ?? '설계서 생성에 실패했습니다.', hint: json.hint });
        return;
      }
      setReport({ markdown: json.report.markdown, updatedAt: json.report.updatedAt, missing: json.missing ?? [] });
      setFromCache(json.kind === 'cached');
      setTab('report');
      const cut = json.fit ? (json.fit.trimmed?.length ?? 0) + (json.fit.omitted?.length ?? 0) : 0;
      setInfo(
        json.kind === 'cached'
          ? '저장된 설계서를 불러왔습니다. AI 는 호출하지 않았습니다.'
          : json.group
            ? `그룹 분석으로 설계서를 생성해 저장했습니다 (그룹 ${json.group.groups.length}개, AI 호출 ${json.group.calls}회). 그룹 구성은 설계서 맨 위에 기록했습니다.`
            : cut
            ? `설계서를 생성해 저장했습니다. 길이 제한 때문에 소스 조각 ${cut}개를 줄이거나 뺐습니다 (설계서 맨 위에 기록).`
            : '설계서를 생성해 저장했습니다.',
      );
    } catch (e) {
      if ((e as Error).name === 'AbortError') setInfo('생성을 중단했습니다. 이미 전송된 요청은 호출 기록에 "중단"으로 남습니다.');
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
        <div className="mb-2 flex items-center justify-between gap-2">
          <h3 className="text-sm font-semibold text-slate-800">프롬프트에 포함할 소스</h3>
          {files.length > 0 && (
            <label className="flex cursor-pointer items-center gap-1.5 text-xs text-slate-600">
              <input ref={selectAllRef} type="checkbox" checked={allChecked} onChange={toggleAll} disabled={generating} />
              전체 선택 <span className="tabular-nums text-slate-400">({selected.size}/{files.length})</span>
            </label>
          )}
        </div>
        <ul className="space-y-1.5">
          {files.map((f) => (
            <li key={f.id}>
              <label className="flex cursor-pointer items-start gap-2 text-sm">
                <input type="checkbox" className="mt-1" checked={selected.has(f.id)} onChange={() => toggle(f.id)} disabled={generating} />
                <span className="min-w-0">
                  <span className="block truncate text-slate-800">{f.label}</span>
                  <span className="block truncate font-mono text-[11px] text-slate-400">
                    {f.file}:{f.startLine}-{f.endLine} · {fmt(f.content.length)}자
                    {groupOf.has(f.id) && <span className="ml-1.5 font-sans font-semibold text-indigo-700">· 그룹 {groupOf.get(f.id)!.join('·')}</span>}
                    {fitMark.has(f.id) && <span className={`ml-1.5 font-sans font-semibold ${fitMark.get(f.id)!.endsWith('제외됨') ? 'text-rose-600' : 'text-amber-700'}`}>· {fitMark.get(f.id)}</span>}
                  </span>
                </span>
              </label>
            </li>
          ))}
        </ul>
        <div className="mt-3 grid grid-cols-2 gap-2 rounded-lg bg-slate-50 px-3 py-2 text-xs text-slate-600">
          <div>
            <div className="text-slate-400">프롬프트 길이</div>
            <div className={`text-base font-bold tabular-nums ${over ? 'text-rose-600' : 'text-slate-900'}`}>
              {fmt(prompt.length)}자{limit > 0 && <span className="text-xs font-medium text-slate-400"> / {fmt(limit)}자</span>}
            </div>
          </div>
          <div>
            <div className="text-slate-400">이번 달 AI 호출</div>
            <div className="text-base font-bold tabular-nums text-slate-700">
              {usage ? `${usage.calls}회` : '-'}
            </div>
          </div>
        </div>
        {over && (
          <div className={`mt-2 rounded-lg px-3 py-2 text-xs ${fit.overLimit ? 'bg-rose-50 text-rose-800' : 'bg-amber-50 text-amber-900'}`}>
            {fit.overLimit ? (
              <>정적 분석 팩트만으로도 길이 제한({fmt(limit)}자)을 넘어 AI 로 보낼 수 없습니다. [분석 프롬프트 복사]로 나눠서 사용해 주세요.</>
            ) : plan ? (
              <>
                <p>
                  <b>길이 제한({fmt(limit)}자)을 넘습니다.</b> 어떻게 보낼지 골라 주세요.
                </p>
                <div className="mt-2 space-y-1.5">
                  <label className="flex cursor-pointer items-start gap-2">
                    <input type="radio" name="fit-mode" className="mt-0.5" checked={mode === 'fit'} onChange={() => setMode('fit')} disabled={generating} />
                    <span>
                      <b>자동 맞춤 · AI 1회</b> — SQL(XML) → Mapper·DAO → Service → Controller 순으로 남기고, 나머지는 앞뒤만 남기거나 빼서 {fmt(fit.prompt.length)}자로 맞춥니다. 빠르지만 일부 로직이 빠질 수 있습니다.
                    </span>
                  </label>
                  <label className="flex cursor-pointer items-start gap-2">
                    <input type="radio" name="fit-mode" className="mt-0.5" checked={mode === 'group'} onChange={() => setMode('group')} disabled={generating} />
                    <span>
                      <b>그룹 분석 · AI {plan.calls}회</b> — 호출 경로별 {plan.groups.length}개 그룹으로 나눠 그룹마다 분석 메모를 받고, 마지막에 합쳐 설계서를 씁니다. 공통 상위 코드(Controller·Service)는 모든 그룹에 들어가 흐름이 끊기지 않습니다. 시간이 더 걸리고 호출 기록이 {plan.calls}회 남습니다.
                    </span>
                  </label>
                </div>
                {grouped && (
                  <ol className="mt-2 space-y-0.5 rounded-md bg-white/70 px-2.5 py-1.5">
                    {plan.groups.map((g) => (
                      <li key={g.index}>
                        <b className="text-indigo-700">그룹 {g.index}</b> · <span className="font-mono">{g.title}</span> · 조각 {g.fileIds.length}개 · {fmt(g.fit.prompt.length)}자
                      </li>
                    ))}
                    <li>
                      <b className="text-indigo-700">마지막</b> · 정적 분석 팩트 + 그룹별 메모(각 최대 {fmt(plan.memoChars)}자)로 설계서 작성
                    </li>
                  </ol>
                )}
                <p className="mt-2">줄이거나 나눈 내용은 설계서 맨 위에 기록됩니다. 직접 고르려면 위에서 체크를 해제하세요.</p>
              </>
            ) : (
              <>
                <b>길이 제한({fmt(limit)}자)을 넘습니다.</b> AI 호출 시 SQL(XML) → Mapper·DAO → Service → Controller 순으로 남기고, 나머지는 앞뒤만 남기거나 빼서 {fmt(fit.prompt.length)}자로 맞춥니다. 줄인 내용은 설계서 맨 위에 기록됩니다. 직접 고르려면 위에서 체크를 해제하세요.
                <span className="mt-1 block text-[11px] opacity-80">호출 경로가 하나뿐이라 그룹 분석으로 나눌 수 없습니다.</span>
              </>
            )}
          </div>
        )}
      </section>

      <section className="flex flex-wrap items-center gap-2">
        {generating ? (
          <button onClick={() => abortRef.current?.abort()} className="rounded-lg bg-rose-600 px-3 py-2 text-sm font-semibold text-white hover:bg-rose-500">
            중단
          </button>
        ) : report ? (
          <button
            onClick={() => void run(true)}
            disabled={!canGenerate}
            title={canGenerate ? 'AI 를 다시 호출해 설계서를 새로 만듭니다' : status?.reason}
            className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-semibold text-slate-800 hover:bg-slate-50 disabled:cursor-not-allowed disabled:text-slate-400"
          >
            다시 생성 (AI 호출)
          </button>
        ) : (
          <button
            onClick={() => void run(false)}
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
      {generating && (
        <p className="text-xs text-slate-500">
          {grouped ? `그룹 분석 중입니다… AI 를 ${plan!.calls}회 차례로 호출하므로 몇 분 걸릴 수 있습니다.` : 'AI 가 설계서를 작성 중입니다… 최대 2분 정도 걸릴 수 있습니다.'}
        </p>
      )}
      {status && !status.canGenerate && (
        <p className="text-xs text-slate-500">
          {status.reason} <Link href="/settings" className="text-sky-700 underline">설정으로 이동</Link>
        </p>
      )}
      {status?.tone === 'warn' && (
        <p className="text-xs text-amber-700">
          사내 Agent API 설정(주소 · Client ID · Client Secret)이 비어 있습니다. <Link href="/settings" className="underline">설정</Link>에서 입력해 주세요.
        </p>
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
        {tab === 'report' && reportNotice && (reportNotice.blocked || reportNotice.historyCount > 0 || reportNotice.legacyAt) && (
          <div className="space-y-1.5 border-b border-slate-100 px-4 py-2 text-xs">
            {reportNotice.blocked && <div className="rounded-md bg-amber-50 px-3 py-1.5 text-amber-800">{reportNotice.blocked}</div>}
            {reportNotice.historyCount > 0 && (
              <div className="rounded-md bg-slate-50 px-3 py-1.5 text-slate-600">
                <span className="mr-1 rounded bg-slate-200 px-1.5 py-0.5 text-[10px] font-semibold text-slate-700">과거 결과 {reportNotice.historyCount}건</span>
                원본 내용·소스 범위·연결 방식이 지금과 달라 자동으로 쓰지 않습니다. 필요하면 [AI 전환 설계서 생성]으로 다시 요청해 주세요.
              </div>
            )}
            {reportNotice.legacyAt && (
              <div className="rounded-md bg-slate-50 px-3 py-1.5 text-slate-600">
                <span className="mr-1 rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-semibold text-amber-800">출처 미확인</span>
                이전 버전 형식의 저장본이 있습니다(<LocalTime value={reportNotice.legacyAt} />). 어느 프로젝트·원본 버전으로 만들었는지 알 수 없어 재사용하지 않습니다.
                <button onClick={() => setShowLegacy((v) => !v)} className="ml-2 text-sky-700 underline">{showLegacy ? '닫기' : '읽기 전용으로 보기'}</button>
              </div>
            )}
            {showLegacy && reportNotice.legacyMarkdown && (
              <div className="max-h-[320px] overflow-auto rounded-md border border-dashed border-amber-300 px-3 py-2">
                <MarkdownView markdown={reportNotice.legacyMarkdown} />
              </div>
            )}
          </div>
        )}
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
