import React from 'react';

/**
 * 의존성 없는 안전한 마크다운 뷰어 (HTML 을 주입하지 않고 React 엘리먼트로만 렌더링).
 * 지원: 제목, 목록(체크박스 포함), 표, 코드 펜스, 인용, 굵게/기울임/인라인 코드/링크(http만).
 */

function inline(text: string, keyBase: string): React.ReactNode[] {
  const out: React.ReactNode[] = [];
  const re = /(`[^`]+`)|(\*\*[^*]+\*\*)|(\*[^*\s][^*]*\*)|(\[[^\]]+\]\(https?:\/\/[^)\s]+\))/g;
  let last = 0;
  let m: RegExpExecArray | null;
  let i = 0;
  while ((m = re.exec(text))) {
    if (m.index > last) out.push(text.slice(last, m.index));
    const tok = m[0];
    const key = `${keyBase}-${i++}`;
    if (m[1]) out.push(<code key={key} className="rounded bg-slate-100 px-1 py-0.5 font-mono text-[0.85em] text-rose-700">{tok.slice(1, -1)}</code>);
    else if (m[2]) out.push(<strong key={key}>{tok.slice(2, -2)}</strong>);
    else if (m[3]) out.push(<em key={key}>{tok.slice(1, -1)}</em>);
    else {
      const lm = /^\[([^\]]+)\]\((.+)\)$/.exec(tok)!;
      out.push(
        <a key={key} href={lm[2]} target="_blank" rel="noopener noreferrer" className="text-sky-700 underline">
          {lm[1]}
        </a>,
      );
    }
    last = m.index + tok.length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

function splitRow(line: string): string[] {
  return line.replace(/^\s*\|/, '').replace(/\|\s*$/, '').split('|').map((c) => c.trim());
}

export function MarkdownView({ markdown }: { markdown: string }) {
  const lines = markdown.replace(/\r\n?/g, '\n').split('\n');
  const blocks: React.ReactNode[] = [];
  let i = 0;
  let k = 0;
  while (i < lines.length) {
    const line = lines[i];
    const key = `b${k++}`;
    if (/^```/.test(line)) {
      const lang = line.slice(3).trim();
      const buf: string[] = [];
      i++;
      while (i < lines.length && !/^```/.test(lines[i])) buf.push(lines[i++]);
      i++;
      blocks.push(
        <pre key={key} className="overflow-x-auto rounded-lg bg-slate-900 p-3 text-[12px] leading-5 text-slate-100" data-lang={lang}>
          <code className="font-mono">{buf.join('\n')}</code>
        </pre>,
      );
      continue;
    }
    const h = /^(#{1,4})\s+(.*)$/.exec(line);
    if (h) {
      const level = h[1].length;
      const cls = ['', 'mt-2 text-xl font-bold', 'mt-6 border-b border-slate-200 pb-1 text-lg font-bold text-slate-900', 'mt-4 text-base font-semibold', 'mt-3 text-sm font-semibold'][level];
      blocks.push(React.createElement(`h${level}`, { key, className: cls }, inline(h[2], key)));
      i++;
      continue;
    }
    if (/^\s*\|.*\|\s*$/.test(line) && i + 1 < lines.length && /^\s*\|?\s*:?-{2,}/.test(lines[i + 1])) {
      const head = splitRow(line);
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i])) rows.push(splitRow(lines[i++]));
      blocks.push(
        <div key={key} className="overflow-x-auto">
          <table className="w-full border-collapse text-xs">
            <thead>
              <tr>
                {head.map((c, ci) => (
                  <th key={ci} className="border border-slate-200 bg-slate-50 px-2 py-1 text-left font-semibold">
                    {inline(c, `${key}h${ci}`)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((r, ri) => (
                <tr key={ri}>
                  {r.map((c, ci) => (
                    <td key={ci} className="border border-slate-200 px-2 py-1 align-top">
                      {inline(c, `${key}r${ri}c${ci}`)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>,
      );
      continue;
    }
    if (/^\s*([-*]|\d+\.)\s+/.test(line)) {
      const ordered = /^\s*\d+\./.test(line);
      const items: React.ReactNode[] = [];
      while (i < lines.length && /^\s*([-*]|\d+\.)\s+/.test(lines[i])) {
        const raw = lines[i].replace(/^\s*([-*]|\d+\.)\s+/, '');
        const indent = lines[i].match(/^\s*/)![0].length;
        const cb = /^\[( |x|X)\]\s+(.*)$/.exec(raw);
        items.push(
          <li key={`${key}-${i}`} style={{ marginLeft: Math.min(indent, 8) * 6 }} className={cb ? 'list-none' : ''}>
            {cb ? (
              <label className="flex items-start gap-2">
                <input type="checkbox" defaultChecked={cb[1] !== ' '} className="mt-1" />
                <span>{inline(cb[2], `${key}-${i}`)}</span>
              </label>
            ) : (
              inline(raw, `${key}-${i}`)
            )}
          </li>,
        );
        i++;
      }
      blocks.push(ordered ? <ol key={key} className="list-decimal space-y-1 pl-5">{items}</ol> : <ul key={key} className="list-disc space-y-1 pl-5">{items}</ul>);
      continue;
    }
    if (/^>\s?/.test(line)) {
      const buf: string[] = [];
      while (i < lines.length && /^>\s?/.test(lines[i])) buf.push(lines[i++].replace(/^>\s?/, ''));
      blocks.push(
        <blockquote key={key} className="rounded-r border-l-4 border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900">
          {inline(buf.join(' '), key)}
        </blockquote>,
      );
      continue;
    }
    if (!line.trim()) {
      i++;
      continue;
    }
    const buf: string[] = [];
    while (i < lines.length && lines[i].trim() && !/^(```|#{1,4}\s|>\s?|\s*([-*]|\d+\.)\s+|\s*\|)/.test(lines[i])) buf.push(lines[i++]);
    if (buf.length === 0) {
      buf.push(lines[i++]);
    }
    blocks.push(<p key={key} className="leading-6">{inline(buf.join(' '), key)}</p>);
  }
  return <div className="space-y-3 text-sm text-slate-800">{blocks}</div>;
}
