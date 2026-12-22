/**
 * Phase 4 · DDL 구조 읽기 (실행하지 않는다).
 * MySQL 대상 CREATE TABLE 과 Oracle 원본 DDL 을 읽어 컬럼·타입·NULL·기본값·자동 증가·PK·UNIQUE 를 수집한다.
 */
import { tokenize, type Tok } from './sqlStructure';

export type DdlDialect = 'mysql' | 'oracle' | 'unknown';

export interface DdlColumn {
  name: string;
  /** 대문자 기본 타입 (VARCHAR, BIGINT, NUMBER, DATE ...) */
  type: string;
  length?: number;
  precision?: number;
  scale?: number;
  /** VARCHAR2(20 CHAR) 의 CHAR/BYTE */
  lengthSemantics?: 'CHAR' | 'BYTE';
  unsigned?: boolean;
  nullable: boolean;
  defaultValue?: string;
  autoIncrement: boolean;
  /** Oracle 12c+ GENERATED ... AS IDENTITY */
  identity?: boolean;
  line: number;
}

export interface DdlTable {
  /** 물리 테이블명 (대문자, 스키마 제외) */
  name: string;
  schema?: string;
  columns: DdlColumn[];
  primaryKey: string[];
  uniqueKeys: string[][];
  dialect: DdlDialect;
  file: string;
  line: number;
}

export interface DdlParseResult {
  tables: DdlTable[];
  sequences: string[];
  warnings: string[];
}

function lineOfIndex(src: string, idx: number): number {
  let n = 1;
  for (let i = 0; i < idx && i < src.length; i++) if (src[i] === '\n') n++;
  return n;
}

function splitTopComma(toks: Tok[], depth: number): Tok[][] {
  const out: Tok[][] = [[]];
  for (const t of toks) {
    if (t.kind === 'sym' && t.text === ',' && t.depth === depth) out.push([]);
    else out[out.length - 1].push(t);
  }
  return out.filter((x) => x.length);
}

const ident = (t?: Tok) => (t && (t.kind === 'word' || t.kind === 'quoted') ? t.text.toUpperCase() : undefined);

function readParenList(toks: Tok[], start: number): { names: string[]; end: number } {
  // toks[start] === '('
  const d = toks[start].depth;
  const names: string[] = [];
  let i = start + 1;
  for (; i < toks.length; i++) {
    if (toks[i].text === ')' && toks[i].depth === d) break;
    const n = ident(toks[i]);
    if (n && toks[i].depth === d + 1 && !['ASC', 'DESC'].includes(n)) names.push(n);
  }
  return { names, end: i };
}

