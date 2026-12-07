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

export class Linker {
  private bySimple = new Map<string, JavaClass[]>();
  private implsOf = new Map<string, JavaClass[]>();
  private stmtByKey = new Map<string, MapperStatement>();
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
      this.stmtByKey.set(s.key, s);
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

  private sqlNode(key: string): ChainNode {
    const s = this.stmtByKey.get(key);
    return {
      layer: 'sql',
      label: key,
      statementKey: key,
      file: s?.file,
      line: s?.line,
      endLine: s?.endLine,
      resolved: !!s,
      note: s ? undefined : 'XML 매퍼에서 해당 namespace.id 를 찾지 못했습니다',
      children: [],
    };
  }

  buildMethodNode(cls: JavaClass, methodName: string, depth: number, visiting: Set<string>): ChainNode {
    const visitKey = `${cls.fqcn}#${methodName}`;
    const methods = cls.methods.filter((m) => m.name === methodName);
    const first = methods[0];
    const node: ChainNode = {
      layer: layerOf(cls),
      label: `${cls.name}.${methodName}()`,
      className: cls.name,
      method: methodName,
      file: cls.file,
      startLine: first?.startLine,
      line: first?.line ?? cls.line,
      endLine: first?.endLine,
      resolved: methods.length > 0,
      note: methods.length > 0 ? undefined : '메서드를 찾지 못했습니다',
      children: [],
    };

    // Mapper 인터페이스 메서드 → namespace.id
    const ns = this.mapperNamespace(cls);
    if (ns) {
      node.layer = 'mapper';
      node.children.push(this.sqlNode(`${ns}.${methodName}`));
      return node;
    }
    if (depth >= MAX_DEPTH || visiting.has(visitKey)) {
      node.note = '순환 또는 최대 깊이 도달';
      return node;
    }
    visiting.add(visitKey);

    const seen = new Set<string>();
    const events: { line: number; make: () => ChainNode | null; key: string }[] = [];
    for (const m of methods) {
      for (const call of m.calls) {
        const field = cls.fields.find((f) => f.name === call.target);
        if (!field) continue;
        events.push({ line: call.line, key: `call:${field.type}.${call.method}`, make: () => this.resolveCall(field.type, call.method, depth, visiting) });
      }
      for (const sc of m.sqlCalls) {
        events.push({
          line: sc.line,
          key: `sql:${sc.statementKey}`,
          make: () => {
            const n = this.sqlNode(sc.statementKey);
            if (!sc.resolved) n.note = `문자열 식을 해석하지 못했습니다: ${sc.statementKey}`;
            return n;
          },
        });
      }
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

  private resolveCall(typeName: string, method: string, depth: number, visiting: Set<string>): ChainNode | null {
    const candidates = this.bySimple.get(typeName) ?? [];
    if (candidates.length === 0) {
      if (/(Service|DAO|Dao|Mapper|Repository|Biz|Manager)$/.test(typeName)) {
        return { layer: /Service|Biz|Manager/.test(typeName) ? 'service' : 'dao', label: `${typeName}.${method}()`, className: typeName, method, resolved: false, note: '프로젝트에서 클래스를 찾지 못했습니다', children: [] };
      }
      return null; // 외부 라이브러리 호출은 체인에서 제외
    }
    const target = candidates[0];
    if (target.isInterface) {
      if (this.mapperNamespace(target)) return this.buildMethodNode(target, method, depth + 1, visiting);
      const impls = (this.implsOf.get(target.name) ?? []).filter((c) => !c.isInterface);
      if (impls.length === 0) {
        return { layer: layerOf(target), label: `${target.name}.${method}()`, className: target.name, method, file: target.file, resolved: false, note: '구현 클래스를 찾지 못했습니다', children: [] };
      }
      const impl = impls[0];
      const node = this.buildMethodNode(impl, method, depth + 1, visiting);
      node.label = `${target.name}.${method}() → ${impl.name}`;
      if (impls.length > 1) node.note = `구현체 ${impls.length}개 중 ${impl.name} 기준`;
      return node;
    }
    return this.buildMethodNode(target, method, depth + 1, visiting);
  }

  statement(key: string): MapperStatement | undefined {
    return this.stmtByKey.get(key);
  }
}

export function collectStatements(node: ChainNode, out: string[] = []): string[] {
  if (node.layer === 'sql' && node.resolved && node.statementKey && !out.includes(node.statementKey)) out.push(node.statementKey);
  for (const c of node.children) collectStatements(c, out);
  return out;
}

export function countUnresolved(node: ChainNode): number {
  return (node.resolved ? 0 : 1) + node.children.reduce((s, c) => s + countUnresolved(c), 0);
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
    statements: stmts.map((s) => s.key),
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
      const chain = linker.buildMethodNode(cls, m.name, 0, new Set());
      // 오버로드 대비: 이 메서드 기준 라인 유지
      chain.startLine = m.startLine;
      chain.line = m.line;
      chain.endLine = m.endLine;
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
    .filter((s) => !reached.has(s.key))
    .map((s) =>
      summarize({ id: `sql.${s.key}`, kind: 'sql', title: s.key, file: s.file, line: s.line, className: s.namespace, method: s.id }, [s], cfg),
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
      if (!loc.statements.includes(s.key)) loc.statements.push(s.key);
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
