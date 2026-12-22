/**
 * Phase 4 · Java 렌더러 — 같은 계획이면 정렬·줄바꿈까지 동일한 소스를 만든다(생성 시각 제외).
 * 기본: @Entity·@Table·@Column, protected 기본 생성자, getter. Lombok·양방향 관계·cascade·@Version 은 추정해 넣지 않는다.
 */
import { DECISION_LABEL, type EntityPlan, type FieldPlan, type JpaPlan, type MethodPlan } from './planner';

export interface GeneratedFile {
  id: string;
  path: string;
  kind: 'entity' | 'key' | 'repository' | 'mapping' | 'review' | 'manifest';
  content: string;
  /** 이 파일이 참조하는 다른 생성 파일 id (내보내기 시 자동 포함) */
  dependsOn: string[];
  status: 'READY' | 'REVIEW';
}

const pkgPath = (pkg: string) => pkg.replace(/\./g, '/');

function columnAnno(f: FieldPlan): string {
  const parts = [`name = "${f.column}"`];
  if (!f.nullable) parts.push('nullable = false');
  if (f.length !== undefined) parts.push(`length = ${f.length}`);
  if (f.precision !== undefined) parts.push(`precision = ${f.precision}`);
  if (f.scale !== undefined && f.scale > 0) parts.push(`scale = ${f.scale}`);
  return `@Column(${parts.join(', ')})`;
}

function importsFor(fields: FieldPlan[]): string[] {
  return [...new Set(fields.flatMap((f) => f.imports))].sort();
}

function getter(f: FieldPlan): string {
  const name = f.javaType === 'Boolean' ? `get${f.property[0].toUpperCase()}${f.property.slice(1)}` : `get${f.property[0].toUpperCase()}${f.property.slice(1)}`;
  return `    public ${f.javaType} ${name}() { return ${f.property}; }`;
}

export function renderEntity(e: EntityPlan, jpa: 'jakarta' | 'javax'): string {
  const lines: string[] = [];
  lines.push(`package ${e.packageName};`, '');
  const imports = [`${jpa}.persistence.*`, ...importsFor(e.fields)];
  for (const i of imports) lines.push(`import ${i};`);
  lines.push('', `@Entity`, `@Table(name = "${e.table}")`, `public class ${e.className} {`);
  if (e.composite) {
    lines.push(`    @EmbeddedId`, `    private ${e.composite.className} id;`, '');
  }
  for (const f of e.fields) {
    if (e.composite && f.id) continue;
    if (f.id) {
      lines.push('    @Id');
      if (f.generated) lines.push('    @GeneratedValue(strategy = GenerationType.IDENTITY)');
    }
    lines.push(`    ${columnAnno(f)}`, `    private ${f.javaType} ${f.property};`, '');
  }
  lines.push(`    protected ${e.className}() {}`, '');
  if (e.composite) lines.push(`    public ${e.composite.className} getId() { return id; }`);
  for (const f of e.fields) if (!(e.composite && f.id)) lines.push(getter(f));
  lines.push('}', '');
  return lines.join('\n');
}

export function renderKeyClass(e: EntityPlan, jpa: 'jakarta' | 'javax'): string {
  const k = e.composite!;
  const lines: string[] = [];
  lines.push(`package ${e.packageName};`, '');
  const imports = ['java.io.Serializable', 'java.util.Objects', `${jpa}.persistence.Column`, `${jpa}.persistence.Embeddable`, ...importsFor(k.fields)];
  for (const i of [...new Set(imports)].sort()) lines.push(`import ${i};`);
  lines.push('', '@Embeddable', `public class ${k.className} implements Serializable {`, '');
  for (const f of k.fields) lines.push(`    ${columnAnno(f)}`, `    private ${f.javaType} ${f.property};`, '');
  lines.push(`    protected ${k.className}() {}`, '');
  lines.push(`    public ${k.className}(${k.fields.map((f) => `${f.javaType} ${f.property}`).join(', ')}) {`);
  for (const f of k.fields) lines.push(`        this.${f.property} = ${f.property};`);
  lines.push('    }', '');
  for (const f of k.fields) lines.push(getter(f));
  lines.push('', '    @Override', '    public boolean equals(Object o) {', '        if (this == o) return true;', `        if (!(o instanceof ${k.className})) return false;`, `        ${k.className} that = (${k.className}) o;`);
  lines.push(`        return ${k.fields.map((f) => `Objects.equals(${f.property}, that.${f.property})`).join('\n            && ')};`, '    }', '');
  lines.push('    @Override', '    public int hashCode() {', `        return Objects.hash(${k.fields.map((f) => f.property).join(', ')});`, '    }', '}', '');
  return lines.join('\n');
}

