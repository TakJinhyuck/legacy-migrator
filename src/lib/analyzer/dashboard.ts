/**
 * 대시보드 화면용 경량 뷰 모델 (체인·원문 등 무거운 데이터 제외)
 */
import type { FunctionInventoryItem, ScanResult, ScanSummary, SkippedFile, UnitSummary } from '../scanner/types';
import { jpaViewForScan, type JpaScanView, type JpaViewLabel } from '../migration/jpa/fromScan';

/** 대시보드 목록에 보여 줄 SQL 별 JPA 함수 요약 */
export interface JpaBrief {
  sqlId: string;
  label: JpaViewLabel;
  singleTable: boolean;
  repositoryClass?: string;
  methodName?: string;
}

export type UnitRow = Omit<UnitSummary, never> & { statementCount: number; jpa?: JpaBrief[] };

export interface DashboardData {
  root: string;
  scannedAt: string;
  durationMs: number;
  summary: ScanSummary;
  skipped: SkippedFile[];
  units: UnitRow[];
  functions: FunctionInventoryItem[];
}

export function toDashboardData(scan: ScanResult, jpaView?: JpaScanView): DashboardData {
  let view = jpaView;
  if (!view) {
    try {
      view = jpaViewForScan(scan);
    } catch {
      view = undefined; // 구형 스캔 등 — JPA 열만 비운다
    }
  }
  const brief = (uids: string[]): JpaBrief[] =>
    uids.flatMap((uid) => {
      const v = view?.byUid.get(uid);
      return v ? [{ sqlId: v.sqlId, label: v.label, singleTable: v.singleTable, repositoryClass: v.repositoryClass, methodName: v.methodName }] : [];
    });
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
    jpa: view ? brief(u.statements) : undefined,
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
