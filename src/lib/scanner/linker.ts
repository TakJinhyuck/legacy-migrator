/**
 * 호출 체인 연결기: Controller → Service(Impl) → DAO/Mapper → MyBatis namespace.id
 * 연결하지 못한 부분은 추측하지 않고 resolved=false 로 남긴다.
 */
import type { ScannerConfig } from './config';
import { levelOf } from './difficulty';
import type {
  ApiUnit,
  ChainLayer,
  ChainNode,
  FunctionInventoryItem,
  FunctionUsageLocation,
  JavaClass,
  JavaField,
  JavaMethod,
  MapperStatement,
  Recommendation,
  UnitSummary,
} from './types';

const MAX_DEPTH = 8;

function layerOf(cls: JavaClass): ChainLayer {
  switch (cls.role) {
    case 'controller':
      return 'controller';
    case 'dao':
      return 'dao';
    case 'mapper':
      return 'mapper';
    default:
      return 'service';
  }
}

const decap = (s: string) => s.charAt(0).toLowerCase() + s.slice(1);
const BOX: Record<string, string> = { int: 'Integer', long: 'Long', short: 'Short', byte: 'Byte', double: 'Double', float: 'Float', boolean: 'Boolean', char: 'Character' };
const boxed = (t: string) => BOX[t] ?? t;

/** 인자 식의 정적 타입 추정 — 확실하지 않으면 undefined (어떤 오버로드와도 호환으로 본다) */
function argType(arg: string, scope: Map<string, string>): string | undefined {
  const a = arg.trim();
  if (/^__S\d+__$/.test(a)) return 'String';
  if (/^-?\d+[lL]$/.test(a)) return 'Long';
  if (/^-?\d+$/.test(a)) return 'Integer';
  if (/^-?\d*\.\d+[dD]?$/.test(a)) return 'Double';
  if (/^(true|false)$/.test(a)) return 'Boolean';
  if (/^new\s+([A-Za-z_][\w.]*)/.test(a)) return /^new\s+([A-Za-z_][\w.]*)/.exec(a)![1].split('.').pop();
  if (/^\(\s*([A-Z]\w*)\s*\)/.test(a)) return /^\(\s*([A-Z]\w*)\s*\)/.exec(a)![1];
  if (/^[A-Za-z_]\w*$/.test(a)) return scope.get(a);
  return undefined;
}

/** 오버로드 후보 중 인자 수·추정 타입이 맞는 것만 남긴다 */
export function resolveOverload(methods: JavaMethod[], args: string[], scope: Map<string, string>): JavaMethod[] {
  const byArity = methods.filter((m) => {
    const varargs = m.paramTypes.some((t) => t.endsWith('...'));
    return varargs ? args.length >= m.paramTypes.length - 1 : m.paramTypes.length === args.length;
  });
  if (byArity.length <= 1) return byArity;
  const types = args.map((a) => argType(a, scope));
  const compatible = byArity.filter((m) =>
    types.every((t, i) => {
      const p = (m.paramTypes[i] ?? m.paramTypes[m.paramTypes.length - 1] ?? '').replace(/\.\.\.$/, '');
      return t === undefined || boxed(p) === boxed(t) || p === 'Object';
    }),
  );
  if (compatible.length <= 1) return compatible.length ? compatible : byArity;
  // 정확히 같은 타입이 하나뿐이면 그것 (Object 보다 구체적인 선언 우선 — javac 의 최특정 선택 근사)
  const exact = compatible.filter((m) => types.every((t, i) => t === undefined || boxed((m.paramTypes[i] ?? '').replace(/\.\.\.$/, '')) === boxed(t)));
  return exact.length === 1 && types.every((t) => t !== undefined) ? exact : compatible;
}

export class Linker {
  private bySimple = new Map<string, JavaClass[]>();
  private implsOf = new Map<string, JavaClass[]>();
  /** 실행 뷰(active) SQL: key → 변형 목록(모듈별) */
  private activeByKey = new Map<string, MapperStatement[]>();
  private stmtByUid = new Map<string, MapperStatement>();
  private allByKey = new Map<string, MapperStatement[]>();
  private namespaces = new Set<string>();

