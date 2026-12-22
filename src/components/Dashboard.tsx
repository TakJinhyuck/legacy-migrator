'use client';

import Link from 'next/link';
import { Fragment, useEffect, useMemo, useState } from 'react';
import type { DashboardData, UnitRow } from '@/lib/analyzer/dashboard';
import type { Difficulty } from '@/lib/scanner/types';
import { DifficultyBadge, RecommendationBadge, Tag } from './Badges';
import { JpaBriefTags } from './JpaMethod';
import { LocalTime } from './LocalTime';

type Tab = 'api' | 'sql' | 'functions';

export function Dashboard({ initial, defaultRoot }: { initial: DashboardData | null; defaultRoot: string }) {
  const [data, setData] = useState<DashboardData | null>(initial);
  const [root, setRoot] = useState(initial?.root ?? defaultRoot);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>('api');
  const apiUnits = useMemo(() => data?.units.filter((u) => u.kind === 'api') ?? [], [data]);
  const sqlUnits = useMemo(() => data?.units.filter((u) => u.kind === 'sql') ?? [], [data]);

  async function runScan(target = root) {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch('/api/scan', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ root: target }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error ?? '스캔에 실패했습니다.');
      setData(json.data);
      setRoot(json.data.root);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  }

  // 최초 실행 시 캐시가 없으면 기본 샘플을 자동 스캔
  useEffect(() => {
    if (!initial) void runScan(defaultRoot);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div className="space-y-5">
      <form
        className="flex flex-col gap-2 rounded-xl border border-slate-200 bg-white p-4 shadow-sm sm:flex-row sm:items-center"
        onSubmit={(e) => {
          e.preventDefault();
          void runScan();
        }}
      >
        <label htmlFor="root" className="shrink-0 text-sm font-medium text-slate-700">
          레거시 폴더
        </label>
        <input
          id="root"
          value={root}
          onChange={(e) => setRoot(e.target.value)}
          placeholder="예) C:\workspace\legacy-shop 또는 /Users/me/legacy-shop"
          className="min-w-0 flex-1 rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm focus:border-sky-500 focus:outline-none focus:ring-2 focus:ring-sky-100"
          spellCheck={false}
        />
        <button
          type="submit"
          disabled={loading}
          className="rounded-lg bg-slate-900 px-4 py-2 text-sm font-semibold text-white hover:bg-slate-700 disabled:cursor-wait disabled:opacity-60"
        >
          {loading ? '스캔 중…' : '스캔 실행'}
        </button>
      </form>
      <p className="-mt-3 px-1 text-xs text-slate-500">레거시 폴더는 읽기 전용으로만 스캔하며 어떤 파일도 수정하지 않습니다. 정적 분석은 AI 를 호출하지 않습니다.</p>

      {error && <div className="rounded-lg border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-700">{error}</div>}

      {!data && !error && <div className="rounded-xl border border-dashed border-slate-300 p-10 text-center text-slate-500">{loading ? '샘플 프로젝트를 스캔하는 중입니다…' : '레거시 폴더를 지정하고 [스캔 실행]을 눌러 주세요.'}</div>}

      {data && (
        <>
          <SummaryCards data={data} />
          <div className="flex items-center justify-between text-xs text-slate-500">
            <span className="truncate font-mono" title={data.root}>
              {data.root}
            </span>
            <span className="shrink-0">
              <LocalTime value={data.scannedAt} /> 스캔 · {data.durationMs}ms · Java {data.summary.javaFiles}개 · XML {data.summary.xmlFiles}개 (매퍼 {data.summary.mapperFiles}개)
            </span>
          </div>
          {data.skipped.length > 0 && (
            <details className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-2 text-sm text-amber-800">
              <summary className="cursor-pointer">제외/경고 파일 {data.skipped.length}건</summary>
              <ul className="mt-2 space-y-1 font-mono text-xs">
                {data.skipped.map((s) => (
                  <li key={s.file}>
                    {s.file} — {s.reason}
                  </li>
                ))}
              </ul>
            </details>
          )}

          <div className="rounded-xl border border-slate-200 bg-white shadow-sm">
            <div className="flex border-b border-slate-200 px-2">
              <TabButton active={tab === 'api'} onClick={() => setTab('api')}>
                API 목록 <span className="ml-1 text-slate-400">{apiUnits.length}</span>
              </TabButton>
              <TabButton active={tab === 'sql'} onClick={() => setTab('sql')}>
                Mapper 쿼리 (API 미연결) <span className="ml-1 text-slate-400">{sqlUnits.length}</span>
              </TabButton>
              <TabButton active={tab === 'functions'} onClick={() => setTab('functions')}>
                FC_* 함수 인벤토리 <span className="ml-1 text-slate-400">{data.functions.length}</span>
              </TabButton>
            </div>
            {tab === 'api' ? <UnitTable key="api" kind="api" units={apiUnits} /> : tab === 'sql' ? <UnitTable key="sql" kind="sql" units={sqlUnits} /> : <FunctionTable data={data} />}
          </div>
        </>
      )}
    </div>
  );
}

