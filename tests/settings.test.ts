import assert from 'node:assert/strict';
import { readFile, stat, mkdtemp, rm, readdir, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { checkLocalRequest } from '../src/lib/security/guard';
import { connectionStatus, usageBadgeText } from '../src/lib/settings/status';
import { loadEffectiveSettings, loadStoredSettings, maskToken, resolveSettings, saveSettings, SettingsError, settingsFile, toPublicSettings } from '../src/lib/settings/store';
import { loadMonthlySummary, loadUsage, recordUsage, resetUsage, summarizeMonth, usageFile } from '../src/lib/settings/usage';

const noEnv = { env: {} };

describe('개인 설정 저장소', () => {
  let dir: string;
  before(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), 'lm-settings-'));
  });
  after(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('기본값: 정적 분석 전용', () => {
    const eff = resolveSettings({}, noEnv);
    assert.equal(eff.llmProvider, 'none');
    assert.equal(eff.sources.llmProvider, 'default');
    assert.equal(eff.agentUrl, '');
  });

  it('우선순위: 개인 설정 > 환경변수 > 기본값', () => {
    const env = { DEVX_API_BASE_URL: 'https://env.example', DEVX_CLIENT_SECRET: 'env-secret-1111', DEVX_USER: 'envuser', LLM_PROVIDER: 'agent' };
    const onlyEnv = resolveSettings({}, { env });
    assert.deepEqual([onlyEnv.agentUrl, onlyEnv.agentClientSecret, onlyEnv.llmProvider], ['https://env.example', 'env-secret-1111', 'agent']);
    assert.equal(onlyEnv.sources.agentClientSecret, 'env');
    const both = resolveSettings({ agentUrl: 'https://mine.example', agentClientSecret: 'my-secret-2222', llmProvider: 'none' }, { env });
    assert.deepEqual([both.agentUrl, both.agentClientSecret, both.llmProvider], ['https://mine.example', 'my-secret-2222', 'none']);
    assert.equal(both.sources.agentClientSecret, 'personal');
    assert.equal(both.agentUser, 'envuser'); // 개인 설정에 없는 항목은 환경변수로 대체
  });

  it('저장 → 0600 권한, 시크릿은 로컬 파일에만 존재하고 공개 설정에는 원문이 없다', async () => {
    await saveSettings({ llmProvider: 'agent', agentUrl: 'https://devx.example', agentClientId: 'cid', agentClientSecret: 'secret-value-1234', agentUser: ' E777 ' }, dir);
    const file = settingsFile(dir);
    if (process.platform !== 'win32') assert.equal((await stat(file)).mode & 0o777, 0o600);
    assert.match(await readFile(file, 'utf8'), /secret-value-1234/);

    const eff = await loadEffectiveSettings(dir, noEnv);
    assert.equal(eff.agentUser, 'E777');
    const pub = toPublicSettings(eff);
    assert.equal(pub.hasAgentSecret, true);
    assert.equal(pub.agentSecretMasked, '****1234');
    assert.ok(!JSON.stringify(pub).includes('secret-value'), '공개 설정에 시크릿 원문이 있으면 안 된다');
    assert.ok(!('agentClientSecret' in pub));
    assert.deepEqual((await readdir(dir)).filter((f) => f.endsWith('.tmp')), []);
  });

  it('시크릿을 비워서 저장하면 기존 값 유지, clearAgentSecret 이면 삭제', async () => {
    await saveSettings({ agentClientSecret: '   ' }, dir);
    assert.equal((await loadStoredSettings(dir)).agentClientSecret, 'secret-value-1234');
    await saveSettings({ agentClientSecret: 'new-secret-9999' }, dir);
    assert.equal((await loadStoredSettings(dir)).agentClientSecret, 'new-secret-9999');
    await saveSettings({ clearAgentSecret: true }, dir);
    assert.equal((await loadStoredSettings(dir)).agentClientSecret, undefined);
    assert.equal(toPublicSettings(await loadEffectiveSettings(dir, noEnv)).hasAgentSecret, false);
  });

  it('잘못된 값은 한국어 오류로 거부하고 파일을 바꾸지 않는다', async () => {
    const before = await readFile(settingsFile(dir), 'utf8');
    await assert.rejects(saveSettings({ agentUrl: 'ftp://x' }, dir), (e: unknown) => e instanceof SettingsError && /http/.test(e.message));
    await assert.rejects(saveSettings({ agentUrl: 'not a url' }, dir), /형식이 올바르지/);
    await assert.rejects(saveSettings({ agentClientSecret: 'a b\nc' }, dir), /공백/);
    await assert.rejects(saveSettings({ llmProvider: 'gpt' }, dir), /none\(정적 분석 전용\) \/ agent\(사내 Agent API\) \/ mock\(시연용\)/);
    await assert.rejects(saveSettings({ llmProvider: 'mcp' }, dir), SettingsError);
    await assert.rejects(saveSettings({ llmProvider: 'ollama' }, dir), SettingsError);
    assert.equal(await readFile(settingsFile(dir), 'utf8'), before);
  });

  it('null·숫자 등 문자열이 아닌 값은 변경 없음으로 처리한다 (예외 없음)', async () => {
    const before = await loadStoredSettings(dir);
    await saveSettings({ agentUrl: null, agentUser: 123, agentClientSecret: null, llmProvider: null } as never, dir);
    assert.deepEqual(await loadStoredSettings(dir), before);
  });

  it('마스킹: 4자 이하는 ****', () => {
    assert.equal(maskToken('abcdefgh'), '****efgh');
    assert.equal(maskToken('abcd'), '****');
    assert.equal(maskToken(''), '');
  });

  it('이전 버전 설정(ollama·토큰 한도·사내 MCP 값)은 무시하고, 다음 저장 때 파일에서 지운다', async () => {
    const d3 = await mkdtemp(path.join(os.tmpdir(), 'lm-settings-old-'));
    try {
      await writeFile(settingsFile(d3), JSON.stringify({ llmProvider: 'ollama', ollamaUrl: 'http://127.0.0.1:11434', monthlyTokenBudget: 500000, mcpToken: 'old-mcp-token', mcpUrl: 'https://mcp.example/mcp', agentUser: 'E1' }), 'utf8');
      const eff = await loadEffectiveSettings(d3, noEnv);
      assert.deepEqual([eff.llmProvider, eff.agentUser], ['none', 'E1']);
      await saveSettings({ llmProvider: 'agent' }, d3);
      assert.deepEqual(JSON.parse(await readFile(settingsFile(d3), 'utf8')), { agentUser: 'E1', llmProvider: 'agent' });
    } finally {
      await rm(d3, { recursive: true, force: true });
    }
  });

  it('이전 버전의 사내 MCP Mock 은 시연용 Mock 으로, Live 는 정적 분석 전용으로 읽는다', async () => {
    const d5 = await mkdtemp(path.join(os.tmpdir(), 'lm-settings-mcp-'));
    try {
      await writeFile(settingsFile(d5), JSON.stringify({ llmProvider: 'mcp', mcpMode: 'mock' }), 'utf8');
      assert.equal((await loadEffectiveSettings(d5, noEnv)).llmProvider, 'mock');
      await writeFile(settingsFile(d5), JSON.stringify({ llmProvider: 'mcp' }), 'utf8');
      assert.equal((await loadEffectiveSettings(d5, noEnv)).llmProvider, 'mock');
      await writeFile(settingsFile(d5), JSON.stringify({ llmProvider: 'mcp', mcpMode: 'live', mcpToken: 't' }), 'utf8');
      assert.equal((await loadEffectiveSettings(d5, noEnv)).llmProvider, 'none');
      assert.equal(resolveSettings({}, { env: { LLM_PROVIDER: 'mcp', MCP_MODE: 'mock' } }).llmProvider, 'mock');
      assert.equal(resolveSettings({}, { env: { LLM_PROVIDER: 'mcp', MCP_MODE: 'live' } }).llmProvider, 'none');
      assert.equal(resolveSettings({}, { env: { LLM_PROVIDER: 'Mock' } }).llmProvider, 'mock');
    } finally {
      await rm(d5, { recursive: true, force: true });
    }
  });

  it('깨진 settings.json 은 기본값으로 동작한다', async () => {
    const d2 = await mkdtemp(path.join(os.tmpdir(), 'lm-settings-bad-'));
    try {
      await saveSettings({ llmProvider: 'mock' }, d2);
      await writeFile(settingsFile(d2), '{ 깨진 json', 'utf8');
      assert.deepEqual(await loadStoredSettings(d2), {});
    } finally {
      await rm(d2, { recursive: true, force: true });
    }
  });
});

