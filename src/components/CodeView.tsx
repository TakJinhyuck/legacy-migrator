import { findHighlightSpans } from '@/lib/scanner/sql';

/** 서버 컴포넌트: FC_* · Oracle 문법 · ${} 하이라이트 + 원본 라인 번호 */
export function CodeView({ text, startLine, matchers, title }: { text: string; startLine: number; matchers: RegExp[]; title?: string }) {
  const spans = findHighlightSpans(text, matchers);
  const parts: React.ReactNode[] = [];
  let pos = 0;
  spans.forEach((s, i) => {
    if (s.start > pos) parts.push(text.slice(pos, s.start));
    parts.push(
      <mark key={i} className={s.kind === 'fn' ? 'hl-fn' : s.kind === 'dollar' ? 'hl-dollar' : 'hl-oracle'} title={s.title}>
        {text.slice(s.start, s.end)}
      </mark>,
    );
    pos = s.end;
  });
  if (pos < text.length) parts.push(text.slice(pos));
  const lineCount = text.split('\n').length;
  return (
    <div className="overflow-hidden rounded-lg border border-slate-200 bg-white">
      {title && <div className="border-b border-slate-200 bg-slate-50 px-3 py-1.5 font-mono text-[11px] text-slate-500">{title}</div>}
      <div className="flex overflow-x-auto text-[12px] leading-5">
        <pre className="select-none border-r border-slate-100 bg-slate-50 px-2 py-2 text-right font-mono text-slate-400">
          {Array.from({ length: lineCount }, (_, i) => startLine + i).join('\n')}
        </pre>
        <pre className="flex-1 px-3 py-2 font-mono text-slate-800">{parts}</pre>
      </div>
    </div>
  );
}
