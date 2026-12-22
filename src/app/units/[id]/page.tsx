import Link from 'next/link';
import { notFound } from 'next/navigation';
import { AnalysisPanel } from '@/components/AnalysisPanel';
import { DifficultyBadge, RecommendationBadge, Tag } from '@/components/Badges';
import { ChainTree } from '@/components/ChainTree';
import { CodeView } from '@/components/CodeView';
import { JpaMethodCard } from '@/components/JpaMethod';
import { safeJpaView } from '@/lib/migration/jpa/fromScan';
import { buildFactsMarkdown, collectContextFiles } from '@/lib/analyzer/promptBuilder';
import { lookupReports } from '@/lib/analyzer/reportScope';
import { missingSections } from '@/lib/analyzer/reportStore';
import { providerLabel } from '@/lib/llm';
import { loadEffectiveSettings } from '@/lib/settings/store';
import { collectJavaKeys, findUnit } from '@/lib/analyzer/units';
import { loadScannerConfig } from '@/lib/scanner/config';
import { buildFunctionMatchers } from '@/lib/scanner/sql';
import { loadLatestScan } from '@/lib/store/scanStore';

export const dynamic = 'force-dynamic';

function Section({ title, children, right }: { title: string; children: React.ReactNode; right?: React.ReactNode }) {
  return (
    <section className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
      <div className="mb-3 flex items-center justify-between">
        <h2 className="text-sm font-semibold text-slate-800">{title}</h2>
        {right}
      </div>
      {children}
    </section>
  );
}

