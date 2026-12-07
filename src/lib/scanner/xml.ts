/**
 * MyBatis 매퍼용 경량 XML 토크나이저/트리 빌더.
 * - 외부 DTD 를 절대 내려받지 않는다(네트워크 접근 없음).
 * - 모든 노드에 원본 오프셋·라인을 정확히 보존한다.
 */

export interface XmlText {
  type: 'text';
  /** 엔티티 디코딩된 텍스트 */
  text: string;
  offset: number;
  line: number;
  cdata: boolean;
}

export interface XmlElement {
  type: 'element';
  name: string;
  attrs: Record<string, string>;
  children: XmlNode[];
  offset: number;
  endOffset: number;
  line: number;
  endLine: number;
}

export type XmlNode = XmlText | XmlElement;

export interface XmlDocument {
  doctype?: string;
  root?: XmlElement;
}

export class XmlParseError extends Error {
  constructor(
    message: string,
    public line: number,
  ) {
    super(message);
  }
}

const ENTITIES: Record<string, string> = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" };

export function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z]+);/g, (all, e: string) => {
    if (e[0] === '#') {
      const code = e[1] === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : all;
    }
    return ENTITIES[e] ?? all;
  });
}

/** offset → 1-based line 계산기 */
export function lineIndexer(src: string): (offset: number) => number {
  const starts: number[] = [0];
  for (let i = 0; i < src.length; i++) if (src[i] === '\n') starts.push(i + 1);
  return (offset: number) => {
    let lo = 0;
    let hi = starts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (starts[mid] <= offset) lo = mid;
      else hi = mid - 1;
    }
    return lo + 1;
  };
}

function parseAttrs(s: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const re = /([\w:.-]+)\s*=\s*("([^"]*)"|'([^']*)')/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(s))) attrs[m[1]] = decodeEntities(m[3] ?? m[4] ?? '');
  return attrs;
}

export function parseXml(src: string): XmlDocument {
  const lineOf = lineIndexer(src);
  const doc: XmlDocument = {};
  const stack: XmlElement[] = [];
  const n = src.length;
  let i = 0;

  const pushNode = (node: XmlNode) => {
    const parent = stack[stack.length - 1];
    if (parent) parent.children.push(node);
  };

  while (i < n) {
    const lt = src.indexOf('<', i);
    const textEnd = lt === -1 ? n : lt;
    if (textEnd > i) {
      const raw = src.slice(i, textEnd);
      if (stack.length > 0) pushNode({ type: 'text', text: decodeEntities(raw), offset: i, line: lineOf(i), cdata: false });
      i = textEnd;
      if (lt === -1) break;
    }
    if (src.startsWith('<!--', i)) {
      const end = src.indexOf('-->', i + 4);
      if (end === -1) throw new XmlParseError('닫히지 않은 XML 주석', lineOf(i));
      i = end + 3;
      continue;
    }
    if (src.startsWith('<![CDATA[', i)) {
      const end = src.indexOf(']]>', i + 9);
      if (end === -1) throw new XmlParseError('닫히지 않은 CDATA', lineOf(i));
      if (stack.length > 0) pushNode({ type: 'text', text: src.slice(i + 9, end), offset: i + 9, line: lineOf(i + 9), cdata: true });
      i = end + 3;
      continue;
    }
    if (src.startsWith('<?', i)) {
      const end = src.indexOf('?>', i + 2);
      i = end === -1 ? n : end + 2;
      continue;
    }
    if (src.startsWith('<!DOCTYPE', i) || src.startsWith('<!doctype', i)) {
      // 내부 서브셋 [ ... ] 고려
      let j = i + 9;
      let depth = 0;
      for (; j < n; j++) {
        const c = src[j];
        if (c === '[') depth++;
        else if (c === ']') depth--;
        else if (c === '>' && depth <= 0) break;
      }
      doc.doctype = src.slice(i, j + 1);
      i = j + 1;
      continue;
    }
    if (src.startsWith('</', i)) {
      const end = src.indexOf('>', i);
      if (end === -1) throw new XmlParseError('닫히지 않은 종료 태그', lineOf(i));
      const name = src.slice(i + 2, end).trim();
      const top = stack.pop();
      if (!top || top.name !== name) {
        throw new XmlParseError(`태그 짝이 맞지 않습니다: </${name}> (열린 태그: ${top ? `<${top.name}>` : '없음'})`, lineOf(i));
      }
      top.endOffset = end + 1;
      top.endLine = lineOf(end);
      i = end + 1;
      continue;
    }
    // 시작 태그: 따옴표 안의 '>' 는 무시
    let j = i + 1;
    let quote: string | null = null;
    for (; j < n; j++) {
      const c = src[j];
      if (quote) {
        if (c === quote) quote = null;
      } else if (c === '"' || c === "'") quote = c;
      else if (c === '>') break;
    }
    if (j >= n) throw new XmlParseError('닫히지 않은 시작 태그', lineOf(i));
    const inner = src.slice(i + 1, j);
    const selfClose = inner.endsWith('/');
    const body = selfClose ? inner.slice(0, -1) : inner;
    const nameMatch = /^([\w:.-]+)/.exec(body);
    if (!nameMatch) throw new XmlParseError('잘못된 태그', lineOf(i));
    const el: XmlElement = {
      type: 'element',
      name: nameMatch[1],
      attrs: parseAttrs(body.slice(nameMatch[1].length)),
      children: [],
      offset: i,
      endOffset: j + 1,
      line: lineOf(i),
      endLine: lineOf(j),
    };
    if (stack.length === 0) {
      if (doc.root) throw new XmlParseError('루트 요소가 둘 이상입니다', lineOf(i));
      doc.root = el;
    } else pushNode(el);
    if (!selfClose) stack.push(el);
    i = j + 1;
  }
  if (stack.length > 0) {
    const top = stack[stack.length - 1];
    throw new XmlParseError(`<${top.name}> 태그가 닫히지 않았습니다`, top.line);
  }
  return doc;
}

export function childElements(el: XmlElement, name?: string): XmlElement[] {
  return el.children.filter((c): c is XmlElement => c.type === 'element' && (!name || c.name === name));
}
