import assert from 'node:assert/strict';
import { readFile, stat, mkdtemp, rm, readdir } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { mergeMcpConfig } from '../src/lib/mcp/config';
import { checkLocalRequest } from '../src/lib/security/guard';
import { connectionStatus, usageBadgeText } from '../src/lib/settings/status';
import { loadEffectiveSettings, loadStoredSettings, maskToken, resolveSettings, saveSettings, SettingsError, settingsFile, toPublicSettings } from '../src/lib/settings/store';
import { loadMonthlySummary, loadUsage, recordUsage, resetUsage, summarizeMonth, usageFile } from '../src/lib/settings/usage';

const cfg = mergeMcpConfig({ defaultUrl: 'https://mcp.corp.example/mcp' });
const noEnv = { env: {}, mcpConfig: cfg };

describe('개인 설정 저장소', () => {
  let dir: string;
  before(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), 'lm-settings-'));
  });
  after(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('기본값: none / mock / 배포판 기본 URL', () => {
    const eff = resolveSettings({}, noEnv);
    assert.equal(eff.llmProvider, 'none');
    assert.equal(eff.mcpMode, 'mock');
    assert.equal(eff.mcpUrl, 'https://mcp.corp.example/mcp');
    assert.equal(eff.sources.mcpUrl, 'default');
  });

  it('우선순위: 개인 설정 > 환경변수 > 배포판 기본값', () => {
    const env = { MCP_URL: 'https://env.example/mcp', MCP_TOKEN: 'env-token-1111', MCP_USER_ID: 'envuser', LLM_PROVIDER: 'mcp', MCP_MODE: 'live' };
    const onlyEnv = resolveSettings({}, { env, mcpConfig: cfg });
    assert.deepEqual([onlyEnv.mcpUrl, onlyEnv.mcpToken, onlyEnv.llmProvider, onlyEnv.mcpMode], ['https://env.example/mcp', 'env-token-1111', 'mcp', 'live']);
    assert.equal(onlyEnv.sources.mcpToken, 'env');
    const both = resolveSettings({ mcpUrl: 'https://mine.example/mcp', mcpToken: 'my-token-2222', llmProvider: 'none' }, { env, mcpConfig: cfg });
    assert.deepEqual([both.mcpUrl, both.mcpToken, both.llmProvider], ['https://mine.example/mcp', 'my-token-2222', 'none']);
    assert.equal(both.sources.mcpToken, 'personal');
    assert.equal(both.mcpUserId, 'envuser'); // 개인 설정에 없는 항목은 환경변수로 대체
  });

  it('저장 → 0600 권한, 토큰은 로컬 파일에만 존재하고 공개 설정에는 원문이 없다', async () => {
    await saveSettings({ llmProvider: 'mcp', mcpMode: 'live', mcpToken: 'secret-token-1234', mcpUserId: ' E777 ' }, dir);
    const file = settingsFile(dir);
    if (process.platform !== 'win32') assert.equal((await stat(file)).mode & 0o777, 0o600);
    assert.match(await readFile(file, 'utf8'), /secret-token-1234/);

    const eff = await loadEffectiveSettings(dir, noEnv);
    assert.equal(eff.mcpUserId, 'E777');
    const pub = toPublicSettings(eff, { mcpConfig: cfg });
    assert.equal(pub.hasToken, true);
    assert.equal(pub.tokenMasked, '****1234');
    assert.ok(!JSON.stringify(pub).includes('secret-token'), '공개 설정에 토큰 원문이 있으면 안 된다');
    assert.ok(!('mcpToken' in pub));
    assert.deepEqual((await readdir(dir)).filter((f) => f.endsWith('.tmp')), []);
  });

  it('토큰을 비워서 저장하면 기존 토큰 유지, clearToken 이면 삭제', async () => {
    await saveSettings({ mcpToken: '   ' }, dir);
    assert.equal((await loadStoredSettings(dir)).mcpToken, 'secret-token-1234');
    await saveSettings({ mcpToken: 'new-token-9999' }, dir);
    assert.equal((await loadStoredSettings(dir)).mcpToken, 'new-token-9999');
    await saveSettings({ clearToken: true }, dir);
    assert.equal((await loadStoredSettings(dir)).mcpToken, undefined);
    assert.equal(toPublicSettings(await loadEffectiveSettings(dir, noEnv), { mcpConfig: cfg }).hasToken, false);
  });

  it('잘못된 값은 한국어 오류로 거부하고 파일을 바꾸지 않는다', async () => {
    const before = await readFile(settingsFile(dir), 'utf8');
    await assert.rejects(saveSettings({ mcpUrl: 'ftp://x' }, dir), (e: unknown) => e instanceof SettingsError && /http/.test(e.message));
    await assert.rejects(saveSettings({ mcpUrl: 'not a url' }, dir), /형식이 올바르지/);
    await assert.rejects(saveSettings({ mcpToken: 'a b\nc' }, dir), /공백/);
    await assert.rejects(saveSettings({ llmProvider: 'gpt' }, dir), /none\(정적 분석 전용\) \/ mcp\(사내 MCP\)/);
    await assert.rejects(saveSettings({ llmProvider: 'ollama' }, dir), SettingsError);
    assert.equal(await readFile(settingsFile(dir), 'utf8'), before);
  });

  it('null·숫자 등 문자열이 아닌 값은 변경 없음으로 처리한다 (예외 없음)', async () => {
    const before = await loadStoredSettings(dir);
    await saveSettings({ mcpUrl: null, mcpUserId: 123, mcpToken: null, llmProvider: null } as never, dir);
    assert.deepEqual(await loadStoredSettings(dir), before);
  });

  it('마스킹: 4자 이하는 ****', () => {
    assert.equal(maskToken('abcdefgh'), '****efgh');
    assert.equal(maskToken('abcd'), '****');
    assert.equal(maskToken(''), '');
  });

  it('이전 버전 설정(ollama·토큰 한도·호출 한도)은 무시하고, 다음 저장 때 파일에서 지운다', async () => {
    const d3 = await mkdtemp(path.join(os.tmpdir(), 'lm-settings-old-'));
    try {
      const { writeFile } = await import('node:fs/promises');
      await writeFile(settingsFile(d3), JSON.stringify({ llmProvider: 'ollama', ollamaUrl: 'http://127.0.0.1:11434', monthlyTokenBudget: 500000, monthlyCallLimit: 10, mcpUserId: 'E1' }), 'utf8');
      const eff = await loadEffectiveSettings(d3, noEnv);
      assert.deepEqual([eff.llmProvider, eff.mcpUserId], ['none', 'E1']);
      await saveSettings({ mcpMode: 'live' }, d3);
      assert.deepEqual(JSON.parse(await readFile(settingsFile(d3), 'utf8')), { mcpUserId: 'E1', mcpMode: 'live' });
    } finally {
      await rm(d3, { recursive: true, force: true });
    }
  });

  it('깨진 settings.json 은 기본값으로 동작한다', async () => {
    const d2 = await mkdtemp(path.join(os.tmpdir(), 'lm-settings-bad-'));
    try {
      await saveSettings({ llmProvider: 'mcp' }, d2);
      const { writeFile } = await import('node:fs/promises');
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
    await recordUsage({ unitId: 'api.X.y', status: 'failed', provider: 'mcp-live', reason: 'auth', ...({ prompt: 'SECRET-PROMPT', mcpToken: 'SECRET-TOKEN', inputTokens: 10 } as object) } as never, dir);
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
  it('정적 분석 전용 / Mock / Live / 인증 토큰 필요', () => {
    assert.equal(connectionStatus({ llmProvider: 'none', mcpMode: 'mock', mcpToken: '' }).label, '정적 분석 전용');
    assert.equal(connectionStatus({ llmProvider: 'none', mcpMode: 'mock', mcpToken: '' }).canGenerate, false);
    assert.equal(connectionStatus({ llmProvider: 'mcp', mcpMode: 'mock', mcpToken: '' }).label, '사내 MCP 연결됨 (Mock)');
    assert.equal(connectionStatus({ llmProvider: 'mcp', mcpMode: 'live', mcpToken: 'x' }).label, '사내 MCP 연결됨 (Live)');
    assert.equal(connectionStatus({ llmProvider: 'mcp', mcpMode: 'live', mcpToken: '' }).tone, 'warn');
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