export default async function UnitPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const unitId = decodeURIComponent(id);
  const scan = await loadLatestScan();
  if (!scan) {
    return (
      <div className="rounded-xl border border-dashed border-slate-300 p-10 text-center text-slate-500">
        스캔 결과가 없습니다. <Link href="/" className="text-sky-700 underline">대시보드</Link>에서 먼저 스캔을 실행해 주세요.
      </div>
    );
  }
  const cfg = loadScannerConfig();
  const unit = findUnit(scan, unitId, cfg);
  if (!unit) notFound();

  const files = await collectContextFiles(scan, unit);
  const lookup = await lookupReports(scan, unitId, providerLabel(await loadEffectiveSettings()), undefined, cfg);
  const cached = lookup.current;
  const facts = buildFactsMarkdown(scan, unit);
  const javaKeys = unit.api ? collectJavaKeys(scan, unit.chain) : null;
  const matchers = buildFunctionMatchers(cfg);
  const s = unit.summary;
  const xmlFiles = files.filter((f) => f.language === 'xml');
  const jpa = await safeJpaView(scan);

  return (
    <div className="space-y-4">
      <div>
        <Link href="/" className="text-xs text-slate-500 hover:text-slate-800">
          ← 대시보드
        </Link>
        <div className="mt-1 flex flex-wrap items-center gap-3">
          {s.kind === 'api' ? <Tag tone="sky">{(s.httpMethods ?? []).join('|')}</Tag> : <Tag>SQL</Tag>}
          <h1 className="font-mono text-xl font-bold text-slate-900">{s.kind === 'api' ? s.url : s.title}</h1>
          <DifficultyBadge level={s.difficulty} score={s.difficultyScore} />
          {s.recommendations.map((r) => (
            <RecommendationBadge key={r} value={r} />
          ))}
          {s.kind === 'api' && (
            <Link href={`/verification?unit=${encodeURIComponent(s.id)}`} className="ml-auto rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm text-slate-700 hover:bg-slate-50">
              테스트 만들기
            </Link>
          )}
        </div>
        <p className="mt-1 font-mono text-xs text-slate-500">
          {s.className}.{s.method}() · {s.file}:{s.line}
        </p>
      </div>

      <div className="grid grid-cols-1 gap-4 xl:grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)]">
        {/* 좌측: AS-IS 팩트 */}
        <div className="min-w-0 space-y-4">
          <Section title="AS-IS 호출 체인">
            <ChainTree node={unit.chain} />
          </Section>

          {unit.statements.map((st) => {
            const hash = st.params.filter((p) => p.kind === '#');
            const dollar = st.params.filter((p) => p.kind === '$');
            return (
              <Section
                key={st.key}
                title={`쿼리 ${st.key}`}
                right={
                  <div className="flex items-center gap-1.5">
                    <Tag>{st.kind.toUpperCase()}</Tag>
                    <DifficultyBadge level={st.difficulty} score={st.difficultyScore} />
                    <RecommendationBadge value={st.recommendation} title={st.recommendationReason} />
                  </div>
                }
              >
                <dl className="grid grid-cols-[110px_minmax(0,1fr)] gap-x-3 gap-y-2 text-sm">
                  <dt className="text-slate-500">테이블 CRUD</dt>
                  <dd className="flex flex-wrap gap-1.5">
                    {st.tables.length === 0 && <span className="text-slate-400">-</span>}
                    {st.tables.map((t) => (
                      <Tag key={t.table}>
                        {t.table} <b className="ml-1 text-slate-900">{t.crud.join('/')}</b>
                      </Tag>
                    ))}
                  </dd>
                  <dt className="text-slate-500">#{'{}'} 파라미터</dt>
                  <dd className="flex flex-wrap gap-1.5">
                    {hash.length === 0 && <span className="text-slate-400">-</span>}
                    {hash.map((p) => (
                      <Tag key={p.name}>{p.name}</Tag>
                    ))}
                  </dd>
                  {dollar.length > 0 && (
                    <>
                      <dt className="text-fuchsia-700">${'{}'} 동적 치환</dt>
                      <dd className="flex flex-wrap items-center gap-1.5">
                        {dollar.map((p) => (
                          <Tag key={p.name} tone="fuchsia">
                            {p.name}
                          </Tag>
                        ))}
                        <span className="text-xs text-fuchsia-700">SQL Injection 주의 — 화이트리스트/Sort 객체로 전환</span>
                      </dd>
                    </>
                  )}
                  {st.conditionKeys.length > 0 && (
                    <>
                      <dt className="text-slate-500">동적 조건 키</dt>
                      <dd className="flex flex-wrap gap-1.5">
                        {st.conditionKeys.map((k) => (
                          <Tag key={k}>{k}</Tag>
                        ))}
                        <span className="text-xs text-slate-400">
                          if {st.dynamic.if} · choose {st.dynamic.choose} · foreach {st.dynamic.foreach}
                        </span>
                      </dd>
                    </>
                  )}
                  {st.selectKey && (
                    <>
                      <dt className="text-amber-700">selectKey</dt>
                      <dd className="text-xs">
                        <code className="font-mono">{st.selectKey.sql}</code>
                        <div className="mt-0.5 text-amber-700">
                          시퀀스 {st.selectKey.sequences.join(', ') || '-'} → MySQL AUTO_INCREMENT / GenerationType.IDENTITY 전환 대상
                        </div>
                      </dd>
                    </>
                  )}
                  {st.callable && (
                    <>
                      <dt className="text-rose-700">CALLABLE</dt>
                      <dd className="text-xs text-rose-700">프로시저 {st.procedures.join(', ') || '?'} 호출 — DB 프로시저 본문 확인 후 Java 서비스로 이관</dd>
                    </>
                  )}
                  <dt className="text-slate-500">FC_* 함수</dt>
                  <dd className="space-y-1">
                    {st.functions.length === 0 && <span className="text-slate-400">-</span>}
                    {st.functions.map((f, i) => (
                      <div key={i} className="font-mono text-xs">
                        <span className="font-semibold text-rose-700">{f.raw}</span>
                        <span className="text-slate-600">({f.args})</span>
                        <span className="ml-2 text-slate-400">
                          {f.file.split('/').pop()}:{f.line}
                        </span>
                      </div>
                    ))}
                  </dd>
                  <dt className="text-slate-500">Oracle 문법</dt>
                  <dd className="flex flex-wrap gap-1.5">
                    {st.oracle.length === 0 && <span className="text-slate-400">-</span>}
                    {st.oracle.map((o, i) => (
                      <Tag key={i} tone="amber" title={`${o.file}:${o.line} ${o.snippet}`}>
                        {o.label} :{o.line}
                      </Tag>
                    ))}
                  </dd>
                  <dt className="text-slate-500">난이도 근거</dt>
                  <dd className="text-xs text-slate-600">{st.difficultyReasons.join(' · ') || '특이사항 없음'}</dd>
                </dl>
                {jpa?.byUid.get(st.uid ?? st.key) ? (
                  <JpaMethodCard view={jpa.byUid.get(st.uid ?? st.key)!} hasSchema={jpa.hasSchema} />
                ) : (
                  <p className="mt-3 text-xs text-slate-400">JPA 판정 불가 — 구형 스캔이면 다시 스캔해 주세요.</p>
                )}
              </Section>
            );
          })}

          {(unit.resultMaps.length > 0 || javaKeys) && (
            <Section title="필드 매핑 (resultMap · Map 키 · VO 속성)">
              {unit.resultMaps.map((rm) => (
                <div key={rm.key} className="mb-3">
                  <div className="mb-1 font-mono text-xs text-slate-500">
                    &lt;resultMap id=&quot;{rm.id}&quot; type=&quot;{rm.type}&quot;&gt;
                  </div>
                  <table className="w-full text-xs">
                    <thead className="text-left text-slate-400">
                      <tr>
                        <th className="py-1 font-medium">column</th>
                        <th className="py-1 font-medium">property</th>
                        <th className="py-1 font-medium">구분</th>
                      </tr>
                    </thead>
                    <tbody className="font-mono">
                      {rm.mappings.map((m) => (
                        <tr key={m.column + m.property} className="border-t border-slate-100">
                          <td className="py-1">{m.column}</td>
                          <td className="py-1">{m.property}</td>
                          <td className="py-1 text-slate-400">{m.kind}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ))}
              {javaKeys && (
                <div className="space-y-2 text-sm">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="w-[110px] text-slate-500">Map 키</span>
                    {javaKeys.mapKeys.length === 0 && <span className="text-slate-400">-</span>}
                    {javaKeys.mapKeys.map((k) => (
                      <Tag key={k.key} title={k.where.join(', ')}>
                        {k.key} <span className="ml-1 text-slate-400">{k.ops.join('/')}</span>
                      </Tag>
                    ))}
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="w-[110px] text-slate-500">VO 속성</span>
                    {javaKeys.voProps.length === 0 && <span className="text-slate-400">-</span>}
                    {javaKeys.voProps.map((p) => (
                      <Tag key={p}>{p}</Tag>
                    ))}
                  </div>
                </div>
              )}
            </Section>
          )}

          <Section
            title="MyBatis XML 원문"
            right={
              <div className="flex gap-1.5 text-[11px]">
                <mark className="hl-fn">FC_*</mark>
                <mark className="hl-oracle">Oracle 문법</mark>
                <mark className="hl-dollar">${'{}'}</mark>
              </div>
            }
          >
            <div className="space-y-3">
              {xmlFiles.map((f) => (
                <CodeView key={f.id} text={f.content} startLine={f.startLine} matchers={matchers} title={`${f.file} (${f.startLine}-${f.endLine})`} />
              ))}
              {xmlFiles.length === 0 && <p className="text-sm text-slate-400">연결된 MyBatis 쿼리가 없습니다.</p>}
            </div>
          </Section>
        </div>

        {/* 우측: 전환 분석 */}
        <div className="min-w-0">
          <div className="xl:sticky xl:top-20">
            <AnalysisPanel
              unitId={unitId}
              facts={facts}
              files={files}
              initialReport={cached ? { markdown: cached.markdown, updatedAt: cached.updatedAt, missing: missingSections(cached.markdown) } : null}
              reportNotice={{
                historyCount: lookup.history.length,
                legacyAt: lookup.legacy?.updatedAt ?? null,
                legacyMarkdown: lookup.legacy?.markdown ?? null,
                blocked: lookup.blocked?.message ?? null,
              }}
            />
          </div>
        </div>
      </div>
    </div>
  );
}
