/**
 * Phase 5 · Spring·JEUS → Spring Boot 전환 계획.
 * 기존 호환 설정을 우선 유지하고 준비된 범위만 제안한다. JTA/XA 를 단일 로컬 트랜잭션으로 자동 대체하지 않는다.
 * Java SE javax 패키지(javax.sql·javax.crypto·javax.naming 등)는 Jakarta 로 바꾸지 않는다.
 * 인프라가 정해지기 전에는 특정 클라우드 저장소·시크릿 서비스·배포 YAML 을 만들지 않는다.
 */
import type { Inventory, InventoryItem } from './inventory';
import { jpaPackageOf, type MigrationProfile } from './profile';

export type PlanItemStatus = 'draft' | 'needs-decision' | 'blocked' | 'keep';

export interface SpringPlanItem {
  id: string;
  area: 'web' | 'datasource' | 'transaction' | 'security' | 'view' | 'messaging' | 'batch' | 'session' | 'jakarta' | 'library' | 'bean';
  status: PlanItemStatus;
  title: string;
  evidence: string[];
  proposal: string;
  checks: string[];
}

export interface JakartaChange {
  file: string;
  from: string;
  to: string | null;
  status: 'propose' | 'keep-se' | 'pending-target';
  reason: string;
}

export interface SpringPlan {
  items: SpringPlanItem[];
  jakarta: JakartaChange[];
  decisions: string[];
}

const ev = (i: InventoryItem) => `${i.file}:${i.line}`;

