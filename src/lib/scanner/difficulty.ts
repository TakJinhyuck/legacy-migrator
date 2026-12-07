import type { ScannerConfig } from './config';
import { ruleWeightKey } from './sql';
import type { Difficulty, DynamicStats, FunctionCall, OracleFinding, Recommendation, StatementKind, TableRef } from './types';

const WEIGHT_LABEL: Record<string, string> = {
  userFunction: '사용자 정의 함수',
  callable: '프로시저 호출(CALLABLE)',
  connectBy: '계층 쿼리(CONNECT BY)',
  merge: 'MERGE INTO',
  dollarParam: '${} 동적 치환',
  outerJoinPlus: '(+) 외부조인',
  rownum: 'ROWNUM',
  decode: 'DECODE',
  nvl: 'NVL/NVL2',
  hint: '옵티마이저 힌트',
  selectKeySequence: '시퀀스(NEXTVAL/CURRVAL)',
  dateFunction: '날짜/형변환 함수',
  dynamicTag: '동적 SQL 태그',
  dual: 'DUAL',
  etc: '기타 Oracle 문법',
};

export interface DifficultyInput {
  oracle: OracleFinding[];
  functions: FunctionCall[];
  callable: boolean;
  dollarParamCount: number;
  dynamicTagCount: number;
}

export interface DifficultyResult {
  score: number;
  level: Difficulty;
  reasons: string[];
}

const round = (n: number) => Math.round(n * 10) / 10;

export function levelOf(score: number, cfg: ScannerConfig): Difficulty {
  if (score >= cfg.difficulty.highFrom) return '상';
  if (score >= cfg.difficulty.mediumFrom) return '중';
  return '하';
}

export function scoreDifficulty(input: DifficultyInput, cfg: ScannerConfig): DifficultyResult {
  const w = cfg.difficulty.weights;
  const weightOf = (k: string) => w[k] ?? 0.5;
  const parts: { key: string; points: number; detail: string }[] = [];

  const fnNames = new Set(input.functions.map((f) => f.name));
  if (fnNames.size > 0) {
    parts.push({ key: 'userFunction', points: weightOf('userFunction') * fnNames.size, detail: `${fnNames.size}종` });
  }
  if (input.callable) parts.push({ key: 'callable', points: weightOf('callable'), detail: '' });
  if (input.dollarParamCount > 0) {
    parts.push({ key: 'dollarParam', points: weightOf('dollarParam') * Math.min(input.dollarParamCount, 2), detail: `${input.dollarParamCount}건` });
  }
  // Oracle 문법: 가중치 키별 최대 2회까지만 반영
  const byKey = new Map<string, number>();
  for (const f of input.oracle) {
    const k = ruleWeightKey(f.rule);
    byKey.set(k, (byKey.get(k) ?? 0) + 1);
  }
  for (const [k, count] of byKey) {
    parts.push({ key: k, points: weightOf(k) * Math.min(count, 2), detail: `${count}건` });
  }
  if (input.dynamicTagCount > 0) {
    parts.push({ key: 'dynamicTag', points: weightOf('dynamicTag') * Math.min(input.dynamicTagCount, 6), detail: `${input.dynamicTagCount}개` });
  }

  const score = round(parts.reduce((s, p) => s + p.points, 0));
  const reasons = parts
    .filter((p) => p.points > 0)
    .sort((a, b) => b.points - a.points)
    .map((p) => `${WEIGHT_LABEL[p.key] ?? p.key}${p.detail ? ` ${p.detail}` : ''} (+${round(p.points)})`);
  return { score, level: levelOf(score, cfg), reasons };
}

export interface RecommendInput {
  kind: StatementKind;
  callable: boolean;
  oracle: OracleFinding[];
  dynamic: DynamicStats;
  tables: TableRef[];
  sql: string;
}

/** 단순 CRUD → JPA, 동적 조건/조인/집계 조회 → QueryDSL, 계층 쿼리 → Native, 프로시저 → Java 이관 */
export function recommend(input: RecommendInput, cfg: ScannerConfig): { recommendation: Recommendation; reason: string } {
  if (input.callable) return { recommendation: 'Java 이관', reason: '프로시저 호출 — 서비스/도메인 로직으로 이관 필요' };
  if (input.oracle.some((f) => f.rule === 'connectBy' || f.rule === 'startWith')) {
    return { recommendation: 'Native Query', reason: '계층 쿼리 — MySQL 8 WITH RECURSIVE 네이티브 쿼리 또는 Java 트리 조립' };
  }
  const cond = input.dynamic.if + input.dynamic.choose + input.dynamic.foreach;
  if (input.kind === 'select') {
    if (cond >= cfg.queryDslDynamicTagThreshold) {
      return { recommendation: 'QueryDSL', reason: `동적 조건 ${cond}개 — BooleanBuilder/where 조건 조립` };
    }
    const upper = input.sql.toUpperCase();
    const joins = input.tables.length;
    const hasAgg = /\bGROUP\s+BY\b/.test(upper);
    const hasSub = /\(\s*SELECT\b/.test(upper);
    if (joins >= 2 || hasAgg || hasSub) {
      return {
        recommendation: 'QueryDSL',
        reason: [joins >= 2 ? `테이블 ${joins}개 조인` : '', hasAgg ? '집계(GROUP BY)' : '', hasSub ? '서브쿼리/페이징' : '']
          .filter(Boolean)
          .join(', '),
      };
    }
    return { recommendation: 'JPA', reason: '단일 테이블 조회 — Repository 메서드/@Query' };
  }
  if (input.oracle.some((f) => f.rule === 'merge')) {
    return { recommendation: 'JPA', reason: 'MERGE — 조회 후 save() 또는 ON DUPLICATE KEY UPDATE' };
  }
  if (input.dynamic.foreach > 0) return { recommendation: 'QueryDSL', reason: '다건 조건(foreach) — QueryDSL update/delete 또는 saveAll' };
  return { recommendation: 'JPA', reason: '단순 CRUD — JpaRepository save/delete' };
}
