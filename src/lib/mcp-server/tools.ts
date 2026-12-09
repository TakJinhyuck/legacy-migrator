/**
 * stdio MCP 서버가 노출하는 도구 — 모두 legacy-migrator 백엔드 API 를 그대로 호출한다.
 * 캐시 우선·예산 확인·사용량 원장·보안 가드 등 기존 로직은 백엔드가 담당하므로 여기서 중복 구현하지 않는다.
 * 타입은 백엔드 모듈에서 type-only 로 가져온다(런타임 의존 없음).
 */
import { ErrorCode, McpError, type CallToolResult, type Tool } from '@modelcontextprotocol/sdk/types.js';
import type { DashboardData, UnitRow } from '../analyzer/dashboard';
import type { StoredReport } from '../analyzer/reportStore';
import type { MonthlySummary } from '../settings/budget';
import type { ConnectionStatus } from '../settings/status';
import type { CallEstimate } from '../settings/tokenEstimate';
import { describeError, type ApiClient, type ApiResponse } from './api';

export interface ToolContext {
  api: ApiClient;
  /** MCP 클라이언트가 요청을 취소하면 abort 된다 */
  signal?: AbortSignal;
  generateTimeoutMs: number;
}

export const TOOL_DEFINITIONS: Tool[] = [
  {
    name: 'get_status',
    description: 'legacy-migrator 의 AI 연결 상태(정적 분석 전용 / MCP mock·live / Ollama)와 이번 달 토큰 사용량·예산을 조회합니다.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'scan_project',
    description:
      'Java 1.6 + Oracle + MyBatis 3.0 레거시 소스 폴더를 읽기 전용으로 정적 분석(스캔)하고 결과를 저장합니다. 요약 통계와 분석 단위 수를 돌려줍니다. 경로를 생략하면 내장 샘플(./fixtures/sample-legacy)을 스캔합니다.',
    inputSchema: {
      type: 'object',
      properties: { root: { type: 'string', description: '스캔할 레거시 프로젝트 폴더 경로 (앱이 실행 중인 PC 기준)' } },
    },
  },
  {
    name: 'list_units',
    description: '마지막 스캔 결과의 분석 단위(API 체인 / 미연결 SQL) 목록을 조회합니다. 난이도·종류·키워드로 거를 수 있습니다. 여기서 얻은 id 를 get_report / generate_report 에 사용합니다.',
    inputSchema: {
      type: 'object',
      properties: {
        difficulty: { type: 'string', enum: ['상', '중', '하'], description: '전환 난이도' },
        kind: { type: 'string', enum: ['api', 'sql'], description: 'api: 컨트롤러 체인, sql: 미연결 SQL' },
        query: { type: 'string', description: '제목·URL·쿼리 ID·FC 함수 이름에 포함된 키워드' },
        limit: { type: 'number', description: '최대 개수 (기본 50, 최대 500)' },
      },
    },
  },
  {
    name: 'get_report',
    description: '저장된 Spring Boot + MySQL 전환 설계서(Markdown)를 조회합니다. 토큰을 사용하지 않습니다.',
    inputSchema: {
      type: 'object',
      properties: { unitId: { type: 'string', description: 'list_units 로 얻은 분석 단위 id' } },
      required: ['unitId'],
    },
  },
  {
    name: 'generate_report',
    description:
      'AI 로 전환 설계서를 생성합니다. 이미 생성된 설계서가 있으면 토큰을 쓰지 않고 캐시를 돌려줍니다(regenerate=true 일 때만 다시 생성). 월 예산 80% 이상이 예상되면 생성하지 않고 확인을 요청하므로, 사용자 동의를 받은 뒤 confirmOverBudget=true 로 다시 호출하세요.',
    inputSchema: {
      type: 'object',
      properties: {
        unitId: { type: 'string', description: 'list_units 로 얻은 분석 단위 id' },
        regenerate: { type: 'boolean', description: '캐시를 무시하고 다시 생성 (토큰 사용)' },
        confirmOverBudget: { type: 'boolean', description: '예산 경고를 사용자가 확인한 경우 true' },
      },
      required: ['unitId'],
    },
  },
];

const text = (t: string, isError = false): CallToolResult => ({ content: [{ type: 'text', text: t }], ...(isError ? { isError: true } : {}) });
const json = (v: unknown) => JSON.stringify(v, null, 2);

function optString(args: Record<string, unknown>, key: string): string | undefined {
  const v = args[key];
  if (v === undefined || v === null) return undefined;
  if (typeof v !== 'string') throw new McpError(ErrorCode.InvalidParams, `${key} 는 문자열이어야 합니다.`);
  return v.trim() || undefined;
}