/** CREATE TABLE 문들을 읽는다. 지원하지 않는 구문은 warnings 에 남기고 건너뛴다. */
export function parseDdl(src: string, file = 'ddl.sql', hint: DdlDialect = 'unknown'): DdlParseResult {
  const tables: DdlTable[] = [];
  const sequences: string[] = [];
  const warnings: string[] = [];
  const text = src.replace(/\r\n?/g, '\n');
  const re = /\bCREATE\s+(?:GLOBAL\s+TEMPORARY\s+)?TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?/gi;
  let m: RegExpExecArray | null;
  const dialect: DdlDialect = hint !== 'unknown' ? hint : /\bVARCHAR2\b|\bNUMBER\s*\(|\bNVARCHAR2\b|\bCLOB\b|\bTABLESPACE\b/i.test(text) ? 'oracle' : /\bAUTO_INCREMENT\b|\bENGINE\s*=|\bBIGINT\b|\bDATETIME\b/i.test(text) ? 'mysql' : 'unknown';
  while ((m = re.exec(text))) {
    const start = m.index + m[0].length;
    const open = text.indexOf('(', start);
    if (open === -1) break;
    let depth = 0;
    let close = open;
    for (; close < text.length; close++) {
      if (text[close] === '(') depth++;
      else if (text[close] === ')' && --depth === 0) break;
    }
    const nameToks = tokenize(text.slice(start, open));
    const nameParts = nameToks.filter((t) => t.kind === 'word' || t.kind === 'quoted').map((t) => t.text.toUpperCase());
    const name = nameParts[nameParts.length - 1];
    const schema = nameParts.length > 1 ? nameParts[nameParts.length - 2] : undefined;
    const bodyStart = open + 1;
    const body = text.slice(bodyStart, close);
    const toks = tokenize(body);
    const table: DdlTable = { name, schema, columns: [], primaryKey: [], uniqueKeys: [], dialect, file, line: lineOfIndex(text, m.index) };
    // 줄 번호 계산용: 각 정의 앞부분 텍스트 위치
    const defs = splitTopComma(toks, 0);
    let cursor = bodyStart;
    for (const def of defs) {
      const head = ident(def[0]);
      const defText = def.map((t) => t.text).join(' ');
      const at = text.toUpperCase().indexOf(def[0].text.toUpperCase(), cursor);
      const line = lineOfIndex(text, at >= 0 ? at : cursor);
      if (at >= 0) cursor = at + 1;
      if (head === 'PRIMARY' && ident(def[1]) === 'KEY') {
        const p = def.findIndex((t) => t.text === '(');
        table.primaryKey = readParenList(def, p).names;
        continue;
      }
      if (head === 'CONSTRAINT') {
        const kind = ident(def[2]);
        const p = def.findIndex((t) => t.text === '(');
        if (kind === 'PRIMARY') table.primaryKey = readParenList(def, p).names;
        else if (kind === 'UNIQUE') table.uniqueKeys.push(readParenList(def, p).names);
        continue;
      }
      if (head === 'UNIQUE') {
        const p = def.findIndex((t) => t.text === '(');
        if (p >= 0) table.uniqueKeys.push(readParenList(def, p).names);
        continue;
      }
      if (head === 'KEY' || head === 'INDEX' || head === 'FOREIGN' || head === 'CHECK' || head === 'FULLTEXT' || head === 'SPATIAL') continue;
      // 컬럼 정의
      const colName = head;
      const typeTok = ident(def[1]);
      if (!colName || !typeTok) {
        warnings.push(`${file}:${line} 컬럼 정의를 읽지 못했습니다: ${defText.slice(0, 60)}`);
        continue;
      }
      const col: DdlColumn = { name: colName, type: typeTok, nullable: true, autoIncrement: false, line };
      let i = 2;
      if (typeTok === 'DOUBLE' && ident(def[2]) === 'PRECISION') i++;
      if (def[i]?.text === '(') {
        const nums: number[] = [];
        let j = i + 1;
        for (; j < def.length && def[j].text !== ')'; j++) {
          if (def[j].kind === 'number') nums.push(Number(def[j].text));
          const w = ident(def[j]);
          if (w === 'CHAR' || w === 'BYTE') col.lengthSemantics = w;
          if (def[j].text === '*') nums.push(NaN);
        }
        if (['NUMBER', 'DECIMAL', 'NUMERIC', 'DEC'].includes(typeTok)) {
          if (Number.isFinite(nums[0])) col.precision = nums[0];
          if (nums.length > 1) col.scale = nums[1];
        } else if (['FLOAT', 'DOUBLE', 'REAL'].includes(typeTok)) {
          if (Number.isFinite(nums[0])) col.precision = nums[0];
          if (nums.length > 1) col.scale = nums[1];
        } else if (Number.isFinite(nums[0])) col.length = nums[0];
        i = j + 1;
      }
      for (; i < def.length; i++) {
        const w = ident(def[i]);
        if (w === 'UNSIGNED') col.unsigned = true;
        else if (w === 'NOT' && ident(def[i + 1]) === 'NULL') {
          col.nullable = false;
          i++;
        } else if (w === 'NULL') col.nullable = true;
        else if (w === 'AUTO_INCREMENT') col.autoIncrement = true;
        else if (w === 'GENERATED' && def.slice(i).some((t) => ident(t) === 'IDENTITY')) col.identity = true;
        else if (w === 'PRIMARY' && ident(def[i + 1]) === 'KEY') {
          table.primaryKey = [colName];
          col.nullable = false;
          i++;
        } else if (w === 'UNIQUE') table.uniqueKeys.push([colName]);
        else if (w === 'DEFAULT') {
          const v = def[i + 1];
          if (v) {
            col.defaultValue = v.kind === 'string' ? `'${v.text}'` : v.text;
            if (def[i + 2]?.text === '(') col.defaultValue += '()';
            i++;
          }
        } else if (w === 'COMMENT') i++;
      }
      table.columns.push(col);
    }
    for (const pk of table.primaryKey) {
      const c = table.columns.find((x) => x.name === pk);
      if (c) c.nullable = false;
      else warnings.push(`${file}:${table.line} ${name} PRIMARY KEY 컬럼 ${pk} 가 컬럼 목록에 없습니다`);
    }
    tables.push(table);
    re.lastIndex = close;
  }
  // ALTER TABLE ... ADD [CONSTRAINT x] PRIMARY KEY (..)
  const alter = /\bALTER\s+TABLE\s+(?:"?(\w+)"?\.)?"?(\w+)"?\s+ADD\s+(?:CONSTRAINT\s+"?\w+"?\s+)?PRIMARY\s+KEY\s*\(([^)]*)\)/gi;
  while ((m = alter.exec(text))) {
    const t = tables.find((x) => x.name === m![2].toUpperCase());
    if (t) t.primaryKey = m[3].split(',').map((s) => s.trim().replace(/"/g, '').toUpperCase());
  }
  const seq = /\bCREATE\s+SEQUENCE\s+(?:"?\w+"?\.)?"?(\w+)"?/gi;
  while ((m = seq.exec(text))) sequences.push(m[1].toUpperCase());
  if (tables.length === 0 && /\bCREATE\s+TABLE\b/i.test(text)) warnings.push(`${file}: CREATE TABLE 문을 읽지 못했습니다`);
  return { tables, sequences, warnings };
}

export interface JavaTypeChoice {
  javaType: string;
  /** 필요한 import */
  imports: string[];
  /** 확정 여부: confirmed = 대상 DDL 로 확정, review = 사람이 확인해야 함 */
  status: 'confirmed' | 'review';
  reason?: string;
}

/**
 * 대상 DDL 컬럼 → Java 타입 후보.
 * - NUMBER/DECIMAL 전체를 Long 으로 일괄 변환하지 않는다. 정밀도 미지정은 검토.
 * - CHAR(1)·TINYINT(1)·NUMBER(1) 만으로 Boolean 을 추정하지 않는다. BOOLEAN/BOOL/BIT(1) 만 Boolean.
 * - Oracle DATE 는 시분초를 가질 수 있으므로 LocalDateTime.
 */
export function javaTypeFor(col: DdlColumn, dialect: DdlDialect): JavaTypeChoice {
  const t = col.type;
  const dec = (p?: number, s?: number): JavaTypeChoice => {
    if (p === undefined) return { javaType: 'BigDecimal', imports: ['java.math.BigDecimal'], status: 'review', reason: '정밀도 미지정 — 대상 정수/소수 범위 확인 필요 (Long 일괄 변환 금지)' };
    if (s !== undefined && s < 0) return { javaType: 'BigDecimal', imports: ['java.math.BigDecimal'], status: 'review', reason: '음수 scale — 검토 필요' };
    if (s && s > 0) return { javaType: 'BigDecimal', imports: ['java.math.BigDecimal'], status: 'confirmed' };
    if (p <= 9) return { javaType: 'Integer', imports: [], status: 'confirmed' };
    if (p <= 18) return { javaType: 'Long', imports: [], status: 'confirmed' };
    return { javaType: 'BigInteger', imports: ['java.math.BigInteger'], status: 'confirmed' };
  };
  switch (t) {
    case 'VARCHAR':
    case 'VARCHAR2':
    case 'NVARCHAR':
    case 'NVARCHAR2':
    case 'CHAR':
    case 'NCHAR':
    case 'TEXT':
    case 'TINYTEXT':
    case 'MEDIUMTEXT':
    case 'LONGTEXT':
    case 'ENUM':
      return { javaType: 'String', imports: [], status: 'confirmed', ...(t === 'CHAR' && col.length === 1 ? { reason: 'CHAR(1) — Y/N 이라도 Boolean 으로 추정하지 않음' } : {}) };
    case 'CLOB':
    case 'NCLOB':
      return { javaType: 'String', imports: [], status: 'review', reason: 'LOB 매핑(@Lob)과 조회 비용 확인' };
    case 'BLOB':
    case 'LONGBLOB':
    case 'MEDIUMBLOB':
    case 'VARBINARY':
    case 'BINARY':
    case 'RAW':
      return { javaType: 'byte[]', imports: [], status: t.includes('BLOB') ? 'review' : 'confirmed', ...(t.includes('BLOB') ? { reason: 'LOB 매핑과 조회 비용 확인' } : {}) };
    case 'BIGINT':
      return col.unsigned ? { javaType: 'BigInteger', imports: ['java.math.BigInteger'], status: 'review', reason: 'UNSIGNED BIGINT — Long 범위 초과 가능' } : { javaType: 'Long', imports: [], status: 'confirmed' };
    case 'INT':
    case 'INTEGER':
    case 'MEDIUMINT':
      return col.unsigned && t !== 'MEDIUMINT' ? { javaType: 'Long', imports: [], status: 'confirmed' } : { javaType: 'Integer', imports: [], status: 'confirmed' };
    case 'SMALLINT':
    case 'TINYINT':
      return { javaType: 'Integer', imports: [], status: 'confirmed', ...(col.length === 1 ? { reason: 'TINYINT(1) — 0/1 이라도 Boolean 으로 추정하지 않음' } : {}) };
    case 'BOOLEAN':
    case 'BOOL':
      return { javaType: 'Boolean', imports: [], status: 'confirmed' };
    case 'BIT':
      return (col.length ?? 1) === 1 ? { javaType: 'Boolean', imports: [], status: 'confirmed' } : { javaType: 'byte[]', imports: [], status: 'review', reason: 'BIT(n>1)' };
    case 'NUMBER':
      return dialect === 'oracle' && col.precision === undefined ? { ...dec(undefined), reason: 'Oracle NUMBER 정밀도 미지정 — 대상 타입 확정 필요' } : dec(col.precision, col.scale);
    case 'DECIMAL':
    case 'NUMERIC':
    case 'DEC':
      return dec(col.precision, col.scale ?? 0);
    case 'FLOAT':
    case 'REAL':
      return { javaType: 'Float', imports: [], status: 'review', reason: '부동소수 — 금액·정밀 값이면 DECIMAL 검토' };
    case 'DOUBLE':
    case 'BINARY_DOUBLE':
      return { javaType: 'Double', imports: [], status: 'review', reason: '부동소수 — 금액·정밀 값이면 DECIMAL 검토' };
    case 'DATE':
      return dialect === 'oracle'
        ? { javaType: 'LocalDateTime', imports: ['java.time.LocalDateTime'], status: 'review', reason: 'Oracle DATE 는 시분초 포함 — 날짜만 남기지 않음' }
        : { javaType: 'LocalDate', imports: ['java.time.LocalDate'], status: 'confirmed' };
    case 'DATETIME':
    case 'TIMESTAMP':
      return { javaType: 'LocalDateTime', imports: ['java.time.LocalDateTime'], status: dialect === 'oracle' ? 'review' : 'confirmed', ...(dialect === 'oracle' ? { reason: '시간대·소수 초 손실 검토' } : {}) };
    case 'TIME':
      return { javaType: 'LocalTime', imports: ['java.time.LocalTime'], status: 'confirmed' };
    case 'YEAR':
      return { javaType: 'Integer', imports: [], status: 'confirmed' };
    case 'JSON':
      return { javaType: 'String', imports: [], status: 'review', reason: 'JSON 컬럼 매핑 방식 확인' };
    default:
      return { javaType: 'Object', imports: [], status: 'review', reason: `알 수 없는 타입 ${t}` };
  }
}