function SummaryCards({ data }: { data: DashboardData }) {
  const s = data.summary;
  const cards = [
    { label: '전체 API', value: s.apiCount, sub: `미연결 SQL ${data.units.filter((u) => u.kind === 'sql').length}건 별도` },
    { label: '전체 MyBatis 쿼리', value: s.statementCount, sub: `매퍼 파일 ${s.mapperFiles}개` },
    { label: 'Oracle 문법 감지', value: s.oracleCount, sub: '물리적 위치 기준' },
    { label: 'FC_* 함수', value: `고유 ${s.functionUnique}개 · 총 ${s.functionTotal}회`, sub: 'Java 로직 분리 대상', accent: true },
  ];
  return (
    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
      {cards.map((c) => (
        <div key={c.label} className={`rounded-xl border bg-white p-4 shadow-sm ${c.accent ? 'border-rose-200' : 'border-slate-200'}`}>
          <div className="text-xs font-medium text-slate-500">{c.label}</div>
          <div className={`mt-1 text-2xl font-bold ${c.accent ? 'text-rose-700' : 'text-slate-900'}`}>{c.value}</div>
          <div className="mt-1 text-xs text-slate-400">{c.sub}</div>
        </div>
      ))}
    </div>
  );
}

function TabButton({ active, onClick, children }: { active: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      onClick={onClick}
      className={`-mb-px border-b-2 px-4 py-3 text-sm font-medium ${active ? 'border-slate-900 text-slate-900' : 'border-transparent text-slate-500 hover:text-slate-800'}`}
    >
      {children}
    </button>
  );
}