describe('AI 호출 기록', () => {
  let dir: string;
  before(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), 'lm-usage-'));
  });
  after(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('호출마다 기록하고 동시 기록에도 유실되지 않는다', async () => {
    await Promise.all(Array.from({ length: 12 }, (_, i) => recordUsage({ unitId: `api.A.m${i}`, status: 'success', provider: 'mcp-mock' }, dir)));
    assert.equal((await loadUsage(dir)).length, 12);
  });

  it('프롬프트 원문·인증 토큰·토큰 수 필드를 기록하지 않는다', async () => {
    await recordUsage({ unitId: 'api.X.y', status: 'failed', provider: 'mcp-live', reason: 'auth', ...({ prompt: 'SECRET-PROMPT', agentClientSecret: 'SECRET-TOKEN', inputTokens: 10 } as object) } as never, dir);
    const raw = await readFile(usageFile(dir), 'utf8');
    assert.ok(!raw.includes('SECRET-PROMPT') && !raw.includes('SECRET-TOKEN') && !raw.includes('inputTokens'));
    assert.deepEqual(Object.keys((await loadUsage(dir)).at(-1)!).sort(), ['at', 'provider', 'reason', 'status', 'unitId']);
  });

  it('이전 버전이 남긴 토큰 수 필드는 읽을 때 버린다', async () => {
    const d4 = await mkdtemp(path.join(os.tmpdir(), 'lm-usage-old-'));
    try {
      const { writeFile } = await import('node:fs/promises');
      await writeFile(usageFile(d4), JSON.stringify({ version: 1, entries: [{ at: '2026-12-01T00:00:00.000Z', unitId: 'u', inputTokens: 5, outputTokens: 6, estimated: true, status: 'success', provider: 'mcp-mock' }, { bad: true }] }), 'utf8');
      assert.deepEqual(await loadUsage(d4), [{ at: '2026-12-01T00:00:00.000Z', unitId: 'u', status: 'success', provider: 'mcp-mock' }]);
    } finally {
      await rm(d4, { recursive: true, force: true });
    }
  });

  it('월간 요약: 이번 달 호출만 성공·중단·실패별로 센다', () => {
    const now = new Date(2026, 11, 15, 12);
    const mk = (d: Date, status: 'success' | 'aborted' | 'failed' = 'success') => ({ at: d.toISOString(), unitId: 'u', status, provider: 'p' });
    const dec = [mk(new Date(2026, 11, 1, 0, 5)), mk(new Date(2026, 11, 2)), mk(new Date(2026, 11, 10), 'aborted'), mk(new Date(2026, 11, 14), 'failed')];
    const entries = [mk(new Date(2026, 10, 30, 23)), ...dec];
    assert.deepEqual(summarizeMonth(entries, now), { month: '2026-12', calls: 4, success: 2, aborted: 1, failed: 1 });
  });

  it('[호출 기록 초기화]', async () => {
    await resetUsage(dir);
    assert.deepEqual(await loadUsage(dir), []);
    assert.equal((await loadMonthlySummary(dir)).calls, 0);
  });
});

