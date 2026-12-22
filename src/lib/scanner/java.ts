/**
 * Java 1.6 경량 파서.
 * - 전체 AST 대신 주석/문자열 마스킹 + 중괄호 짝 맞추기로 클래스·필드·메서드 범위를 잡는다.
 * - 문자열 리터럴은 __S{n}__ 토큰으로 치환해 값과 위치를 모두 보존한다(줄 수 불변).
 */
import type { JavaAnnotation, JavaCall, JavaClass, JavaField, JavaMethod, JavaRole, JavaSqlCall, MapKeyUse } from './types';
import { lineIndexer } from './xml';

export interface MaskedJava {
  code: string;
  strings: string[];
}

function unescapeJava(s: string): string {
  return s.replace(/\\(u[0-9a-fA-F]{4}|.)/g, (_, e: string) => {
    if (e[0] === 'u') return String.fromCharCode(parseInt(e.slice(1), 16));
    return ({ n: '\n', t: '\t', r: '\r', '"': '"', "'": "'", '\\': '\\' } as Record<string, string>)[e] ?? e;
  });
}

/** 주석 → 공백(줄바꿈 보존), 문자열 → __S{n}__, 문자 리터럴 → ' ' */
export function maskJava(src: string): MaskedJava {
  const strings: string[] = [];
  let out = '';
  let i = 0;
  const n = src.length;
  while (i < n) {
    const c = src[i];
    const c2 = src[i + 1];
    if (c === '/' && c2 === '/') {
      const nl = src.indexOf('\n', i);
      const end = nl === -1 ? n : nl;
      out += ' '.repeat(end - i);
      i = end;
      continue;
    }
    if (c === '/' && c2 === '*') {
      const close = src.indexOf('*/', i + 2);
      const end = close === -1 ? n : close + 2;
      out += src.slice(i, end).replace(/[^\n]/g, ' ');
      i = end;
      continue;
    }
    if (c === '"') {
      let j = i + 1;
      while (j < n && src[j] !== '"' && src[j] !== '\n') {
        if (src[j] === '\\') j++;
        j++;
      }
      strings.push(unescapeJava(src.slice(i + 1, j)));
      out += `__S${strings.length - 1}__`;
      i = j + 1;
      continue;
    }
    if (c === "'") {
      let j = i + 1;
      while (j < n && src[j] !== "'" && src[j] !== '\n') {
        if (src[j] === '\\') j++;
        j++;
      }
      out += "' '";
      i = j + 1;
      continue;
    }
    out += c;
    i++;
  }
  return { code: out, strings };
}

export function findMatchingBrace(code: string, open: number): number {
  let depth = 0;
  for (let i = open; i < code.length; i++) {
    if (code[i] === '{') depth++;
    else if (code[i] === '}') {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

/** 헤더 텍스트에서 어노테이션을 추출하고, 어노테이션을 제거한 나머지를 돌려준다. */
export function extractAnnotations(header: string): { annotations: JavaAnnotation[]; rest: string } {
  const annotations: JavaAnnotation[] = [];
  let rest = '';
  let i = 0;
  while (i < header.length) {
    if (header[i] === '@' && /[A-Za-z]/.test(header[i + 1] ?? '') && !header.startsWith('@interface', i)) {
      const m = /^@([\w.]+)/.exec(header.slice(i));
      if (!m) {
        rest += header[i++];
        continue;
      }
      let j = i + m[0].length;
      let args = '';
      let k = j;
      while (k < header.length && /\s/.test(header[k])) k++;
      if (header[k] === '(') {
        let depth = 0;
        let e = k;
        for (; e < header.length; e++) {
          if (header[e] === '(') depth++;
          else if (header[e] === ')') {
            depth--;
            if (depth === 0) break;
          }
        }
        args = header.slice(k + 1, e);
        j = e + 1;
      }
      const name = m[1].split('.').pop()!;
      annotations.push({ name, args });
      rest += ' '.repeat(j - i);
      i = j;
      continue;
    }
    rest += header[i++];
  }
  return { annotations, rest };
}

const resolveStr = (s: string, strings: string[]) => s.replace(/__S(\d+)__/g, (_, n) => strings[Number(n)] ?? '');

/** @RequestMapping 등 인자에서 URL 목록과 HTTP 메서드 추출 */
export function parseMappingArgs(annName: string, args: string, strings: string[]): { urls: string[]; httpMethods: string[] } {
  const urls: string[] = [];
  const httpMethods: string[] = [];
  const pick = (expr: string) => {
    const re = /__S(\d+)__/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(expr))) urls.push(strings[Number(m[1])]);
  };
  const named = /\b(value|path)\s*=\s*(\{[^}]*\}|__S\d+__)/.exec(args);
  if (named) pick(named[2]);
  else {
    const positional = /^\s*(\{[^}]*\}|__S\d+__)/.exec(args);
    if (positional) pick(positional[1]);
  }
  const mm = args.match(/RequestMethod\.(\w+)/g);
  if (mm) for (const x of mm) httpMethods.push(x.split('.')[1]);
  const shortcut: Record<string, string> = {
    GetMapping: 'GET',
    PostMapping: 'POST',
    PutMapping: 'PUT',
    DeleteMapping: 'DELETE',
    PatchMapping: 'PATCH',
  };
  if (shortcut[annName]) httpMethods.push(shortcut[annName]);
  return { urls, httpMethods };
}

