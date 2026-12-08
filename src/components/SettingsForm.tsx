'use client';

import { useCallback, useEffect, useState } from 'react';
import type { ConnectionTestResult } from '@/lib/llm';
import type { ConnectionStatus } from '@/lib/settings/status';
import type { PublicSettings } from '@/lib/settings/store';
import type { MonthlySummary, UsageEntry } from '@/lib/settings/usage';
import { LocalTime } from './LocalTime';

interface Snapshot {
  settings: PublicSettings;
  status: ConnectionStatus;
  usage: MonthlySummary;
  paths: { dataDir: string; workspace: string; reports: string };
}

const fmt = (n: number) => n.toLocaleString('ko-KR');
const SRC_LABEL = { personal: '개인 설정', env: '환경변수', default: '기본값' } as const;
const STATUS_LABEL = { success: '성공', aborted: '중단', failed: '실패' } as const;

const inputCls = 'w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-sky-500 focus:outline-none focus:ring-2 focus:ring-sky-100 disabled:bg-slate-50 disabled:text-slate-400';

function Field({ label, hint, source, children }: { label: string; hint?: string; source?: keyof typeof SRC_LABEL; children: React.ReactNode }) {
  return (
    <label className="block">
      <span className="mb-1 flex items-center gap-2 text-sm font-medium text-slate-700">
        {label}
        {source && source !== 'personal' && <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-normal text-slate-500">현재 {SRC_LABEL[source]} 적용 중</span>}
      </span>
      {children}
      {hint && <span className="mt-1 block text-xs text-slate-500">{hint}</span>}
    </label>
  );
}

export function SettingsForm() {
  const [snap, setSnap] = useState<Snapshot | null>(null);
  const [recent, setRecent] = useState<UsageEntry[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [provider, setProvider] = useState<'none' | 'mcp' | 'ollama'>('none');
  const [mode, setMode] = useState<'mock' | 'live'>('mock');
  const [url, setUrl] = useState('');
  const [userId, setUserId] = useState('');
  const [token, setToken] = useState('');
  const [clearToken, setClearToken] = useState(false);
  const [budget, setBudget] = useState('');
  const [ollamaUrl, setOllamaUrl] = useState('');
  const [ollamaModel, setOllamaModel] = useState('');

  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [msg, setMsg] = useState<{ tone: 'ok' | 'err'; text: string } | null>(null);
  const [test, setTest] = useState<ConnectionTestResult | null>(null);
  const [copied, setCopied] = useState(false);

  const apply = useCallback((s: Snapshot) => {
    setSnap(s);
    setProvider(s.settings.llmProvider);
    setMode(s.settings.mcpMode);
    setUrl(s.settings.mcpUrl);
    setUserId(s.settings.mcpUserId);
    setBudget(s.settings.monthlyTokenBudget ? String(s.settings.monthlyTokenBudget) : '');
    setOllamaUrl(s.settings.ollamaUrl);
    setOllamaModel(s.settings.ollamaModel);
    setToken('');
    setClearToken(false);
  }, []);

  const loadUsage = useCallback(async () => {
    try {
      const j = await (await fetch('/api/usage', { cache: 'no-store' })).json();
      setRecent(j.recent ?? []);
      setSnap((p) => (p ? { ...p, usage: j.summary } : p));
    } catch {
      /* 무시 */
    }
  }, []);

  useEffect(() => {
    fetch('/api/settings', { cache: 'no-store' })
      .then((r) => r.json())
      .then((s: Snapshot) => apply(s))
      .catch(() => setLoadError('설정을 불러오지 못했습니다. 앱이 실행 중인지 확인해 주세요.'));
    void loadUsage();
  }, [apply, loadUsage]);

  const body = () => ({
    llmProvider: provider,
    mcpMode: mode,
    mcpUrl: url === snap?.settings.mcpUrlDefault ? '' : url,
    mcpUserId: userId,
    mcpToken: token,
    ollamaUrl,
    ollamaModel,
  });

  async function save() {
    setSaving(true);
    setMsg(null);
    try {
      const res = await fetch('/api/settings', {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ ...body(), clearToken, monthlyTokenBudget: budget.trim() === '' ? null : Number(budget.replace(/,/g, '')) }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error ?? '저장에 실패했습니다.');
      apply(json);
      setMsg({ tone: 'ok', text: '저장했습니다. 토큰은 이 PC 의 사용자 데이터 폴더에만 저장됩니다.' });
      window.dispatchEvent(new Event('lm:status-changed'));
    } catch (e) {
      setMsg({ tone: 'err', text: (e as Error).message });
    } finally {
      setSaving(false);
    }
  }

  async function runTest() {
    setTesting(true);
    setTest(null);
    try {
      const res = await fetch('/api/mcp/test', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body()) });
      setTest(await res.json());
    } catch {
      setTest({ ok: false, message: '서버와 통신하지 못했습니다.', elapsedMs: 0 });
    } finally {
      setTesting(false);
    }
  }

  async function resetUsage() {
    if (!window.confirm('이번 달을 포함한 모든 사용 기록을 삭제합니다. 계속할까요?')) return;
    const j = await (await fetch('/api/usage', { method: 'DELETE' })).json();
    setRecent(j.recent ?? []);
    setSnap((p) => (p ? { ...p, usage: j.summary } : p));
    window.dispatchEvent(new Event('lm:status-changed'));
  }

  async function openFolder(target: 'data' | 'reports') {
    await fetch('/api/open-folder', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ target }) });
  }

  async function copyPath(p: string) {
    try {
      await navigator.clipboard.writeText(p);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      /* 무시 */
    }
  }

  if (loadError) return <div className="rounded-lg border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-700">{loadError}</div>;
  if (!snap) return <div className="py-10 text-center text-slate-400">불러오는 중…</div>;

  const s = snap.settings;
  const u = snap.usage;
  const barColor = u.level === 'over' ? 'bg-rose-500' : u.level === 'warn' ? 'bg-amber-500' : 'bg-emerald-500';

  return (
    <div className="mx-auto max-w-3xl space-y-4">
      <h1 className="text-xl font-bold text-slate-900">개인 연동 설정</h1>

      <section className="space-y-4 rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-semibold text-slate-800">내 사내 MCP 계정 · 토큰</h2>
          <span className="text-xs text-slate-500">현재: {snap.status.label}</span>
        </div>

        <Field label="AI 연결 방식" hint="연결하지 않아도 정적 분석과 [분석 프롬프트 복사]는 모두 사용할 수 있습니다." source={s.sources.llmProvider}>
          <select value={provider} onChange={(e) => setProvider(e.target.value as typeof provider)} className={inputCls}>
            <option value="none">연결 안 함 (정적 분석 전용)</option>
            <option value="mcp">사내 MCP</option>
            <option value="ollama">Ollama (로컬 LLM)</option>
          </select>
        </Field>

        {provider === 'mcp' && (
          <>
            <Field label="MCP 모드" hint="Mock 은 사내망 없이 화면·연결 테스트·설계서 생성 흐름을 확인하는 모드이며 AI 분석이 아닌 예시 결과를 돌려줍니다." source={s.sources.mcpMode}>
              <div className="flex gap-4 text-sm">
                {(['mock', 'live'] as const).map((m) => (
                  <label key={m} className="flex items-center gap-1.5">
                    <input type="radio" name="mode" checked={mode === m} onChange={() => setMode(m)} />
                    {m === 'mock' ? 'Mock (연습)' : 'Live (사내 MCP 접속)'}
                  </label>
                ))}
              </div>
            </Field>
            <Field label="사내 MCP URL" hint={`비워 두면 배포판 기본값(${s.mcpUrlDefault})을 사용합니다.`} source={s.sources.mcpUrl}>
              <input value={url} onChange={(e) => setUrl(e.target.value)} placeholder={s.mcpUrlDefault} className={`${inputCls} font-mono`} spellCheck={false} disabled={mode === 'mock'} />
            </Field>
            <Field label="사번 / 계정 (선택)" hint="사내 MCP 헤더·인자에 필요한 경우에만 입력합니다." source={s.sources.mcpUserId}>
              <input value={userId} onChange={(e) => setUserId(e.target.value)} className={inputCls} autoComplete="off" disabled={mode === 'mock'} />
            </Field>
            <Field
              label="개인 MCP 토큰"
              hint={s.hasToken ? '저장된 토큰이 있습니다. 변경하려면 새 값을 입력하고 비워 두면 유지됩니다. 화면에는 원문을 표시하지 않습니다.' : '사내 포털에서 발급받은 본인 토큰을 붙여넣어 주세요. 이 PC 사용자 폴더에만 저장됩니다.'}
              source={s.sources.mcpToken}
            >
              <div className="flex items-center gap-2">
                <input
                  type="password"
                  value={token}
                  onChange={(e) => setToken(e.target.value)}
                  placeholder={s.hasToken ? s.tokenMasked : '토큰 입력'}
                  className={`${inputCls} font-mono`}
                  autoComplete="new-password"
                  spellCheck={false}
                  disabled={mode === 'mock' || clearToken}
                />
                {s.hasToken && (
                  <label className="flex shrink-0 items-center gap-1.5 text-xs text-slate-600">
                    <input type="checkbox" checked={clearToken} onChange={(e) => setClearToken(e.target.checked)} />
                    삭제
                  </label>
                )}
              </div>
            </Field>
          </>
        )}

        {provider === 'ollama' && (
          <>
            <Field label="Ollama URL">
              <input value={ollamaUrl} onChange={(e) => setOllamaUrl(e.target.value)} className={`${inputCls} font-mono`} spellCheck={false} />
            </Field>
            <Field label="모델 이름">
              <input value={ollamaModel} onChange={(e) => setOllamaModel(e.target.value)} className={`${inputCls} font-mono`} spellCheck={false} />
            </Field>
          </>
        )}

        <Field label="월간 토큰 알림 한도 (선택)" hint="이번 달 예상 사용량이 80% / 100% 에 도달하면 생성 전에 확인 경고를 표시합니다. 예) 500000" source={s.sources.monthlyTokenBudget}>
          <input value={budget} onChange={(e) => setBudget(e.target.value)} inputMode="numeric" placeholder="미설정" className={inputCls} />
        </Field>

        <div className="flex flex-wrap items-center gap-2 pt-1">
          <button onClick={() => void save()} disabled={saving} className="rounded-lg bg-slate-900 px-4 py-2 text-sm font-semibold text-white hover:bg-slate-700 disabled:opacity-60">
            {saving ? '저장 중…' : '저장'}
          </button>
          <button onClick={() => void runTest()} disabled={testing || provider === 'none'} className="rounded-lg border border-slate-300 px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:text-slate-400">
            {testing ? '테스트 중…' : '연결 테스트'}
          </button>
          <span className="text-xs text-slate-400">연결 테스트는 저장하기 전의 입력값으로 점검합니다.</span>
        </div>
        {msg && <p className={`text-sm ${msg.tone === 'ok' ? 'text-emerald-700' : 'text-rose-700'}`}>{msg.text}</p>}
        {test && (
          <div className={`rounded-lg border px-4 py-3 text-sm ${test.ok ? 'border-emerald-200 bg-emerald-50 text-emerald-900' : 'border-rose-200 bg-rose-50 text-rose-900'}`}>
            <p className="font-semibold">
              {test.ok ? '✓ ' : '✕ '}
              {test.message}
            </p>
            {test.hint && <p className="mt-1 text-xs">{test.hint}</p>}
            {test.tools && test.tools.length > 0 && (
              <p className="mt-1.5 text-xs">
                도구 목록: <span className="font-mono">{test.tools.map((t) => t.name).join(', ')}</span>
              </p>
            )}
            <p className="mt-1 text-[11px] opacity-70">{test.elapsedMs}ms</p>
          </div>
        )}
      </section>

      <section className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-semibold text-slate-800">이번 달 사용 내역 ({u.month})</h2>
          <button onClick={() => void resetUsage()} className="rounded-md border border-slate-300 px-3 py-1 text-xs text-slate-600 hover:bg-slate-50">
            사용 기록 초기화
          </button>
        </div>
        <div className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-4">
          {[
            ['호출', `${u.calls}회`],
            ['성공/중단/실패', `${u.success}/${u.aborted}/${u.failed}`],
            ['예상 입력', fmt(u.inputTokens)],
            ['예상 출력', fmt(u.outputTokens)],
          ].map(([k, v]) => (
            <div key={k} className="rounded-lg bg-slate-50 px-3 py-2">
              <div className="text-[11px] text-slate-400">{k}</div>
              <div className="text-base font-bold tabular-nums text-slate-800">{v}</div>
            </div>
          ))}
        </div>
        <div className="mt-3">
          <div className="flex justify-between text-xs text-slate-500">
            <span>합계 약 {fmt(u.totalTokens)} 토큰</span>
            <span>{u.budget ? `한도 ${fmt(u.budget)} 중 ${u.percent}%` : '월간 한도 미설정'}</span>
          </div>
          {u.budget && (
            <div className="mt-1 h-2 overflow-hidden rounded-full bg-slate-100">
              <div className={`h-full ${barColor}`} style={{ width: `${Math.min(100, u.percent ?? 0)}%` }} />
            </div>
          )}
          <p className="mt-1.5 text-[11px] text-slate-400">원장에는 일시·대상 API·토큰 수·결과만 기록하며 프롬프트 원문과 토큰 값은 기록하지 않습니다. 응답에 usage 가 없으면 길이 기반 추정치입니다.</p>
        </div>
        {recent.length > 0 && (
          <div className="mt-3 max-h-56 overflow-auto rounded-lg border border-slate-100">
            <table className="w-full text-xs">
              <thead className="sticky top-0 bg-slate-50 text-left text-slate-400">
                <tr>
                  <th className="px-3 py-1.5 font-medium">일시</th>
                  <th className="px-3 py-1.5 font-medium">대상</th>
                  <th className="px-3 py-1.5 text-right font-medium">입력</th>
                  <th className="px-3 py-1.5 text-right font-medium">출력</th>
                  <th className="px-3 py-1.5 font-medium">결과</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {recent.map((e, i) => (
                  <tr key={`${e.at}-${i}`}>
                    <td className="px-3 py-1.5 text-slate-500"><LocalTime value={e.at} /></td>
                    <td className="px-3 py-1.5 font-mono">{e.unitId}</td>
                    <td className="px-3 py-1.5 text-right tabular-nums">{fmt(e.inputTokens)}</td>
                    <td className="px-3 py-1.5 text-right tabular-nums">{fmt(e.outputTokens)}</td>
                    <td className={`px-3 py-1.5 ${e.status === 'success' ? 'text-emerald-700' : e.status === 'aborted' ? 'text-amber-700' : 'text-rose-700'}`}>
                      {STATUS_LABEL[e.status]}
                      {e.estimated && <span className="ml-1 text-slate-400">(추정)</span>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
        <h2 className="text-sm font-semibold text-slate-800">내 데이터 폴더</h2>
        <p className="mt-1 text-xs text-slate-500">개인 설정·사용량·스캔 캐시·전환 설계서(.md)는 배포 폴더가 아닌 아래에 저장됩니다. 배포판을 새 버전으로 교체해도 그대로 유지됩니다.</p>
        <dl className="mt-3 grid grid-cols-[110px_minmax(0,1fr)] gap-y-2 text-sm">
          <dt className="text-slate-500">데이터 홈</dt>
          <dd className="break-all font-mono text-xs">{snap.paths.dataDir}</dd>
          <dt className="text-slate-500">전환 설계서(.md)</dt>
          <dd className="break-all font-mono text-xs">{snap.paths.reports}</dd>
        </dl>
        <div className="mt-3 flex flex-wrap gap-2">
          <button onClick={() => void openFolder('reports')} className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs text-slate-700 hover:bg-slate-50">
            설계서 폴더 열기
          </button>
          <button onClick={() => void openFolder('data')} className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs text-slate-700 hover:bg-slate-50">
            데이터 폴더 열기
          </button>
          <button onClick={() => void copyPath(snap.paths.reports)} className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs text-slate-700 hover:bg-slate-50">
            {copied ? '경로 복사됨 ✓' : '설계서 경로 복사'}
          </button>
        </div>
        <p className="mt-2 text-xs text-slate-400">환경변수 LEGACY_MIGRATOR_HOME 으로 위치를 바꿀 수 있습니다.</p>
      </section>
    </div>
  );
}
