/**
 * 이관 API 공통 입력 검증. 임의 셸 커맨드·URL·스크립트를 입력으로 받지 않는다.
 */
import type { UploadFile } from '../jpa/analyze';
import type { JpaTarget, ManualTableMapping } from '../jpa/planner';

export const MAX_UPLOAD_FILES = 300;
export const MAX_UPLOAD_BYTES = 30 * 1024 * 1024;

export class InputError extends Error {
  readonly status = 400;
}

const JAVA_PACKAGE = /^[a-zA-Z_][a-zA-Z0-9_]*(\.[a-zA-Z_][a-zA-Z0-9_]*)*$/;

export function isJavaPackage(v: unknown): v is string {
  return typeof v === 'string' && v.length <= 200 && JAVA_PACKAGE.test(v);
}

export function parseUploads(v: unknown): UploadFile[] {
  if (v == null) return [];
  if (!Array.isArray(v)) throw new InputError('files 는 배열이어야 합니다.');
  if (v.length > MAX_UPLOAD_FILES) throw new InputError(`파일은 한 번에 ${MAX_UPLOAD_FILES}개까지 올릴 수 있습니다.`);
  let total = 0;
  const out: UploadFile[] = [];
  for (const f of v) {
    if (!f || typeof f !== 'object') throw new InputError('파일 항목 형식이 올바르지 않습니다.');
    const { name, content, encoding, role } = f as Record<string, unknown>;
    if (typeof name !== 'string' || typeof content !== 'string') throw new InputError('파일마다 name·content 문자열이 필요합니다.');
    total += content.length;
    if (total > MAX_UPLOAD_BYTES) throw new InputError('업로드 총 크기가 한도(30MB)를 넘었습니다.');
    out.push({
      name,
      content,
      encoding: encoding === 'base64' ? 'base64' : 'utf8',
      role: role === 'mapper' || role === 'targetDdl' || role === 'sourceDdl' || role === 'java' ? role : 'auto',
    });
  }
  return out;
}

export function parseTarget(v: unknown): JpaTarget {
  const o = (v && typeof v === 'object' ? v : {}) as Record<string, unknown>;
  if (o.basePackage != null && o.basePackage !== '' && !isJavaPackage(o.basePackage)) throw new InputError('대상 패키지 형식이 올바르지 않습니다 (예: com.example.customer).');
  return {
    basePackage: typeof o.basePackage === 'string' && o.basePackage ? o.basePackage : null,
    jpaPackage: o.jpaPackage === 'javax' ? 'javax' : o.jpaPackage === 'jakarta' ? 'jakarta' : null,
    repositoryExposure: o.repositoryExposure === 'crud' ? 'crud' : 'minimal',
  };
}

const IDENT = /^[A-Za-z_][A-Za-z0-9_$]{0,127}$/;

export function parseManualMappings(v: unknown): ManualTableMapping[] {
  if (v == null) return [];
  if (!Array.isArray(v)) throw new InputError('manualMappings 는 배열이어야 합니다.');
  return v.map((m) => {
    const o = (m ?? {}) as Record<string, unknown>;
    if (typeof o.table !== 'string' || !IDENT.test(o.table)) throw new InputError('수동 매핑의 테이블명이 올바르지 않습니다.');
    if (!Array.isArray(o.columns) || !o.columns.length) throw new InputError(`${o.table}: 전체 컬럼을 입력해 주세요.`);
    if (typeof o.confirmedBy !== 'string' || !o.confirmedBy.trim()) throw new InputError(`${o.table}: 확인한 사람·근거(confirmedBy)를 기록해 주세요.`);
    const columns = o.columns.map((c) => {
      const x = (c ?? {}) as Record<string, unknown>;
      if (typeof x.name !== 'string' || !IDENT.test(x.name) || typeof x.type !== 'string' || !/^[A-Za-z][A-Za-z0-9 ]{0,40}$/.test(x.type)) throw new InputError(`${o.table}: 컬럼 이름·타입이 올바르지 않습니다.`);
      const num = (n: unknown) => (typeof n === 'number' && Number.isInteger(n) && n >= 0 && n < 100000 ? n : undefined);
      return {
        name: x.name.toUpperCase(),
        type: x.type.toUpperCase(),
        ...(num(x.length) !== undefined ? { length: num(x.length) } : {}),
        ...(num(x.precision) !== undefined ? { precision: num(x.precision) } : {}),
        ...(num(x.scale) !== undefined ? { scale: num(x.scale) } : {}),
        nullable: x.nullable !== false,
        ...(x.autoIncrement === true ? { autoIncrement: true } : {}),
      };
    });
    const pk = Array.isArray(o.primaryKey) ? o.primaryKey.filter((k): k is string => typeof k === 'string').map((k) => k.toUpperCase()) : [];
    for (const k of pk) if (!columns.some((c) => c.name === k)) throw new InputError(`${o.table}: PK 컬럼 ${k} 가 컬럼 목록에 없습니다.`);
    return { table: o.table.toUpperCase(), columns, primaryKey: pk, confirmedBy: o.confirmedBy.trim().slice(0, 200) };
  });
}
