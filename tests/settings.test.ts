import assert from 'node:assert/strict';
import { readFile, stat, mkdtemp, rm, readdir } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { mergeMcpConfig } from '../src/lib/mcp/config';
import { checkLocalRequest } from '../src/lib/security/guard';
import { projectBudget } from '../src/lib/settings/budget';
import { connectionStatus, usageBadgeText } from '../src/lib/settings/status';
import { loadEffectiveSettings, loadStoredSettings, maskToken, resolveSettings, saveSettings, SettingsError, settingsFile, toPublicSettings } from '../src/lib/settings/store';
import { estimateTokens } from '../src/lib/settings/tokenEstimate';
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
    assert.equal(eff.monthlyTokenBudget, null);
  });

  it('우선순위: 개인 설정 > 환경변수 > 배포판 기본값', () => {
    const env = { MCP_URL: 'https://env.example/mcp', MCP_TOKEN: 'env-token-1111', MCP_USER_ID: 'envuser', LLM_PROVIDER: 'mcp', MCP_MODE: 'live' };
    const onlyEnv = resolveSettings({}, { env, mcpConfig: cfg });
    assert.deepEqual([onlyEnv.mcpUrl, onlyEnv.mcpToken, onlyEnv.llmProvider, onlyEnv.mcpMode], ['https://env.example/mcp', 'env-token-1111', 'mcp', 'live']);
    assert.equal(onlyEnv.sources.mcpToken, 'env');
    const both = resolveSettings({ mcpUrl: 'https://mine.example/mcp', mcpToken: 'my-token-2222', llmProvider: 'ollama' }, { env, mcpConfig: cfg });
    assert.deepEqual([both.mcpUrl, both.mcpToken, both.llmProvider], ['https://mine.example/mcp', 'my-token-2222', 'ollama']);
    assert.equal(both.sources.mcpToken, 'personal');
    assert.equal(both.mcpUserId, 'envuser'); // 개인 설정에 없는 항목은 환경변수로 대체
  });

  it('저장 → 0600 권한, 토큰은 로컬 파일에만 존재하고 공개 설정에는 원문이 없다', async () => {
    await saveSettings({ llmProvider: 'mcp', mcpMode: 'live', mcpToken: 'secret-token-1234', mcpUserId: ' E777 ', monthlyTokenBudget: '500000' }, dir);
    const file = settingsFile(dir);
    if (process.platform !== 'win32') assert.equal((await stat(file)).mode & 0o777, 0o600);
    assert.match(await readFile(file, 'utf8'), /secret-token-1234/);

    const eff = await loadEffectiveSettings(dir, noEnv);
    assert.equal(eff.mcpUserId, 'E777');
    assert.equal(eff.monthlyTokenBudget, 500000);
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
    await assert.rejects(saveSettings({ monthlyTokenBudget: -5 }, dir), /0보다/);
    await assert.rejects(saveSettings({ llmProvider: 'gpt' }, dir), /none \/ mcp \/ ollama/);
    assert.equal(await readFile(settingsFile(dir), 'utf8'), before);
  });

  it('null·숫자 등 문자열이 아닌 값은 변경 없음으로 처리한다 (예외 없음)', async () => {
    const before = await loadStoredSettings(dir);
    await saveSettings({ mcpUrl: null, mcpUserId: 123, mcpToken: null, llmProvider: null, ollamaUrl: undefined } as never, dir);
    assert.deepEqual(await loadStoredSettings(dir), before);
    await saveSettings({ monthlyTokenBudget: null }, dir);
    assert.equal((await loadStoredSettings(dir)).monthlyTokenBudget, undefined);
  });

  it('마스킹: 4자 이하는 ****', () => {
    assert.equal(maskToken('abcdefgh'), '****efgh');
    assert.equal(maskToken('abcd'), '****');
    assert.equal(maskToken(''), '');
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

describe('토큰 추정기', () => {
  it('한글은 영문보다 글자당 토큰이 많고, 빈 문자열은 0', () => {
    assert.equal(estimateTokens(''), 0);
    const ko = estimateTokens('주문 목록을 조회하는 쿼리입니다'.repeat(10));
    const en = estimateTokens('select order list query is here'.repeat(10));
    assert.ok(ko > en, `${ko} > ${en}`);
    assert.equal(estimateTokens('가'.repeat(100)), 120);
    assert.equal(estimateTokens('a'.repeat(350)), 100);
  });
  it('내용이 늘면 단조 증가한다', () => {
    assert.ok(estimateTokens('SELECT 1 FROM DUAL\n'.repeat(50)) > estimateTokens('SELECT 1 FROM DUAL\n'.repeat(10)));
  });
});

describe('사용량 원장', () => {
  let dir: string;
  before(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), 'lm-usage-'));
  });
  after(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('호출마다 기록하고 동시 기록에도 유실되지 않는다', async () => {
    await Promise.all(Array.from({ length: 12 }, (_, i) => recordUsage({ unitId: `api.A.m${i}`, inputTokens: 1000, outputTokens: 500, estimated: false, status: 'success', provider: 'mcp-mock' }, dir)));
    assert.equal((await loadUsage(dir)).length, 12);
  });

  it('프롬프트 원문·토큰 비밀값 필드를 기록하지 않는다', async () => {
    await recordUsage({ unitId: 'api.X.y', inputTokens: 10, outputTokens: 0, estimated: true, status: 'failed', provider: 'mcp-live', reason: 'auth', ...({ prompt: 'SECRET-PROMPT', mcpToken: 'SECRET-TOKEN' } as object) } as never, dir);
    const raw = await readFile(usageFile(dir), 'utf8');
    assert.ok(!raw.includes('SECRET-PROMPT') && !raw.includes('SECRET-TOKEN'));
    assert.deepEqual(Object.keys((await loadUsage(dir)).at(-1)!).sort(), ['at', 'estimated', 'inputTokens', 'outputTokens', 'provider', 'reason', 'status', 'unitId']);
  });

  it('월간 요약: 이번 달만 합산, 예산 대비 %와 80%/100% 단계', () => {
    const now = new Date(2026, 11, 15, 12);
    const mk = (d: Date, inT: number, outT: number, status: 'success' | 'aborted' | 'failed' = 'success') => ({ at: d.toISOString(), unitId: 'u', inputTokens: inT, outputTokens: outT, estimated: false, status, provider: 'p' });
    const entries = [mk(new Date(2026, 10, 30, 23), 99999, 99999), mk(new Date(2026, 11, 1, 0, 5), 100000, 50000), mk(new Date(2026, 11, 10), 200000, 50000, 'aborted'), mk(new Date(2026, 11, 14), 0, 0, 'failed')];
    const s = summarizeMonth(entries, 500000, now);
    assert.equal(s.month, '2026-12');
    assert.deepEqual([s.calls, s.success, s.aborted, s.failed], [3, 1, 1, 1]);
    assert.equal(s.totalTokens, 400000);
    assert.equal(s.percent, 80);
    assert.equal(s.level, 'warn');
    assert.equal(summarizeMonth(entries, 400000, now).level, 'over');
    assert.equal(summarizeMonth(entries, 1000000, now).level, 'ok');
    assert.deepEqual([summarizeMonth(entries, null, now).percent, summarizeMonth(entries, null, now).level], [null, 'none']);
  });

  it('생성 전 예산 경고: 이번 호출 예상치를 더해 판정', () => {
    const base = { budget: 100000, totalTokens: 70000 };
    assert.equal(projectBudget(base, 5000).level, 'ok');
    assert.equal(projectBudget(base, 10000).level, 'warn');
    assert.equal(projectBudget(base, 30000).level, 'over');
    assert.equal(projectBudget({ budget: null, totalTokens: 1 }, 99999999).level, 'none');
  });

  it('[사용 기록 초기화]', async () => {
    await resetUsage(dir);
    assert.deepEqual(await loadUsage(dir), []);
    assert.equal((await loadMonthlySummary(null, dir)).calls, 0);
  });
});