describe('연결 상태 배지', () => {
  it('정적 분석 전용 / Agent API / 설정 필요 / Mock', () => {
    assert.equal(connectionStatus({ llmProvider: 'none' }).label, '정적 분석 전용');
    assert.equal(connectionStatus({ llmProvider: 'none' }).canGenerate, false);
    assert.equal(connectionStatus({ llmProvider: 'agent', agentUrl: 'https://x', agentClientId: 'c', agentClientSecret: 's' }).label, '사내 Agent API 연결됨');
    assert.equal(connectionStatus({ llmProvider: 'agent', agentUrl: 'https://x' }).tone, 'warn');
    assert.equal(connectionStatus({ llmProvider: 'mock' }).label, '시연용 Mock (AI 아님)');
    assert.equal(connectionStatus({ llmProvider: 'mock' }).canGenerate, true);
    assert.equal(connectionStatus({ llmProvider: 'agent', agentMaxPromptChars: 50000 }).maxPromptChars, 50000);
    assert.equal(connectionStatus({ llmProvider: 'mock', agentMaxPromptChars: 50000 }).maxPromptChars, 0);
  });
  it('호출 횟수 배지 문구 (토큰 표기 없음)', () => {
    assert.equal(usageBadgeText({ month: '2026-12', calls: 3, success: 3, aborted: 0, failed: 0 }), '이번 달 AI 호출 3회');
  });
});

describe('로컬 API 보호 (CSRF / DNS 리바인딩)', () => {
  const h = (o: Record<string, string>) => ({ headers: new Headers(o) });
  it('127.0.0.1/localhost 의 같은 출처 요청은 허용', () => {
    assert.equal(checkLocalRequest(h({ host: '127.0.0.1:3456', origin: 'http://127.0.0.1:3456', 'sec-fetch-site': 'same-origin' })).ok, true);
    assert.equal(checkLocalRequest(h({ host: 'localhost:3457' })).ok, true);
  });
  it('다른 출처·외부 호스트·출처 불명 요청은 거부', () => {
    assert.equal(checkLocalRequest(h({ host: '127.0.0.1:3456', origin: 'https://evil.example' })).ok, false);
    assert.equal(checkLocalRequest(h({ host: 'evil.example', origin: 'http://evil.example' })).ok, false);
    assert.equal(checkLocalRequest(h({ host: '127.0.0.1:3456', origin: 'null' })).ok, false);
    assert.equal(checkLocalRequest(h({ host: '127.0.0.1:3456', 'sec-fetch-site': 'cross-site' })).ok, false);
  });
});
