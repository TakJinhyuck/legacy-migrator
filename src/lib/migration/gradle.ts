/**
 * Phase 5 · Spring Boot·Gradle 프로젝트 초안 생성기.
 * - 입력 우선순위: 사용자 승인값(프로필) → 회사 표준(승인 시) → 원본 선언 → 검토 후보.
 * - 버전 미확정이면 자리표시자 초안으로 만들고 '빌드 가능'을 단정하지 않는다.
 * - Maven provided·JEUS 공유 JAR 를 일괄 compileOnly 로 바꾸지 않는다. 좌표 미확정 사내 JAR 는 차단 목록으로.
 * - application.yml 에는 환경변수 자리표시자만 쓴다(비밀값 저장 금지). Gradle Wrapper JAR 는 만들지 않는다.
 */
import type { Inventory, InventoryItem } from './inventory';
import { compatibilityIssues, jpaPackageOf, type MigrationProfile } from './profile';
import { dsKey, envKey } from './springPlan';

export interface OutFile {
  path: string;
  content: string;
}

export interface DependencyRow {
  module: string;
  source: string;
  sourceScope: string;
  targetConfiguration: string | null;
  target: string | null;
  status: 'mapped' | 'review' | 'blocked' | 'dropped';
  evidence: string;
  note: string;
}

export interface GradlePreview {
  files: OutFile[];
  dependencies: DependencyRow[];
  blocked: DependencyRow[];
  draft: boolean;
  draftReasons: string[];
  buildable: '미실행';
}

const STARTER: Record<string, string> = {
  'org.springframework:spring-webmvc': 'org.springframework.boot:spring-boot-starter-web',
  'org.springframework:spring-web': 'org.springframework.boot:spring-boot-starter-web',
  'org.springframework:spring-jdbc': 'org.springframework.boot:spring-boot-starter-jdbc',
  'org.springframework:spring-context': 'org.springframework.boot:spring-boot-starter',
  'org.springframework:spring-tx': 'org.springframework.boot:spring-boot-starter',
  'org.springframework:spring-aop': 'org.springframework.boot:spring-boot-starter-aop',
  'junit:junit': 'org.springframework.boot:spring-boot-starter-test',
};

const DRIVER: Record<string, string> = {
  mysql: 'com.mysql:mysql-connector-j',
  mariadb: 'org.mariadb.jdbc:mariadb-java-client',
  postgresql: 'org.postgresql:postgresql',
  oracle: 'com.oracle.database.jdbc:ojdbc11',
};

function mapDependency(d: InventoryItem, profile: MigrationProfile): DependencyRow {
  const ga = d.symbol;
  const scope = String(d.details.scope ?? 'compile');
  const base: Omit<DependencyRow, 'targetConfiguration' | 'target' | 'status' | 'note'> = { module: d.module, source: `${ga}:${d.details.version ?? ''}`, sourceScope: scope, evidence: `${d.file}:${d.line}` };
  if (d.details.coordinate === 'project-module') return { ...base, targetConfiguration: 'implementation', target: `project(':${String(d.details.artifactId)}')`, status: 'mapped', note: '같은 프로젝트 모듈' };
  if (d.details.coordinate === 'unconfirmed') return { ...base, targetConfiguration: null, target: null, status: 'blocked', note: String(d.details.note ?? '좌표 미확정') };
  if (STARTER[ga]) return { ...base, targetConfiguration: scope === 'test' ? 'testImplementation' : 'implementation', target: STARTER[ga], status: 'review', note: 'Boot 스타터 후보 — 버전은 Boot BOM 관리' };
  if (/^org\.mybatis:mybatis(-spring)?$/.test(ga)) return { ...base, targetConfiguration: 'implementation', target: 'org.mybatis.spring.boot:mybatis-spring-boot-starter:${mybatisBootVersion}', status: 'review', note: 'MyBatis 유지 시 — Boot 버전과 호환되는 스타터 버전 확인 필요' };
  if (/^com\.oracle:ojdbc/.test(ga)) {
    const db = profile.target.database;
    return { ...base, targetConfiguration: 'runtimeOnly', target: db ? DRIVER[db] : null, status: db ? 'review' : 'review', note: db ? `대상 DB ${db} 드라이버 후보 (원본 provided: 런타임 제공자 확인)` : '대상 DB 미정 — 드라이버 미정' };
  }
  if (scope === 'provided') return { ...base, targetConfiguration: null, target: ga, status: 'review', note: 'provided — 실행형 JAR 에서는 누가 제공하는지 검증 필요. compileOnly 로 일괄 변경하지 않음' };
  if (/^javax\.servlet:(servlet-api|javax\.servlet-api)$/.test(ga)) return { ...base, targetConfiguration: null, target: null, status: 'dropped', note: '내장 서버(스타터 web)가 제공 — 대상 확인' };
  if (/^javax\.servlet:jstl$/.test(ga)) return { ...base, targetConfiguration: 'implementation', target: jpaPackageOf(profile.target) === 'jakarta' ? 'jakarta.servlet.jsp.jstl:jakarta.servlet.jsp.jstl-api' : ga, status: 'review', note: 'JSP 유지 시에만' };
  const conf = scope === 'test' ? 'testImplementation' : scope === 'runtime' ? 'runtimeOnly' : 'implementation';
  return { ...base, targetConfiguration: conf, target: `${ga}:${d.details.version ?? '${version}'}`, status: 'review', note: '원본 좌표 유지 후보 — 대상 Java·Boot 호환 확인' };
}