export function renderRepository(e: EntityPlan, methods: MethodPlan[], exposure: 'minimal' | 'crud'): string {
  const lines: string[] = [];
  const decl = methods.filter((m) => m.declare).sort((a, b) => (a.methodName ?? '').localeCompare(b.methodName ?? '') || a.uid.localeCompare(b.uid));
  const needsList = decl.some((m) => m.returnType?.startsWith('List<'));
  const needsOptional = decl.some((m) => m.returnType?.startsWith('Optional<'));
  const needsQuery = decl.some((m) => m.jpql);
  lines.push(`package ${e.packageName};`, '');
  const imports: string[] = [];
  if (needsList) imports.push('java.util.List');
  if (needsOptional) imports.push('java.util.Optional');
  if (needsQuery) imports.push('org.springframework.data.jpa.repository.Query', 'org.springframework.data.repository.query.Param');
  imports.push(exposure === 'crud' ? 'org.springframework.data.repository.CrudRepository' : 'org.springframework.data.repository.Repository');
  for (const i of imports.sort()) lines.push(`import ${i};`);
  lines.push('');
  const base = exposure === 'crud' ? 'CrudRepository' : 'Repository';
  lines.push(`/** ${exposure === 'minimal' ? '조회 전용 최소 노출 — 필요한 메서드만 선언합니다.' : 'CrudRepository 상속 — findById·save·delete 를 상속합니다(쓰기 메서드 포함).'} */`);
  lines.push(`public interface ${e.className}Repository extends ${base}<${e.className}, ${e.composite ? e.composite.className : e.idType}> {`);
  for (const m of decl) {
    lines.push('');
    lines.push(`    /** ${m.sqlId} (${m.file}:${m.line}) — ${m.decision} ${DECISION_LABEL[m.decision]}${m.mergedWith.length ? ` · 같은 계약: ${m.mergedWith.join(', ')}` : ''} */`);
    if (m.jpql) {
      lines.push(`    @Query("${m.jpql}")`);
      lines.push(`    ${m.returnType} ${m.methodName}(${m.params.map((p) => `@Param("${p.name}") ${p.type} ${p.name}`).join(', ')});`);
    } else lines.push(`    ${m.returnType} ${m.methodName}(${m.params.map((p) => `${p.type} ${p.name}`).join(', ')});`);
  }
  lines.push('}', '');
  return lines.join('\n');
}

const csvCell = (v: unknown) => {
  const s = String(v ?? '');
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

export function renderMappingCsv(plan: JpaPlan): string {
  const rows = [['source_file', 'line', 'sql_id', 'variant_uid', 'category', 'decision', 'status', 'entity', 'repository', 'method', 'declared', 'reasons', 'callers']];
  for (const m of [...plan.methods].sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line || a.uid.localeCompare(b.uid))) {
    rows.push([m.file, String(m.line), m.sqlId, m.uid, m.category, m.decision, m.status, m.entityClass ?? '', m.repositoryClass ?? '', m.methodName ? `${m.methodName}(${m.params.map((p) => p.type).join(',')})` : '', m.reserved && !m.declare ? '상속(예약 메서드)' : m.declare ? '선언' : '병합', m.reasons.map((r) => r.code).join('|'), m.callers.join('|')]);
  }
  return rows.map((r) => r.map(csvCell).join(',')).join('\n') + '\n';
}

export function renderReview(plan: JpaPlan): string {
  const L: string[] = ['# JPA 변환 검토 목록', ''];
  L.push(`- 규칙 버전: ${plan.ruleVersion}`, `- 입력 해시: ${plan.inputHash}`, `- 대상 패키지: ${plan.target.basePackage ?? '(미확정 — 예시 패키지 사용)'} · JPA 패키지: ${plan.target.jpaPackage ?? `(미확정 — ${plan.target.jpaPackageEffective} 예시)`}`, '');
  L.push(`SQL ${plan.summary.sql}개 · 자동 생성 ${plan.summary.auto}개 · 검토 ${plan.summary.review}개 · 차단 ${plan.summary.blocked}개 · 스키마 필요 ${plan.summary.needsSchema}개 · 엔티티 ${plan.summary.entities}개 · 저장소 ${plan.summary.repositories}개`, '');
  L.push('## 엔티티', '');
  for (const e of plan.entities) {
    L.push(`### ${e.className} (${e.table}) — ${e.status}`);
    if (e.existing) L.push(`- 기존 클래스: ${e.existing.className} (${e.existing.file}) — ${e.existing.decision === 'reuse' ? '재사용' : '충돌 검토'}: ${e.existing.detail}`);
    for (const r of e.reasons) L.push(`- [${r.code}] ${r.message}`);
    if (e.fields.length) {
      L.push('', '| 컬럼 | 속성 | Java 타입 | NULL | 근거 | 상태 | 비고 |', '|---|---|---|---|---|---|---|');
      for (const f of e.fields) L.push(`| ${f.column}${f.id ? ' (PK)' : ''} | ${f.property} | ${f.javaType} | ${f.nullable ? '허용' : '불가'} | ${f.evidence} | ${f.status === 'confirmed' ? '확정' : f.status === 'review' ? '추정·확인' : '충돌'} | ${f.note ?? ''} |`);
    } else if (e.columnCandidates.length) L.push(`- SQL·resultMap 에서 모은 컬럼 후보(확정 아님): ${e.columnCandidates.join(', ')}`);
    L.push('');
  }
  L.push('## SQL 별 판정', '');
  for (const m of plan.methods) {
    if (m.status === 'READY' && !m.preconditions.length) continue;
    L.push(`### ${m.uid} — ${m.status} · ${m.decision} ${DECISION_LABEL[m.decision]}`);
    L.push(`- 원본: ${m.file}:${m.line} · 구조: ${m.category}${m.structureReasons.length ? ` (${m.structureReasons.join(', ')})` : ''}`);
    if (m.methodName) L.push(`- 메서드: ${m.repositoryClass}.${m.methodName}(${m.params.map((p) => `${p.type} ${p.name}`).join(', ')}) → ${m.returnType ?? '?'}${m.reserved && !m.declare ? ' (상속 — 선언 안 함)' : ''}`);
    for (const r of m.reasons) L.push(`- [${r.code}] ${r.message}`);
    for (const p of m.preconditions) L.push(`- 확인: ${p}`);
    if (m.callers.length) L.push(`- 사용처: ${m.callers.join(', ')} — 기존 DAO·서비스 호출부는 바꾸지 않습니다`);
    L.push('');
  }
  L.push('## 검증 단계', '', '| 단계 | 상태 |', '|---|---|', '| 코드 생성 | 완료 |', '| 구조 검사(경량: 패키지·중괄호·클래스 선언) | 완료 |', '| 대상 빌드(Gradle 컴파일·엔티티 스캔) | 미실행 — 대상 프로젝트·JDK 필요 |', '| DB 결과 대조 | 미실행 — 격리된 테스트 DB·기준 결과 필요 |', '');
  L.push('> 생성된 코드가 목표 프로젝트의 빌드·엔티티 스캔·데이터 검증을 통과하기 전까지 운영 적용 완료로 보지 않습니다.', '');
  return L.join('\n');
}