function UnitTable({ units, kind }: { units: UnitRow[]; kind: 'api' | 'sql' }) {
  const isApi = kind === 'api';
  const [fcOnly, setFcOnly] = useState(false);
  const [diff, setDiff] = useState<'' | Difficulty>('');
  const [q, setQ] = useState('');

  const rows = useMemo(() => {
    const query = q.trim().toLowerCase();
    return units.filter(
      (u) =>
        (!fcOnly || u.functionNames.length > 0) &&
        (!diff || u.difficulty === diff) &&
        (!query || [u.title, u.className, u.method, ...u.statements, ...u.functionNames].join(' ').toLowerCase().includes(query)),
    );
  }, [units, fcOnly, diff, q]);

  return (
    <div>
      <div className="flex flex-wrap items-center gap-3 border-b border-slate-100 px-4 py-3 text-sm">
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder={isApi ? 'URL·메서드·쿼리 ID·함수명 검색' : '쿼리 ID·매퍼 파일·함수명 검색'} className="w-64 rounded-md border border-slate-300 px-2.5 py-1.5 text-sm" />
        <label className="flex items-center gap-1.5">
          <input type="checkbox" checked={fcOnly} onChange={(e) => setFcOnly(e.target.checked)} />
          FC_* 포함만
        </label>
        <select value={diff} onChange={(e) => setDiff(e.target.value as '' | Difficulty)} className="rounded-md border border-slate-300 px-2 py-1.5">
          <option value="">난이도 전체</option>
          <option value="상">상</option>
          <option value="중">중</option>
          <option value="하">하</option>
        </select>
        {!isApi && <span className="text-xs text-slate-500">어느 API 호출 체인에도 연결되지 않은 MyBatis 쿼리입니다. API 에 연결된 쿼리는 [API 목록]의 각 API 에서 볼 수 있습니다.</span>}
        <span className="ml-auto text-xs text-slate-500">{rows.length}건</span>
      </div>
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead className="bg-slate-50 text-left text-xs text-slate-500">
            <tr>
              {isApi && <th className="px-4 py-2 font-medium">메서드</th>}
              <th className="px-4 py-2 font-medium">{isApi ? '엔드포인트' : '쿼리 (namespace.id)'}</th>
              <th className="px-4 py-2 font-medium">{isApi ? '진입 메서드' : '매퍼 파일'}</th>
              {isApi && <th className="px-4 py-2 font-medium">연결 쿼리</th>}
              <th className="px-4 py-2 font-medium">FC_* 함수</th>
              <th className="px-4 py-2 text-right font-medium">Oracle 문법</th>
              <th className="px-4 py-2 font-medium">난이도</th>
              <th className="px-4 py-2 font-medium">권장</th>
              <th className="px-4 py-2 font-medium" title="단일 테이블 SQL 의 Spring Data JPA Repository 메서드">JPA 함수</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {rows.map((u) => (
              <tr key={u.id} className="hover:bg-sky-50/50">
                {isApi && (
                  <td className="px-4 py-2.5">
                    <Tag tone="sky">{(u.httpMethods ?? []).join('|')}</Tag>
                  </td>
                )}
                <td className="px-4 py-2.5">
                  <Link href={`/units/${encodeURIComponent(u.id)}`} className="font-mono font-medium text-slate-900 hover:text-sky-700 hover:underline">
                    {u.kind === 'api' ? u.url : u.title}
                  </Link>
                  {u.dollarParamCount > 0 && (
                    <span className="ml-2">
                      <Tag tone="fuchsia" title="${} 동적 치환 — SQL Injection 주의">
                        ${'{}'} {u.dollarParamCount}
                      </Tag>
                    </span>
                  )}
                  {u.unresolvedCount > 0 && (
                    <span className="ml-2">
                      <Tag tone="amber" title="호출 체인 중 연결하지 못한 지점">
                        미연결 {u.unresolvedCount}
                      </Tag>
                    </span>
                  )}
                </td>
                <td className="px-4 py-2.5 font-mono text-xs text-slate-600">{u.kind === 'api' ? `${u.className}.${u.method}()` : u.file}</td>
                {isApi && <td className="px-4 py-2.5 text-xs text-slate-600">{u.statementCount}개</td>}
                <td className="px-4 py-2.5">
                  <div className="flex flex-wrap gap-1">
                    {u.functionNames.map((f) => (
                      <Tag key={f} tone="rose">
                        {f}
                      </Tag>
                    ))}
                  </div>
                </td>
                <td className="px-4 py-2.5 text-right tabular-nums">{u.oracleCount}</td>
                <td className="px-4 py-2.5">
                  <DifficultyBadge level={u.difficulty} score={u.difficultyScore} />
                </td>
                <td className="px-4 py-2.5">
                  <div className="flex flex-wrap gap-1">
                    {u.recommendations.map((r) => (
                      <RecommendationBadge key={r} value={r} />
                    ))}
                  </div>
                </td>
                <td className="px-4 py-2.5">
                  <JpaBriefTags items={u.jpa} />
                </td>
              </tr>
            ))}
            {rows.length === 0 && (
              <tr>
                <td colSpan={isApi ? 9 : 7} className="px-4 py-10 text-center text-slate-400">
                  조건에 맞는 항목이 없습니다.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function FunctionTable({ data }: { data: DashboardData }) {
  const [open, setOpen] = useState<string | null>(data.functions[0]?.name ?? null);
  const apiTitle = useMemo(() => new Map(data.units.map((u) => [u.id, u.kind === 'api' ? u.url ?? u.title : u.title])), [data.units]);
  if (data.functions.length === 0) return <div className="px-4 py-10 text-center text-slate-400">FC_* 사용자 정의 함수 호출이 없습니다.</div>;
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm">
        <thead className="bg-slate-50 text-left text-xs text-slate-500">
          <tr>
            <th className="px-4 py-2 font-medium">함수명</th>
            <th className="px-4 py-2 font-medium">스키마</th>
            <th className="px-4 py-2 text-right font-medium">호출 위치</th>
            <th className="px-4 py-2 text-right font-medium">사용 쿼리</th>
            <th className="px-4 py-2 text-right font-medium">영향 API</th>
            <th className="px-4 py-2 font-medium">전환 방향</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-100">
          {data.functions.map((f) => (
            <Fragment key={f.name}>
              <tr className="cursor-pointer hover:bg-rose-50/40" onClick={() => setOpen(open === f.name ? null : f.name)}>
                <td className="px-4 py-2.5">
                  <span className="mr-2 inline-block w-3 text-slate-400">{open === f.name ? '▾' : '▸'}</span>
                  <span className="font-mono font-semibold text-rose-700">{f.name}</span>
                </td>
                <td className="px-4 py-2.5 font-mono text-xs text-slate-500">{f.schemas.join(', ') || '-'}</td>
                <td className="px-4 py-2.5 text-right font-semibold tabular-nums">{f.callCount}회</td>
                <td className="px-4 py-2.5 text-right tabular-nums">{f.statements.length}</td>
                <td className="px-4 py-2.5 text-right tabular-nums">{f.apis.length}</td>
                <td className="px-4 py-2.5 text-xs text-slate-500">Java 서비스/도메인 로직 분리 · DB 함수 본문 확인 필요</td>
              </tr>
              {open === f.name && (
                <tr className="bg-slate-50/60">
                  <td colSpan={6} className="px-4 pb-4 pt-1">
                    <table className="w-full text-xs">
                      <thead className="text-left text-slate-400">
                        <tr>
                          <th className="py-1.5 pr-3 font-medium">위치</th>
                          <th className="py-1.5 pr-3 font-medium">호출 원문 · 인자</th>
                          <th className="py-1.5 pr-3 font-medium">사용 쿼리 (namespace.id)</th>
                        </tr>
                      </thead>
                      <tbody>
                        {f.locations.map((l) => (
                          <tr key={`${l.file}:${l.line}:${l.args}`} className="border-t border-slate-200 align-top">
                            <td className="py-1.5 pr-3 font-mono text-slate-600">
                              {l.file}:{l.line}
                            </td>
                            <td className="py-1.5 pr-3 font-mono">
                              <span className="text-rose-700">{l.raw}</span>
                              <span className="text-slate-600">({l.args})</span>
                            </td>
                            <td className="py-1.5 pr-3">
                              <div className="flex flex-col gap-0.5">
                                {l.statements.map((k) => (
                                  <Link key={k} href={`/units/${encodeURIComponent(`sql.${k}`)}`} className="font-mono text-sky-700 hover:underline">
                                    {k}
                                  </Link>
                                ))}
                              </div>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                    {f.apis.length > 0 && (
                      <div className="mt-2 flex flex-wrap items-center gap-1.5 text-xs">
                        <span className="text-slate-500">영향 API:</span>
                        {f.apis.map((id) => (
                          <Link key={id} href={`/units/${encodeURIComponent(id)}`} className="rounded bg-white px-1.5 py-0.5 font-mono text-sky-700 ring-1 ring-slate-200 hover:underline">
                            {apiTitle.get(id) ?? id}
                          </Link>
                        ))}
                      </div>
                    )}
                  </td>
                </tr>
              )}
            </Fragment>
          ))}
        </tbody>
      </table>
    </div>
  );
}