const ph = (name: string) => `<미정:${name}>`;

export function generateGradleProject(inv: Inventory, profile: MigrationProfile, opts: { projectName?: string } = {}): GradlePreview {
  const t = profile.target;
  const draftReasons: string[] = [];
  if (!t.bootVersion) draftReasons.push('Spring Boot 버전 미정');
  if (!t.javaRelease) draftReasons.push('Java release 미정');
  if (!t.gradleVersion) draftReasons.push('Gradle 버전 미정(Wrapper 미생성)');
  if (!t.basePackage) draftReasons.push('기본 패키지 미정');
  if (!t.database) draftReasons.push('대상 DB 미정');
  for (const i of compatibilityIssues(t)) if (i.severity === 'error') draftReasons.push(`비호환: ${i.message}`);
  draftReasons.push('대상 빌드 미실행 — 빌드 가능 여부를 단정하지 않음');
  const pkg = t.basePackage ?? 'example.migration';
  const pkgPath = pkg.replace(/\./g, '/');
  const name = (opts.projectName ?? inv.rootName).replace(/[^A-Za-z0-9-]/g, '-').toLowerCase() || 'migrated-app';
  const appClass = name.split('-').map((s) => s[0]?.toUpperCase() + s.slice(1)).join('').replace(/^\d/, 'App$&') + 'Application';

  const deps = inv.items.filter((i) => i.kind === 'dependency').map((d) => mapDependency(d, profile));
  const jarRows: DependencyRow[] = inv.items.filter((i) => i.kind === 'jar').map((j) => ({
    module: j.module,
    source: j.symbol,
    sourceScope: 'WEB-INF/lib·lib (로컬 JAR)',
    targetConfiguration: null,
    target: null,
    status: j.details.coordinate === 'unconfirmed' ? 'blocked' : 'review',
    evidence: j.file,
    note: j.details.coordinate === 'unconfirmed' ? '좌표 미확정 로컬 JAR — 사내 저장소 좌표 확인 전 차단' : '공개 라이브러리 후보 — 저장소 좌표로 교체 검토 (JAR 복사 안 함)',
  }));
  for (const l of inv.items.filter((i) => i.kind === 'shared-library')) jarRows.push({ module: l.module, source: `JEUS 공유 라이브러리 ${l.symbol}`, sourceScope: 'container-shared', targetConfiguration: null, target: null, status: 'blocked', evidence: `${l.file}:${l.line}`, note: '컨테이너 제공 — 실제 제공자·좌표 확인 필요' });
  const all = [...deps, ...jarRows];
  const blocked = all.filter((d) => d.status === 'blocked');
  const wanted = new Map<string, string>();
  for (const d of all) if (d.target && d.targetConfiguration && !d.target.startsWith('project(')) wanted.set(`${d.targetConfiguration} '${d.target}'`, d.note);
  if (t.database && DRIVER[t.database]) wanted.set(`runtimeOnly '${DRIVER[t.database]}'`, '대상 DB 드라이버');
  wanted.set(`implementation 'org.springframework.boot:spring-boot-starter-data-jpa'`, 'Phase 4 Entity·Repository 사용 시');
  wanted.set(`testImplementation 'org.springframework.boot:spring-boot-starter-test'`, '테스트');

  const dsl = t.dsl ?? 'groovy';
  const bootVer = t.bootVersion ?? ph('bootVersion');
  const files: OutFile[] = [];
  files.push({ path: 'settings.gradle', content: `rootProject.name = '${name}'\n` });
  files.push({
    path: 'build.gradle',
    content: [
      `// 생성: legacy-migrator · 초안${draftReasons.length ? ` — ${draftReasons.join(' / ')}` : ''}`,
      `// DSL: ${dsl}${t.dsl ? '' : ' (미정 — Groovy 로 표시)'}`,
      'plugins {',
      "    id 'java'",
      `    id 'org.springframework.boot' version '${bootVer}'`,
      "    id 'io.spring.dependency-management' version '<미정:dependencyManagementVersion>'",
      '}',
      '',
      `group = '${pkg}'`,
      `java { toolchain { languageVersion = JavaLanguageVersion.of(${t.javaRelease ?? ph('javaRelease')}) } }`,
      "tasks.withType(JavaCompile).configureEach { options.encoding = 'UTF-8' }",
      '',
      'repositories {',
      '    // 승인된 저장소만 사용 — 회사 저장소 주소는 회사 표준 등록 후 결정',
      '    mavenCentral()',
      '}',
      '',
      'dependencies {',
      ...[...wanted.entries()].sort().map(([dep, note]) => `    ${dep} // ${note}`),
      ...blocked.map((b) => `    // BLOCKED: ${b.source} — ${b.note}`),
      '}',
      '',
      "tasks.named('test') { useJUnitPlatform() }",
      '',
    ].join('\n'),
  });
  const jndi = [...new Set(inv.items.filter((i) => i.kind === 'jndi').map((j) => j.symbol))].sort();
  const cp = inv.items.find((i) => i.kind === 'context-path')?.symbol;
  const session = inv.items.find((i) => i.kind === 'session' && i.details.timeoutMinutes)?.details.timeoutMinutes;
  const yml = ['# 환경변수 자리표시자만 사용 — 비밀값을 파일에 쓰지 않습니다', 'server:', `  servlet:${cp ? `\n    context-path: ${cp}` : ''}${session ? `\n    session:\n      timeout: ${session}m` : ''}`, 'spring:'];
  if (jndi.length <= 1) {
    const j = jndi[0] ?? 'jdbc/main';
    yml.push('  datasource:', `    url: \${${envKey(j)}_URL}`, `    username: \${${envKey(j)}_USERNAME}`, `    password: \${${envKey(j)}_PASSWORD}`);
  } else {
    yml.push('  # DataSource 가 여러 개입니다 — Boot 자동 설정 하나로 합치지 않습니다. 명시적 DataSource·트랜잭션 매니저 설정이 필요합니다.');
    yml.push('app:', '  datasources:');
    for (const j of jndi) yml.push(`    ${dsKey(j)}:`, `      jndi-origin: ${j}`, `      url: \${${envKey(j)}_URL}`, `      username: \${${envKey(j)}_USERNAME}`, `      password: \${${envKey(j)}_PASSWORD}`);
  }
  const keys = inv.items.filter((i) => i.kind === 'config-key' && !i.details.secret && !/^db\./.test(String(i.details.key)));
  if (keys.length) {
    yml.push('legacy:', '  # 원본 properties 키 (값은 원본 확인 후 이관)');
    for (const k of keys) yml.push(`  # ${k.details.key} ← ${k.file}`);
  }
  files.push({ path: 'src/main/resources/application.yml', content: yml.join('\n') + '\n' });
  files.push({
    path: `src/main/java/${pkgPath}/${appClass}.java`,
    content: `package ${pkg};\n\nimport org.springframework.boot.SpringApplication;\nimport org.springframework.boot.autoconfigure.SpringBootApplication;\n\n@SpringBootApplication\npublic class ${appClass} {\n    public static void main(String[] args) {\n        SpringApplication.run(${appClass}.class, args);\n    }\n}\n`,
  });
  files.push({
    path: `src/test/java/${pkgPath}/${appClass}Tests.java`,
    content: `package ${pkg};\n\nimport org.junit.jupiter.api.Test;\nimport org.springframework.boot.test.context.SpringBootTest;\n\n/** 컨텍스트 기동 시험 — 생성만 했으며 실행하지 않았습니다(미실행). */\n@SpringBootTest\nclass ${appClass}Tests {\n    @Test\n    void contextLoads() {\n    }\n}\n`,
  });
  const csv = (rows: DependencyRow[]) => ['module,source,sourceScope,targetConfiguration,target,status,evidence,note', ...rows.map((r) => [r.module, r.source, r.sourceScope, r.targetConfiguration ?? '', r.target ?? '', r.status, r.evidence, r.note].map((v) => (/[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v)).join(','))].join('\n') + '\n';
  files.push({ path: 'migration/dependency-scope.csv', content: csv(all) });
  files.push({ path: 'migration/blocked-dependencies.csv', content: csv(blocked) });
  const modules = inv.items.filter((i) => i.kind === 'module');
  files.push({
    path: 'migration/READINESS.md',
    content: [
      `# 운영 준비 체크리스트 — ${name}`,
      '',
      `상태: **${draftReasons.length > 1 ? '초안' : '검토 대기'}** · 대상 빌드: **미실행** · 동작 대조: **미실행**`,
      '',
      '## 초안 사유',
      ...draftReasons.map((r) => `- ${r}`),
      '',
      '## 원본 모듈',
      ...modules.map((m) => `- ${m.symbol} (${m.file}) 인코딩 ${m.details.encoding ?? '미상'} · source ${m.details.source ?? '미상'}`),
      '',
      '## 차단 라이브러리',
      ...(blocked.length ? blocked.map((b) => `- ${b.source}: ${b.note}`) : ['- 없음']),
      '',
      '## 필요한 도구와 절차 (자동 실행하지 않음)',
      `- JDK ${t.javaRelease ?? '<미정>'} 과 승인된 Gradle ${t.gradleVersion ?? '<미정>'} (Wrapper 는 회사 템플릿 또는 검증된 설치본으로 준비)`,
      '- 승인된 작업 사본에서 네트워크 없는 모드로 `gradle build` → 결과를 verification/ 에 기록',
      '- 컨텍스트 기동·Repository 등록·전후 동작 대조는 별도 단계',
      '',
    ].join('\n'),
  });
  return { files, dependencies: all, blocked, draft: draftReasons.length > 1, draftReasons, buildable: '미실행' };
}
