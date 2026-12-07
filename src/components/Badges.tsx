import type { Difficulty, Recommendation } from '@/lib/scanner/types';

const DIFF_STYLE: Record<Difficulty, string> = {
  하: 'bg-emerald-50 text-emerald-700 ring-emerald-200',
  중: 'bg-amber-50 text-amber-700 ring-amber-200',
  상: 'bg-rose-50 text-rose-700 ring-rose-200',
};

export function DifficultyBadge({ level, score }: { level: Difficulty; score?: number }) {
  return (
    <span
      className={`inline-flex items-center rounded-md px-2 py-0.5 text-xs font-semibold ring-1 ring-inset ${DIFF_STYLE[level]}`}
      title={score !== undefined ? `난이도 점수 ${score}` : undefined}
    >
      {level}
    </span>
  );
}

const REC_STYLE: Record<Recommendation, string> = {
  JPA: 'bg-sky-50 text-sky-700 ring-sky-200',
  QueryDSL: 'bg-violet-50 text-violet-700 ring-violet-200',
  'Native Query': 'bg-orange-50 text-orange-700 ring-orange-200',
  'Java 이관': 'bg-rose-50 text-rose-700 ring-rose-200',
};

export function RecommendationBadge({ value, title }: { value: Recommendation; title?: string }) {
  return (
    <span className={`inline-flex items-center rounded-md px-1.5 py-0.5 text-[11px] font-medium ring-1 ring-inset ${REC_STYLE[value]}`} title={title}>
      {value}
    </span>
  );
}

export function Tag({ children, tone = 'slate', title }: { children: React.ReactNode; tone?: 'slate' | 'rose' | 'amber' | 'fuchsia' | 'sky'; title?: string }) {
  const tones = {
    slate: 'bg-slate-100 text-slate-700',
    rose: 'bg-rose-100 text-rose-700',
    amber: 'bg-amber-100 text-amber-800',
    fuchsia: 'bg-fuchsia-100 text-fuchsia-700',
    sky: 'bg-sky-100 text-sky-700',
  };
  return (
    <span className={`inline-flex items-center rounded px-1.5 py-0.5 font-mono text-[11px] ${tones[tone]}`} title={title}>
      {children}
    </span>
  );
}
