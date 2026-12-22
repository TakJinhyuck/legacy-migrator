/**
 * Phase 6 · 대상 프로필 (회사 표준 하드코딩 금지).
 * - baseline: 모든 대상 값이 null(미확정)인 시작 프로필. 회사 승인 표시 없음.
 * - fixture: 합성 예제 전용 프로필(JDK 21·Boot 3 계열 후보). 실제 회사 설정에 복사하지 않는다.
 * - company: 승인된 표준 개정에서만 만들어진다 (standards.ts).
 * - 허용 목록 스키마만 받는다. JSON 에 임의 JavaScript·셸·SQL 실행 지시를 허용하지 않는다.
 */

export interface TargetSettings {
  javaRelease: number | null;
  bootVersion: string | null;
  gradleVersion: string | null;
  dsl: 'groovy' | 'kotlin' | null;
  database: 'mysql' | 'oracle' | 'postgresql' | 'mariadb' | null;
  basePackage: string | null;
}

export interface ProfileDefaults {
  repositoryExposure: 'minimal' | 'crud';
  preferConstructorInjection: boolean;
  generateLombok: boolean;
  preservePublicContract: boolean;
  allowAutomaticWrites: boolean;
}

export interface MigrationProfile {
  schemaVersion: 1;
  profileId: string;
  revision: number;
  mode: 'baseline' | 'fixture' | 'company';
  /** 승인된 표준 개정 ID. 없으면 null — '회사 표준 미등록' */
  companyStandard: { standardId: string; revision: number; approvedRules: string[] } | null;
  target: TargetSettings;
  defaults: ProfileDefaults;
  ai: { automatic: false };
}

export const BASELINE_PROFILE: MigrationProfile = {
  schemaVersion: 1,
  profileId: 'starter-local',
  revision: 1,
  mode: 'baseline',
  companyStandard: null,
  target: { javaRelease: null, bootVersion: null, gradleVersion: null, dsl: null, database: null, basePackage: null },
  defaults: { repositoryExposure: 'minimal', preferConstructorInjection: true, generateLombok: false, preservePublicContract: true, allowAutomaticWrites: false },
  ai: { automatic: false },
};

/** 합성 예제 전용. 정확한 버전 조합은 검증 후 고정해야 하며 회사 설정이 아니다. */
export const FIXTURE_PROFILE: MigrationProfile = {
  ...BASELINE_PROFILE,
  profileId: 'fixture-example',
  mode: 'fixture',
  target: { javaRelease: 21, bootVersion: '3.3.5', gradleVersion: '8.10', dsl: 'groovy', database: 'mysql', basePackage: 'example.member' },
};

export interface ProfileIssue {
  path: string;
  code: 'UNKNOWN_KEY' | 'TYPE' | 'FORBIDDEN_CONTENT' | 'INCOMPATIBLE' | 'UNDECIDED' | 'INVALID';
  message: string;
  severity: 'error' | 'warning' | 'info';
}

export interface ProfileValidation {
  ok: boolean;
  /** 422 대상: 불가능한 설정 */
  impossible: boolean;
  profile: MigrationProfile | null;
  issues: ProfileIssue[];
  undecided: string[];
  /** 적용 가능 기능 */
  capabilities: { feature: string; available: boolean; reason: string }[];
  companyApproved: boolean;
}

const ALLOWED: Record<string, string[]> = {
  '': ['schemaVersion', 'profileId', 'revision', 'mode', 'companyStandard', 'target', 'defaults', 'ai'],
  target: ['javaRelease', 'bootVersion', 'gradleVersion', 'dsl', 'database', 'basePackage'],
  defaults: ['repositoryExposure', 'preferConstructorInjection', 'generateLombok', 'preservePublicContract', 'allowAutomaticWrites'],
  ai: ['automatic'],
  companyStandard: ['standardId', 'revision', 'approvedRules'],
};