  constructor(
    private classes: JavaClass[],
    private statements: MapperStatement[],
  ) {
    for (const c of classes) {
      if (!this.bySimple.has(c.name)) this.bySimple.set(c.name, []);
      this.bySimple.get(c.name)!.push(c);
      for (const i of c.implementsNames) {
        if (!this.implsOf.has(i)) this.implsOf.set(i, []);
        this.implsOf.get(i)!.push(c);
      }
    }
    for (const s of statements) {
      this.stmtByUid.set(s.uid, s);
      this.allByKey.set(s.key, [...(this.allByKey.get(s.key) ?? []), s]);
      if ((s.variant ?? 'active') === 'active') this.activeByKey.set(s.key, [...(this.activeByKey.get(s.key) ?? []), s]);
      this.namespaces.add(s.namespace);
    }
  }

  /** Mapper 인터페이스에 해당하는 XML namespace */
  mapperNamespace(cls: JavaClass): string | undefined {
    if (!cls.isInterface) return undefined;
    if (this.namespaces.has(cls.fqcn)) return cls.fqcn;
    for (const ns of this.namespaces) if (ns === cls.name || ns.endsWith(`.${cls.name}`)) return ns;
    return undefined;
  }

  /** 호출한 클래스의 모듈을 기준으로 실행 뷰 SQL 을 고른다 */
  private sqlNode(key: string, module = ''): ChainNode {
    const active = this.activeByKey.get(key) ?? [];
    const sameModule = active.filter((s) => (s.module ?? '') === module);
    const pick = sameModule.length === 1 ? sameModule[0] : active.length === 1 ? active[0] : undefined;
    if (pick) {
      return { layer: 'sql', label: pick.uid, statementKey: pick.uid, file: pick.file, line: pick.line, endLine: pick.endLine, resolved: true, edge: 'exact', children: [] };
    }
    const all = this.allByKey.get(key) ?? [];
    if (active.length > 1) {
      return {
        layer: 'sql', label: key, statementKey: key, resolved: false, edge: 'ambiguous',
        note: `여러 모듈에 같은 SQL ID 가 있어 실행 대상을 정하지 못했습니다 (${active.map((s) => s.uid).join(', ')})`,
        candidates: active.map((s) => ({ label: s.uid, file: s.file, line: s.line, reason: `모듈 ${s.module || '(루트)'}` })),
        children: [],
      };
    }
    if (all.length) {
      return {
        layer: 'sql', label: key, statementKey: key, resolved: false, edge: 'ambiguous',
        note: `실행 뷰에 선택된 변형이 없습니다: ${all.map((s) => `${s.uid}(${s.variantReason})`).join('; ')}`,
        candidates: all.map((s) => ({ label: s.uid, file: s.file, line: s.line, reason: s.variantReason })),
        children: [],
      };
    }
    return { layer: 'sql', label: key, statementKey: key, resolved: false, edge: 'unresolved', note: 'XML 매퍼에서 해당 namespace.id 를 찾지 못했습니다', children: [] };
  }

  /** 정확한 메서드 선언 하나에서 출발해 호출을 추적한다 */
  buildMethodNode(cls: JavaClass, method: JavaMethod | string, depth: number, visiting: Set<string>): ChainNode {
    const m = typeof method === 'string' ? cls.methods.find((x) => x.name === method) : method;
    const methodName = typeof method === 'string' ? method : method.name;
    const sig = m?.signature ?? `${methodName}(?)`;
    const visitKey = `${cls.module}|${cls.fqcn}#${sig}`;
    const node: ChainNode = {
      layer: layerOf(cls),
      label: `${cls.name}.${methodName}()`,
      className: cls.name,
      method: methodName,
      signature: sig,
      file: cls.file,
      startLine: m?.startLine,
      line: m?.line ?? cls.line,
      endLine: m?.endLine,
      resolved: !!m,
      edge: m ? 'exact' : 'unresolved',
      note: m ? undefined : '메서드를 찾지 못했습니다',
      children: [],
    };

    // Mapper 인터페이스 메서드 → namespace.id
    const ns = this.mapperNamespace(cls);
    if (ns) {
      node.layer = 'mapper';
      node.children.push(this.sqlNode(`${ns}.${methodName}`, cls.module));
      return node;
    }
    if (!m) return node;
    if (depth >= MAX_DEPTH || visiting.has(visitKey)) {
      node.note = visiting.has(visitKey) ? '순환 호출 — 이후 경로는 위에서 추적됨' : `최대 깊이(${MAX_DEPTH}) 도달 — 이후 호출 미추적`;
      if (!visiting.has(visitKey)) node.edge = 'truncated';
      return node;
    }
    visiting.add(visitKey);

    const scope = new Map<string, string>();
    m.paramNames.forEach((n, i) => scope.set(n, m.paramTypes[i]));
    for (const f of cls.fields) if (!scope.has(f.name)) scope.set(f.name, f.type);

    const seen = new Set<string>();
    const events: { line: number; make: () => ChainNode | null; key: string }[] = [];
    for (const call of m.calls) {
      const field = cls.fields.find((f) => f.name === call.target);
      if (!field) continue;
      events.push({ line: call.line, key: `call:${field.type}.${call.method}(${call.args.length}):${call.args.join(',')}`, make: () => this.resolveCall(cls, field, call.method, call.args, scope, depth, visiting) });
    }
    for (const sc of m.sqlCalls) {
      events.push({
        line: sc.line,
        key: `sql:${sc.statementKey}`,
        make: () => {
          const n = this.sqlNode(sc.statementKey, cls.module);
          if (!sc.resolved) {
            n.note = `문자열 식을 해석하지 못했습니다: ${sc.statementKey}`;
            n.edge = 'unresolved';
            n.resolved = false;
          }
          return n;
        },
      });
    }
    events.sort((a, b) => a.line - b.line);
    for (const e of events) {
      if (seen.has(e.key)) continue;
      seen.add(e.key);
      const child = e.make();
      if (child) node.children.push(child);
    }
    visiting.delete(visitKey);
    return node;
  }

