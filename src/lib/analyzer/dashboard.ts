/**
 * 대시보드 화면용 경량 뷰 모델 (체인·원문 등 무거운 데이터 제외)
 */
import type { FunctionInventoryItem, ScanResult, ScanSummary, SkippedFile, UnitSummary } from '../scanner/types';

export type UnitRow = Omit<UnitSummary, never> & { statementCount: number };

export interface DashboardData {
  root: string;
  scannedAt: string;
  durationMs: number;
  summary: ScanSummary;
  skipped: SkippedFile[];
  units: UnitRow[];
  functions: FunctionInventoryItem[];
}

export function toDashboardData(scan: ScanResult): DashboardData {
  const strip = (u: UnitSummary): UnitRow => ({
    id: u.id,
    kind: u.kind,
    title: u.title,
    url: u.url,
    httpMethods: u.httpMethods,
    className: u.className,
    method: u.method,
    file: u.file,
    line: u.line,
    statements: u.statements,
    functionNames: u.functionNames,
    functionCallCount: u.functionCallCount,
    oracleCount: u.oracleCount,
    dollarParamCount: u.dollarParamCount,
    difficulty: u.difficulty,
    difficultyScore: u.difficultyScore,
    recommendations: u.recommendations,
    unresolvedCount: u.unresolvedCount,
    statementCount: u.statements.length,
  });
  return {
    root: scan.root,
    scannedAt: scan.scannedAt,
    durationMs: scan.durationMs,
    summary: scan.summary,
    skipped: scan.skipped,
    units: [...scan.apis.map(strip), ...scan.sqlUnits.map(strip)],
    functions: scan.functions,
  };
}