export function buildSpringPlan(inv: Inventory, profile: MigrationProfile): SpringPlan {
  const items: SpringPlanItem[] = [];
  const of = (k: InventoryItem['kind']) => inv.items.filter((i) => i.kind === k);

  // 웹 진입점
  const filters = of('filter').sort((a, b) => Number(a.details.order) - Number(b.details.order));
  if (of('servlet').length || filters.length) {
    items.push({
      id: 'web-boot-entry',
      area: 'web',
      status: 'draft',
      title: 'web.xml → Boot 시작 클래스·필터 등록',
      evidence: [...of('servlet'), ...filters, ...of('listener')].map(ev),
      proposal: `DispatcherServlet 매핑(${of('servlet').flatMap((s) => (Array.isArray(s.details.urlPatterns) ? s.details.urlPatterns : [])).join(', ') || '확인 필요'})을 유지하는 Boot 설정. 필터 순서: ${filters.map((f) => f.symbol).join(' → ') || '없음'} (FilterRegistrationBean order 로 보존)`,
      checks: ['필터 순서', '문자셋(CharacterEncodingFilter 값)', 'URL 확장자(*.do) 유지', '오류 페이지 매핑', 'context path'],
    });
  }
  const cp = of('context-path')[0];
  if (cp) items.push({ id: 'web-context-path', area: 'web', status: 'draft', title: `context path ${cp.symbol} 유지`, evidence: [ev(cp)], proposal: `server.servlet.context-path: ${cp.symbol}`, checks: ['프록시·게이트웨이 경로와 일치'] });
  for (const e of of('error-page')) items.push({ id: `web-error-${e.symbol}`, area: 'web', status: 'draft', title: `오류 페이지 ${e.symbol}`, evidence: [ev(e)], proposal: `ErrorPage 등록 (${String(e.details.location)})`, checks: ['상태 코드·본문 동일'] });

  // DataSource / JNDI / XA
  const jndi = [...new Map(of('jndi').map((j) => [j.symbol, j])).values()];
  const xa = of('xa');
  const xaHint = of('jndi').some((j) => j.details.xaHint === true);
  if (jndi.length) {
    const blocked = (jndi.length > 1 && (xa.length > 0 || xaHint)) || xa.length > 0;
    items.push({
      id: 'ds-jndi',
      area: 'datasource',
      status: 'needs-decision',
      title: `JNDI DataSource ${jndi.length}개 → 외부 설정 참조`,
      evidence: of('jndi').map(ev),
      proposal: jndi.map((j) => `${j.symbol} → spring.datasource(${dsKey(j.symbol)}).url=\${${envKey(j.symbol)}_URL}`).join('; '),
      checks: ['여러 DB 각각의 DataSource·트랜잭션 매니저 명시', '풀 설정', '장애 복구', '자격증명 주입(값 저장 금지)'],
    });
    if (blocked) {
      items.push({
        id: 'tx-xa',
        area: 'transaction',
        status: 'blocked',
        title: 'JTA/XA 분산 트랜잭션 — 단일 로컬 트랜잭션 자동 대체 금지',
        evidence: [...xa, ...of('jndi').filter((j) => j.details.xaHint)].map(ev),
        proposal: '기존 경계 유지 또는 승인된 대체 설계(예: 보상 트랜잭션·아웃박스)가 필요합니다. 도구는 DataSourceTransactionManager 하나로 바꾸는 변경안을 만들지 않습니다.',
        checks: ['두 자원 중 하나만 성공하는 상황', '롤백 범위', '재처리'],
      });
    }
  }
  for (const adv of of('tx-advice')) {
    items.push({
      id: `tx-advice-${adv.symbol}`,
      area: 'transaction',
      status: 'draft',
      title: `XML transaction advice ${adv.symbol} → 명시적 @Transactional 후보`,
      evidence: [ev(adv), ...of('aop').map(ev)],
      proposal: (Array.isArray(adv.details.methods) ? adv.details.methods : []).map((m) => `@Transactional(${m.replace(/name=\S+\s*/, '').replace(/read-only=true/, 'readOnly = true').replace(/rollback-for=(\S+)/, 'rollbackFor = $1.class').replace(/propagation=(\w+)/, 'propagation = Propagation.$1').trim()}) ← ${/name=(\S+)/.exec(m)?.[1] ?? ''}`).join('; '),
      checks: ['propagation', 'isolation', 'rollbackFor(checked 예외)', 'readOnly 를 보안 장치로 쓰지 않음', '프록시와 자기 호출'],
    });
  }
  // 보안·세션
  for (const s of of('security')) items.push({ id: `sec-${s.symbol}`, area: 'security', status: 'needs-decision', title: '컨테이너 인증 → 회사 표준 인증 연동 지점', evidence: [ev(s)], proposal: `보호 URL ${(s.details.urlPatterns as string[]).join(', ')} · 역할 ${(s.details.roles as string[]).join(', ')}`, checks: ['역할', 'URL 보호', '세션 만료', '401·403', '로그아웃'] });
  for (const f of filters.filter((x) => !/^org\.springframework/.test(String(x.details.class)))) items.push({ id: `sec-filter-${f.symbol}`, area: 'security', status: 'needs-decision', title: `사내 필터 ${f.symbol} (${String(f.details.class)})`, evidence: [ev(f)], proposal: '공급 라이브러리·대체 방안 결정 전까지 보류', checks: ['순서', '적용 URL'] });
  for (const s of of('session')) items.push({ id: `session-${s.symbol}`, area: 'session', status: 'needs-decision', title: '세션 구조', evidence: [ev(s)], proposal: '다중 인스턴스에서 승인된 공유 세션 저장소 결정 필요 (특정 클라우드 서비스 임의 지정 안 함)', checks: ['인스턴스 교체 시 로그인 유지', '타임아웃'] });
  // 뷰·메시징·배치
  const jsp = of('jsp');
  if (jsp.length) items.push({ id: 'view-jsp', area: 'view', status: 'needs-decision', title: `JSP ${jsp.length}개`, evidence: jsp.map(ev), proposal: '실행형 JAR 에서 JSP 제약이 있습니다 — WAR 호환 배포 유지 또는 별도 뷰 이관 작업으로 분리. REST 로 일괄 변경하지 않음', checks: ['taglib', '문자셋', 'redirect'] });
  for (const j of of('jms')) items.push({ id: `jms-${j.symbol}`, area: 'messaging', status: 'needs-decision', title: `JMS ${j.symbol}`, evidence: [ev(j)], proposal: '브로커·재전송·순서 보장 방식 결정 후 이관 (JEUS 제공 ConnectionFactory 대체 필요)', checks: ['재전송', '중복 처리', '순서'] });
  for (const b of [...of('batch'), ...of('scheduled')]) items.push({ id: `batch-${b.symbol}`, area: 'batch', status: 'needs-decision', title: `배치 ${b.symbol}${b.details.schedule ? ` (${String(b.details.schedule)})` : ''}`, evidence: [ev(b)], proposal: '기존 실행 주체 유지 또는 단일 실행 보장(분산 락 등) 방안 결정 — 인스턴스 2개에서 중복 실행 금지', checks: ['인스턴스 2개', '재시작', '중복 결제·발송 방지', '시간대'] });
  // 라이브러리·외부 Bean
  for (const l of [...of('shared-library'), ...of('jar').filter((j) => j.details.coordinate === 'unconfirmed'), ...of('dependency').filter((d) => d.details.coordinate === 'unconfirmed')]) items.push({ id: `lib-${l.symbol}`, area: 'library', status: 'blocked', title: `좌표 미확정 라이브러리 ${l.symbol}`, evidence: [ev(l)], proposal: '사내 저장소 좌표·버전·대체 여부를 확인하기 전까지 차단 목록 (임의 JAR 복사·다운로드 안 함)', checks: ['런타임 제공자', '라이선스'] });
  for (const b of of('external-bean')) items.push({ id: `bean-${b.symbol}`, area: 'bean', status: 'blocked', title: `외부 클래스 Bean ${b.symbol}`, evidence: [ev(b)], proposal: `${String(b.details.class)} 공급 JAR 확인 필요`, checks: ['같은 구현체 선택', '초기화 순서'] });

  // javax → jakarta
  const jpa = jpaPackageOf(profile.target);
  const jakarta: JakartaChange[] = [];
  for (const u of of('javax-usage')) {
    for (const imp of (u.details.ee as string[]) ?? []) jakarta.push({ file: u.file, from: imp, to: jpa === 'jakarta' ? imp.replace(/^javax\./, 'jakarta.') : null, status: jpa === 'jakarta' ? 'propose' : 'pending-target', reason: jpa === 'jakarta' ? 'Java EE API — Boot 3(Jakarta EE) 대상' : jpa === 'javax' ? 'Boot 2 대상 — javax 유지' : '대상 Boot 버전 미정 — 확정 후 제안' });
    for (const imp of (u.details.se as string[]) ?? []) jakarta.push({ file: u.file, from: imp, to: null, status: 'keep-se', reason: 'Java SE 패키지 — 치환하지 않음' });
  }
  for (const imp of inv.javax.se) if (!jakarta.some((j) => j.from === imp)) jakarta.push({ file: '(여러 파일)', from: imp, to: null, status: 'keep-se', reason: 'Java SE 패키지 — 치환하지 않음' });
  const decisions = [
    ...(profile.target.bootVersion ? [] : ['대상 Spring Boot 버전']),
    ...(profile.target.javaRelease ? [] : ['대상 Java release']),
    ...(profile.target.database ? [] : ['대상 DB (기존 DB 유지 포함)']),
    '클라우드 실행 방식·세션·배치·인증 표준',
    ...items.filter((i) => i.status === 'needs-decision').map((i) => i.title),
  ];
  return { items, jakarta, decisions };
}

export function dsKey(jndi: string): string {
  return jndi.replace(/^.*\//, '').replace(/DS$/i, '').replace(/[^A-Za-z0-9]/g, '').toLowerCase() || 'main';
}

export function envKey(jndi: string): string {
  return jndi.replace(/^.*\//, '').replace(/([a-z])([A-Z])/g, '$1_$2').replace(/[^A-Za-z0-9]/g, '_').toUpperCase();
}
