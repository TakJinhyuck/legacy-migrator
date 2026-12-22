/**
 * Phase 6 · Spring 개발 패턴 관찰.
 * 표준 프로젝트(또는 레거시·대상)에서 패턴을 모듈별로 집계해 '관찰 9/12, 예외 3건' 형태로 보여준다.
 * 관찰은 승인 전까지 추천 근거일 뿐이며, 통계만으로 예외 파일까지 바꾸지 않는다.
 * 주입 대상이 모호하거나 트랜잭션 경계가 불확실하면 자동 변환을 막는 위험 항목을 만든다.
 */
import type { JavaClass, ScanResult } from '../scanner/types';

export interface PatternObservation {
  id: string;
  title: string;
  observed: number;
  total: number;
  /** "관찰 n/m, 예외 k건" */
  text: string;
  samples: string[];
  exceptions: string[];
  /** 관찰된 대표 값 (예: 공통 응답 클래스) */
  value: string | null;
}

export interface PatternRisk {
  id: string;
  kind: 'ambiguous-injection' | 'self-invocation' | 'checked-exception-rollback' | 'multiple-tx-managers' | 'view-controller';
  file: string;
  line: number;
  message: string;
  blocks: string;
}

export interface PatternAnalysis {
  observations: PatternObservation[];
  risks: PatternRisk[];
}

const obs = (id: string, title: string, hits: JavaClass[] | string[], all: (JavaClass | string)[], value: string | null = null): PatternObservation => {
  const f = (x: JavaClass | string) => (typeof x === 'string' ? x : x.file);
  const hitFiles = new Set(hits.map(f));
  const allFiles = [...new Set(all.map(f))];
  const exceptions = allFiles.filter((x) => !hitFiles.has(x));
  return { id, title, observed: hitFiles.size, total: allFiles.length, text: allFiles.length ? `관찰 ${hitFiles.size}/${allFiles.length}, 예외 ${exceptions.length}건` : '해당 없음', samples: [...hitFiles].slice(0, 5), exceptions, value };
};

const isController = (c: JavaClass) => c.annotations.some((a) => a.name === 'Controller' || a.name === 'RestController');
const isRest = (c: JavaClass) => c.annotations.some((a) => a.name === 'RestController');
const generic = (t: string) => /^(\w+)<(.+)>$/.exec(t.replace(/\s+/g, ''));

