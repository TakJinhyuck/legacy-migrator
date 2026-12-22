'use client';

/**
 * 프로젝트 이관 작업대 (Phase 4·5·6).
 * ① 전체 분석 → ② 누락·충돌 → ③ 변경안 → ④ 전후 검증 → ⑤ 코드 간소화·회사 표준 → ⑥ 내보내기
 * 모든 버튼은 로컬 분석만 실행한다(AI 호출 0회). 원본·기존 대상·표준 폴더에는 쓰지 않는다.
 */
import { useMemo, useState } from 'react';
import { Tag } from './Badges';

/* eslint-disable @typescript-eslint/no-explicit-any */
type Any = any;

type Tab = 'overview' | 'ledger' | 'plan' | 'jpa' | 'functions' | 'standards' | 'patches' | 'verify' | 'export';

const TABS: [Tab, string][] = [
  ['overview', '① 전체 분석'],
  ['ledger', '② 누락·충돌'],
  ['plan', '전환 계획·Gradle'],
  ['jpa', 'XML → JPA'],
  ['functions', '공통 함수·패턴'],
  ['standards', '회사 표준'],
  ['patches', '③ 변경안'],
  ['verify', '④ 전후 검증'],
  ['export', '⑥ 내보내기'],
];

async function post<T = Any>(url: string, body: unknown): Promise<T> {
  const res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(json.error ?? `요청 실패 (${res.status})`), { status: res.status, hint: json.hint });
  return json.data as T;
}