describe('연결 상태 배지', () => {
  it('정적 분석 전용 / Mock / Live / 토큰 필요', () => {
    assert.equal(connectionStatus({ llmProvider: 'none', mcpMode: 'mock', mcpToken: '' }).label, '정적 분석 전용');
    assert.equal(connectionStatus({ llmProvider: 'none', mcpMode: 'mock', mcpToken: '' }).canGenerate, false);
    assert.equal(connectionStatus({ llmProvider: 'mcp', mcpMode: 'mock', mcpToken: '' }).label, '사내 MCP 연결됨 (Mock)');
    assert.equal(connectionStatus({ llmProvider: 'mcp', mcpMode: 'live', mcpToken: 'x' }).label, '사내 MCP 연결됨 (Live)');
    assert.equal(connectionStatus({ llmProvider: 'mcp', mcpMode: 'live', mcpToken: '' }).tone, 'warn');
  });
  it('사용량 배지 문구', () => {
    const base = { month: '2026-12', calls: 3, success: 3, aborted: 0, failed: 0, inputTokens: 1, outputTokens: 1, totalTokens: 12345, budget: null, percent: null, level: 'none' as const };
    assert.equal(usageBadgeText(base), '이번 달 3회 · 약 12,345 토큰');
    assert.match(usageBadgeText({ ...base, budget: 50000, percent: 24.7 }), /\(24\.7%\)$/);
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
