/**
 * 스캔 결과에서 분석 단위(API 1건 또는 SQL 1건)를 찾는다.
 */
import { loadScannerConfig, type ScannerConfig } from '../scanner/config';
import { summarize } from '../scanner/linker';
import type { ApiUnit, ChainNode, MapperStatement, ResultMapInfo, ScanResult, UnitSummary } from '../scanner/types';

export interface ResolvedUnit {
  summary: UnitSummary;
  api?: ApiUnit;
  chain: ChainNode;
  statements: MapperStatement[];
  resultMaps: ResultMapInfo[];
}

export function findUnit(scan: ScanResult, id: string, cfg: ScannerConfig = loadScannerConfig()): ResolvedUnit | null {
  // 변형 uid 기준 (구형 v1 결과는 uid 가 없으므로 key)
  const stmtByKey = new Map(scan.statements.map((s) => [s.uid ?? s.key, s]));
  let summary: UnitSummary | undefined;
  let api: ApiUnit | undefined;
  let chain: ChainNode;

  if (id.startsWith('api.')) {
    api = scan.apis.find((a) => a.id === id);
    if (!api) return null;
    summary = api;
    chain = api.chain;
  } else if (id.startsWith('sql.')) {
    const key = id.slice(4);
    const st = stmtByKey.get(key);
    if (!st) return null;
    summary =
      scan.sqlUnits.find((u) => u.id === id) ??
      summarize({ id, kind: 'sql', title: key, file: st.file, line: st.line, className: st.namespace, method: st.id }, [st], cfg);
    chain = { layer: 'sql', label: key, statementKey: key, file: st.file, line: st.line, endLine: st.endLine, resolved: true, edge: 'exact', children: [] };
  } else return null;

  const statements = summary.statements.map((k) => stmtByKey.get(k)).filter((s): s is MapperStatement => !!s);
  const rmKeys = new Set(statements.filter((s) => s.resultMap).map((s) => (s.resultMap!.includes('.') ? s.resultMap! : `${s.namespace}.${s.resultMap}`)));
  const resultMaps = scan.resultMaps.filter((r) => rmKeys.has(r.key));
  return { summary, api, chain, statements, resultMaps };
}

/** 체인에서 Java 노드(Controller/Service/DAO/Mapper)를 순서대로 평탄화 */
export function flattenChain(node: ChainNode, depth = 0, out: { node: ChainNode; depth: number }[] = []) {
  out.push({ node, depth });
  for (const c of node.children) flattenChain(c, depth + 1, out);
  return out;
}

/** API 단위에서 사용한 Map 키·VO 속성 (Controller/Service/DAO 메서드 기준) */
export function collectJavaKeys(scan: ScanResult, chain: ChainNode): { mapKeys: { key: string; ops: string[]; where: string[] }[]; voProps: string[] } {
  const keys = new Map<string, { ops: Set<string>; where: Set<string> }>();
  const props = new Set<string>();
  for (const { node } of flattenChain(chain)) {
    if (node.layer === 'sql' || !node.className || !node.method) continue;
    const cls = scan.classes.find((c) => c.name === node.className && c.file === node.file) ?? scan.classes.find((c) => c.name === node.className);
    // 오버로드는 시그니처로 구분 (구형 결과는 이름)
    for (const m of cls?.methods.filter((x) => (node.signature && x.signature ? x.signature === node.signature : x.name === node.method)) ?? []) {
      for (const k of m.mapKeys) {
        if (!keys.has(k.key)) keys.set(k.key, { ops: new Set(), where: new Set() });
        keys.get(k.key)!.ops.add(k.op);
        keys.get(k.key)!.where.add(`${cls!.name}.${m.name}:${k.line}`);
      }
      m.voProps.forEach((p) => props.add(p));
    }
  }
  return {
    mapKeys: [...keys.entries()].map(([key, v]) => ({ key, ops: [...v.ops], where: [...v.where] })),
    voProps: [...props].sort(),
  };
}
