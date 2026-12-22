/**
 * 샘플 프로젝트 — 합성 응답 쌍 6개 + 가짜 대상 송신기. Java·DB·사내망·Agent 설정이 없어도 실행된다.
 */
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { ensureProject } from '../migration/projects';
import { scanProject } from '../scanner';
import type { ScanResult } from '../scanner/types';
import { resolveEvidence, type Evidence, type MappingSpec } from './links';
import type { FakeSender, TargetDefinition } from './runner';
import { validateCases } from './schema';
import { loadSuite, saveSuite, sha, type Suite } from './store';
import type { Observation, TestCase } from './types';

export const sampleDir = (appDir = process.cwd()) => path.join(appDir, 'fixtures', 'verification', 'member-sample');

interface SampleFile {
  suiteId: string;
  name: string;
  mode: Suite['mode'];
  fixtureVersion: string;
  sourceAlias: string;
  targetAlias: string;
  cases: unknown[];
}

export function loadSampleTargets(appDir?: string): TargetDefinition[] {
  const j = JSON.parse(readFileSync(path.join(sampleDir(appDir), 'targets.json'), 'utf8')) as { targets: TargetDefinition[] };
  return j.targets.filter((t) => t.kind === 'fake');
}

/** 가짜 송신기 호출 기록 (대상 요청 계수 검증용) */
export const sampleSenderLog: { targetId: string; path: string; at: number }[] = [];

/** fake-benefit: 응답 없음(시간 초과) / fake-payment: 승인 응답 + 결제 호출 기록 */
export const sampleSender: FakeSender = (targetId, req, signal) => {
  sampleSenderLog.push({ targetId, path: req.path, at: Date.now() });
  if (targetId === 'fake-benefit') {
    return new Promise<Observation>((_, reject) => signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true }));
  }
  if (targetId === 'fake-payment') return Promise.resolve({ status: 200, body: { result: 'OK' }, sideEffects: [{ target: 'payment-gateway', operation: 'approve', fields: { amount: 10000 } }] });
  return Promise.resolve({ error: { kind: 'connection', message: '알 수 없는 가짜 대상' } });
};

export interface SampleProject {
  projectId: string;
  suite: Suite;
  evidence: Record<string, Evidence>;
  targets: TargetDefinition[];
}

const scanCache = new Map<string, Promise<ScanResult | null>>();
function scanOnce(root: string): Promise<ScanResult | null> {
  let p = scanCache.get(root);
  if (!p) {
    p = existsSync(root) ? scanProject(root).catch(() => null) : Promise.resolve(null);
    scanCache.set(root, p);
  }
  return p;
}

export async function sampleEvidence(appDir?: string): Promise<Record<string, Evidence>> {
  const dir = sampleDir(appDir);
  const m = JSON.parse(readFileSync(path.join(dir, 'mappings.json'), 'utf8')) as { legacyRoot: string; targetRoot: string; mappings: MappingSpec[] };
  const [legacy, target] = await Promise.all([scanOnce(path.resolve(dir, m.legacyRoot)), scanOnce(path.resolve(dir, m.targetRoot))]);
  return Object.fromEntries(m.mappings.map((spec) => [spec.mappingId, resolveEvidence(spec, legacy, target)]));
}

/** [샘플 프로젝트 열기] — 같은 내용이면 기존 묶음 버전을 재사용 */
export async function openSample(opts: { appDir?: string; dataDir?: string } = {}): Promise<SampleProject> {
  const dir = sampleDir(opts.appDir);
  const file = JSON.parse(readFileSync(path.join(dir, 'cases.json'), 'utf8')) as SampleFile;
  const evidence = await sampleEvidence(opts.appDir);
  const cases: TestCase[] = validateCases(file.cases).map((c) => {
    const ev = evidence[c.mappingId];
    return ev ? { ...c, links: { sqlKeys: ev.sqlKeys, symbols: ev.symbols, files: ev.files } } : c;
  });
  const project = await ensureProject(dir, 'legacy', opts.dataDir, '통합 테스트 샘플');
  const latest = await loadSuite(project.projectId, file.suiteId, undefined, opts.dataDir);
  const wantHash = sha(JSON.stringify({ cases, baseline: undefined, mode: file.mode }));
  const suite = latest && latest.hash === wantHash ? latest : await saveSuite({ suiteId: file.suiteId, projectId: project.projectId, name: file.name, mode: file.mode, fixtureVersion: file.fixtureVersion, cases, sourceAlias: file.sourceAlias, targetAlias: file.targetAlias }, opts.dataDir);
  return { projectId: project.projectId, suite, evidence, targets: loadSampleTargets(opts.appDir) };
}

/** 수정된 합성 응답을 새 묶음 버전으로 기록 (과거 버전·결과는 그대로) */
export async function applySampleFix(projectId: string, suiteId: string, opts: { appDir?: string; dataDir?: string } = {}): Promise<{ suite: Suite; caseId: string }> {
  const fix = JSON.parse(readFileSync(path.join(sampleDir(opts.appDir), 'candidate-fixed.json'), 'utf8')) as { caseId: string; candidate: Observation };
  const cur = await loadSuite(projectId, suiteId, undefined, opts.dataDir);
  if (!cur) throw new Error('묶음을 찾을 수 없습니다.');
  const cases = cur.cases.map((c) => (c.caseId === fix.caseId ? { ...c, candidate: fix.candidate } : c));
  const suite = await saveSuite({ suiteId, projectId, name: cur.name, mode: cur.mode, fixtureVersion: cur.fixtureVersion, cases, sourceAlias: cur.sourceAlias, targetAlias: 'cloud@B-fix1', baseline: cur.baseline }, opts.dataDir);
  return { suite, caseId: fix.caseId };
}

/** 샘플 프로젝트인지 (샘플일 때만 가짜 대상 송신기를 쓴다) */
export async function isSampleProject(projectId: string, opts: { appDir?: string; dataDir?: string } = {}): Promise<boolean> {
  const { findProject, normalizeRoot } = await import('../migration/projects');
  const p = await findProject(projectId, opts.dataDir);
  return !!p && p.root === normalizeRoot(sampleDir(opts.appDir));
}