function download(name: string, base64: string) {
  const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
  const url = URL.createObjectURL(new Blob([bytes], { type: 'application/zip' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  URL.revokeObjectURL(url);
}

const STATUS_TONE: Record<string, 'slate' | 'rose' | 'amber' | 'sky' | 'fuchsia'> = {
  READY: 'sky', REVIEW: 'amber', BLOCKED: 'rose', NEEDS_SCHEMA: 'fuchsia', possible: 'sky', blocked: 'rose', keep: 'slate',
  applied: 'sky', skipped: 'slate', draft: 'slate', 'needs-decision': 'amber', 통과: 'sky', 실패: 'rose', 미실행: 'slate', '환경 차단': 'amber', '부분 통과': 'amber',
  mapped: 'sky', candidate: 'amber', ambiguous: 'fuchsia', unmapped: 'rose', 'not-applicable': 'slate',
};

const VERIFY_KO: Record<string, string> = { 'not-run': '미실행', passed: '통과', mismatch: '실패', 'env-blocked': '환경 차단', partial: '부분 통과' };

function S({ v, title }: { v: string; title?: string }) {
  return <Tag tone={STATUS_TONE[v] ?? 'slate'} title={title}>{v}</Tag>;
}

function Card({ title, children, right }: { title: string; children: React.ReactNode; right?: React.ReactNode }) {
  return (
    <section className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
      <div className="mb-3 flex items-center gap-2">
        <h2 className="text-sm font-semibold text-slate-800">{title}</h2>
        <div className="ml-auto">{right}</div>
      </div>
      {children}
    </section>
  );
}

function Stat({ label, value, sub }: { label: string; value: React.ReactNode; sub?: string }) {
  return (
    <div className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2">
      <div className="text-xs text-slate-500">{label}</div>
      <div className="text-lg font-semibold text-slate-900">{value}</div>
      {sub && <div className="text-[11px] text-slate-500">{sub}</div>}
    </div>
  );
}

const btn = 'rounded-lg bg-slate-900 px-4 py-2 text-sm font-semibold text-white hover:bg-slate-700 disabled:cursor-wait disabled:opacity-60';
const btn2 = 'rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm text-slate-700 hover:bg-slate-50 disabled:opacity-50';
const input = 'min-w-0 flex-1 rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm';

export function MigrationWorkbench({ defaults }: { defaults: { legacy: string; target: string } }) {
  const [legacyRoot, setLegacy] = useState(defaults.legacy);
  const [targetRoot, setTarget] = useState(defaults.target);
  const [profileMode, setProfileMode] = useState<'baseline' | 'fixture' | 'custom'>('baseline');
  const [customProfile, setCustomProfile] = useState('');
  const [standardProfileId, setStandardProfileId] = useState('');
  const [run, setRun] = useState<Any>(null);
  const [tab, setTab] = useState<Tab>('overview');
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function act<T>(label: string, fn: () => Promise<T>): Promise<T | undefined> {
    setBusy(label);
    setError(null);
    try {
      return await fn();
    } catch (e) {
      const err = e as Error & { hint?: string };
      setError(`${err.message}${err.hint ? ` — ${err.hint}` : ''}`);
      return undefined;
    } finally {
      setBusy(null);
    }
  }

  async function analyze() {
    let profile: unknown = profileMode;
    if (profileMode === 'custom') {
      try {
        profile = JSON.parse(customProfile);
      } catch {
        setError('프로필 JSON 형식이 올바르지 않습니다.');
        return;
      }
    }
    const data = await act('전체 분석', () => post('/api/migration/plan', { legacyRoot, targetRoot: targetRoot.trim() || undefined, profile, standardProfileId: standardProfileId.trim() || undefined }));
    if (data) setRun(data.run);
  }

  return (
    <div className="space-y-5">
      <form className="space-y-3 rounded-xl border border-slate-200 bg-white p-4 shadow-sm" onSubmit={(e) => { e.preventDefault(); void analyze(); }}>
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
          <label className="w-28 shrink-0 text-sm font-medium text-slate-700">원본 폴더</label>
          <input className={input} value={legacyRoot} onChange={(e) => setLegacy(e.target.value)} placeholder="레거시 Spring·JEUS 프로젝트 (읽기 전용)" />
        </div>
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
          <label className="w-28 shrink-0 text-sm font-medium text-slate-700">기존 클라우드</label>
          <input className={input} value={targetRoot} onChange={(e) => setTarget(e.target.value)} placeholder="비우면 신규 프로젝트 초안 생성 (읽기 전용)" />
        </div>
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
          <label className="w-28 shrink-0 text-sm font-medium text-slate-700">대상 프로필</label>
          <select className="rounded-lg border border-slate-300 px-2 py-2 text-sm" value={profileMode} onChange={(e) => setProfileMode(e.target.value as never)}>
            <option value="baseline">기본안 (모든 버전 미정)</option>
            <option value="fixture">예제 프로필 (합성 시험 전용)</option>
            <option value="custom">직접 입력 (JSON)</option>
          </select>
          <input className={input} value={standardProfileId} onChange={(e) => setStandardProfileId(e.target.value)} placeholder="승인된 회사 표준 프로필 ID (없으면 비움 — 회사 표준 미등록)" />
          <button type="submit" className={btn} disabled={!!busy}>{busy === '전체 분석' ? '분석 중…' : '전체 분석'}</button>
        </div>
        {profileMode === 'custom' && (
          <textarea className="h-40 w-full rounded-lg border border-slate-300 p-2 font-mono text-xs" value={customProfile} onChange={(e) => setCustomProfile(e.target.value)} placeholder='{"schemaVersion":1,"profileId":"my","revision":1,"mode":"baseline","companyStandard":null,"target":{"javaRelease":21,"bootVersion":"3.3.5","gradleVersion":"8.10","dsl":"groovy","database":"mysql","basePackage":"com.example"},"defaults":{"repositoryExposure":"minimal","preferConstructorInjection":true,"generateLombok":false,"preservePublicContract":true,"allowAutomaticWrites":false},"ai":{"automatic":false}}' />
        )}
        <p className="text-xs text-slate-500">분석·생성·검증은 로컬 코드로 실행되며 AI 호출은 0회입니다. 원본·기존 대상·표준 폴더에는 쓰지 않고, 결과는 사용자 데이터 홈의 별도 폴더로 내보냅니다.</p>
      </form>

      {error && <div className="rounded-lg border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-700">{error}</div>}

      <div className="flex flex-wrap gap-1 border-b border-slate-200">
        {TABS.map(([id, label]) => (
          <button key={id} onClick={() => setTab(id)} className={`rounded-t-lg px-3 py-2 text-sm ${tab === id ? 'border border-b-white border-slate-200 bg-white font-semibold text-slate-900' : 'text-slate-500 hover:text-slate-800'}`}>
            {label}
          </button>
        ))}
      </div>

      {tab === 'jpa' ? (
        <JpaPanel />
      ) : !run ? (
        <div className="rounded-xl border border-dashed border-slate-300 bg-white p-8 text-center text-sm text-slate-500">[전체 분석]을 실행하면 결과가 표시됩니다. XML → JPA 탭은 파일만 올려서 바로 쓸 수 있습니다.</div>
      ) : tab === 'overview' ? (
        <Overview run={run} />
      ) : tab === 'ledger' ? (
        <LedgerPanel run={run} />
      ) : tab === 'plan' ? (
        <PlanPanel run={run} />
      ) : tab === 'functions' ? (
        <FunctionsPanel run={run} />
      ) : tab === 'standards' ? (
        <StandardsPanel run={run} act={act} onProfile={setStandardProfileId} />
      ) : tab === 'patches' ? (
        <PatchesPanel run={run} act={act} />
      ) : tab === 'verify' ? (
        <VerifyPanel run={run} act={act} onReport={(r) => setRun({ ...run, verification: r })} />
      ) : (
        <ExportPanel run={run} act={act} />
      )}
    </div>
  );
}

function Overview({ run }: { run: Any }) {
  const inv = run.inventory;
  const m = run.ledger.metrics;
  const kinds = useMemo(() => {
    const c: Record<string, number> = {};
    for (const i of inv.items) c[i.kind] = (c[i.kind] ?? 0) + 1;
    return Object.entries(c).sort((a, b) => b[1] - a[1]);
  }, [inv]);
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-2 md:grid-cols-4 lg:grid-cols-8">
        <Stat label="파일" value={inv.counts.files.total} sub={`분석 ${inv.counts.files.analyzed} · 제외 ${inv.counts.files.excluded} · 실패 ${inv.counts.files.failed}`} />
        <Stat label="업무 진입점" value={inv.counts.entrypoints} />
        <Stat label="SQL" value={inv.counts.sql} />
        <Stat label="설정 의존성" value={inv.counts.configDeps} />
        <Stat label="매핑률" value={m.features.mapping.text} />
        <Stat label="검증률" value={m.features.verification.text} />
        <Stat label="AI 호출" value="0회" />
        <Stat label="프로필" value={run.profile.mode === 'company' ? '회사 표준' : run.profile.mode === 'fixture' ? '예제' : '기본안'} sub={run.profile.companyStandard ? `${run.profile.companyStandard.standardId}@${run.profile.companyStandard.revision}` : '회사 표준 미등록'} />
      </div>
      <Card title="완료 판정">
        {inv.complete ? <p className="text-sm text-emerald-700">미분석 항목 없음</p> : (
          <div className="space-y-2 text-sm">
            <p className="font-medium text-rose-700">‘누락 없음’을 표시할 수 없습니다 — {inv.completeReasons.join(', ')}</p>
            <ul className="list-disc pl-5 text-slate-600">{inv.unanalyzed.map((u: Any) => <li key={u.file}><span className="font-mono">{u.file}</span> — {u.reason}</li>)}</ul>
          </div>
        )}
      </Card>
      <Card title="발견 항목 (종류별)">
        <div className="flex flex-wrap gap-2">{kinds.map(([k, n]) => <Tag key={k}>{k} {n}</Tag>)}</div>
      </Card>
      <Card title="비밀·제외 파일 (내용 미보관)">
        <ul className="text-sm text-slate-600">{inv.files.filter((f: Any) => f.status === 'excluded').map((f: Any) => <li key={f.path}><span className="font-mono">{f.path}</span> — {f.reason}</li>)}
          {inv.excludedDirs.map((d: Any) => <li key={d.path}><span className="font-mono">{d.path}/</span> — {d.reason} ({d.files}개)</li>)}</ul>
      </Card>
    </div>
  );
}

function LedgerPanel({ run }: { run: Any }) {
  const [filter, setFilter] = useState<'all' | 'missing' | 'unverified' | 'conflict'>('missing');
  const rows = run.ledger.entries.filter((e: Any) => filter === 'all' || (filter === 'missing' ? e.mapping !== 'mapped' && e.mapping !== 'not-applicable' : filter === 'unverified' ? e.verification !== 'passed' : e.mapping === 'ambiguous' || e.conversion === 'conflict'));
  const m = run.ledger.metrics;
  return (
    <div className="space-y-4">
      <Card title="지표 (분모 포함)" right={<span className="text-xs text-slate-500">누락 없음: {m.noMissing ? '예' : `아니오 — ${m.noMissingBlockedBy.join(', ')}`}</span>}>
        <div className="grid grid-cols-2 gap-2 md:grid-cols-5">
          <Stat label="기능 매핑" value={m.features.mapping.text} />
          <Stat label="검증 통과" value={m.features.verification.text} />
          <Stat label="처리 결정" value={m.features.decided.text} />
          <Stat label="파일 분석" value={m.files.analyzed.text} />
          <Stat label="미해결 동적 호출" value={m.unresolvedDynamic} />
        </div>
      </Card>
      <Card title="이관 대장" right={
        <div className="flex gap-1">{(['missing', 'conflict', 'unverified', 'all'] as const).map((f) => <button key={f} className={`${btn2} ${filter === f ? 'bg-slate-100 font-semibold' : ''}`} onClick={() => setFilter(f)}>{{ missing: '누락만', conflict: '모호·충돌', unverified: '미검증', all: '전체' }[f]}</button>)}</div>
      }>
        <div className="max-h-[520px] overflow-auto">
          <table className="w-full text-left text-xs">
            <thead className="sticky top-0 bg-slate-50 text-slate-500"><tr><th className="p-2">항목</th><th>원본</th><th>대상</th><th>근거</th><th>결정</th><th>코드</th><th>검증</th></tr></thead>
            <tbody>{rows.map((e: Any) => (
              <tr key={e.stableId} className="border-t border-slate-100 align-top">
                <td className="p-2"><Tag>{e.kind}</Tag> <span className="font-mono">{e.symbol}</span></td>
                <td className="font-mono text-slate-500">{e.file}:{e.line}</td>
                <td><S v={e.mapping} /> {e.targetRefs.map((r: Any) => <div key={r.path} className="font-mono text-slate-500">{r.path}</div>)}</td>
                <td className="text-slate-600">{e.mappingReason}</td>
                <td>{e.decision}</td><td>{e.conversion}</td><td><S v={VERIFY_KO[e.verification] ?? e.verification} /></td>
              </tr>))}</tbody>
          </table>
        </div>
      </Card>
      <Card title="대상에만 있는 기능 (독립 목록)">
        <ul className="text-sm">{run.ledger.targetOnly.length ? run.ledger.targetOnly.map((t: Any) => <li key={t.symbol} className="font-mono">{t.symbol} — {t.file}</li>) : <li className="text-slate-500">없음</li>}</ul>
      </Card>
    </div>
  );
}

function PlanPanel({ run }: { run: Any }) {
  const p = run.springPlan;
  return (
    <div className="space-y-4">
      <Card title="Spring·JEUS 전환 계획">
        <ul className="space-y-2 text-sm">{p.items.map((i: Any) => (
          <li key={i.id} className="rounded-lg border border-slate-100 p-2">
            <div className="flex items-center gap-2"><S v={i.status} /><span className="font-medium">{i.title}</span></div>
            <div className="mt-1 text-slate-600">{i.proposal}</div>
            <div className="mt-1 text-xs text-slate-500">확인: {i.checks.join(' · ')} · 근거 {i.evidence.slice(0, 3).join(', ')}</div>
          </li>))}</ul>
      </Card>
      <Card title="javax → jakarta (Java SE 패키지는 유지)">
        <table className="w-full text-xs"><tbody>{p.jakarta.map((j: Any, k: number) => <tr key={k} className="border-t border-slate-100"><td className="p-1 font-mono">{j.from}</td><td className="font-mono">{j.to ?? '—'}</td><td><Tag tone={j.status === 'propose' ? 'sky' : j.status === 'keep-se' ? 'slate' : 'amber'}>{j.status}</Tag></td><td className="text-slate-500">{j.reason}</td></tr>)}</tbody></table>
      </Card>
      <Card title={`Gradle 프로젝트 ${run.gradle.draft ? '초안' : '검토본'} · 대상 빌드 ${run.gradle.buildable}`}>
        <ul className="mb-2 list-disc pl-5 text-sm text-amber-800">{run.gradle.draftReasons.map((r: string) => <li key={r}>{r}</li>)}</ul>
        <div className="text-xs text-slate-500">생성 파일: {run.gradle.files.map((f: Any) => f.path).join(', ')}</div>
        <table className="mt-2 w-full text-xs"><thead className="text-slate-500"><tr><th className="text-left">원본</th><th className="text-left">범위</th><th className="text-left">대상</th><th className="text-left">상태</th><th className="text-left">비고</th></tr></thead>
          <tbody>{run.gradle.dependencies.map((d: Any, k: number) => <tr key={k} className="border-t border-slate-100"><td className="font-mono">{d.source}</td><td>{d.sourceScope}</td><td className="font-mono">{d.targetConfiguration ? `${d.targetConfiguration} ${d.target}` : '—'}</td><td><Tag tone={d.status === 'blocked' ? 'rose' : d.status === 'mapped' ? 'sky' : 'amber'}>{d.status}</Tag></td><td className="text-slate-500">{d.note}</td></tr>)}</tbody></table>
      </Card>
      <Card title="회사에서 결정할 사항">
        <ul className="list-disc pl-5 text-sm">{p.decisions.map((d: string) => <li key={d}>{d}</li>)}</ul>
      </Card>
    </div>
  );
}

function FunctionsPanel({ run }: { run: Any }) {
  const f = run.functions;
  return (
    <div className="space-y-4">
      <Card title="공통 함수 후보 (반례로 계약 대조)">
        <ul className="space-y-2 text-sm">{f.candidates.map((c: Any) => (
          <li key={c.id} className="rounded-lg border border-slate-100 p-2">
            <div className="flex flex-wrap items-center gap-2"><S v={c.status} /><Tag>{c.kind}</Tag><span className="font-mono text-xs">{c.from.join(', ')}</span><span>→ {c.to}</span>{c.requiresJava ? <Tag>Java {c.requiresJava}+</Tag> : null}</div>
            <div className="mt-1 text-xs text-slate-600">{c.reasons.join(' · ')}</div>
            {c.counterexamples.length > 0 && <div className="mt-1 text-xs text-rose-700">반례: {c.counterexamples.map((x: Any) => `${x.input} → ${x.expected} ≠ ${x.actual}`).join(' / ')}</div>}
          </li>))}</ul>
        <p className="mt-2 text-xs text-slate-500">{f.unsupportedNotes.join(' · ')}</p>
      </Card>
      <Card title="Spring 패턴 관찰 (승인 전 추천 근거)">
        <table className="w-full text-sm"><tbody>{run.patterns.observations.map((o: Any) => <tr key={o.id} className="border-t border-slate-100"><td className="p-1">{o.title}</td><td>{o.text}</td><td className="text-xs text-slate-500">{o.exceptions.slice(0, 3).join(', ')}</td></tr>)}</tbody></table>
      </Card>
      <Card title="자동 변환을 막는 위험">
        <ul className="text-sm">{run.patterns.risks.length ? run.patterns.risks.map((r: Any) => <li key={r.id}><Tag tone="rose">{r.kind}</Tag> {r.message} <span className="text-xs text-slate-500">→ 차단: {r.blocks}</span></li>) : <li className="text-slate-500">없음</li>}</ul>
      </Card>
    </div>
  );
}

function StandardsPanel({ run, act, onProfile }: { run: Any; act: <T>(l: string, f: () => Promise<T>) => Promise<T | undefined>; onProfile: (id: string) => void }) {
  const [standardId, setStandardId] = useState('standard-a');
  const [root, setRoot] = useState('');
  const [disc, setDisc] = useState<Any>(null);
  const [profileId, setProfileId] = useState('company-standard');
  const [rev, setRev] = useState<Any>(null);
  const [approver, setApprover] = useState('');
  const [reason, setReason] = useState('');
  async function refresh(id = profileId) {
    const res = await fetch(`/api/migration/standards/review?profileId=${encodeURIComponent(id)}`);
    const j = await res.json();
    setRev(j.data);
  }
  async function discover() {
    const d = await act('표준 관찰', () => post('/api/migration/standards/discover', root.trim() ? { root, runId: run.runId } : { standardId, runId: run.runId }));
    if (d) {
      setDisc(d.discovery);
      await refresh();
    }
  }
  async function review(c: Any, decision: string) {
    const r = await act('표준 검토', () => post('/api/migration/standards/review', { profileId, expectedRevision: rev?.current?.revision ?? 0, standardId: disc.standardId, candidateId: c.candidateId, decision, scope: ['*'], approver: approver.trim() || null, reason }));
    if (r) await refresh();
  }
  return (
    <div className="space-y-4">
      <Card title="표준 등록·관찰 (읽기 전용 · 승인 전에는 추천만)">
        <div className="flex flex-col gap-2 sm:flex-row">
          <select className="rounded-lg border border-slate-300 px-2 py-2 text-sm" value={standardId} onChange={(e) => setStandardId(e.target.value)}>
            <option value="standard-a">가상 표준 A (fixture)</option>
            <option value="standard-b">가상 표준 B — 개정본 (fixture)</option>
          </select>
          <input className={input} value={root} onChange={(e) => setRoot(e.target.value)} placeholder="또는 회사 표준 프로젝트 폴더 경로 (입력 시 우선)" />
          <button className={btn} onClick={() => void discover()}>관찰</button>
        </div>
      </Card>
      {disc && (
        <Card title={`후보 — ${disc.label}`} right={<span className="text-xs text-slate-500">표준 해시 {disc.manifestHash.slice(0, 12)}</span>}>
          <div className="mb-2 flex flex-col gap-2 sm:flex-row">
            <input className={input} value={profileId} onChange={(e) => setProfileId(e.target.value)} placeholder="표준 프로필 ID" />
            <input className={input} value={approver} onChange={(e) => setApprover(e.target.value)} placeholder="승인자 (비우면 로컬 실험본)" />
            <input className={input} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="검토 사유 (필수)" />
          </div>
          <ul className="space-y-2 text-sm">{disc.candidates.map((c: Any) => (
            <li key={c.candidateId} className="rounded-lg border border-slate-100 p-2">
              <div className="flex flex-wrap items-center gap-2"><S v={c.status} /><Tag>{c.kind}</Tag><span className="font-mono text-xs">{c.symbol}</span>{c.replacement && <span className="text-xs text-slate-500">← {c.replacement.from}</span>}</div>
              <div className="text-xs text-slate-600">{c.evidence.join(' · ')}</div>
              {c.counterexamples.length > 0 && <div className="text-xs text-rose-700">반례: {c.counterexamples.map((x: Any) => `${x.input}: ${x.expected}≠${x.actual}`).join(' / ')}</div>}
              <div className="mt-1 flex gap-1">
                <button className={btn2} disabled={c.status === 'blocked' || c.kind === 'signature-only' || !reason.trim()} onClick={() => void review(c, 'approve')}>승인</button>
                <button className={btn2} disabled={!reason.trim()} onClick={() => void review(c, 'exception')}>이번만 제외</button>
                <button className={btn2} disabled={!reason.trim()} onClick={() => void review(c, 'reject')}>거절</button>
              </div>
            </li>))}</ul>
          {disc.rejected.length > 0 && <p className="mt-2 text-xs text-rose-700">거절된 파일: {disc.rejected.map((r: Any) => `${r.file} (${r.reason})`).join(', ')}</p>}
        </Card>
      )}
      {rev && (
        <Card title={`표준 프로필 ${rev.profileId} · 개정 ${rev.revisions.join(', ') || '없음'}`} right={rev.current && <button className={btn2} onClick={() => onProfile(rev.profileId)}>이 프로필로 다시 분석</button>}>
          {rev.current ? (
            <div className="space-y-1 text-sm">
              <div>현재 개정 {rev.current.revision} — 회사 승인 {rev.current.approvals.length}건 · 로컬 실험 {rev.current.experiments.length}건 · 적용 {rev.effective.length}건</div>
              {rev.current.conflicts.map((c: Any) => <div key={c.key} className="text-rose-700">충돌 보류: {c.reason}</div>)}
              <div className="flex gap-1">{rev.revisions.filter((n: number) => n !== rev.current.revision).map((n: number) => <button key={n} className={btn2} onClick={() => void act('복원', () => post('/api/migration/standards/review', { action: 'restore', profileId: rev.profileId, revision: n, expectedRevision: rev.current.revision })).then(() => refresh())}>개정 {n} 복원</button>)}</div>
            </div>
          ) : <p className="text-sm text-slate-500">아직 승인 이력이 없습니다 (회사 표준 미등록).</p>}
        </Card>
      )}
    </div>
  );
}

function PatchesPanel({ run, act }: { run: Any; act: <T>(l: string, f: () => Promise<T>) => Promise<T | undefined> }) {
  const [preview, setPreview] = useState<Any>(null);
  const [sel, setSel] = useState<string | null>(null);
  const groups = ['01-compatibility', '02-modernize', '03-company'];
  return (
    <div className="space-y-4">
      <Card title="변경안 (원본은 그대로 — 작업 사본 diff)" right={<button className={btn2} onClick={() => void act('미리보기', () => post('/api/migration/preview', { runId: run.runId })).then((d) => d && setPreview(d))}>미리보기 불러오기</button>}>
        <div className="grid gap-2 md:grid-cols-3">{groups.map((g) => (
          <Stat key={g} label={g} value={`${run.recipes.records.filter((r: Any) => r.group === g && r.outcome === 'applied').length} 적용`} sub={`차단 ${run.recipes.records.filter((r: Any) => r.group === g && r.outcome === 'blocked').length}${g === '03-company' && !run.profile.companyStandard ? ' · 회사 표준 미승인' : ''}`} />))}</div>
        <ul className="mt-3 space-y-1 text-xs">{run.recipes.records.map((r: Any) => <li key={r.candidateId}><S v={r.outcome} /> <Tag>{r.group}</Tag> {r.recipe} <span className="font-mono">{r.file}:{r.sourceRange.start}</span> {r.blockedBy.length > 0 && <span className="text-rose-700">— {r.blockedBy.join('; ')}</span>}</li>)}</ul>
      </Card>
      {preview && (
        <Card title="diff · 생성 파일">
          <div className="flex flex-wrap gap-1">{[...preview.patches.map((p: Any) => `${p.group}:${p.file}`), ...preview.generated.map((g: Any) => g.path)].map((k: string) => <button key={k} className={`${btn2} text-xs ${sel === k ? 'bg-slate-100 font-semibold' : ''}`} onClick={() => setSel(k)}>{k.split('/').pop()}</button>)}</div>
          {sel && <pre className="mt-2 max-h-[480px] overflow-auto rounded-lg bg-slate-900 p-3 text-xs text-slate-100">{preview.patches.find((p: Any) => `${p.group}:${p.file}` === sel)?.diff ?? preview.generated.find((g: Any) => g.path === sel)?.content}</pre>}
        </Card>
      )}
    </div>
  );
}

const SAMPLE_OBS = JSON.stringify({
  baseline: [{ caseId: 'member-byNo#없음', origin: 'approved-sample', http: { status: 200, body: null } }],
  target: [{ caseId: 'member-byNo#없음', origin: 'target-execution', http: { status: 200, body: null } }],
}, null, 2);

function VerifyPanel({ run, act, onReport }: { run: Any; act: <T>(l: string, f: () => Promise<T>) => Promise<T | undefined>; onReport: (r: Any) => void }) {
  const [obs, setObs] = useState(SAMPLE_OBS);
  const v = run.verification;
  return (
    <div className="space-y-4">
      <Card title={`검증 단계 · 동작 동일성: ${v.equivalence}`}>
        <table className="w-full text-sm"><tbody>{v.stages.map((s: Any) => <tr key={s.id} className="border-t border-slate-100"><td className="p-1 font-mono">{s.id}</td><td>{s.label}</td><td><S v={s.status} /></td><td className="text-xs text-slate-500">{s.reason}</td></tr>)}</tbody></table>
        <p className="mt-2 text-xs text-slate-500">빌드·기동은 이 도구가 실행하지 않습니다. 승인된 작업 사본에서 실행한 결과·관측값만 기록합니다. 생성기가 만든 기대값은 원본 동일성 증거가 아닙니다.</p>
      </Card>
      <Card title="관측값 비교 (원본 기대 결과 ↔ 대상 결과)" right={<button className={btn2} onClick={() => { let parsed: unknown; try { parsed = JSON.parse(obs); } catch { return; } void act('검증', () => post('/api/migration/verify', { runId: run.runId, kind: 'observations', observations: parsed })).then((d) => d && onReport(d.report)); }}>비교 실행</button>}>
        <textarea className="h-48 w-full rounded-lg border border-slate-300 p-2 font-mono text-xs" value={obs} onChange={(e) => setObs(e.target.value)} />
        <ul className="mt-2 text-sm">{v.cases.map((c: Any) => <li key={c.caseId}><S v={c.status === '통과' ? '통과' : c.status === '불일치' ? '실패' : '미실행'} /> {c.caseId} <span className="text-xs text-slate-500">({c.evidenceLevel}) {c.note ?? ''} {c.differences.map((d: Any) => `${d.path}: ${JSON.stringify(d.baseline)} → ${JSON.stringify(d.target)}`).join('; ')} {(c.warnings ?? []).join(' ')}</span></li>)}</ul>
      </Card>
    </div>
  );
}

function ExportPanel({ run, act }: { run: Any; act: <T>(l: string, f: () => Promise<T>) => Promise<T | undefined> }) {
  const [out, setOut] = useState<Any>(null);
  return (
    <Card title="내보내기 — migration-runs/{runId}/ + ZIP" right={<button className={btn} onClick={() => void act('내보내기', () => post('/api/migration/export', { runId: run.runId, inputHash: run.inputHash })).then((d) => { if (d) { setOut(d); download(`migration-${run.runId}.zip`, d.zipBase64); } })}>ZIP 내보내기</button>}>
      <p className="text-sm text-slate-600">실행 ID {run.runId} · 입력 해시 {run.inputHash}. 분석 이후 원본·대상·표준이 바뀌었으면 거절(409)하고 다시 분석을 안내합니다.</p>
      {out && (
        <div className="mt-2 space-y-1 text-sm">
          <div>저장 위치: <span className="font-mono">{out.dir}</span></div>
          <div>입력 불변 확인: 원본 {String(out.invariance.legacy)} · 대상 {String(out.invariance.target)} · 표준 {JSON.stringify(out.invariance.standards)}</div>
          <details><summary className="cursor-pointer text-slate-600">파일 {out.files.length}개</summary><ul className="font-mono text-xs">{out.files.map((f: string) => <li key={f}>{f}</li>)}</ul></details>
        </div>
      )}
    </Card>
  );
}

// ── Phase 4: XML → JPA (파일만 올려서 사용) ───────────────────────
function JpaPanel() {
  const [files, setFiles] = useState<{ name: string; content: string; role: string }[]>([]);
  const [analysis, setAnalysis] = useState<Any>(null);
  const [stored, setStored] = useState<Any>(null);
  const [basePackage, setBasePackage] = useState('com.example.customer');
  const [jpaPackage, setJpaPackage] = useState<'jakarta' | 'javax' | ''>('jakarta');
  const [exposure, setExposure] = useState<'minimal' | 'crud'>('minimal');
  const [sel, setSel] = useState<string | null>(null);
  const [chosen, setChosen] = useState<Set<string>>(new Set());
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  async function addFiles(list: FileList | null) {
    if (!list) return;
    const read = await Promise.all([...list].map(async (f) => ({ name: f.name, content: await f.text(), role: 'auto' })));
    setFiles((prev) => [...prev.filter((p) => !read.some((r) => r.name === p.name)), ...read]);
  }
  async function run<T>(fn: () => Promise<T>) {
    setBusy(true);
    setErr(null);
    try {
      return await fn();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  const plan = stored?.plan;
  return (
    <div className="space-y-4">
      <Card title="[XML 파일 추가] → [분석] → [테이블 구조 확인] → [JPA 미리보기] → [선택한 Java 파일 내보내기]">
        <input type="file" multiple accept=".xml,.sql,.java" onChange={(e) => void addFiles(e.target.files)} className="text-sm" />
        <ul className="mt-2 space-y-1 text-sm">{files.map((f) => (
          <li key={f.name} className="flex items-center gap-2"><span className="font-mono">{f.name}</span>
            <select className="rounded border border-slate-300 text-xs" value={f.role} onChange={(e) => setFiles(files.map((x) => (x.name === f.name ? { ...x, role: e.target.value } : x)))}>
              <option value="auto">자동</option><option value="mapper">Mapper XML</option><option value="targetDdl">대상 DDL</option><option value="sourceDdl">원본 DDL</option><option value="java">Java</option>
            </select>
            <button className="text-xs text-rose-600" onClick={() => setFiles(files.filter((x) => x.name !== f.name))}>삭제</button></li>))}</ul>
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <button className={btn} disabled={busy || !files.length} onClick={() => void run(async () => setAnalysis(await post('/api/jpa/analyze', { files })))}>분석</button>
          <button className={btn2} disabled={busy} onClick={() => void run(async () => setAnalysis(await post('/api/jpa/analyze', { fromScan: true, files: files.filter((f) => !f.name.endsWith('.xml')) })))}>최근 스캔 결과로 분석</button>
        </div>
        {err && <p className="mt-2 text-sm text-rose-700">{err}</p>}
      </Card>
      {analysis && (
        <Card title={`분석 ${analysis.analysisId} · SQL ${analysis.statements}개`}>
          <ul className="text-sm">{analysis.files.map((f: Any) => <li key={f.name}><S v={f.status === 'ok' ? 'READY' : f.status === 'error' ? 'BLOCKED' : 'skipped'} /> <span className="font-mono">{f.name}</span> {f.role} {f.message ?? ''}</li>)}</ul>
          {analysis.warnings.length > 0 && <ul className="mt-1 text-xs text-amber-800">{analysis.warnings.map((w: string) => <li key={w}>{w}</li>)}</ul>}
          <div className="mt-3 flex flex-wrap items-center gap-2 text-sm">
            <input className={input} value={basePackage} onChange={(e) => setBasePackage(e.target.value)} placeholder="대상 패키지" />
            <select className="rounded-lg border border-slate-300 px-2 py-2" value={jpaPackage} onChange={(e) => setJpaPackage(e.target.value as never)}><option value="jakarta">jakarta</option><option value="javax">javax</option><option value="">미정</option></select>
            <select className="rounded-lg border border-slate-300 px-2 py-2" value={exposure} onChange={(e) => setExposure(e.target.value as never)}><option value="minimal">Repository (필요 메서드만)</option><option value="crud">CrudRepository</option></select>
            <button className={btn} disabled={busy} onClick={() => void run(async () => { const s = await post('/api/jpa/plan', { analysisId: analysis.analysisId, target: { basePackage, jpaPackage: jpaPackage || null, repositoryExposure: exposure } }); setStored(s); setChosen(new Set(s.files.map((f: Any) => f.id))); })}>JPA 미리보기</button>
          </div>
        </Card>
      )}
      {plan && (
        <>
          <div className="grid grid-cols-2 gap-2 md:grid-cols-6">
            <Stat label="SQL" value={plan.summary.sql} /><Stat label="자동 생성" value={plan.summary.auto} /><Stat label="검토" value={plan.summary.review + plan.summary.blocked} />
            <Stat label="엔티티" value={plan.summary.entities} /><Stat label="저장소" value={plan.summary.repositories} /><Stat label="AI 호출" value="0회" />
          </div>
          <Card title="SQL 별 판정">
            <table className="w-full text-xs"><thead className="text-slate-500"><tr><th className="text-left">SQL</th><th className="text-left">구조</th><th className="text-left">결과</th><th className="text-left">생성 위치</th><th className="text-left">사유</th></tr></thead>
              <tbody>{plan.methods.map((m: Any) => <tr key={m.uid} className="border-t border-slate-100 align-top"><td className="p-1 font-mono">{m.sqlId}<div className="text-slate-400">{m.file}:{m.line}</div></td><td>{m.category}</td><td><S v={m.status} /></td><td className="font-mono">{m.repositoryClass ? `${m.repositoryClass}.${m.methodName}` : '—'}{m.reserved ? ' (상속 — 선언 안 함)' : ''}</td><td className="text-slate-600">{m.reasons.map((r: Any) => `${r.code}: ${r.message}`).join(' / ')}</td></tr>)}</tbody></table>
          </Card>
          <Card title="생성 파일 미리보기" right={<button className={btn} disabled={busy} onClick={() => void run(async () => { const d = await post('/api/jpa/export', { planId: plan.planId, inputHash: plan.inputHash, fileIds: [...chosen] }); download('jpa-export.zip', d.zipBase64); })}>선택한 파일 ZIP 내보내기</button>}>
            <div className="flex flex-wrap gap-2">{stored.files.map((f: Any) => (
              <label key={f.id} className="flex items-center gap-1 text-xs"><input type="checkbox" checked={chosen.has(f.id)} onChange={(e) => { const n = new Set(chosen); if (e.target.checked) n.add(f.id); else n.delete(f.id); setChosen(n); }} />
                <button className="font-mono underline-offset-2 hover:underline" onClick={() => setSel(f.id)}>{f.path.split('/').pop()}</button></label>))}</div>
            {sel && <pre className="mt-2 max-h-[480px] overflow-auto rounded-lg bg-slate-900 p-3 text-xs text-slate-100">{stored.files.find((f: Any) => f.id === sel)?.content}</pre>}
            <p className="mt-2 text-xs text-slate-500">필요한 Entity·키 클래스는 자동 포함됩니다. 입력이 바뀐 뒤 예전 계획으로 내보내면 거절(409)합니다. 대상 빌드·DB 대조는 미실행으로 표시됩니다.</p>
          </Card>
        </>
      )}
    </div>
  );
}
