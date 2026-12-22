/**
 * Phase 7 인수 시험 P7-18 ~ P7-23 — 명시적 단건 AI 분석 경계.
 * 로컬 가짜 Agent HTTP 서버(127.0.0.1)로 실제 토큰 발급·분석 POST 수를 센다. 실제 사내·외부 AI 네트워크 요청 0회.
 */
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import { aiCounters, loadAnalysis, parseRunBody, previewAnalysis, runAnalysis } from '../src/lib/verification/ai';
import { runOverview, startRun } from '../src/lib/verification/center';
import { generateJunit, writeExport } from '../src/lib/verification/export';
import { openSample, sampleSender } from '../src/lib/verification/sample';
import { caseFileKey, ConflictError, ForbiddenError, loadResult, loadResults, loadSuite, runDir } from '../src/lib/verification/store';
import type { EffectiveSettings } from '../src/lib/settings/store';

type Mode = 'ok' | '401' | '429' | '500' | 'timeout' | 'badjson' | 'badref';

interface Fake {
  url: string;
  tokenCalls: number;
  chatCalls: number;
  bodies: string[];
  mode: Mode;
  close(): Promise<void>;
}

const servers: Fake[] = [];
after(async () => {
  for (const s of servers) await s.close();
});

async function fakeAgent(mode: Mode = 'ok'): Promise<Fake> {
  const st: Fake = { url: '', tokenCalls: 0, chatCalls: 0, bodies: [], mode, close: async () => undefined };
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      if (req.url === '/api/v1/auth/token') {
        st.tokenCalls++;
        res.writeHead(200, { 'content-type': 'application/json' });
        return res.end(JSON.stringify({ access_token: `tok-${st.tokenCalls}`, expires_in: 3600 }));
      }
      if (req.url === '/api/v1/agent/chat') {
        st.chatCalls++;
        st.bodies.push(body);
        const m = st.mode;
        if (m === 'timeout') return; // 응답하지 않음
        if (m === '401' || m === '429' || m === '500') {
          res.writeHead(Number(m), { 'content-type': 'application/json' });
          return res.end('{"error":"x"}');
        }
        res.writeHead(200, { 'content-type': 'application/json' });
        if (m === 'badjson') return res.end(JSON.stringify({ answer: '분석 결과입니다 (JSON 아님)' }));
        const refs = m === 'badref' ? ['D1', 'D9'] : ['D1', 'D2'];
        return res.end(JSON.stringify({ answer: JSON.stringify({ hypothesis: '응답 DTO 의 point 필드가 String 으로 선언된 것으로 보임', refs, nextCheck: 'MemberResponse 필드 타입 확인', suggestedTest: 'MEMBER-001 계약 테스트에서 $.point 숫자 단언' }) }));
      }
      res.writeHead(404);
      res.end();
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  st.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  st.close = () => new Promise((r) => {
    server.closeAllConnections?.();
    server.close(() => r());
  });
  servers.push(st);
  return st;
}

function settings(url: string, provider: 'agent' | 'mock' | 'none' = 'agent', timeoutMs = 2000): EffectiveSettings {
  return { llmProvider: provider, agentUrl: url, agentClientId: 'fake-client', agentClientSecret: 'fake-secret-value-0001', agentUser: 'tester', agentTokenPath: '', agentChatPath: '', agentTimeoutMs: timeoutMs, agentMaxPromptChars: 50000, sources: { llmProvider: 'personal', agentUrl: 'personal', agentClientId: 'personal', agentClientSecret: 'personal', agentUser: 'personal' } };
}

async function sampleRun(tag: string) {
  const dataDir = mkdtempSync(path.join(os.tmpdir(), `p7ai-${tag}-`));
  const s = await openSample({ dataDir });
  const r = await startRun({ projectId: s.projectId, suiteId: s.suite.suiteId, requestId: `ai-${tag}-run-0001` }, { dataDir, targets: s.targets, sender: sampleSender });
  const m = await r.done;
  return { dataDir, s, runId: r.runId, m };
}