  /** 같은 단순 이름의 클래스가 여럿이면 import·같은 패키지·같은 모듈로 좁힌다 */
  private resolveType(from: JavaClass, typeName: string): JavaClass[] {
    const all = this.bySimple.get(typeName) ?? [];
    if (all.length <= 1) return all;
    const imported = all.filter((c) => from.imports.includes(c.fqcn));
    if (imported.length) return imported;
    const samePkg = all.filter((c) => c.packageName === from.packageName);
    if (samePkg.length) return samePkg;
    const sameModule = all.filter((c) => c.module === from.module);
    return sameModule.length ? sameModule : all;
  }

  /** 인터페이스 구현체 선택: @Qualifier/@Resource 이름 → Bean 이름(명시 또는 클래스명) → 필드명 일치 */
  private pickImpl(impls: JavaClass[], field: JavaField): { chosen?: JavaClass; reason: string } {
    if (impls.length === 1) return { chosen: impls[0], reason: '유일한 구현체' };
    const beanNameOf = (c: JavaClass) => c.beanName ?? decap(c.name);
    if (field.qualifier) {
      const q = impls.filter((c) => beanNameOf(c) === field.qualifier);
      if (q.length === 1) return { chosen: q[0], reason: `qualifier "${field.qualifier}" 일치` };
      return { reason: `qualifier "${field.qualifier}" 와 일치하는 Bean ${q.length}개` };
    }
    const byName = impls.filter((c) => beanNameOf(c) === field.name);
    if (byName.length === 1) return { chosen: byName[0], reason: `필드명 "${field.name}" 과 Bean 이름 일치 (Spring 이름 기반 대체 주입)` };
    return { reason: `구현체 ${impls.length}개 — qualifier·Bean 이름으로 결정할 수 없음` };
  }