export function analyzePatterns(scan: ScanResult, sources: Map<string, string>, txAdviceMethods: string[] = []): PatternAnalysis {
  const classes = scan.classes;
  const observations: PatternObservation[] = [];
  const risks: PatternRisk[] = [];
  // 공통 응답 래퍼 — 프로젝트 안의 제네릭 클래스가 Controller 반환형에 쓰이는지
  const genericProjectTypes = new Set([...sources.values()].flatMap((src) => [...src.matchAll(/\b(?:class|record)\s+(\w+)\s*</g)].map((m) => m[1])));
  const restControllers = classes.filter((c) => isController(c) && (isRest(c) || c.methods.some((m) => m.annotations.some((a) => a.name === 'ResponseBody'))));
  const fullReturn = (c: JavaClass, m: JavaClass['methods'][number]) => {
    const head = (sources.get(c.file) ?? '').split(/\r?\n/).slice(Math.max(0, m.startLine - 1), m.line).join(' ');
    return new RegExp(`([\\w.]+(?:<[\\w<>,.?\\s\\[\\]]*>)?(?:\\[\\])?)\\s+${m.name}\\s*\\(`).exec(head)?.[1] ?? m.returnType;
  };
  const wrapperOf = (c: JavaClass): string | null => {
    for (const m of c.methods.filter((x) => x.mapping)) {
      let t = fullReturn(c, m).replace(/\s+/g, '');
      const outer = generic(t);
      if (outer && outer[1] === 'ResponseEntity') t = outer[2];
      const g = generic(t);
      if (g && genericProjectTypes.has(g[1])) return g[1];
    }
    return null;
  };
  const wrapperCounts = new Map<string, number>();
  for (const c of restControllers) {
    const w = wrapperOf(c);
    if (w) wrapperCounts.set(w, (wrapperCounts.get(w) ?? 0) + 1);
  }
  const topWrapper = [...wrapperCounts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
  observations.push(obs('response-wrapper', `REST Controller 공통 응답${topWrapper ? ` (${topWrapper})` : ''}`, restControllers.filter((c) => wrapperOf(c) === topWrapper && topWrapper), restControllers, topWrapper));
  // 생성자 주입 vs 필드 주입
  const beans = classes.filter((c) => c.annotations.some((a) => ['Controller', 'RestController', 'Service', 'Component', 'Repository'].includes(a.name)) && !c.isInterface);
  const fieldInjected = beans.filter((c) => c.fields.some((f) => f.annotations.some((a) => ['Autowired', 'Resource', 'Inject'].includes(a.name))));
  const ctorInjected = beans.filter((c) => !fieldInjected.includes(c) && new RegExp(`public\\s+${c.name}\\s*\\(\\s*\\w`).test(sources.get(c.file) ?? ''));
  observations.push(obs('constructor-injection', '생성자 주입', ctorInjected, beans.filter((c) => fieldInjected.includes(c) || ctorInjected.includes(c))));
  // Service 인터페이스 분리
  const services = classes.filter((c) => c.annotations.some((a) => a.name === 'Service'));
  observations.push(obs('service-interface', 'Service 인터페이스 분리', services.filter((c) => c.implementsNames.length > 0), services));
  // Repository 기반 인터페이스
  const repos = classes.filter((c) => c.isInterface && /Repository$/.test(c.name));
  const repoBase = new Map<string, number>();
  for (const r of repos) {
    const base = (r.extendsName ?? '').replace(/<.*/, '');
    if (base) repoBase.set(base, (repoBase.get(base) ?? 0) + 1);
  }
  const topRepo = [...repoBase.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
  observations.push(obs('repository-base', `Repository 상위 인터페이스${topRepo ? ` (${topRepo})` : ''}`, repos.filter((r) => (r.extendsName ?? '').startsWith(topRepo ?? '\u0000')), repos, topRepo));
  // Entity 감사 필드·공통 상위 클래스
  const entities = classes.filter((c) => c.annotations.some((a) => a.name === 'Entity'));
  const mapped = classes.filter((c) => c.annotations.some((a) => a.name === 'MappedSuperclass'));
  observations.push(obs('entity-audit', `Entity 공통 상위 클래스${mapped[0] ? ` (${mapped[0].name})` : ''}`, entities.filter((e) => mapped.some((m) => m.name === e.extendsName)), entities, mapped[0]?.name ?? null));
  // 업무 예외 상속
  const exceptions = classes.filter((c) => /Exception$/.test(c.name));
  observations.push(obs('exception-base', '업무 예외 상위 클래스', exceptions.filter((c) => /RuntimeException$/.test(c.extendsName ?? '')), exceptions, exceptions[0]?.name ?? null));
  // DTO record
  const records = [...sources.entries()].filter(([, s]) => /\brecord\s+\w+\s*[<(]/.test(s)).map(([f]) => f);
  const dtoLike = classes.filter((c) => /(Dto|DTO|Response|Request|VO)$/.test(c.name)).map((c) => c.file);
  observations.push(obs('dto-record', 'DTO record 사용', records.filter((f) => dtoLike.includes(f) || /Response|Dto/.test(f)), [...new Set([...dtoLike, ...records])]));
  // 패키지 구성: 도메인 우선(…/order/OrderController) vs 계층 우선(…/controller/OrderController)
  const layered = classes.filter((c) => /\.(controller|service|repository|dao|web)$/.test(c.packageName));
  observations.push(obs('package-by-layer', '계층별 패키지(controller/service/…)', layered, classes.filter((c) => !c.isInterface || /Repository$/.test(c.name))));

  // ── 위험 ─────────────────────────────────────────────
  // 같은 타입 Bean 여러 개 + qualifier 없는 주입 → 자동 생성자 주입 변환 차단
  const impls = new Map<string, JavaClass[]>();
  for (const c of classes) for (const i of c.implementsNames) impls.set(i.replace(/<.*/, ''), [...(impls.get(i.replace(/<.*/, '')) ?? []), c]);
  for (const c of beans) {
    for (const f of c.fields) {
      const cands = impls.get(f.type.replace(/<.*/, '')) ?? [];
      if (cands.length > 1 && !f.qualifier && !cands.some((x) => x.beanName === f.name)) {
        risks.push({ id: `inject:${c.fqcn}.${f.name}`, kind: 'ambiguous-injection', file: c.file, line: f.line, message: `${f.type} 구현체 ${cands.length}개(${cands.map((x) => `${x.module || '-'}:${x.name}`).join(', ')}) — qualifier·스캔 범위 불명확`, blocks: '생성자 주입 자동 변환' });
      }
    }
  }
  // 자기 호출 — 같은 클래스의 트랜잭션 메서드를 this 로 부르면 프록시가 적용되지 않음
  const txByAnno = (c: JavaClass, name: string) => c.methods.some((m) => m.name === name && m.annotations.some((a) => a.name === 'Transactional'));
  const txByAdvice = (name: string) => txAdviceMethods.some((p) => new RegExp(`^${p.replace(/\*/g, '.*')}$`).test(name));
  for (const c of services) {
    for (const m of c.methods) {
      const src = sources.get(c.file) ?? '';
      const bodyText = src.split(/\r?\n/).slice(m.line, m.endLine).join('\n');
      for (const other of c.methods) {
        if (other.name === m.name || !(txByAnno(c, other.name) || txByAdvice(other.name))) continue;
        if (!new RegExp(`(^|[^\\w.]|this\\s*\\.\\s*)${other.name}\\s*\\(`).test(bodyText)) continue;
        risks.push({ id: `self:${c.fqcn}#${m.name}->${other.name}`, kind: 'self-invocation', file: c.file, line: m.line, message: `${m.name} → this.${other.name}: 자기 호출이라 ${other.name} 의 트랜잭션 설정이 적용되지 않을 수 있음`, blocks: '트랜잭션 전환 완료 판정 (실제 롤백 시험 필요)' });
      }
      const header = new RegExp(`\\b${m.name}\\s*\\([^)]*\\)\\s*throws\\s+([\\w.,\\s]+)\\{`).exec(src)?.[1] ?? '';
      const checked = header.split(',').map((x) => x.trim()).filter((x) => x && !/RuntimeException|Error$/.test(x));
      const tx = m.annotations.find((a) => a.name === 'Transactional');
      if (checked.length && (tx ? !/rollbackFor/.test(tx.args) : txByAdvice(m.name))) {
        risks.push({ id: `checked:${c.fqcn}#${m.name}`, kind: 'checked-exception-rollback', file: c.file, line: m.line, message: `${m.name} 은 checked 예외(${checked.join(', ')})를 던지지만 rollbackFor 근거가 없습니다 — 기본 설정은 checked 예외에서 롤백하지 않음`, blocks: '트랜잭션 전환 완료 판정' });
      }
    }
  }
  // 뷰 이름을 반환하는 Controller — REST 로 일괄 변경·공통 응답 래핑 금지
  for (const c of classes.filter((x) => isController(x) && !isRest(x))) {
    const views = c.methods.filter((m) => m.mapping && /^(String|ModelAndView)$/.test(m.returnType) && !m.annotations.some((a) => a.name === 'ResponseBody'));
    if (views.length) risks.push({ id: `view:${c.fqcn}`, kind: 'view-controller', file: c.file, line: c.line, message: `뷰 이름·redirect 를 반환하는 메서드 ${views.length}개 — 원래 응답 방식 유지`, blocks: '공통 응답 래퍼 적용·REST 변환' });
  }
  return { observations, risks };
}