describe('Phase 7 단건 AI 분석 경계 (P7-18 ~ P7-23)', () => {
  it('P7-18 전체 실행·실패 재실행·재방문·JUnit 출력 → 분석과 AI 토큰 발급 0회', async () => {
    const agent = await fakeAgent();
    const before = { ...aiCounters };
    const { dataDir, s, runId, m } = await sampleRun('p18');
    const re = await startRun({ projectId: s.projectId, suiteId: s.suite.suiteId, parentRunId: runId, onlyFailed: true, requestId: 'ai-p18-rerun-01' }, { dataDir, targets: s.targets, sender: sampleSender });
    await re.done;
    await runOverview(s.projectId, runId, dataDir);
    await runOverview(s.projectId, re.runId, dataDir);
    const results = await loadResults(s.projectId, runId, dataDir);
    generateJunit(s.suite, results, null, { java: false, gradle: false, maven: false, details: [] });
    await writeExport({ manifest: m, suite: s.suite, results, summary: m.summary!, aiAnalyses: 0 }, ['markdown', 'junit'], { dataDir });
    assert.equal(agent.tokenCalls, 0);
    assert.equal(agent.chatCalls, 0);
    assert.deepEqual(aiCounters, before);
    assert.equal(m.aiRequests, 0);
  });

  it('P7-19 단일 DIFF 미리보기만 열고 닫기 → 분석·인증 0회', async () => {
    const agent = await fakeAgent();
    const { dataDir, s, runId } = await sampleRun('p19');
    const p = await previewAnalysis({ projectId: s.projectId, runId, caseId: 'MEMBER-001' }, settings(agent.url), { dataDir });
    assert.equal(p.expectedAnalysisRequests, 1);
    assert.match(p.sendText, /"id":"D1","path":"\/point","change":"type","beforeType":"number","afterType":"string"/);
    assert.match(p.sendText, /"id":"D2","path":"\/grade","change":"missing"/);
    assert.ok(!p.sendText.includes('5000'), '원문 값은 보내지 않음');
    assert.equal(agent.tokenCalls, 0);
    assert.equal(agent.chatCalls, 0);
    await assert.rejects(previewAnalysis({ projectId: s.projectId, runId, caseId: 'MEMBER-002' }, settings(agent.url), { dataDir }), /DIFF.*ERROR/, 'PASS 케이스는 분석 대상 아님');
  });

  it('P7-20 같은 입력으로 두 탭 실행 + 캐시 재조회 → 가짜 분석 POST 총 1회', async () => {
    const agent = await fakeAgent();
    const { dataDir, s, runId } = await sampleRun('p20');
    const cfg = settings(agent.url);
    const tabA = await previewAnalysis({ projectId: s.projectId, runId, caseId: 'MEMBER-001' }, cfg, { dataDir });
    const tabB = await previewAnalysis({ projectId: s.projectId, runId, caseId: 'MEMBER-001' }, cfg, { dataDir });
    assert.equal(tabA.ticket.inputHash, tabB.ticket.inputHash);
    const res = await Promise.all([
      runAnalysis({ projectId: s.projectId, ticketId: tabA.ticket.ticketId, requestId: 'tab-a-click-001' }, { settings: cfg, dataDir }),
      runAnalysis({ projectId: s.projectId, ticketId: tabB.ticket.ticketId, requestId: 'tab-b-click-001' }, { settings: cfg, dataDir }),
      runAnalysis({ projectId: s.projectId, ticketId: tabA.ticket.ticketId, requestId: 'tab-a-click-001' }, { settings: cfg, dataDir }),
    ]);
    assert.equal(agent.chatCalls, 1, '동시 클릭·두 탭에도 실제 분석 POST 1회');
    assert.equal(agent.tokenCalls, 1, '토큰은 버튼 클릭 후 1회만');
    assert.ok(res.every((r) => r.record.status === 'success'));
    const again = await previewAnalysis({ projectId: s.projectId, runId, caseId: 'MEMBER-001' }, cfg, { dataDir });
    assert.equal(again.cached, true);
    assert.equal(again.expectedAnalysisRequests, 0);
    const cached = await runAnalysis({ projectId: s.projectId, ticketId: again.ticket.ticketId, requestId: 'tab-c-click-001' }, { settings: cfg, dataDir });
    assert.equal(cached.cached, true);
    assert.equal(agent.chatCalls, 1, '캐시 재조회는 재호출 없음');
    const stored = await loadAnalysis(s.projectId, tabA.ticket.inputHash, dataDir);
    assert.equal(stored!.analysisPosts, 1);
    assert.equal(stored!.usage, null, '사용량 미제공은 0 이 아니라 null');
    assert.deepEqual(stored!.result!.refs, ['D1', 'D2']);
    // AI 는 테스트 상태를 바꾸지 않는다
    assert.equal((await loadResult(s.projectId, runId, 'MEMBER-001', dataDir))!.status, 'DIFF');
  });

  for (const mode of ['401', '429', '500', 'timeout', 'badjson'] as const) {
    it(`P7-21 ${mode} → 클릭당 모의 분석 POST 1회, 자동 재전송 0회`, async () => {
      const agent = await fakeAgent(mode);
      const { dataDir, s, runId } = await sampleRun(`p21-${mode}`);
      const cfg = settings(agent.url, 'agent', 300);
      const p = await previewAnalysis({ projectId: s.projectId, runId, caseId: 'MEMBER-001' }, cfg, { dataDir });
      const r = await runAnalysis({ projectId: s.projectId, ticketId: p.ticket.ticketId, requestId: `click-${mode}-0001` }, { settings: cfg, dataDir });
      assert.equal(agent.chatCalls, 1, `${mode}: 분석 POST 1회`);
      assert.equal(agent.tokenCalls, 1, `${mode}: 401 이어도 재발급하지 않음`);
      if (mode === 'badjson') {
        assert.equal(r.record.status, 'held');
      } else {
        assert.equal(r.record.status, 'failed');
        assert.equal(r.record.cost, 'unconfirmed', '실패·유실 호출은 비용 미확정');
      }
      // 같은 요청 재전송(브라우저 재시도) → 재호출 없음
      const again = await runAnalysis({ projectId: s.projectId, ticketId: p.ticket.ticketId, requestId: `click-${mode}-0001` }, { settings: cfg, dataDir });
      assert.equal(agent.chatCalls, 1);
      assert.ok(again.deduplicated || again.cached);
      if (mode !== 'badjson') {
        // 사용자가 새로 누르면 새 요청 1회
        await runAnalysis({ projectId: s.projectId, ticketId: p.ticket.ticketId, requestId: `click-${mode}-0002` }, { settings: cfg, dataDir });
        assert.equal(agent.chatCalls, 2, '새 사용자 실행에서만 다시 1회');
      }
    });
  }

  it('P7-22 실행 전 근거 변경·권한 회수·그룹 모드 요청 → 차단, 분석 0회', async () => {
    const agent = await fakeAgent();
    const { dataDir, s, runId } = await sampleRun('p22');
    const cfg = settings(agent.url);
    // 근거 변경
    const p = await previewAnalysis({ projectId: s.projectId, runId, caseId: 'MEMBER-001' }, cfg, { dataDir });
    const file = path.join(runDir(s.projectId, runId, dataDir), 'results', `${caseFileKey('MEMBER-001')}.json`);
    const j = JSON.parse(readFileSync(file, 'utf8'));
    j.differences[0].kind = 'value';
    writeFileSync(file, JSON.stringify(j));
    await assert.rejects(runAnalysis({ projectId: s.projectId, ticketId: p.ticket.ticketId, requestId: 'changed-0001' }, { settings: cfg, dataDir }), ConflictError);
    // 권한 회수 (none)
    const p2 = await previewAnalysis({ projectId: s.projectId, runId, caseId: 'MEMBER-003' }, cfg, { dataDir });
    await assert.rejects(runAnalysis({ projectId: s.projectId, ticketId: p2.ticket.ticketId, requestId: 'revoked-0001' }, { settings: settings(agent.url, 'none'), dataDir }), ForbiddenError);
    // 연결 방식 변경 (agent → mock)
    await assert.rejects(runAnalysis({ projectId: s.projectId, ticketId: p2.ticket.ticketId, requestId: 'switched-001' }, { settings: settings(agent.url, 'mock'), dataDir }), ConflictError);
    // 만료
    await assert.rejects(runAnalysis({ projectId: s.projectId, ticketId: p2.ticket.ticketId, requestId: 'expired-0001' }, { settings: cfg, dataDir, now: new Date(Date.now() + 3600_000) }), /만료/);
    // 그룹 모드·여러 케이스·임의 URL·프롬프트
    for (const extra of [{ mode: 'group' }, { caseIds: ['MEMBER-001', 'MEMBER-003'] }, { url: 'http://x' }, { prompt: 'hi' }]) {
      assert.throws(() => parseRunBody({ projectId: s.projectId, ticketId: p2.ticket.ticketId, requestId: 'group-00001', ...extra }), ForbiddenError);
    }
    assert.equal(agent.chatCalls, 0);
    assert.equal(agent.tokenCalls, 0);
  });

  it('P7-23 모델이 없는 차이 ID 반환 → 결과 보류, 본래 불일치 유지, 자동 보정 호출 없음', async () => {
    const agent = await fakeAgent('badref');
    const { dataDir, s, runId } = await sampleRun('p23');
    const cfg = settings(agent.url);
    const p = await previewAnalysis({ projectId: s.projectId, runId, caseId: 'MEMBER-001' }, cfg, { dataDir });
    const r = await runAnalysis({ projectId: s.projectId, ticketId: p.ticket.ticketId, requestId: 'badref-00001' }, { settings: cfg, dataDir });
    assert.equal(r.record.status, 'held');
    assert.ok(r.record.heldReasons!.some((x) => x.includes('D9')));
    assert.equal(agent.chatCalls, 1, '자동 보정 호출 없음');
    const res = await loadResult(s.projectId, runId, 'MEMBER-001', dataDir);
    assert.equal(res!.status, 'DIFF');
    assert.equal(res!.differences.length, 2);
    const suite = await loadSuite(s.projectId, s.suite.suiteId, undefined, dataDir);
    assert.equal(suite!.revision, s.suite.revision, 'AI 가 묶음·기준을 바꾸지 않음');
  });

  it('보조: mock 연결은 네트워크 없이 로컬 가짜 결과 1회', async () => {
    const agent = await fakeAgent();
    const { dataDir, s, runId } = await sampleRun('mock');
    const before = aiCounters.mockCalls;
    const p = await previewAnalysis({ projectId: s.projectId, runId, caseId: 'BENEFIT-001' }, settings(agent.url, 'mock'), { dataDir });
    const r = await runAnalysis({ projectId: s.projectId, ticketId: p.ticket.ticketId, requestId: 'mock-click-0001' }, { settings: settings(agent.url, 'mock'), dataDir });
    assert.equal(r.record.status, 'success');
    assert.equal(aiCounters.mockCalls, before + 1);
    assert.equal(agent.chatCalls + agent.tokenCalls, 0);
  });
});
