import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

export interface ScannerConfig {
  /** 사용자 정의 함수 접두사 (대소문자 무시). 기본 ["FC_"] */
  functionPrefixes: string[];
  /** 추가 함수 패턴(정규식 문자열). 예: "PKG_\\w+\\.\\w+" */
  extraFunctionPatterns: string[];
  excludeDirs: string[];
  maxFileSizeKb: number;
  queryDslDynamicTagThreshold: number;
  /** 원본 실행 DB 의 MyBatis databaseId. 지정하지 않으면 databaseIdProvider 설정에서 찾고, 못 찾으면 미확정(null) */
  sourceDatabaseId?: string | null;
  difficulty: {
    weights: Record<string, number>;
    mediumFrom: number;
    highFrom: number;
  };
}

export const DEFAULT_SCANNER_CONFIG: ScannerConfig = {
  functionPrefixes: ['FC_'],
  extraFunctionPatterns: [],
  excludeDirs: ['node_modules', '.git', '.svn', 'target', 'build', 'bin', 'out', 'classes', '.idea', '.settings'],
  maxFileSizeKb: 2048,
  queryDslDynamicTagThreshold: 3,
  difficulty: {
    weights: {
      userFunction: 3,
      callable: 4,
      connectBy: 3,
      merge: 2,
      dollarParam: 2,
      outerJoinPlus: 2,
      rownum: 1,
      decode: 1,
      nvl: 0.5,
      hint: 1,
      selectKeySequence: 1,
      dateFunction: 0.5,
      dynamicTag: 0.5,
      dual: 0.5,
    },
    mediumFrom: 3,
    highFrom: 7,
  },
};

/** 부분 설정을 기본값과 병합한다. */
export function mergeScannerConfig(partial: Partial<ScannerConfig> | undefined): ScannerConfig {
  const p = partial ?? {};
  return {
    ...DEFAULT_SCANNER_CONFIG,
    ...p,
    functionPrefixes:
      p.functionPrefixes && p.functionPrefixes.length > 0 ? p.functionPrefixes : DEFAULT_SCANNER_CONFIG.functionPrefixes,
    difficulty: {
      ...DEFAULT_SCANNER_CONFIG.difficulty,
      ...(p.difficulty ?? {}),
      weights: { ...DEFAULT_SCANNER_CONFIG.difficulty.weights, ...(p.difficulty?.weights ?? {}) },
    },
  };
}

/** 앱 기준 폴더(기본: 현재 작업 폴더)의 scanner.config.json 을 읽는다. 없거나 깨졌으면 기본값. */
export function loadScannerConfig(baseDir: string = process.cwd()): ScannerConfig {
  const file = path.join(baseDir, 'scanner.config.json');
  if (!existsSync(file)) return mergeScannerConfig(undefined);
  try {
    return mergeScannerConfig(JSON.parse(readFileSync(file, 'utf8')));
  } catch {
    return mergeScannerConfig(undefined);
  }
}
