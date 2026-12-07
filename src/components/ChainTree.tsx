import Link from 'next/link';
import type { ChainNode } from '@/lib/scanner/types';

const LAYER_STYLE: Record<ChainNode['layer'], string> = {
  controller: 'bg-sky-100 text-sky-800',
  service: 'bg-emerald-100 text-emerald-800',
  dao: 'bg-amber-100 text-amber-800',
  mapper: 'bg-orange-100 text-orange-800',
  sql: 'bg-violet-100 text-violet-800',
};
const LAYER_LABEL: Record<ChainNode['layer'], string> = {
  controller: 'Controller',
  service: 'Service',
  dao: 'DAO',
  mapper: 'Mapper',
  sql: 'SQL',
};

export function ChainTree({ node, depth = 0 }: { node: ChainNode; depth?: number }) {
  return (
    <div className={depth > 0 ? 'ml-5 border-l border-dashed border-slate-300 pl-3' : ''}>
      <div className="flex flex-wrap items-center gap-2 py-1">
        <span className={`rounded px-1.5 py-0.5 text-[11px] font-semibold ${LAYER_STYLE[node.layer]}`}>{LAYER_LABEL[node.layer]}</span>
        {node.layer === 'sql' && node.resolved ? (
          <Link href={`/units/${encodeURIComponent(`sql.${node.statementKey}`)}`} className="font-mono text-sm text-slate-900 hover:text-sky-700 hover:underline">
            {node.label}
          </Link>
        ) : (
          <span className={`font-mono text-sm ${node.resolved ? 'text-slate-900' : 'text-slate-400 line-through decoration-amber-400'}`}>{node.label}</span>
        )}
        {node.file && (
          <span className="font-mono text-[11px] text-slate-400">
            {node.file.split('/').pop()}:{node.line}
          </span>
        )}
        {!node.resolved && <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[11px] text-amber-800">미연결</span>}
        {node.note && <span className="text-[11px] text-amber-700">{node.note}</span>}
      </div>
      {node.children.map((c, i) => (
        <ChainTree key={`${c.label}-${i}`} node={c} depth={depth + 1} />
      ))}
    </div>
  );
}
