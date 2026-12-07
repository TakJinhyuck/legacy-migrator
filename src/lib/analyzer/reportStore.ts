/**
 * 전환 설계서 저장소 — 사용자 데이터 홈의 workspace/reports/{unitId}.md
 * 이미 생성된 파일이 있으면 재호출 없이 캐시를 우선 사용한다.
 */
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { getUserDataDir } from '../paths';
import { writeTextAtomic } from '../store/json';
import { REPORT_SECTIONS } from './promptTemplate';

export interface StoredReport {
  unitId: string;
  markdown: string;
  /** ISO — 파일 수정 시각 */
  updatedAt: string;
  file: string;
}

export function reportsDir(dataDir: string = getUserDataDir()): string {
  return path.join(dataDir, 'workspace', 'reports');
}

/** unitId → 안전한 파일명 (경로 구분자·Windows 금지 문자·한글 등은 _uXXXX_ 로 이스케이프) */
export function safeReportName(unitId: string): string {
  const name = Array.from(unitId)
    .map((ch) => (/[A-Za-z0-9._~-]/.test(ch) ? ch : `_u${ch.codePointAt(0)!.toString(16)}_`))
    .join('');
  return name.replace(/^\.+/, (m) => '_u2e_'.repeat(m.length)).slice(0, 180) || '_';
}

export function reportFile(unitId: string, dataDir?: string): string {
  return path.join(reportsDir(dataDir), `${safeReportName(unitId)}.md`);
}

export async function loadReport(unitId: string, dataDir?: string): Promise<StoredReport | null> {
  const file = reportFile(unitId, dataDir);
  try {
    const [markdown, st] = await Promise.all([readFile(file, 'utf8'), stat(file)]);
    return { unitId, markdown, updatedAt: st.mtime.toISOString(), file };
  } catch {
    return null;
  }
}

export async function saveReport(unitId: string, markdown: string, dataDir?: string): Promise<StoredReport> {
  const file = reportFile(unitId, dataDir);
  await writeTextAtomic(file, markdown);
  const st = await stat(file);
  return { unitId, markdown, updatedAt: st.mtime.toISOString(), file };
}

/** 모델이 문서 전체를 ```markdown 코드펜스로 감싼 경우 벗겨낸다. */
export function normalizeReport(text: string): string {
  let t = text.replace(/\r\n?/g, '\n').trim();
  const m = /^```(?:markdown|md)?\n([\s\S]*?)\n```$/i.exec(t);
  if (m && m[1].includes('## 1.')) t = m[1].trim();
  return t + '\n';
}

/** 5개 고정 섹션 중 빠진 제목 목록 */
export function missingSections(markdown: string): string[] {
  return REPORT_SECTIONS.filter((h) => !markdown.includes(h));
}