/** 실행 지시로 보이는 문자열 (스크립트·셸·SQL·URL 스킴) */
const FORBIDDEN_TEXT = /<\s*script|javascript:|\$\(|`|;\s*(rm|del|curl|wget|powershell|cmd|sh)\b|\b(DROP|DELETE|TRUNCATE|ALTER|INSERT|UPDATE)\s+(TABLE|FROM|INTO)?\b|\beval\s*\(|\bFunction\s*\(|require\s*\(|child_process|\bexec\s*\(|https?:\/\/|file:\/\//i;

export function findForbiddenContent(v: unknown, at = ''): ProfileIssue[] {
  const out: ProfileIssue[] = [];
  if (typeof v === 'string') {
    if (FORBIDDEN_TEXT.test(v)) out.push({ path: at, code: 'FORBIDDEN_CONTENT', message: '실행 지시·URL 로 보이는 값은 허용하지 않습니다', severity: 'error' });
  } else if (Array.isArray(v)) v.forEach((x, i) => out.push(...findForbiddenContent(x, `${at}[${i}]`)));
  else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) {
    if (/^(command|script|exec|shell|run|sql|url|hook)$/i.test(k)) out.push({ path: `${at}.${k}`, code: 'FORBIDDEN_CONTENT', message: `실행형 키 "${k}" 는 허용하지 않습니다`, severity: 'error' });
    out.push(...findForbiddenContent(x, at ? `${at}.${k}` : k));
  }
  return out;
}

const PACKAGE = /^[a-zA-Z_][a-zA-Z0-9_]*(\.[a-zA-Z_][a-zA-Z0-9_]*)*$/;
const VERSION = /^\d+(\.\d+){0,3}([.-][A-Za-z0-9]+)?$/;

function majorOf(v: string | null): number | null {
  const m = v ? /^(\d+)/.exec(v) : null;
  return m ? Number(m[1]) : null;
}

/**
 * 버전 조합 검사 — 근거는 rules.ts 카탈로그(sourceUrl·checkedOn)에 둔다.
 * Boot 3.x 는 Java 17 이상, Boot 2.x 는 javax 패키지를 쓴다.
 */
export function compatibilityIssues(t: TargetSettings): ProfileIssue[] {
  const out: ProfileIssue[] = [];
  const boot = majorOf(t.bootVersion);
  if (boot !== null && boot >= 3 && t.javaRelease !== null && t.javaRelease < 17) out.push({ path: 'target.javaRelease', code: 'INCOMPATIBLE', message: `Spring Boot ${t.bootVersion} 은 Java 17 이상이 필요합니다 (현재 ${t.javaRelease}) — 규칙 BOOT3-JAVA17`, severity: 'error' });
  if (boot !== null && boot < 2) out.push({ path: 'target.bootVersion', code: 'INCOMPATIBLE', message: 'Spring Boot 1.x 는 대상 후보로 지원하지 않습니다', severity: 'error' });
  const gradle = majorOf(t.gradleVersion);
  if (boot !== null && boot >= 3 && gradle !== null && gradle < 7) out.push({ path: 'target.gradleVersion', code: 'INCOMPATIBLE', message: `Spring Boot 3 Gradle 플러그인은 Gradle 7.x 이상이 필요합니다 (현재 ${t.gradleVersion}) — 규칙 BOOT3-GRADLE7`, severity: 'error' });
  if (t.javaRelease !== null && t.gradleVersion !== null && t.javaRelease >= 21 && gradle !== null && gradle < 8) out.push({ path: 'target.gradleVersion', code: 'INCOMPATIBLE', message: `Java ${t.javaRelease} 로 Gradle 을 실행하려면 Gradle 8.5 이상이 필요합니다 — 규칙 GRADLE-JAVA21 (toolchain 분리 시 예외 가능)`, severity: 'warning' });
  return out;
}

export function jpaPackageOf(t: TargetSettings): 'jakarta' | 'javax' | null {
  const boot = majorOf(t.bootVersion);
  return boot === null ? null : boot >= 3 ? 'jakarta' : 'javax';
}

export function undecidedOf(p: MigrationProfile): string[] {
  return Object.entries(p.target).filter(([, v]) => v === null).map(([k]) => `target.${k}`);
}

/** 프로필 검증 — 허용 목록·타입·호환성·미결정 값 */
export function validateProfile(raw: unknown): ProfileValidation {
  const issues: ProfileIssue[] = [];
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, impossible: true, profile: null, issues: [{ path: '', code: 'TYPE', message: '프로필은 JSON 객체여야 합니다', severity: 'error' }], undecided: [], capabilities: [], companyApproved: false };
  issues.push(...findForbiddenContent(raw));
  const walkKeys = (obj: Record<string, unknown>, at: string) => {
    for (const k of Object.keys(obj)) {
      if (!(ALLOWED[at] ?? []).includes(k)) issues.push({ path: at ? `${at}.${k}` : k, code: 'UNKNOWN_KEY', message: `허용되지 않는 키입니다: ${k}`, severity: 'error' });
      else if (ALLOWED[k] && obj[k] && typeof obj[k] === 'object' && !Array.isArray(obj[k])) walkKeys(obj[k] as Record<string, unknown>, k);
    }
  };
  const r = raw as Record<string, unknown>;
  walkKeys(r, '');
  const t = (r.target ?? {}) as Record<string, unknown>;
  const d = (r.defaults ?? {}) as Record<string, unknown>;
  const nullableNum = (v: unknown, path: string) => {
    if (v === null || v === undefined) return null;
    if (typeof v !== 'number' || !Number.isInteger(v) || v < 6 || v > 40) {
      issues.push({ path, code: 'TYPE', message: 'Java release 는 6~40 정수 또는 null', severity: 'error' });
      return null;
    }
    return v;
  };
  const nullableStr = (v: unknown, path: string, re: RegExp) => {
    if (v === null || v === undefined || v === '') return null;
    if (typeof v !== 'string' || !re.test(v)) {
      issues.push({ path, code: 'TYPE', message: '형식이 올바르지 않습니다', severity: 'error' });
      return null;
    }
    return v;
  };
  const oneOf = <T extends string>(v: unknown, path: string, allowed: readonly T[]): T | null => {
    if (v === null || v === undefined) return null;
    if (!allowed.includes(v as T)) {
      issues.push({ path, code: 'TYPE', message: `${allowed.join('/')} 또는 null`, severity: 'error' });
      return null;
    }
    return v as T;
  };
  const target: TargetSettings = {
    javaRelease: nullableNum(t.javaRelease, 'target.javaRelease'),
    bootVersion: nullableStr(t.bootVersion, 'target.bootVersion', VERSION),
    gradleVersion: nullableStr(t.gradleVersion, 'target.gradleVersion', VERSION),
    dsl: oneOf(t.dsl, 'target.dsl', ['groovy', 'kotlin'] as const),
    database: oneOf(t.database, 'target.database', ['mysql', 'oracle', 'postgresql', 'mariadb'] as const),
    basePackage: nullableStr(t.basePackage, 'target.basePackage', PACKAGE),
  };
  const bool = (v: unknown, def: boolean) => (typeof v === 'boolean' ? v : def);
  const mode = oneOf(r.mode, 'mode', ['baseline', 'fixture', 'company'] as const) ?? 'baseline';
  const cs = r.companyStandard as MigrationProfile['companyStandard'] | undefined;
  if (mode === 'company' && !cs) issues.push({ path: 'companyStandard', code: 'INVALID', message: 'company 모드는 승인된 표준 개정이 필요합니다', severity: 'error' });
  if ((r.ai as Record<string, unknown> | undefined)?.automatic === true) issues.push({ path: 'ai.automatic', code: 'INVALID', message: 'AI 자동 호출은 허용하지 않습니다 (명시적 버튼에서만)', severity: 'error' });
  if (d.allowAutomaticWrites === true) issues.push({ path: 'defaults.allowAutomaticWrites', code: 'INVALID', message: '쓰기 SQL 자동 전환은 검증 전까지 허용하지 않습니다', severity: 'warning' });
  const profile: MigrationProfile = {
    schemaVersion: 1,
    profileId: typeof r.profileId === 'string' && /^[\w.-]{1,64}$/.test(r.profileId) ? r.profileId : 'unnamed',
    revision: typeof r.revision === 'number' && r.revision >= 1 ? Math.floor(r.revision) : 1,
    mode,
    companyStandard: cs ?? null,
    target,
    defaults: {
      repositoryExposure: d.repositoryExposure === 'crud' ? 'crud' : 'minimal',
      preferConstructorInjection: bool(d.preferConstructorInjection, true),
      generateLombok: bool(d.generateLombok, false),
      preservePublicContract: bool(d.preservePublicContract, true),
      allowAutomaticWrites: false,
    },
    ai: { automatic: false },
  };
  issues.push(...compatibilityIssues(target));
  const undecided = undecidedOf(profile);
  for (const u of undecided) issues.push({ path: u, code: 'UNDECIDED', message: '미확정 — 자리표시자로 생성합니다', severity: 'info' });
  const errors = issues.filter((i) => i.severity === 'error');
  const capabilities = [
    { feature: '파일 목록·SQL 위험·함수 후보·프로필 비교', available: true, reason: '대상 값과 무관' },
    { feature: 'JPA Entity·Repository 미리보기', available: true, reason: target.bootVersion ? `${jpaPackageOf(target)} 패키지` : 'Boot 미정 — jakarta 예제로 표시하되 확정 아님' },
    { feature: 'Gradle 프로젝트 초안', available: true, reason: target.bootVersion && target.gradleVersion && target.javaRelease ? '버전 지정됨 — 빌드는 별도 검증 필요' : '버전 미정 — 자리표시자 초안(빌드 가능 단정 금지)' },
    { feature: 'Stream.toList·record·isBlank 등 최신 Java 제안', available: (target.javaRelease ?? 0) >= 16, reason: target.javaRelease ? `Java ${target.javaRelease}` : 'Java release 미정 — 문법 제안 보류' },
    { feature: '회사 표준 적용(patches/03-company)', available: !!profile.companyStandard, reason: profile.companyStandard ? `승인본 ${profile.companyStandard.standardId}@${profile.companyStandard.revision}` : '회사 표준 미등록' },
  ];
  return { ok: errors.length === 0, impossible: errors.some((e) => e.code === 'INCOMPATIBLE'), profile, issues, undecided, capabilities, companyApproved: profile.mode === 'company' && !!profile.companyStandard };
}
