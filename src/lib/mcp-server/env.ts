/**
 * stdio MCP 서버 설정 — .env 로더(경량 파서)와 환경변수 해석.
 * - .env 위치: process.env.ENV_PATH 또는 ./.env (현재 작업 폴더 기준)
 * - 이미 설정된 환경변수(MCP 클라이언트 설정의 env 블록 등)는 덮어쓰지 않는다 (dotenv 와 같은 규칙).
 * - stdout 은 MCP 프로토콜 전용이므로 이 모듈은 아무것도 출력하지 않는다.
 */
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

export const DEFAULT_API_BASE_URL = 'http://127.0.0.1:3456';
export const DEFAULT_TOKEN_PATH = '/api/v1/auth/token';
export const DEFAULT_REQUEST_TIMEOUT_MS = 30_000;
/** /api/generate 는 LLM 호출을 기다리므로 라우트 maxDuration(300초)보다 약간 길게 잡는다 */
export const DEFAULT_GENERATE_TIMEOUT_MS = 310_000;

export type EnvVars = Record<string, string | undefined>;

export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ConfigError';
  }
}

/** KEY=VALUE 형식 파싱. 주석(#), 빈 줄, `export ` 접두사, 작은/큰따옴표를 지원한다. */
export function parseEnv(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const rawLine of text.replace(/^﻿/, '').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const m = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_.-]*)\s*=\s*(.*)$/.exec(line);
    if (!m) continue;
    const [, key, rest] = m;
    let value: string;
    const q = rest[0];
    if ((q === '"' || q === "'") && rest.indexOf(q, 1) > 0) {
      value = rest.slice(1, rest.indexOf(q, 1));
      if (q === '"') value = value.replace(/\\n/g, '\n').replace(/\\r/g, '\r').replace(/\\t/g, '\t');
    } else {
      // 따옴표 없는 값: 공백 뒤 # 부터는 주석
      value = rest.replace(/\s+#.*$/, '').trim();
    }
    out[key] = value;
  }
  return out;
}

export interface LoadEnvResult {
  /** 시도한 .env 절대 경로 */
  path: string;
  loaded: boolean;
  /** 새로 적용된 키 이름(값은 절대 노출하지 않음) */
  applied: string[];
}

export function loadEnvFile(opts: { path?: string; env?: EnvVars; cwd?: string } = {}): LoadEnvResult {
  const env = opts.env ?? process.env;
  const file = path.resolve(opts.cwd ?? process.cwd(), opts.path ?? (env.ENV_PATH?.trim() || '.env'));
  if (!existsSync(file)) return { path: file, loaded: false, applied: [] };
  const parsed = parseEnv(readFileSync(file, 'utf8'));
  const applied: string[] = [];
  for (const [k, v] of Object.entries(parsed)) {
    if (env[k] === undefined) {
      env[k] = v;
      applied.push(k);
    }
  }
  return { path: file, loaded: true, applied };
}

/** base 와 path 를 슬래시 중복 없이 잇는다. path 가 절대 URL 이면 그대로 쓴다. */
export function joinUrl(base: string, p: string): string {
  if (/^https?:\/\//i.test(p)) return p;
  return `${base.replace(/\/+$/, '')}/${p.replace(/^\/+/, '')}`;
}

export interface ServerConfig {
  /** legacy-migrator 앱 루트 주소 (도구는 그 아래 /api/... 를 호출) */
  apiBaseUrl: string;
  /** OAuth 토큰 발급 URL (authEnabled=false 면 사용하지 않음) */
  tokenUrl: string;
  clientId: string;
  clientSecret: string;
  /** CLIENT_ID·CLIENT_SECRET 이 모두 있으면 OAuth Client Credentials 사용, 둘 다 없으면 인증 없이 호출 */
  authEnabled: boolean;
  requestTimeoutMs: number;
  generateTimeoutMs: number;
}

function validHttpUrl(value: string, label: string): string {
  try {
    const u = new URL(value);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error('protocol');
    return value;
  } catch {
    throw new ConfigError(`${label} 형식이 올바르지 않습니다. http:// 또는 https:// 로 시작하는 전체 주소를 입력해 주세요.`);
  }
}

function positiveInt(v: string | undefined, fallback: number, label: string): number {
  if (v === undefined || v.trim() === '') return fallback;
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) throw new ConfigError(`${label} 은(는) 양의 정수(ms)여야 합니다.`);
  return Math.floor(n);
}

export function readServerConfig(env: EnvVars = process.env): ServerConfig {
  const apiBaseUrl = validHttpUrl(env.API_BASE_URL?.trim() || DEFAULT_API_BASE_URL, 'API_BASE_URL');
  const clientId = env.CLIENT_ID?.trim() ?? '';
  const clientSecret = env.CLIENT_SECRET?.trim() ?? '';
  if (Boolean(clientId) !== Boolean(clientSecret)) {
    throw new ConfigError('CLIENT_ID 와 CLIENT_SECRET 은 함께 설정해야 합니다. (인증 없이 로컬 앱에 붙으려면 둘 다 비워 두세요)');
  }
  const tokenUrl = validHttpUrl(joinUrl(apiBaseUrl, env.TOKEN_PATH?.trim() || DEFAULT_TOKEN_PATH), 'TOKEN_PATH');
  return {
    apiBaseUrl,
    tokenUrl,
    clientId,
    clientSecret,
    authEnabled: Boolean(clientId && clientSecret),
    requestTimeoutMs: positiveInt(env.REQUEST_TIMEOUT_MS, DEFAULT_REQUEST_TIMEOUT_MS, 'REQUEST_TIMEOUT_MS'),
    generateTimeoutMs: positiveInt(env.GENERATE_TIMEOUT_MS, DEFAULT_GENERATE_TIMEOUT_MS, 'GENERATE_TIMEOUT_MS'),
  };
}