/** 경량 구조 검사 — 컴파일 대체가 아니다 */
export function checkJavaShape(src: string): string[] {
  const issues: string[] = [];
  if (!/^package [\w.]+;/m.test(src)) issues.push('package 선언 없음');
  if (!/\b(class|interface|record|enum)\s+\w+/.test(src)) issues.push('타입 선언 없음');
  let d = 0;
  for (const ch of src.replace(/"(?:[^"\\]|\\.)*"/g, '""')) {
    if (ch === '{') d++;
    else if (ch === '}') d--;
    if (d < 0) break;
  }
  if (d !== 0) issues.push('중괄호 짝 불일치');
  return issues;
}

export function renderPlanFiles(plan: JpaPlan, sources: Record<string, string> = {}): GeneratedFile[] {
  const jpa = plan.target.jpaPackageEffective;
  const files: GeneratedFile[] = [];
  for (const e of plan.entities) {
    if (e.status !== 'READY') continue;
    const reuse = e.existing?.decision === 'reuse';
    if (!reuse) {
      files.push({ id: `entity:${e.table}`, path: `src/main/java/${pkgPath(e.packageName)}/${e.className}.java`, kind: 'entity', content: renderEntity(e, jpa), dependsOn: e.composite ? [`key:${e.table}`] : [], status: 'READY' });
      if (e.composite) files.push({ id: `key:${e.table}`, path: `src/main/java/${pkgPath(e.packageName)}/${e.composite.className}.java`, kind: 'key', content: renderKeyClass(e, jpa), dependsOn: [], status: 'READY' });
    }
    const ms = plan.methods.filter((m) => m.status === 'READY' && m.table === e.table);
    if (ms.length) {
      files.push({ id: `repo:${e.table}`, path: `src/main/java/${pkgPath(e.packageName)}/${e.className}Repository.java`, kind: 'repository', content: renderRepository(e, ms, plan.target.repositoryExposure), dependsOn: reuse ? [] : [`entity:${e.table}`], status: 'READY' });
    }
  }
  files.push({ id: 'mapping', path: 'mapping.csv', kind: 'mapping', content: renderMappingCsv(plan), dependsOn: [], status: 'READY' });
  files.push({ id: 'review', path: 'review.md', kind: 'review', content: renderReview(plan), dependsOn: [], status: 'READY' });
  const shape = Object.fromEntries(files.filter((f) => f.path.endsWith('.java')).map((f) => [f.path, checkJavaShape(f.content)]));
  const manifest = {
    schemaVersion: 1,
    planId: plan.planId,
    inputHash: plan.inputHash,
    ruleVersion: plan.ruleVersion,
    target: plan.target,
    sources,
    files: files.map((f) => ({ path: f.path, kind: f.kind, status: f.status })),
    verification: {
      generation: '완료',
      structureCheck: Object.values(shape).every((x) => x.length === 0) ? '완료(문제 없음)' : `문제 발견: ${JSON.stringify(shape)}`,
      targetBuild: '미실행',
      dbComparison: '미실행',
    },
    aiCalls: 0,
  };
  files.push({ id: 'manifest', path: 'manifest.json', kind: 'manifest', content: JSON.stringify(manifest, null, 2) + '\n', dependsOn: [], status: 'READY' });
  return files;
}