function reqString(args: Record<string, unknown>, key: string): string {
  const v = optString(args, key);
  if (!v) throw new McpError(ErrorCode.InvalidParams, `${key} 가 필요합니다.`);
  return v;
}

const optBool = (args: Record<string, unknown>, key: string) => args[key] === true;

/** 백엔드가 돌려준 { error, hint } 를 도구 오류 결과로 바꾼다. */
function apiFailure(res: ApiResponse, fallback: string): CallToolResult {
  const d = (res.data ?? {}) as { error?: unknown; hint?: unknown };
  const msg = typeof d.error === 'string' ? d.error : `${fallback} (HTTP ${res.status})`;
  return text(typeof d.hint === 'string' ? `${msg}\n조치: ${d.hint}` : msg, true);
}

function usageLine(u: MonthlySummary | undefined): string {
  if (!u) return '';
  const budget = u.budget ? ` / 예산 ${u.budget.toLocaleString('ko-KR')} (${u.percent}%)` : '';
  return `이번 달 사용량: ${u.calls}회, 약 ${u.totalTokens.toLocaleString('ko-KR')} 토큰${budget}`;
}

function unitLine(u: UnitRow): string {
  const fc = u.functionNames.length ? ` | FC: ${u.functionNames.join(', ')}` : '';
  const recs = u.recommendations.length ? ` | 권장: ${u.recommendations.join('/')}` : '';
  return `- [${u.difficulty} ${u.difficultyScore}] ${u.id} — ${u.title} (${u.kind}, 쿼리 ${u.statementCount}개${fc}${recs})`;
}

async function getStatus(ctx: ToolContext): Promise<CallToolResult> {
  const res = await ctx.api.request<{ status: ConnectionStatus; usage: MonthlySummary }>('GET', '/api/status', { signal: ctx.signal });
  if (!res.ok || !res.data) return apiFailure(res, '상태를 조회하지 못했습니다.');
  const { status, usage } = res.data;
  return text([`연결 상태: ${status.label} (설계서 생성 ${status.canGenerate ? '가능' : '불가'})`, status.reason ? `사유: ${status.reason}` : '', usageLine(usage), '', json(res.data)].filter(Boolean).join('\n'));
}

async function scanProject(args: Record<string, unknown>, ctx: ToolContext): Promise<CallToolResult> {
  const root = optString(args, 'root');
  const res = await ctx.api.request<{ data?: DashboardData; error?: string }>('POST', '/api/scan', { body: root ? { root } : {}, signal: ctx.signal, timeoutMs: ctx.generateTimeoutMs });
  if (!res.ok || !res.data?.data) return apiFailure(res, '스캔에 실패했습니다.');
  const d = res.data.data;
  const byDiff = { 상: 0, 중: 0, 하: 0 } as Record<string, number>;
  for (const u of d.units) byDiff[u.difficulty] = (byDiff[u.difficulty] ?? 0) + 1;
  return text(
    [
      `스캔 완료: ${d.root} (${d.durationMs}ms)`,
      `분석 단위 ${d.units.length}개 — 상 ${byDiff['상']} · 중 ${byDiff['중']} · 하 ${byDiff['하']}`,
      `제외된 파일 ${d.skipped.length}개`,
      '',
      '요약:',
      json(d.summary),
      '',
      '다음 단계: list_units 로 분석 단위 id 를 확인하세요.',
    ].join('\n'),
  );
}

async function listUnits(args: Record<string, unknown>, ctx: ToolContext): Promise<CallToolResult> {
  const difficulty = optString(args, 'difficulty');
  const kind = optString(args, 'kind');
  const query = optString(args, 'query')?.toLowerCase();
  const rawLimit = args.limit;
  if (rawLimit !== undefined && (typeof rawLimit !== 'number' || !Number.isFinite(rawLimit))) throw new McpError(ErrorCode.InvalidParams, 'limit 는 숫자여야 합니다.');
  const limit = Math.min(500, Math.max(1, Math.floor((rawLimit as number | undefined) ?? 50)));

  const res = await ctx.api.request<{ data: DashboardData | null }>('GET', '/api/scan', { signal: ctx.signal });
  if (!res.ok) return apiFailure(res, '스캔 결과를 조회하지 못했습니다.');
  const d = res.data?.data;
  if (!d) return text('스캔 결과가 없습니다. 먼저 scan_project 를 실행해 주세요.', true);

  const matched = d.units.filter(
    (u) =>
      (!difficulty || u.difficulty === difficulty) &&
      (!kind || u.kind === kind) &&
      (!query || [u.id, u.title, u.url ?? '', ...u.statements, ...u.functionNames].some((s) => s.toLowerCase().includes(query))),
  );
  const shown = matched.slice(0, limit);
  const head = `스캔: ${d.root} (${d.scannedAt}) — 조건에 맞는 단위 ${matched.length}개${matched.length > shown.length ? `, 앞 ${shown.length}개 표시` : ''}`;
  return text([head, '', ...shown.map(unitLine)].join('\n'));
}