const MAPPING_ANNOTATIONS = new Set(['RequestMapping', 'GetMapping', 'PostMapping', 'PutMapping', 'DeleteMapping', 'PatchMapping']);
const MODIFIERS = /\b(public|protected|private|static|final|abstract|synchronized|native|transient|volatile|strictfp|default)\b/g;
const SQL_OPS = 'selectOne|selectList|selectMap|selectCursor|select|insert|update|delete';
const CONTROL_WORDS = new Set(['if', 'for', 'while', 'switch', 'catch', 'synchronized', 'return', 'new', 'else', 'do', 'try']);

function normalizeType(t: string): string {
  return t.replace(/<.*>/s, '').replace(/\[\]/g, '').replace(/\s+/g, '').split('.').pop() ?? t;
}

/** 괄호·제네릭·배열 중첩을 지키며 최상위 구분자로 나눈다 */
export function splitTopLevel(text: string, sep = ','): string[] {
  const out: string[] = [];
  let depth = 0;
  let cur = '';
  for (const ch of text) {
    if (ch === '(' || ch === '<' || ch === '[' || ch === '{') depth++;
    else if (ch === ')' || ch === '>' || ch === ']' || ch === '}') depth = Math.max(0, depth - 1);
    if (ch === sep && depth === 0) {
      out.push(cur.trim());
      cur = '';
      continue;
    }
    cur += ch;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

/** "final @Param("x") List<String> names, Long id" → 타입(제네릭 제거, 배열·가변인자 유지)과 이름 */
export function parseParamList(params: string): { types: string[]; names: string[] } {
  const types: string[] = [];
  const names: string[] = [];
  for (const raw of splitTopLevel(params)) {
    const p = extractAnnotations(raw).rest.replace(/\bfinal\b/g, ' ').replace(/\s+/g, ' ').trim();
    if (!p) continue;
    const m = /^(.*?)\s*([A-Za-z_$][\w$]*)$/.exec(p);
    if (!m || !m[1]) continue;
    const t = m[1].replace(/<.*>/s, '').replace(/\s+/g, '');
    const varargs = t.endsWith('...');
    const base = t.replace(/\.\.\.$/, '');
    const dims = (base.match(/\[\]/g) ?? []).length;
    types.push((base.replace(/\[\]/g, '').split('.').pop() ?? base) + '[]'.repeat(dims) + (varargs ? '...' : ''));
    names.push(m[2]);
  }
  return { types, names };
}

/** 어노테이션 인자에서 Bean 이름 문자열을 꺼낸다: @Service("x"), @Resource(name = "x"), @Qualifier(value="x") */
function annotationString(args: string, strings: string[], key?: string): string | undefined {
  const named = key ? new RegExp(`\\b${key}\\s*=\\s*__S(\\d+)__`).exec(args) : null;
  if (named) return strings[Number(named[1])];
  const valueNamed = /\bvalue\s*=\s*__S(\d+)__/.exec(args);
  if (valueNamed) return strings[Number(valueNamed[1])];
  const positional = /^\s*__S(\d+)__\s*$/.exec(args);
  return positional ? strings[Number(positional[1])] : undefined;
}

function detectRole(name: string, isInterface: boolean, annotations: JavaAnnotation[], extendsName?: string): JavaRole {
  const ann = new Set(annotations.map((a) => a.name));
  if (ann.has('Controller') || ann.has('RestController') || /(Controller|Action)$/.test(name)) return 'controller';
  if (isInterface && /Mapper$/.test(name)) return 'mapper';
  if (ann.has('Mapper')) return 'mapper';
  if (ann.has('Repository') || /(DAO|Dao)(Impl)?$/.test(name) || /SqlSessionDaoSupport/.test(extendsName ?? '')) return 'dao';
  if (/ServiceImpl$/.test(name) || (ann.has('Service') && !isInterface)) return 'serviceImpl';
  if (/Service$/.test(name) || ann.has('Service')) return 'service';
  if (/(VO|Vo|DTO|Dto|Bean|Entity|Model)$/.test(name)) return 'vo';
  return 'other';
}

/** 문자열 식 평가: __S0__ + NS + "x" 형태 */
function evalStringExpr(expr: string, strings: string[], consts: Record<string, string>): string | undefined {
  const parts = expr.split('+').map((p) => p.trim());
  let out = '';
  for (const p of parts) {
    const s = /^__S(\d+)__$/.exec(p);
    if (s) out += strings[Number(s[1])];
    else if (/^[A-Za-z_][\w.]*$/.test(p) && consts[p.split('.').pop()!] !== undefined) out += consts[p.split('.').pop()!];
    else return undefined;
  }
  return out;
}

function analyzeBody(
  body: string,
  bodyOffset: number,
  lineOf: (o: number) => number,
  strings: string[],
  fieldNames: Set<string>,
  sqlSessionFields: Set<string>,
  consts: Record<string, string>,
) {
  const calls: JavaCall[] = [];
  const sqlCalls: JavaSqlCall[] = [];
  const mapKeys: MapKeyUse[] = [];
  const voProps = new Set<string>();

  const callRe = /\b(?:this\s*\.\s*)?([A-Za-z_]\w*)\s*\.\s*([A-Za-z_]\w*)\s*\(/g;
  let m: RegExpExecArray | null;
  while ((m = callRe.exec(body))) {
    const target = m[1];
    const method = m[2];
    const line = lineOf(bodyOffset + m.index);
    if (sqlSessionFields.has(target) && new RegExp(`^(${SQL_OPS})$`).test(method)) continue; // 아래 SQL 호출에서 처리
    if (!fieldNames.has(target)) continue;
    // 인자 식: 여는 괄호부터 짝이 맞는 닫는 괄호까지
    const open = m.index + m[0].length - 1;
    let depth = 0;
    let close = open;
    for (; close < body.length; close++) {
      if (body[close] === '(') depth++;
      else if (body[close] === ')' && --depth === 0) break;
    }
    calls.push({ target, method, line, args: splitTopLevel(body.slice(open + 1, close)) });
  }

  const sqlRe = new RegExp(`(?:\\b([A-Za-z_]\\w*)|getSqlSession\\s*\\(\\s*\\)|getSqlSessionTemplate\\s*\\(\\s*\\))\\s*\\.\\s*(${SQL_OPS})\\s*\\(\\s*([^,)]+)`, 'g');
  while ((m = sqlRe.exec(body))) {
    const target = m[1];
    if (target && !sqlSessionFields.has(target)) continue;
    const expr = m[3].trim();
    const value = evalStringExpr(expr, strings, consts);
    sqlCalls.push({
      op: m[2],
      statementKey: value ?? resolveStr(expr, strings),
      resolved: value !== undefined,
      line: lineOf(bodyOffset + m.index),
    });
  }

  const keyRe = /\.\s*(get|put)\s*\(\s*__S(\d+)__/g;
  while ((m = keyRe.exec(body))) {
    mapKeys.push({ key: strings[Number(m[2])], op: m[1] as 'get' | 'put', line: lineOf(bodyOffset + m.index) });
  }

  const propRe = /\.\s*(?:get|set|is)([A-Z]\w*)\s*\(/g;
  while ((m = propRe.exec(body))) {
    const p = m[1];
    if (/^(Parameter|ParameterValues|Attribute|Session|SqlSession|Class)$/.test(p)) continue;
    voProps.add(p[0].toLowerCase() + p.slice(1));
  }
  return { calls, sqlCalls, mapKeys, voProps: [...voProps] };
}

/** 단일 Java 파일 파싱. 최상위 타입 선언만 대상으로 한다. */
export function parseJavaFile(file: string, src: string): JavaClass[] {
  const { code, strings } = maskJava(src);
  // 문자열 치환으로 오프셋은 바뀌지만 줄바꿈 수는 보존되므로 마스킹된 코드 기준으로 라인을 계산한다.
  const lineOf = lineIndexer(code);
  const pkg = /\bpackage\s+([\w.]+)\s*;/.exec(code)?.[1] ?? '';
  const imports = [...code.matchAll(/\bimport\s+(?!static\b)([\w.]+)\s*;/g)].map((x) => x[1]);
  const classes: JavaClass[] = [];

  const declRe = /\b(class|interface|enum)\s+([A-Za-z_]\w*)([^{;]*)\{/g;
  let searchFrom = 0;
  let m: RegExpExecArray | null;
  while (((declRe.lastIndex = searchFrom), (m = declRe.exec(code)))) {
    const isInterface = m[1] === 'interface';
    const name = m[2];
    const tail = m[3];
    const open = m.index + m[0].length - 1;
    const close = findMatchingBrace(code, open);
    if (close === -1) break;
    searchFrom = close + 1;

    // 선언 앞의 어노테이션 수집: 이전 ';' 또는 '}' 이후 ~ 선언 시작
    const prevEnd = Math.max(code.lastIndexOf(';', m.index), code.lastIndexOf('}', m.index));
    const header = code.slice(prevEnd + 1, m.index);
    const { annotations } = extractAnnotations(header);

    const extendsName = /\bextends\s+([\w.<>]+)/.exec(tail)?.[1];
    const implMatch = isInterface ? /\bextends\s+([^{]+)/.exec(tail) : /\bimplements\s+([^{]+)/.exec(tail);
    const implementsNames = implMatch ? implMatch[1].split(',').map((s) => normalizeType(s)).filter(Boolean) : [];

    let classMapping: string[] = [];
    for (const a of annotations) {
      if (MAPPING_ANNOTATIONS.has(a.name)) classMapping = parseMappingArgs(a.name, a.args, strings).urls;
    }

    const fields: JavaField[] = [];
    const methods: JavaMethod[] = [];
    const stringConstants: Record<string, string> = {};
    const pendingMethods: { header: string; annotations: JavaAnnotation[]; headerOffset: number; bodyStart: number; bodyEnd: number; hasBody: boolean }[] = [];

    // 클래스 본문의 멤버 선언 순회
    let i = open + 1;
    let start = i;
    let paren = 0;
    while (i < close) {
      const c = code[i];
      if (c === '(') paren++;
      else if (c === ')') paren--;
      else if (paren === 0 && c === '{') {
        const end = findMatchingBrace(code, i);
        if (end === -1 || end > close) break;
        const headerText = code.slice(start, i);
        const ex = extractAnnotations(headerText);
        if (/\)\s*(throws\s+[\w.,\s]+)?\s*$/.test(ex.rest) && /\(/.test(ex.rest) && !/\b(class|interface|enum)\b/.test(ex.rest) && !/=/.test(ex.rest.split('(')[0])) {
          pendingMethods.push({ header: ex.rest, annotations: ex.annotations, headerOffset: start, bodyStart: i, bodyEnd: end, hasBody: true });
        }
        i = end + 1;
        // 필드 배열 초기화식 (= {...};) 처리
        if (/=\s*$/.test(headerText)) {
          const semi = code.indexOf(';', i);
          if (semi !== -1 && semi < close) i = semi + 1;
        }
        start = i;
        continue;
      } else if (paren === 0 && c === ';') {
        const decl = code.slice(start, i);
        const ex = extractAnnotations(decl);
        const rest = ex.rest.trim();
        if (rest) {
          const beforeEq = rest.split('=')[0];
          if (/\(/.test(beforeEq) && !/=/.test(rest.split('(')[0])) {
            pendingMethods.push({ header: rest, annotations: ex.annotations, headerOffset: start, bodyStart: i, bodyEnd: i, hasBody: false });
          } else {
            const fm = /([\w<>\[\],.?\s]+?)\s+([A-Za-z_]\w*)\s*(?:=\s*([\s\S]*))?$/.exec(rest.replace(MODIFIERS, ' ').trim());
            if (fm) {
              const type = fm[1].trim();
              const fname = fm[2];
              const lead = decl.search(/\S/);
              const qa = ex.annotations.find((a) => a.name === 'Qualifier' || a.name === 'Resource' || a.name === 'Named');
              const qualifier = qa ? annotationString(qa.args, strings, qa.name === 'Resource' ? 'name' : undefined) : undefined;
              fields.push({ name: fname, type: normalizeType(type), line: lineOf(start + Math.max(0, lead)), annotations: ex.annotations, ...(qualifier ? { qualifier } : {}) });
              if (fm[3] !== undefined && /\bString\b/.test(type)) {
                const v = evalStringExpr(fm[3].trim(), strings, stringConstants);
                if (v !== undefined) stringConstants[fname] = v;
              }
            }
          }
        }
        start = i + 1;
      }
      i++;
    }

    const fieldNames = new Set(fields.map((f) => f.name));
    const sqlSessionFields = new Set(fields.filter((f) => /SqlSession/.test(f.type) || /^sqlSession/i.test(f.name)).map((f) => f.name));

    for (const pm of pendingMethods) {
      const hm = /([\w<>\[\],.?\s]*?)\s*\b([A-Za-z_]\w*)\s*\(([^)]*)\)\s*(?:throws\s+[\w.,\s]+)?\s*$/.exec(pm.header.replace(MODIFIERS, ' '));
      if (!hm) continue;
      const mname = hm[2];
      if (CONTROL_WORDS.has(mname)) continue;
      const returnType = hm[1].trim() || (mname === name ? '(생성자)' : '');
      const nameIdx = pm.header.lastIndexOf(mname + '(') >= 0 ? pm.header.lastIndexOf(mname) : pm.header.search(/\S/);
      let mapping: JavaMethod['mapping'];
      for (const a of pm.annotations) {
        if (MAPPING_ANNOTATIONS.has(a.name)) {
          const r = parseMappingArgs(a.name, a.args, strings);
          const urls = (r.urls.length ? r.urls : ['']).flatMap((u) =>
            (classMapping.length ? classMapping : ['']).map((base) => joinUrl(base, u)),
          );
          mapping = { urls, httpMethods: r.httpMethods.length ? [...new Set(r.httpMethods)] : ['ALL'] };
        }
      }
      // 어노테이션 시작 라인부터가 아닌 메서드 시그니처 라인
      const line = lineOf(pm.headerOffset + Math.max(0, nameIdx));
      const rawHeader = code.slice(pm.headerOffset, pm.bodyStart);
      const startLine = lineOf(pm.headerOffset + Math.max(0, rawHeader.search(/\S/)));
      const body = pm.hasBody ? code.slice(pm.bodyStart, pm.bodyEnd + 1) : '';
      const analysis = pm.hasBody
        ? analyzeBody(body, pm.bodyStart, lineOf, strings, fieldNames, sqlSessionFields, stringConstants)
        : { calls: [], sqlCalls: [], mapKeys: [], voProps: [] };
      const params = hm[3].replace(/\s+/g, ' ').trim();
      const pl = parseParamList(params);
      methods.push({
        name: mname,
        startLine: Math.min(startLine, line),
        line,
        endLine: lineOf(pm.bodyEnd),
        returnType: normalizeType(returnType) || returnType,
        params,
        paramTypes: pl.types,
        paramNames: pl.names,
        signature: `${mname}(${pl.types.join(',')})`,
        annotations: pm.annotations,
        hasBody: pm.hasBody,
        mapping,
        ...analysis,
      });
    }

    const declLineOffset = m.index;
    const stereo = annotations.find((a) => ['Service', 'Component', 'Repository', 'Controller', 'RestController', 'Named'].includes(a.name));
    const beanName = stereo ? annotationString(stereo.args, strings) : undefined;
    classes.push({
      imports,
      module: '',
      ...(beanName ? { beanName } : {}),
      file,
      packageName: pkg,
      name,
      fqcn: pkg ? `${pkg}.${name}` : name,
      isInterface,
      role: detectRole(name, isInterface, annotations, extendsName),
      annotations,
      classMapping,
      extendsName: extendsName ? normalizeType(extendsName) : undefined,
      implementsNames,
      fields,
      methods,
      stringConstants,
      line: lineOf(declLineOffset),
    });
  }
  return classes;
}

export function joinUrl(base: string, path: string): string {
  if (!base) return path || '/';
  if (!path) return base;
  return `${base.replace(/\/+$/, '')}/${path.replace(/^\/+/, '')}`;
}
