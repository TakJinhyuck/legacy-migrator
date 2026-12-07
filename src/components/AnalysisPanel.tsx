'use client';

import { useMemo, useState } from 'react';
import { assemblePrompt, type ContextFile } from '@/lib/analyzer/promptTemplate';

/**
 * 우측 분석 패널 (Phase 1)
 * - 컨텍스트 파일 선택 → 프롬프트 실시간 재조립
 * - [분석 프롬프트 복사]: 토큰을 쓰지 않고 사내 AI 채팅에 붙여넣기
 * - AI 전환 설계서 생성 / MD 다운로드는 Phase 2 에서 활성화
 */
export function AnalysisPanel({ facts, files }: { facts: string; files: ContextFile[] }) {
  const [selected, setSelected] = useState<Set<string>>(() => new Set(files.map((f) => f.id)));
  const [copied, setCopied] = useState<'idle' | 'ok' | 'fail'>('idle');

  const prompt = useMemo(() => assemblePrompt(facts, files.filter((f) => selected.has(f.id))), [facts, files, selected]);

  const toggle = (id: string) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  async function copy() {
    try {
      if (navigator.clipboard && window.isSecureContext) {
        await navigator.clipboard.writeText(prompt);
      } else {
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

  return (
    <div className="space-y-4">
      <section className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
        <h3 className="mb-2 text-sm font-semibold text-slate-800">프롬프트에 포함할 소스</h3>
        <ul className="space-y-1.5">
          {files.map((f) => (
            <li key={f.id}>
              <label className="flex cursor-pointer items-start gap-2 text-sm">
                <input type="checkbox" className="mt-1" checked={selected.has(f.id)} onChange={() => toggle(f.id)} />
                <span className="min-w-0">
                  <span className="block truncate text-slate-800">{f.label}</span>
                  <span className="block truncate font-mono text-[11px] text-slate-400">
                    {f.file}:{f.startLine}-{f.endLine} · {f.content.length.toLocaleString()}자
                  </span>
                </span>
              </label>
            </li>
          ))}
        </ul>
        <div className="mt-3 rounded-lg bg-slate-50 px-3 py-2 text-xs text-slate-600">
          프롬프트 길이 <b className="tabular-nums">{prompt.length.toLocaleString()}</b>자
          <span className="ml-1 text-slate-400">(예상 토큰 추정은 Phase 2에서 표시)</span>
        </div>
      </section>

      <section className="flex flex-wrap gap-2">
        <button
          disabled
          title="Phase 2에서 개인 MCP 연동 후 활성화됩니다"
          className="cursor-not-allowed rounded-lg bg-slate-200 px-3 py-2 text-sm font-semibold text-slate-500"
        >
          AI 전환 설계서 생성
        </button>
        <button onClick={copy} className="rounded-lg bg-slate-900 px-3 py-2 text-sm font-semibold text-white hover:bg-slate-700">
          {copied === 'ok' ? '복사됨 ✓' : copied === 'fail' ? '복사 실패 — 아래에서 직접 선택' : '분석 프롬프트 복사'}
        </button>
        <button disabled title="설계서 생성 후 활성화됩니다 (Phase 2)" className="cursor-not-allowed rounded-lg border border-slate-200 px-3 py-2 text-sm text-slate-400">
          MD 다운로드
        </button>
      </section>
      <p className="text-xs text-slate-500">
        [분석 프롬프트 복사]는 토큰을 쓰지 않습니다. 사내 AI 채팅에 붙여넣으면 5개 고정 섹션의 전환 설계서를 받을 수 있습니다.
      </p>

      <details className="rounded-xl border border-slate-200 bg-white shadow-sm" open>
        <summary className="cursor-pointer px-4 py-2.5 text-sm font-semibold text-slate-800">프롬프트 미리보기</summary>
        <pre className="max-h-[560px] overflow-auto whitespace-pre-wrap border-t border-slate-100 px-4 py-3 font-mono text-[11.5px] leading-5 text-slate-700">{prompt}</pre>
      </details>
    </div>
  );
}
