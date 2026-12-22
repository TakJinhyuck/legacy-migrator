'use client';

/**
 * 통합 테스트센터 (Phase 7).
 * 전체·선택 실행, 실패 재실행, 중지, 보고서·JUnit 은 모두 로컬 규칙 (AI 0회).
 * AI 분석은 상세 화면의 접힌 패널에서 [전송 내용 확인] → [사내 AI 분석 실행] 을 직접 눌렀을 때만 1회.
 */
import Link from 'next/link';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Tag } from './Badges';

/* eslint-disable @typescript-eslint/no-explicit-any */
type Any = any;

const STATUS: Record<string, { ko: string; tone: 'slate' | 'rose' | 'amber' | 'sky' | 'fuchsia' }> = {
  PASS: { ko: '일치', tone: 'sky' },
  DIFF: { ko: '불일치', tone: 'rose' },
  ERROR: { ko: '실행 오류', tone: 'amber' },
  BLOCKED: { ko: '보류', tone: 'fuchsia' },
  NOT_RUN: { ko: '미실행', tone: 'slate' },
  CANCELLED: { ko: '중지', tone: 'slate' },
};

const btn = 'rounded-lg bg-slate-900 px-3 py-1.5 text-sm font-semibold text-white hover:bg-slate-700 disabled:cursor-not-allowed disabled:opacity-50';
const btn2 = 'rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50';