  private resolveCall(from: JavaClass, field: JavaField, method: string, args: string[], scope: Map<string, string>, depth: number, visiting: Set<string>): ChainNode | null {
    const typeName = field.type;
    const candidates = this.resolveType(from, typeName);
    if (candidates.length === 0) {
      if (/(Service|DAO|Dao|Mapper|Repository|Biz|Manager)$/.test(typeName)) {
        return { layer: /Service|Biz|Manager/.test(typeName) ? 'service' : 'dao', label: `${typeName}.${method}()`, className: typeName, method, resolved: false, edge: 'unresolved', note: '프로젝트에서 클래스를 찾지 못했습니다 (외부 JAR 또는 미제공 소스)', children: [] };
      }
      return null; // 외부 라이브러리 호출은 체인에서 제외
    }
    if (candidates.length > 1) {
      return {
        layer: 'service', label: `${typeName}.${method}()`, className: typeName, method, resolved: false, edge: 'ambiguous',
        note: `같은 이름의 타입 ${candidates.length}개 — import·패키지로 결정할 수 없음`,
        candidates: candidates.map((c) => ({ label: c.fqcn, file: c.file, line: c.line, reason: `모듈 ${c.module || '(루트)'}` })),
        children: [],
      };
    }
    const target = candidates[0];
    let impl = target;
    let implNote: string | undefined;
    if (target.isInterface && !this.mapperNamespace(target)) {
      const impls = (this.implsOf.get(target.name) ?? []).filter((c) => !c.isInterface);
      if (impls.length === 0) {
        return { layer: layerOf(target), label: `${target.name}.${method}()`, className: target.name, method, file: target.file, resolved: false, edge: 'unresolved', note: '구현 클래스를 찾지 못했습니다', children: [] };
      }
      const pick = this.pickImpl(impls, field);
      if (!pick.chosen) {
        const node: ChainNode = {
          layer: layerOf(target), label: `${target.name}.${method}()`, className: target.name, method, file: target.file, resolved: false, edge: 'ambiguous',
          note: pick.reason,
          candidates: impls.map((c) => ({ label: c.fqcn, file: c.file, line: c.line, reason: `Bean 이름 ${c.beanName ?? decap(c.name)}` })),
          children: [],
        };
        return node;
      }
      impl = pick.chosen;
      if (impls.length > 1) implNote = `구현체 ${impls.length}개 중 ${impl.name} — ${pick.reason}`;
    }

    // 오버로드 해석: 대상 클래스(인터페이스면 선언 기준)의 같은 이름 메서드 중 인자에 맞는 것
    const declared = (target.isInterface ? target : impl).methods.filter((x) => x.name === method);
    if (declared.length === 0) {
      return { layer: layerOf(impl), label: `${impl.name}.${method}()`, className: impl.name, method, file: impl.file, resolved: false, edge: 'unresolved', note: '메서드를 찾지 못했습니다 (상속 메서드 또는 외부 정의)', children: [] };
    }
    const matched = resolveOverload(declared, args, scope);
    if (matched.length !== 1) {
      return {
        layer: layerOf(impl), label: `${impl.name}.${method}()`, className: impl.name, method, file: impl.file, resolved: false, edge: 'ambiguous',
        note: matched.length === 0 ? `인자 ${args.length}개와 맞는 오버로드가 없습니다` : `오버로드 ${matched.length}개 중 인자 타입으로 결정할 수 없음`,
        candidates: (matched.length ? matched : declared).map((x) => ({ label: `${impl.name}.${x.signature}`, file: impl.file, line: x.line, reason: `파라미터 ${x.paramTypes.join(', ') || '없음'}` })),
        children: [],
      };
    }
    let exactMethod = matched[0];
    if (impl !== target) {
      const implMethod = impl.methods.find((x) => x.signature === exactMethod.signature) ?? resolveOverload(impl.methods.filter((x) => x.name === method), args, scope)[0];
      if (!implMethod) {
        return { layer: layerOf(impl), label: `${target.name}.${method}() → ${impl.name}`, className: impl.name, method, file: impl.file, resolved: false, edge: 'unresolved', note: `구현체에서 ${exactMethod.signature} 를 찾지 못했습니다`, children: [] };
      }
      exactMethod = implMethod;
    }
    const node = this.buildMethodNode(impl, exactMethod, depth + 1, visiting);
    if (impl !== target) node.label = `${target.name}.${method}() → ${impl.name}`;
    if (implNote) node.note = node.note ? `${implNote}; ${node.note}` : implNote;
    return node;
  }

  statement(uid: string): MapperStatement | undefined {
    return this.stmtByUid.get(uid);
  }
}

/** 확정(exact) 간선으로만 도달한 SQL 변형 uid. 모호·미해결 간선 아래는 세지 않는다. */
export function collectStatements(node: ChainNode, out: string[] = []): string[] {
  if (node.edge === 'ambiguous' || node.edge === 'unresolved') return out;
  if (node.layer === 'sql' && node.resolved && node.statementKey && !out.includes(node.statementKey)) out.push(node.statementKey);
  for (const c of node.children) collectStatements(c, out);
  return out;
}

/** 미해결·모호·깊이 제한 간선 수 (호출 없음으로 계산하지 않는다) */
export function countUnresolved(node: ChainNode): number {
  const self = !node.resolved || node.edge === 'ambiguous' || node.edge === 'truncated' ? 1 : 0;
  return self + node.children.reduce((s, c) => s + countUnresolved(c), 0);
}

/** 간선 상태별 개수 */
export function countEdges(node: ChainNode, acc: Record<'exact' | 'ambiguous' | 'unresolved' | 'truncated', number> = { exact: 0, ambiguous: 0, unresolved: 0, truncated: 0 }) {
  acc[node.edge ?? (node.resolved ? 'exact' : 'unresolved')]++;
  for (const c of node.children) countEdges(c, acc);
  return acc;
}

