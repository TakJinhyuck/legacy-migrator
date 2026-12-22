import type { JpaStatementView, JpaViewLabel } from '@/lib/migration/jpa/fromScan';

const LABEL: Record<JpaViewLabel, string> = {
  AUTO: 'JPA 자동 변환',
  CANDIDATE: 'JPA 후보 · 스키마 확인 필요',
  REVIEW: 'JPA 검토',
  KEEP: 'MyBatis 유지',
};

const TONE: Record<JpaViewLabel, string> = {
  AUTO: 'bg-emerald-50 text-emerald-700 ring-emerald-200',
  CANDIDATE: 'bg-sky-50 text-sky-700 ring-sky-200',
  REVIEW: 'bg-amber-50 text-amber-800 ring-amber-200',
  KEEP: 'bg-slate-100 text-slate-600 ring-slate-200',
};

export function JpaLabel({ label, title }: { label: JpaViewLabel; title?: string }) {
  return (
    <span className={`inline-flex items-center rounded px-1.5 py-0.5 text-[11px] font-medium ring-1 ring-inset ${TONE[label]}`} title={title}>
      {LABEL[label]}
    </span>
  );
}

/** 대시보드 목록용: SQL 별 Repository 메서드 이름(없으면 판정만) */
export function JpaBriefTags({ items }: { items?: { sqlId: string; label: JpaViewLabel; repositoryClass?: string; methodName?: string }[] }) {
  if (!items) return <span className="text-xs text-slate-300">-</span>;
  if (items.length === 0) return <span className="text-xs text-slate-400">SQL 없음</span>;
  return (
    <div className="flex flex-col gap-1">
      {items.map((j) => (
        <span
          key={j.sqlId}
          className={`inline-flex w-fit items-center rounded px-1.5 py-0.5 font-mono text-[11px] ring-1 ring-inset ${TONE[j.label]}`}
          title={`${j.sqlId} — ${LABEL[j.label]}${j.repositoryClass ? ` · ${j.repositoryClass}` : ''}`}
        >
          {j.methodName ? `${j.repositoryClass ? `${j.repositoryClass.replace(/Repository$/, '')}.` : ''}${j.methodName}()` : LABEL[j.label]}
        </span>
      ))}
    </div>
  );
}

/** 상세 화면용: SQL 한 건의 JPA 변환 카드 */
export function JpaMethodCard({ view, hasSchema }: { view: JpaStatementView; hasSchema: boolean }) {
  const v = view;
  return (
    <div className="mt-3 rounded-lg border border-slate-200 bg-slate-50/60 p-3 text-sm" data-testid="jpa-method">
      <div className="mb-2 flex flex-wrap items-center gap-2">
        <span className="text-xs font-semibold text-slate-700">JPA 함수</span>
        <JpaLabel label={v.label} />
        <span className="text-xs text-slate-500">
          {v.singleTable ? `단일 테이블 ${v.table ?? ''}` : `다중/미확정 테이블${v.tables.length ? ` (${v.tables.join(', ')})` : ''}`}
        </span>
        {v.decision !== 'NONE' && <span className="font-mono text-[11px] text-slate-400">{v.decision}</span>}
      </div>
      {v.signature ? (
        <pre className="overflow-x-auto rounded bg-slate-900 p-2.5 font-mono text-xs leading-relaxed text-slate-100">
          {`public interface ${v.repositoryClass ?? 'Repository'} extends JpaRepository<${v.entityClass ?? '?'}, ${hasSchema && !v.inferred ? 'ID' : '/* PK 타입 확인 */ ?'}> {\n`}
          {v.jpql ? `    @Query("${v.jpql}")\n` : ''}
          {v.annotations.filter((a) => a !== '@Query').map((a) => `    ${a}\n`).join('')}
          {`    ${v.signature};\n}`}
        </pre>
      ) : (
        <p className="text-xs text-slate-500">{v.singleTable ? 'Repository 메서드 이름으로 표현하지 않습니다 — 아래 사유 참고' : '기존 MyBatis Mapper 를 유지합니다'}</p>
      )}
      {v.params.length > 0 && (
        <div className="mt-2 flex flex-wrap gap-1.5 text-xs">
          <span className="text-slate-500">바인딩</span>
          {v.params.map((p) => (
            <span key={p.name + p.binding} className="rounded bg-white px-1.5 py-0.5 font-mono ring-1 ring-slate-200">
              #{'{'}
              {p.binding}
              {'}'} → {p.type ?? '타입확인'} {p.name}
            </span>
          ))}
        </div>
      )}
      {v.reasons.length > 0 && (
        <ul className="mt-2 list-disc space-y-0.5 pl-5 text-xs text-slate-600">
          {v.reasons.map((r) => (
            <li key={r}>{r}</li>
          ))}
        </ul>
      )}
      {v.preconditions.length > 0 && (
        <details className="mt-1.5 text-xs text-slate-500">
          <summary className="cursor-pointer select-none">전환 전 확인 {v.preconditions.length}건</summary>
          <ul className="mt-1 list-disc space-y-0.5 pl-5">
            {v.preconditions.map((p) => (
              <li key={p}>{p}</li>
            ))}
          </ul>
        </details>
      )}
      {v.inferred && <p className="mt-1.5 text-[11px] text-slate-400">SQL 구조만으로 만든 후보입니다 (DDL 미확인 — 완료 아님). 컴파일·실행 검증은 하지 않았습니다.</p>}
    </div>
  );
}