async function getReport(args: Record<string, unknown>, ctx: ToolContext): Promise<CallToolResult> {
  const unitId = reqString(args, 'unitId');
  const res = await ctx.api.request<{ data: (StoredReport & { missing: string[] }) | null }>('GET', `/api/reports/${encodeURIComponent(unitId)}`, { signal: ctx.signal });
  if (!res.ok) return apiFailure(res, '설계서를 조회하지 못했습니다.');
  const r = res.data?.data;
  if (!r) return text(`저장된 설계서가 없습니다: ${unitId}\ngenerate_report 로 생성할 수 있습니다.`);
  const missing = r.missing.length ? `\n⚠ 누락된 섹션: ${r.missing.join(', ')}` : '';
  return text(`<!-- unitId: ${r.unitId} · 수정: ${r.updatedAt} -->${missing}\n\n${r.markdown}`);
}

type GenerateResponse =
  | { kind: 'cached' | 'generated'; report: StoredReport; missing: string[]; usage?: MonthlySummary }
  | { kind: 'confirm'; level: 'warn' | 'over'; percent: number; estimate: CallEstimate; used: number; budget: number; usage?: MonthlySummary };

async function generateReport(args: Record<string, unknown>, ctx: ToolContext): Promise<CallToolResult> {
  const unitId = reqString(args, 'unitId');
  const res = await ctx.api.request<GenerateResponse>('POST', '/api/generate', {
    body: { unitId, regenerate: optBool(args, 'regenerate'), confirmOverBudget: optBool(args, 'confirmOverBudget') },
    signal: ctx.signal,
    timeoutMs: ctx.generateTimeoutMs,
  });
  const d = res.data;
  if (res.status === 409 && d?.kind === 'confirm') {
    return text(
      [
        `예산 확인 필요 — 이번 호출(예상 약 ${d.estimate.totalTokens.toLocaleString('ko-KR')} 토큰) 후 월 예산의 ${d.percent}% 에 도달합니다 (${d.level === 'over' ? '초과' : '80% 이상'}).`,
        `현재 사용 ${d.used.toLocaleString('ko-KR')} / 예산 ${d.budget.toLocaleString('ko-KR')} 토큰`,
        '설계서는 생성하지 않았습니다. 사용자에게 확인을 받은 뒤 confirmOverBudget=true 로 다시 호출하세요.',
      ].join('\n'),
    );
  }
  if (!res.ok || !d || d.kind === 'confirm') return apiFailure(res, '설계서 생성에 실패했습니다.');
  const head = d.kind === 'cached' ? '저장된 설계서(캐시)를 돌려줍니다 — 토큰 사용 없음. 새로 만들려면 regenerate=true.' : '설계서를 새로 생성해 저장했습니다.';
  const missing = d.missing.length ? `\n⚠ 누락된 섹션: ${d.missing.join(', ')}` : '';
  return text([`<!-- ${head} ${usageLine(d.usage)} -->${missing}`, '', d.report.markdown].join('\n'));
}

/** CallTool 핸들러 본체. 알 수 없는 도구·잘못된 인자는 프로토콜 오류로, 백엔드 실패는 isError 결과로 돌려준다. */
export async function callTool(name: string, args: Record<string, unknown> | undefined, ctx: ToolContext): Promise<CallToolResult> {
  const a = args ?? {};
  try {
    switch (name) {
      case 'get_status':
        return await getStatus(ctx);
      case 'scan_project':
        return await scanProject(a, ctx);
      case 'list_units':
        return await listUnits(a, ctx);
      case 'get_report':
        return await getReport(a, ctx);
      case 'generate_report':
        return await generateReport(a, ctx);
      default:
        throw new McpError(ErrorCode.InvalidParams, `Unknown tool: ${name}`);
    }
  } catch (e) {
    if (e instanceof McpError) throw e;
    return text(describeError(e), true);
  }
}