async function call<T = Any>(url: string, body?: unknown): Promise<T> {
  const res = await fetch(url, body === undefined ? undefined : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const j = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(j.error ?? `요청 실패 (${res.status})`);
  return j.data as T;
}

const rid = () => (typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID().replace(/-/g, '') : `${Date.now()}${Math.random().toString(16).slice(2)}`).slice(0, 32);

function download(name: string, b64: string) {
  const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
  const url = URL.createObjectURL(new Blob([bytes], { type: 'application/zip' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  URL.revokeObjectURL(url);
}

function St({ s }: { s: string }) {
  const x = STATUS[s] ?? { ko: s, tone: 'slate' as const };
  return <Tag tone={x.tone}>{x.ko}</Tag>;
}

function findings(r: Any): string {
  if (r.differences?.length) return r.differences.map((d: Any) => `${d.path} ${KIND[d.kind] ?? d.kind}${d.beforeType && d.afterType && d.beforeType !== d.afterType ? ` (${d.beforeType}→${d.afterType})` : ''}`).join(', ');
  return r.reason ?? (r.passedWithException ? '승인 예외 적용 후 일치' : '');
}

const KIND: Record<string, string> = { type: '타입 변경', missing: '누락', added: '추가', value: '값 다름', 'null-vs-missing': 'null↔누락', 'empty-vs-null': '빈 문자열↔null', status: '상태 코드', order: '순서', count: '개수', 'row-missing': '행 누락', 'row-added': '행 추가', 'side-effect-count': '외부 호출 횟수', 'date-offset': '시간대 표현', 'date-format': '날짜 형식' };

export function VerificationCenter({ initialRunId, initialProjectId, unitId }: { initialRunId?: string; initialProjectId?: string; unitId?: string }) {
  const [projectId, setProjectId] = useState<string | null>(initialProjectId ?? null);
  const [suite, setSuite] = useState<Any>(null);
  const [isSample, setIsSample] = useState(false);
  const [runId, setRunId] = useState<string | null>(initialRunId ?? null);
  const [run, setRun] = useState<Any>(null);
  const [runs, setRuns] = useState<Any[]>([]);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [detail, setDetail] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [exported, setExported] = useState<Any>(null);
  const [plan, setPlan] = useState<Any>(null);
  const poll = useRef<ReturnType<typeof setTimeout> | null>(null);

  const act = useCallback(async <T,>(label: string, fn: () => Promise<T>) => {
    setBusy(label);
    setError(null);
    try {
      return await fn();
    } catch (e) {
      setError((e as Error).message);
      return undefined;
    } finally {
      setBusy(null);
    }
  }, []);

  const loadRun = useCallback(
    async (pid: string, id: string) => {
      const data = await call(`/api/verification/runs/${id}?projectId=${pid}`);
      setRun(data);
      if (['QUEUED', 'RUNNING'].includes(data.manifest.state)) poll.current = setTimeout(() => void loadRun(pid, id), 300);
      else {
        const list = await call(`/api/verification/runs?projectId=${pid}`);
        setRuns(list);
      }
      if (!suite || suite.revision !== data.manifest.suiteRevision) setSuite(await call(`/api/verification/suites?projectId=${pid}&suiteId=${data.manifest.suiteId}&revision=${data.manifest.suiteRevision}`));
    },
    [suite],
  );

  useEffect(() => {
    if (projectId && runId) void act('불러오기', () => loadRun(projectId, runId));
    return () => {
      if (poll.current) clearTimeout(poll.current);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId, runId]);

  async function openSample() {
    const d = await act('샘플 열기', () => call('/api/verification/sample', {}));
    if (!d) return;
    setProjectId(d.projectId);
    setSuite(d.suite);
    setIsSample(true);
    setRun(null);
    setRunId(null);
    setExported(null);
    setRuns(await call(`/api/verification/runs?projectId=${d.projectId}`));
  }

  async function startRun(opts: { caseIds?: string[]; onlyFailed?: boolean; revision?: number; parent?: boolean } = {}) {
    if (!projectId || !suite) return;
    // requestId 는 클릭마다 하나 — 중복 클릭은 같은 실행으로 합쳐진다
    const requestId = rid();
    const d = await act('실행', () => call('/api/verification/runs', { projectId, suiteId: suite.suiteId, revision: opts.revision ?? suite.revision, caseIds: opts.caseIds, onlyFailed: opts.onlyFailed, parentRunId: opts.parent || opts.onlyFailed ? (run?.manifest.runId ?? null) : null, requestId }));
    if (d) {
      setDetail(null);
      setRunId(d.runId);
    }
  }

  async function applyFix() {
    if (!projectId || !suite) return;
    const d = await act('수정 응답 적용', () => call('/api/verification/sample/fix', { projectId, suiteId: suite.suiteId }));
    if (d) {
      setSuite(d.suite);
      setSelected(new Set([d.caseId]));
      await startRun({ caseIds: [d.caseId], revision: d.suite.revision, parent: true });
    }
  }

  async function exportRun(formats: string[]) {
    if (!projectId || !run) return;
    const d = await act('내보내기', () => call('/api/verification/exports', { projectId, runId: run.manifest.runId, formats }));
    if (d) {
      setExported(d);
      download(`verification-${run.manifest.runId}.zip`, d.zipBase64);
    }
  }

  const results: Any[] = run?.results ?? [];
  const s = run?.manifest.summary ?? run?.effectiveSummary;
  const trends = useMemo(() => new Map<string, Any>((run?.comparison?.cases ?? []).map((c: Any) => [c.caseId, c])), [run]);
  const running = run && ['QUEUED', 'RUNNING'].includes(run.manifest.state);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2 rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
        <div>
          <div className="text-lg font-bold text-slate-900">통합 테스트센터</div>
          <div className="text-sm text-slate-500">{suite ? `${suite.name} · ${suite.mode === 'file_pair' ? '파일 비교' : suite.mode}` : '샘플 프로젝트를 열거나 새 테스트를 계획하세요'}</div>
        </div>
        <div className="ml-auto flex flex-wrap gap-2">
          <button type="button" className={btn2} disabled={!!busy} onClick={() => void openSample()}>샘플 프로젝트 열기</button>
          <button type="button" className={btn2} disabled title="기준선은 [기준 개정]에서 승인 후 새 버전으로 기록됩니다 (API: /api/verification/baselines/revise)">기준선 선택</button>
          <button type="button" className={btn2} disabled={!!busy} onClick={() => void act('계획', async () => setPlan(await call('/api/verification/suites/plan', { unitIds: unitId ? [unitId] : undefined })))}>새 테스트</button>
        </div>
      </div>

      {error && <div className="rounded-lg border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-700">{error}</div>}

      {suite && (
        <div className="space-y-3 rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
          <div className="flex flex-wrap gap-4 text-sm text-slate-600">
            <span>원본 <b className="font-mono">{run?.manifest.environment.sourceAlias ?? suite.sourceAlias}</b></span>
            <span>대상 <b className="font-mono">{run?.manifest.environment.targetAlias ?? suite.targetAlias}</b></span>
            <span>데이터 <b className="font-mono">{suite.fixtureVersion}</b></span>
            <span>묶음 v{suite.revision}</span>
            {run && <span>실행 {run.manifest.runId} · {run.manifest.state === 'FINISHED' ? '실행 완료' : run.manifest.state}{run.manifest.parentRunId ? ` (부모 ${run.manifest.parentRunId})` : ''}</span>}
          </div>
          <div className="flex flex-wrap items-center gap-3 text-sm">
            <span>대상 <b>{s?.total ?? suite.cases.length}</b></span>
            {(['PASS', 'DIFF', 'ERROR', 'BLOCKED', 'NOT_RUN', 'CANCELLED'] as const).map((k) => (s?.counts[k] ? <span key={k}>{STATUS[k].ko} <b>{s.counts[k]}</b></span> : null))}
            {s?.passedWithException ? <span>(승인 예외 {s.passedWithException})</span> : null}
            <span className="ml-auto rounded-md bg-slate-100 px-2 py-1 font-semibold text-slate-700">AI 분석 {run?.aiAnalyses ?? 0}회</span>
          </div>
          {s && <div className="text-xs text-slate-500">완전 통과율 {s.fullPassRate} · 비교 일치율 {s.compareMatchRate}{run?.effectiveNote ? ` · ${run.effectiveNote}` : ''}</div>}
          <div className="flex flex-wrap gap-2">
            <button type="button" className={btn} disabled={!!busy || running} onClick={() => void startRun()}>전체 비교 실행</button>
            <button type="button" className={btn2} disabled={!!busy || running || !selected.size} onClick={() => void startRun({ caseIds: [...selected], parent: !!run })}>선택 실행 ({selected.size})</button>
            <button type="button" className={btn2} disabled={!!busy || running || !run || !(s?.counts.DIFF || s?.counts.ERROR)} onClick={() => void startRun({ onlyFailed: true })}>실패만 재실행</button>
            <button type="button" className={btn2} disabled={!running} onClick={() => void act('중지', () => call(`/api/verification/runs/${run.manifest.runId}/cancel`, { projectId }))}>중지</button>
            <button type="button" className={btn2} disabled={!run || !!running} onClick={() => void exportRun(['markdown', 'csv', 'html'])}>보고서</button>
            <button type="button" className={btn2} disabled={!run || !!running} onClick={() => void exportRun(['junit'])}>JUnit 초안 내보내기</button>
            {isSample && <button type="button" className={btn2} disabled={!run || !!running} onClick={() => void applyFix()} title="MEMBER-001 의 수정된 합성 응답으로 이 건만 재실행">수정 응답으로 이 건만 재실행</button>}
          </div>
          {exported && (
            <div className="rounded-lg border border-slate-200 bg-slate-50 p-2 text-xs text-slate-600">
              저장: <span className="font-mono">{exported.dir}</span> · {exported.files.length}개 파일
              {exported.junit && <> · JUnit {exported.junit.template} · 생성 {exported.junit.stages.generate} / 컴파일 {exported.junit.stages.compile} / 실행 {exported.junit.stages.run} · {exported.junit.regressionBasis}</>}
            </div>
          )}
          {run?.stale?.caseIds?.length ? <div className="text-xs text-amber-700">재검증 필요: {run.stale.caseIds.join(', ')}</div> : null}

          <table className="w-full text-left text-sm">
            <thead className="text-xs text-slate-500">
              <tr>
                <th className="w-6" />
                <th className="py-1">결과</th>
                <th>업무</th>
                <th>발견 내용</th>
                {run?.comparison && <th>이전 대비</th>}
                <th>근거</th>
              </tr>
            </thead>
            <tbody>
              {suite.cases.map((c: Any) => {
                const r = results.find((x) => x.caseId === c.caseId);
                const t = trends.get(c.caseId);
                return (
                  <tr key={c.caseId} className={`border-t border-slate-100 align-top ${detail === c.caseId ? 'bg-slate-50' : ''}`}>
                    <td className="py-1.5">
                      <input type="checkbox" aria-label={`${c.caseId} 선택`} checked={selected.has(c.caseId)} onChange={(e) => { const n = new Set(selected); if (e.target.checked) n.add(c.caseId); else n.delete(c.caseId); setSelected(n); }} />
                    </td>
                    <td>{r ? <St s={r.status} /> : <span className="text-xs text-slate-400">이번 미실행</span>}</td>
                    <td>
                      <div>{c.title ?? c.mappingId}</div>
                      <div className="font-mono text-xs text-slate-400">{c.caseId} · {c.risk ?? '미분류'}</div>
                    </td>
                    <td className="text-slate-700">{r ? findings(r) : ''}</td>
                    {run?.comparison && <td className="text-xs">{t ? <><b>{t.trend}</b>{t.resolvedDiffs.length ? <div className="text-sky-700">해결 {t.resolvedDiffs.join(', ')}</div> : null}{t.newDiffs.length ? <div className="text-rose-700">신규 {t.newDiffs.join(', ')}</div> : null}</> : null}</td>}
                    <td>{r && <button type="button" className="text-xs text-sky-700 underline" onClick={() => setDetail(detail === c.caseId ? null : c.caseId)}>{r.status === 'ERROR' ? '로그 요약' : r.status === 'BLOCKED' ? '설정 보기' : r.status === 'DIFF' ? '소스 보기' : '상세'}</button>}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {detail && projectId && run && <CaseDetail projectId={projectId} runId={run.manifest.runId} caseId={detail} />}

      {runs.length > 0 && (
        <details className="rounded-xl border border-slate-200 bg-white p-4 text-sm shadow-sm">
          <summary className="cursor-pointer font-semibold text-slate-700">실행 이력 ({runs.length})</summary>
          <ul className="mt-2 space-y-1">
            {runs.map((r) => (
              <li key={r.runId} className="flex flex-wrap gap-2">
                <button type="button" className="font-mono text-sky-700 underline" onClick={() => setRunId(r.runId)}>{r.runId}</button>
                <span>{r.state}</span>
                <span className="text-slate-500">v{r.suiteRevision}{r.parentRunId ? ` · 부모 ${r.parentRunId}` : ''}</span>
                {r.summary && <span className="text-slate-500">일치 {r.summary.counts.PASS} · 불일치 {r.summary.counts.DIFF} · 오류 {r.summary.counts.ERROR} · 보류 {r.summary.counts.BLOCKED}</span>}
                <Link className="text-xs text-slate-500 underline" href={`/verification/runs/${r.runId}?projectId=${projectId}`}>링크</Link>
              </li>
            ))}
          </ul>
        </details>
      )}

      {plan && (
        <section className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
          <h2 className="mb-1 text-sm font-semibold text-slate-800">테스트 후보 (최근 스캔 {plan.root} · 분석 단위 {plan.units}개)</h2>
          <p className="mb-2 text-xs text-slate-500">{plan.notes.join(' · ')} 후보는 검토(위험 등급·입력값·기준 응답 승인) 후 묶음으로 등록합니다 — 검토 전에는 실행 시 보류됩니다.</p>
          <table className="w-full text-xs">
            <tbody>
              {plan.candidates.slice(0, 200).map((c: Any) => (
                <tr key={c.candidateId} className="border-t border-slate-100 align-top">
                  <td className="py-1 font-mono">{c.url}</td>
                  <td>{c.title}</td>
                  <td className="font-mono">{JSON.stringify(c.input)}</td>
                  <td>{c.state === 'BLOCKED' ? <Tag tone="fuchsia">BLOCKED</Tag> : <Tag tone="sky">검토 대기</Tag>} <span className="text-slate-500">{c.blockedReason}</span></td>
                  <td className="text-slate-500">제안 {c.suggestedRisk} · {c.linkState}</td>
                  <td className="text-slate-400">{c.evidence.slice(-1).map((e: Any) => `${e.file}:${e.line}`).join(', ')}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}
    </div>
  );
}

type Tab = 'diff' | 'db' | 'side' | 'source' | 'code' | 'suggest';

function CaseDetail({ projectId, runId, caseId }: { projectId: string; runId: string; caseId: string }) {
  const [d, setD] = useState<Any>(null);
  const [tab, setTab] = useState<Tab>('diff');
  const [onlyDiff, setOnlyDiff] = useState(true);
  const [cursor, setCursor] = useState(0);
  const [err, setErr] = useState<string | null>(null);
  const [preview, setPreview] = useState<Any>(null);
  const [analysis, setAnalysis] = useState<Any>(null);
  const [aiBusy, setAiBusy] = useState(false);
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setD(null);
    setPreview(null);
    setAnalysis(null);
    setCursor(0);
    call(`/api/verification/runs/${runId}/cases/${encodeURIComponent(caseId)}?projectId=${projectId}`).then(setD, (e) => setErr((e as Error).message));
  }, [projectId, runId, caseId]);

  const diffs: Any[] = d?.result.differences ?? [];
  const cur = diffs[cursor];

  function onKey(e: React.KeyboardEvent) {
    if (!diffs.length) return;
    if (e.key === 'ArrowDown' || e.key === 'j') {
      e.preventDefault();
      setCursor((c) => Math.min(diffs.length - 1, c + 1));
    } else if (e.key === 'ArrowUp' || e.key === 'k') {
      e.preventDefault();
      setCursor((c) => Math.max(0, c - 1));
    }
  }

  // AI: 버튼 클릭에서만 실행 (Enter·효과에서 실행하지 않음)
  async function doPreview() {
    setErr(null);
    try {
      setPreview(await call('/api/verification/analysis/preview', { projectId, runId, caseId }));
    } catch (e) {
      setErr((e as Error).message);
    }
  }
  async function doRun() {
    if (!preview || aiBusy) return;
    setAiBusy(true);
    setErr(null);
    try {
      setAnalysis(await call('/api/verification/analysis/run', { projectId, ticketId: preview.ticket.ticketId, requestId: rid() }));
      setTab('suggest');
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setAiBusy(false);
    }
  }

  if (err && !d) return <div className="rounded-lg border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-700">{err}</div>;
  if (!d) return <div className="text-sm text-slate-500">불러오는 중…</div>;
  const tc = d.case;
  const r = d.result;
  const show = (o: Any) => JSON.stringify(o?.bodyText ? safeParse(o.bodyText) : o?.body ?? o?.text ?? o?.rows ?? null, null, 2);
  return (
    <section ref={box} tabIndex={0} onKeyDown={onKey} className="space-y-3 rounded-xl border border-slate-200 bg-white p-4 shadow-sm outline-none focus:ring-2 focus:ring-sky-200" aria-label="케이스 상세 (↑↓ 또는 j/k 로 차이 이동)">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="text-sm font-semibold text-slate-800">{tc?.title ?? caseId}</h2>
        <St s={r.status} />
        {r.passedWithException && <Tag tone="amber">승인 예외 통과</Tag>}
        <span className="text-xs text-slate-500">입력 {JSON.stringify(tc?.input ?? {})} · 필수 검증 {(tc?.requiredChecks ?? []).join(', ')} · 배열 {tc?.compare?.arrayMode ?? 'ordered'} · 기대값 출처 {r.expectedSource}</span>
      </div>
      {r.reason && <div className="text-sm text-amber-800">{r.reason}</div>}
      {r.warnings?.length > 0 && <ul className="list-disc pl-5 text-xs text-amber-700">{r.warnings.map((w: string) => <li key={w}>{w}</li>)}</ul>}
      <div className="flex flex-wrap gap-1">
        {([['diff', '차이만 보기'], ['db', 'DB'], ['side', '외부 호출'], ['source', '연결 소스'], ['code', '테스트 코드'], ['suggest', 'AI 제안']] as [Tab, string][]).map(([id, label]) => (
          <button key={id} type="button" className={`${btn2} ${tab === id ? 'bg-slate-100 font-semibold' : ''}`} onClick={() => setTab(id)}>{label}</button>
        ))}
        {tab === 'diff' && <label className="ml-2 flex items-center gap-1 text-xs"><input type="checkbox" checked={onlyDiff} onChange={(e) => setOnlyDiff(e.target.checked)} />차이만</label>}
      </div>

      {tab === 'diff' && (
        <>
          <ul className="space-y-1 text-sm">
            {diffs.map((x: Any, i: number) => (
              <li key={x.id} className={`rounded px-2 py-1 ${i === cursor ? 'bg-amber-50 ring-1 ring-amber-300' : ''}`}>
                <b className="font-mono">{x.id}</b> <span className="font-mono">{x.path}</span> — {KIND[x.kind] ?? x.kind}
                {(x.beforeType || x.afterType) && <span className="text-slate-500"> ({x.beforeType ?? '?'} → {x.afterType ?? '?'})</span>}
                {x.note && <span className="text-xs text-slate-500"> · {x.note}</span>}
                <span className="ml-2 text-xs text-slate-500">AS-IS {JSON.stringify(x.before)} · TO-BE {JSON.stringify(x.after)}</span>
              </li>
            ))}
            {!diffs.length && <li className="text-slate-500">남은 차이 없음{r.rawDifferences?.length ? ` (승인 예외 적용 전 ${r.rawDifferences.length}건)` : ''}</li>}
          </ul>
          {!onlyDiff && (
            <div className="grid gap-2 md:grid-cols-2">
              <div><div className="mb-1 text-xs font-semibold text-slate-500">AS-IS (원본 · 마스킹)</div><pre className="max-h-80 overflow-auto rounded-lg bg-slate-900 p-2 text-xs text-slate-100">{show(tc?.baseline)}</pre></div>
              <div><div className="mb-1 text-xs font-semibold text-slate-500">TO-BE (대상 · 마스킹)</div><pre className="max-h-80 overflow-auto rounded-lg bg-slate-900 p-2 text-xs text-slate-100">{show(tc?.candidate) ?? '실행 관측 (파일 없음)'}</pre></div>
            </div>
          )}
          {cur && <div className="text-xs text-slate-500">현재 차이 {cur.id}: 원본 경로 <span className="font-mono">{cur.path}</span> ↔ 대상 경로 <span className="font-mono">{cur.path}</span></div>}
        </>
      )}
      {tab === 'db' && <pre className="max-h-80 overflow-auto rounded-lg bg-slate-50 p-2 text-xs">{tc?.baseline?.rows ? JSON.stringify({ asIs: tc.baseline.rows, toBe: tc.candidate?.rows }, null, 2) : '이 케이스는 DB 결과 비교를 포함하지 않습니다.'}</pre>}
      {tab === 'side' && <pre className="max-h-80 overflow-auto rounded-lg bg-slate-50 p-2 text-xs">{tc?.baseline?.sideEffects ? JSON.stringify({ asIs: tc.baseline.sideEffects, toBe: tc.candidate?.sideEffects ?? '(대상 미실행)' }, null, 2) : '외부 호출 기록 없음'}{`\n대상 요청 ${r.targetRequests}회`}</pre>}
      {tab === 'source' && (
        <div className="text-sm">
          {d.evidence ? (
            <>
              <div className="mb-1"><Tag tone={d.evidence.state === '연결 확정' ? 'sky' : 'amber'}>{d.evidence.state}</Tag> {d.evidence.reasons.join(' · ')}</div>
              <ol className="space-y-0.5">
                {d.evidence.nodes.map((n: Any, i: number) => (
                  <li key={i} className="font-mono text-xs">
                    {n.side === 'legacy' ? '원본' : '대상'} · {n.layer} · {n.label} <span className="text-slate-400">{n.file}:{n.line}</span> {n.edge !== 'exact' && <Tag tone="amber">{n.edge}</Tag>}
                    {n.candidates?.length ? <div className="pl-4 text-slate-500">후보: {n.candidates.map((c: Any) => c.label).join(', ')} (임의 연결하지 않음)</div> : null}
                  </li>
                ))}
              </ol>
            </>
          ) : (
            <div className="text-slate-500">연결 근거: {JSON.stringify(tc?.links ?? '없음 — 연결 미확정')}</div>
          )}
        </div>
      )}
      {tab === 'code' && <p className="text-sm text-slate-600">[JUnit 초안 내보내기]로 이 케이스의 계약 테스트 초안과 기준 응답 fixture 를 ZIP 으로 받습니다. 컴파일·실행은 이 도구가 하지 않습니다.</p>}
      {tab === 'suggest' && (
        <div className="text-sm">
          {analysis ? (
            analysis.record.status === 'success' ? (
              <div className="space-y-1 rounded-lg border border-sky-200 bg-sky-50 p-3">
                <div className="text-xs text-slate-500">AI 제안 (검토 전 — 테스트 상태·기준·예외는 바뀌지 않음){analysis.cached ? ' · 캐시' : ''}</div>
                <div><b>가설</b> {analysis.record.result.hypothesis}</div>
                <div><b>근거</b> {analysis.record.result.refs.join(', ')}</div>
                <div><b>먼저 확인</b> {analysis.record.result.nextCheck}</div>
                <div><b>제안 시험</b> {analysis.record.result.suggestedTest}</div>
              </div>
            ) : (
              <div className="rounded-lg border border-amber-200 bg-amber-50 p-3">결과 {analysis.record.status === 'held' ? '보류' : '실패'}: {(analysis.record.heldReasons ?? [analysis.record.errorMessage]).join(' · ')} {analysis.record.cost === 'unconfirmed' ? '· 비용 미확정 (자동 재전송 안 함)' : ''}</div>
            )
          ) : (
            <p className="text-slate-500">아직 분석하지 않았습니다.</p>
          )}
        </div>
      )}

      {(r.status === 'DIFF' || r.status === 'ERROR') && (
        <details className="rounded-lg border border-slate-200 bg-slate-50 p-3 text-sm">
          <summary className="cursor-pointer font-semibold text-slate-700">AI 분석 (선택 · 이 건만)</summary>
          <p className="mt-2 text-xs text-slate-500">전송 내용을 먼저 확인합니다. 원문 응답·DB 행·인증 정보는 보내지 않고 마스킹한 차이(최대 5개)와 심볼만 보냅니다. 실행은 최대 1회, 실패해도 자동 재전송하지 않습니다.</p>
          <div className="mt-2 flex gap-2">
            <button type="button" className={btn2} onClick={() => void doPreview()}>전송 내용 확인</button>
            <button type="button" className={btn} disabled={!preview || aiBusy} onClick={() => void doRun()}>{aiBusy ? '분석 중…' : '사내 AI 분석 실행'}</button>
          </div>
          {err && <div className="mt-2 text-xs text-rose-700">{err}</div>}
          {preview && (
            <div className="mt-2 space-y-1 text-xs">
              <div>모드 {preview.mode} · 크기 {preview.size}B · 예상 분석 요청 {preview.expectedAnalysisRequests}회{preview.cached ? ' (캐시 있음)' : ''} · 실행권 만료 {new Date(preview.ticket.expiresAt).toLocaleTimeString()}</div>
              {preview.leaks.length > 0 && <div className="text-rose-700">민감 정보 흔적: {preview.leaks.join(', ')} — 범위를 줄여 주세요</div>}
              <pre className="max-h-64 overflow-auto rounded bg-white p-2">{preview.sendText}</pre>
            </div>
          )}
        </details>
      )}
    </section>
  );
}

function safeParse(t: string) {
  try {
    return JSON.parse(t);
  } catch {
    return t;
  }
}