export function summarize(
  base: Pick<UnitSummary, 'id' | 'kind' | 'title' | 'file' | 'line'> & Partial<UnitSummary>,
  stmts: MapperStatement[],
  cfg: ScannerConfig,
): UnitSummary {
  const fnNames = new Set<string>();
  let fnCalls = 0;
  let oracle = 0;
  let dollar = 0;
  let maxScore = 0;
  const recs = new Set<Recommendation>();
  for (const s of stmts) {
    s.functions.forEach((f) => fnNames.add(f.name));
    fnCalls += s.functions.length;
    oracle += s.oracle.length;
    dollar += s.params.filter((p) => p.kind === '$').length;
    maxScore = Math.max(maxScore, s.difficultyScore);
    recs.add(s.recommendation);
  }
  return {
    statements: stmts.map((s) => s.uid),
    functionNames: [...fnNames].sort(),
    functionCallCount: fnCalls,
    oracleCount: oracle,
    dollarParamCount: dollar,
    difficulty: levelOf(maxScore, cfg),
    difficultyScore: maxScore,
    recommendations: [...recs],
    unresolvedCount: 0,
    ...base,
  };
}

export interface LinkResult {
  apis: ApiUnit[];
  sqlUnits: UnitSummary[];
  functions: FunctionInventoryItem[];
}

export function linkProject(classes: JavaClass[], statements: MapperStatement[], cfg: ScannerConfig): LinkResult {
  const linker = new Linker(classes, statements);
  const apis: ApiUnit[] = [];
  const usedIds = new Set<string>();

  for (const cls of classes.filter((c) => c.role === 'controller')) {
    for (const m of cls.methods) {
      if (!m.mapping) continue;
      let id = `api.${cls.name}.${m.name}`;
      for (let n = 2; usedIds.has(id); n++) id = `api.${cls.name}.${m.name}~${n}`;
      usedIds.add(id);
      // 진입점 선언 객체 그대로 추적 (오버로드를 이름으로 합치지 않는다)
      const chain = linker.buildMethodNode(cls, m, 0, new Set());
      const keys = collectStatements(chain);
      const stmts = keys.map((k) => linker.statement(k)!).filter(Boolean);
      const sum = summarize(
        {
          id,
          kind: 'api',
          title: `${m.mapping.httpMethods.join('|')} ${m.mapping.urls.join(', ')}`,
          url: m.mapping.urls.join(', '),
          httpMethods: m.mapping.httpMethods,
          className: cls.name,
          method: m.name,
          file: cls.file,
          line: m.line,
        },
        stmts,
        cfg,
      );
      sum.unresolvedCount = countUnresolved(chain);
      apis.push({ ...sum, kind: 'api', chain });
    }
  }

  const reached = new Set(apis.flatMap((a) => a.statements));
  const sqlUnits = statements
    .filter((s) => !reached.has(s.uid))
    .map((s) =>
      summarize({ id: `sql.${s.uid}`, kind: 'sql', title: s.uid, file: s.file, line: s.line, className: s.namespace, method: s.id }, [s], cfg),
    );

  // FC_* 인벤토리 (물리적 호출 위치 기준)
  const inv = new Map<string, { schemas: Set<string>; locs: Map<string, FunctionUsageLocation> }>();
  for (const s of statements) {
    for (const f of s.functions) {
      if (!inv.has(f.name)) inv.set(f.name, { schemas: new Set(), locs: new Map() });
      const item = inv.get(f.name)!;
      if (f.schema) item.schemas.add(f.schema);
      const lk = `${f.file}:${f.line}:${f.raw}:${f.args}`;
      if (!item.locs.has(lk)) item.locs.set(lk, { ...f, statements: [] });
      const loc = item.locs.get(lk)!;
      if (!loc.statements.includes(s.uid)) loc.statements.push(s.uid);
    }
  }
  const apisByStmt = new Map<string, string[]>();
  for (const a of apis) for (const k of a.statements) apisByStmt.set(k, [...(apisByStmt.get(k) ?? []), a.id]);

  const functions: FunctionInventoryItem[] = [...inv.entries()]
    .map(([name, v]) => {
      const locations = [...v.locs.values()].sort((a, b) => (a.file === b.file ? a.line - b.line : a.file < b.file ? -1 : 1));
      const stmtKeys = [...new Set(locations.flatMap((l) => l.statements))];
      const apiIds = [...new Set(stmtKeys.flatMap((k) => apisByStmt.get(k) ?? []))];
      return { name, schemas: [...v.schemas], callCount: locations.length, statements: stmtKeys, apis: apiIds, locations };
    })
    .sort((a, b) => b.callCount - a.callCount || a.name.localeCompare(b.name));

  return { apis, sqlUnits, functions };
}
