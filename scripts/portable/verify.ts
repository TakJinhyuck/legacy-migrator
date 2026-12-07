/**
 * 배포판(dist/legacy-migrator) 검증기 — 개인 데이터·비밀값이 배포 패키지에 섞이지 않았는지 확인한다.
 * build-portable.ts(자동), verify-dist.ts(수동), tests/portable.test.ts 에서 공용으로 사용한다.
 */
import { existsSync, readFileSync, statSync } from 'node:fs';
import { readdir } from 'node:fs/promises';
import path from 'node:path';

export interface VerifyOptions {
  /** 배포판 어디에도 나타나면 안 되는 문자열(빌드 PC 사용자의 개인 토큰 등). 6자 미만은 무시 */
  secrets?: string[];
}

export interface VerifyResult {
  ok: boolean;
  problems: string[];
  fileCount: number;
  totalBytes: number;
}

export const REQUIRED_PATHS = [
  'server.js',
  'launcher.cjs',
  '실행.bat',
  '실행.command',
  'README-배포가이드.md',
  'mcp.config.json',
  'scanner.config.json',
  '.next/static',
  'public',
  'fixtures/sample-legacy',
];

/** node_modules 밖에서 존재하면 안 되는 이름 (대소문자 무시) */
const FORBIDDEN_FILES = new Set(['settings.json', 'usage.json', '.ds_store', 'thumbs.db']);
const FORBIDDEN_DIRS = new Set(['workspace', '.git', '.claude', 'tests', 'dist', 'scripts', '.vscode', '.idea']);
const FORBIDDEN_EXT = ['.log', '.tmp', '.pem', '.key', '.p12', '.pfx'];
const TEXT_EXT = new Set(['.js', '.cjs', '.mjs', '.json', '.md', '.txt', '.bat', '.command', '.html', '.css', '.xml', '.java', '.yml', '.yaml', '.map', '.svg']);
const MAX_SCAN_BYTES = 8 * 1024 * 1024;

export async function listFiles(root: string): Promise<{ rel: string; abs: string; size: number }[]> {
  const out: { rel: string; abs: string; size: number }[] = [];
  const stack = [root];
  while (stack.length) {
    const dir = stack.pop()!;
    for (const e of await readdir(dir, { withFileTypes: true })) {
      const abs = path.join(dir, e.name);
      if (e.isDirectory()) stack.push(abs);
      else if (e.isFile()) out.push({ rel: path.relative(root, abs).split(path.sep).join('/'), abs, size: statSync(abs).size });
    }
  }
  return out.sort((a, b) => (a.rel < b.rel ? -1 : 1));
}

async function listDirs(root: string): Promise<string[]> {
  const out: string[] = [];
  const stack = [root];
  while (stack.length) {
    const dir = stack.pop()!;
    for (const e of await readdir(dir, { withFileTypes: true })) {
      if (!e.isDirectory()) continue;
      const abs = path.join(dir, e.name);
      out.push(path.relative(root, abs).split(path.sep).join('/'));
      stack.push(abs);
    }
  }
  return out;
}

const inNodeModules = (rel: string) => rel.split('/').includes('node_modules');

export async function verifyDist(dir: string, opts: VerifyOptions = {}): Promise<VerifyResult> {
  const problems: string[] = [];
  if (!existsSync(dir)) return { ok: false, problems: [`배포 폴더가 없습니다: ${dir}`], fileCount: 0, totalBytes: 0 };

  for (const req of REQUIRED_PATHS) {
    if (!existsSync(path.join(dir, req))) problems.push(`필수 항목 누락: ${req}`);
  }

  const files = await listFiles(dir);
  const dirs = await listDirs(dir);

  for (const d of dirs) {
    const parts = d.split('/');
    if (inNodeModules(d)) continue;
    // 최상위 src 는 컴파일 결과에 불필요한 원본 소스
    if (parts.length === 1 && parts[0] === 'src') problems.push('불필요한 원본 소스 폴더 포함: src/');
    if (FORBIDDEN_DIRS.has(parts[parts.length - 1].toLowerCase())) problems.push(`배포 금지 폴더 포함: ${d}/`);
  }

  const secrets = (opts.secrets ?? []).filter((s) => s && s.length >= 6);
  let totalBytes = 0;
  for (const f of files) {
    totalBytes += f.size;
    const base = path.posix.basename(f.rel).toLowerCase();
    const ext = path.posix.extname(base);
    if (base === '.env' || base.startsWith('.env.')) problems.push(`환경변수 파일 포함: ${f.rel}`);
    if (!inNodeModules(f.rel)) {
      if (FORBIDDEN_FILES.has(base)) problems.push(`개인 데이터/불필요 파일 포함: ${f.rel}`);
      if (FORBIDDEN_EXT.includes(ext)) problems.push(`배포 금지 확장자 포함: ${f.rel}`);
    }
    if (f.size > MAX_SCAN_BYTES || !TEXT_EXT.has(ext)) continue;
    const text = readFileSync(f.abs, 'utf8');
    for (const s of secrets) {
      if (text.includes(s)) problems.push(`개인 비밀값이 파일에 포함됨: ${f.rel}`);
    }
    if (!inNodeModules(f.rel)) {
      // 실제 값이 들어 있는 Bearer 토큰 (${MCP_TOKEN} 같은 자리표시자는 제외)
      const m = /Bearer\s+([A-Za-z0-9._~+/=-]{16,})/.exec(text);
      if (m) problems.push(`Bearer 토큰으로 보이는 값이 포함됨: ${f.rel}`);
      if (/"(?:mcpToken|token|apiKey|api_key|password)"\s*:\s*"[^"$]{6,}"/i.test(text) && base.endsWith('.json')) {
        problems.push(`자격 증명으로 보이는 JSON 값이 포함됨: ${f.rel}`);
      }
    }
  }

  // 배포판 mcp.config.json 은 자리표시자만 가져야 한다
  const mcpPath = path.join(dir, 'mcp.config.json');
  if (existsSync(mcpPath)) {
    try {
      const cfg = JSON.parse(readFileSync(mcpPath, 'utf8')) as { headers?: Record<string, string> };
      for (const [k, v] of Object.entries(cfg.headers ?? {})) {
        if (v && !v.includes('${')) problems.push(`mcp.config.json 헤더 "${k}" 에 고정 값이 있습니다 (자리표시자 \${MCP_TOKEN}/\${MCP_USER_ID} 만 허용)`);
      }
    } catch {
      problems.push('mcp.config.json 이 올바른 JSON 이 아닙니다');
    }
  }

  return { ok: problems.length === 0, problems: [...new Set(problems)], fileCount: files.length, totalBytes };
}
