/**
 * 근거 링크 — 원본 Controller → Service → Mapper(SQL) → 대상 Controller → Service → Repository.
 * 스캐너 간선 상태(exact·ambiguous·unresolved)를 그대로 쓰고, 모호하면 후보만 보이고 임의 연결하지 않는다.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { flattenChain } from '../analyzer/units';
import type { ApiUnit, EdgeCandidate, ScanResult } from '../scanner/types';

export interface EvidenceNode {
  side: 'legacy' | 'target';
  layer: string;
  label: string;
  file?: string;
  line?: number;
  edge: 'exact' | 'ambiguous' | 'unresolved' | 'truncated';
  candidates?: EdgeCandidate[];
}

export interface Evidence {
  mappingId: string;
  state: '연결 확정' | '연결 미확정';
  reasons: string[];
  nodes: EvidenceNode[];
  sqlKeys: string[];
  symbols: string[];
  files: string[];
}

export interface MappingSpec {
  mappingId: string;
  legacyUrl: string;
  targetUrl?: string;
}

function findApi(scan: ScanResult, url: string): ApiUnit[] {
  return scan.apis.filter((a) => a.url === url || (a.url ?? '').replace(/\/+$/, '') === url.replace(/\/+$/, ''));
}

function chainNodes(api: ApiUnit, side: 'legacy' | 'target'): EvidenceNode[] {
  return flattenChain(api.chain).map(({ node }) => ({
    side,
    layer: node.layer,
    label: node.signature ? `${node.className ?? ''}#${node.signature}` : node.label,
    file: node.file,
    line: node.line ?? node.startLine,
    edge: node.edge ?? (node.resolved ? 'exact' : 'unresolved'),
    candidates: node.candidates,
  }));
}

/** 대상 Service 본문의 xxxRepository.method( 호출 → Repository 선언 위치 */
function repositoryNodes(scan: ScanResult, api: ApiUnit): EvidenceNode[] {
  const out: EvidenceNode[] = [];
  for (const { node } of flattenChain(api.chain)) {
    if (node.layer !== 'service' || !node.file || !node.startLine || !node.endLine) continue;
    let body: string;
    try {
      body = readFileSync(path.join(scan.root, node.file), 'utf8').split(/\r?\n/).slice(node.startLine - 1, node.endLine).join('\n');
    } catch {
      continue;
    }
    for (const m of body.matchAll(/(\w+)\.(\w+)\s*\(/g)) {
      const cls = scan.classes.find((c) => c.name.endsWith('Repository') && c.fields?.length !== undefined && body.includes(m[1]) && fieldTypeIs(scan, node.className, m[1], c.name));
      if (!cls) continue;
      const methods = cls.methods.filter((x) => x.name === m[2]);
      out.push({
        side: 'target',
        layer: 'repository',
        label: `${cls.name}#${methods.length === 1 ? methods[0].signature : m[2]}`,
        file: cls.file,
        line: methods[0]?.line ?? cls.line,
        edge: methods.length === 1 ? 'exact' : methods.length === 0 ? 'unresolved' : 'ambiguous',
        candidates: methods.length > 1 ? methods.map((x) => ({ label: x.signature, file: cls.file, line: x.line, reason: '같은 이름 메서드' })) : undefined,
      });
    }
  }
  return out;
}

function fieldTypeIs(scan: ScanResult, className: string | undefined, field: string, type: string): boolean {
  const owner = scan.classes.find((c) => c.name === className || c.fqcn === className);
  return !!owner?.fields.some((f) => f.name === field && f.type.replace(/<.*>/, '') === type);
}

export function resolveEvidence(spec: MappingSpec, legacy: ScanResult | null, target: ScanResult | null): Evidence {
  const reasons: string[] = [];
  const nodes: EvidenceNode[] = [];
  const sqlKeys: string[] = [];
  const symbols: string[] = [];
  const files: string[] = [];
  if (!legacy) reasons.push('원본 스캔 없음');
  else {
    const apis = findApi(legacy, spec.legacyUrl);
    if (apis.length === 0) reasons.push(`원본에서 ${spec.legacyUrl} 진입점을 찾지 못함`);
    else if (apis.length > 1) {
      reasons.push(`원본 ${spec.legacyUrl} 후보 ${apis.length}개 — 임의 연결하지 않음`);
      nodes.push(...apis.map((a) => ({ side: 'legacy' as const, layer: 'controller', label: a.title, file: a.file, line: a.line, edge: 'ambiguous' as const })));
    } else {
      const ns = chainNodes(apis[0], 'legacy');
      nodes.push(...ns);
      sqlKeys.push(...apis[0].statements);
      for (const n of flattenChain(apis[0].chain)) if (n.node.className && n.node.signature) symbols.push(`${n.node.className}#${n.node.signature}`);
    }
  }
  if (spec.targetUrl) {
    if (!target) reasons.push('대상 스캔 없음');
    else {
      const apis = findApi(target, spec.targetUrl);
      if (apis.length !== 1) reasons.push(apis.length ? `대상 ${spec.targetUrl} 후보 ${apis.length}개` : `대상에서 ${spec.targetUrl} 진입점을 찾지 못함`);
      else {
        const repos = repositoryNodes(target, apis[0]);
        const resolvedRepo = new Set(repos.filter((r) => r.edge === 'exact').map((r) => r.label.split('#')[0]));
        // 스캐너가 못 푼 Repository 호출을 소스 대조로 확정했으면 그 노드로 대체
        const base = chainNodes(apis[0], 'target').filter((n) => n.layer !== 'sql' && !(n.edge !== 'exact' && resolvedRepo.has(n.label.split(/[.#]/)[0])));
        nodes.push(...base, ...repos);
        for (const n of flattenChain(apis[0].chain)) if (n.node.className && n.node.signature) symbols.push(`${n.node.className}#${n.node.signature}`);
      }
    }
  }
  for (const n of nodes) if (n.file) files.push(`${n.side}:${n.file}`);
  const amb = nodes.filter((n) => n.edge !== 'exact');
  if (amb.length) reasons.push(...amb.map((n) => `${n.side === 'legacy' ? '원본' : '대상'} ${n.label}: 간선 ${n.edge}`));
  return { mappingId: spec.mappingId, state: reasons.length ? '연결 미확정' : '연결 확정', reasons, nodes, sqlKeys: [...new Set(sqlKeys)], symbols: [...new Set(symbols)], files: [...new Set(files)] };
}
