/**
 * 시연용 Mock 백엔드 — 사내망 없이도 화면·연결 테스트·설계서 생성 흐름을 확인한다.
 * 프롬프트 안의 [정적 분석 팩트]만 규칙 기반으로 재구성한 "예시" 설계서를 돌려주며, 실제 AI 분석이 아니다.
 */
import { MEMO_MARK, REPORT_SECTIONS } from '../analyzer/promptTemplate';
import { failure } from './diagnose';
import type { GenerateOptions, GenerateOutput, LlmBackend } from './types';

export interface MockBackend extends LlmBackend {
  mode: 'mock';
  /** 연결 테스트용: 사내망에 접속하지 않고 바로 성공한다 */
  ping(signal?: AbortSignal): Promise<void>;
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(failure('aborted'));
    const t = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(t);
      reject(failure('aborted'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export interface Facts {
  target: string;
  queries: { key: string; kind: string; recommendation: string; reason: string }[];
  functions: { raw: string; args: string; at: string }[];
  dollar: string[];
  selectKeys: string[];
  callable: string[];
  /** 팩트에 나온 Oracle 전용 문법 라벨 (중복 제거, 등장 순) */
  oracle: string[];
}

export function parseFacts(prompt: string): Facts {
  const facts: Facts = { target: '', queries: [], functions: [], dollar: [], selectKeys: [], callable: [], oracle: [] };
  facts.target = /- 분석 대상: (.+)/.exec(prompt)?.[1]?.trim() ?? '(알 수 없음)';
  // 팩트 영역만 대상으로 한다 (소스 조각 안의 코드와 혼동 방지)
  const factsPart = prompt.split('# [소스 조각]')[0] ?? prompt;
  const blocks = factsPart.split(/\n(?=### 쿼리 `)/);
  for (const b of blocks) {
    const head = /^### 쿼리 `([^`]+)` \((\w+),/.exec(b);
    if (!head) continue;
    const rec = /- 권장 전환 방식: (\S+(?: \S+)?) — (.+)/.exec(b);
    facts.queries.push({ key: head[1], kind: head[2], recommendation: rec?.[1] ?? 'JPA', reason: rec?.[2] ?? '' });
    for (const m of b.matchAll(/^ {2}- ([\w.]+)\((.*)\) — (\S+:\d+)$/gm)) facts.functions.push({ raw: m[1], args: m[2], at: m[3] });
    const d = /\$\{\} 동적 치환: (.+?) \(/.exec(b);
    if (d) facts.dollar.push(...d[1].split(',').map((s) => s.trim()));
    const sk = /- <selectKey>.*?: `([^`]+)`/.exec(b);
    if (sk) facts.selectKeys.push(`${head[1]}: ${sk[1]}`);
    const cl = /statementType=CALLABLE — 프로시저 호출: (.+?) \(/.exec(b);
    if (cl) facts.callable.push(`${head[1]}: ${cl[1]}`);
    // "- Oracle 전용 문법:" 아래 "  - {라벨} — 파일:줄 `조각`" (함수 호출 줄은 끝에 조각이 없어 구분된다)
    const oraclePart = b.split('- Oracle 전용 문법:')[1];
    if (oraclePart) {
      for (const m of oraclePart.matchAll(/^ {2}- (.+?) — \S+:\d+ `/gm)) if (!facts.oracle.includes(m[1])) facts.oracle.push(m[1]);
    }
  }
  return facts;
}

const camel = (s: string) => s.toLowerCase().replace(/_([a-z0-9])/g, (_, c: string) => c.toUpperCase());

/** URL 마지막 조각 → DTO 클래스 이름. 원래 대소문자는 지키고 -, _ 경계만 대문자로 이어 붙인다 (categoryTree → CategoryTree, sync-stock → SyncStock) */
export function dtoClassName(segment: string): string {
  const parts = segment.split(/[-_]+/).filter(Boolean);
  if (parts.length === 0) return 'Sample';
  return parts.map((p) => p[0].toUpperCase() + p.slice(1)).join('');
}

const HIERARCHY = ['START WITH', 'CONNECT BY', 'SYS_CONNECT_BY_PATH', 'ORDER SIBLINGS BY'];

/** 이 단위의 팩트에 실제로 나온 항목만으로 수동 점검 체크리스트를 만든다 */
export function buildChecklist(f: Facts): string[] {
  const out: string[] = [];
  const has = (label: string) => f.oracle.includes(label);
  if (f.functions.length) out.push(`\`FC_*\` 함수 본문(DB)을 확인하고 Java 로직으로 옮겼는가 (${[...new Set(f.functions.map((x) => x.raw))].map((x) => `\`${x}\``).join(', ')})`);
  if (f.dollar.length) out.push(`\`\${}\` 치환 컬럼(${f.dollar.map((x) => `\`${x}\``).join(', ')})이 화이트리스트로 검증되는가`);
  const hier = HIERARCHY.filter(has);
  if (hier.length) {
    out.push(`계층 쿼리(${hier.map((x) => `\`${x}\``).join(', ')})를 \`WITH RECURSIVE\` 또는 Java 트리 조립으로 옮겼는가`);
    if (has('ORDER SIBLINGS BY')) out.push('`ORDER SIBLINGS BY` 의 형제 노드 정렬 순서가 전환 후에도 같은가 (경로 컬럼 기준 정렬 등)');
    if (has('SYS_CONNECT_BY_PATH')) out.push('`SYS_CONNECT_BY_PATH` 로 만들던 경로 문자열이 `CONCAT` 누적 결과와 같은가');
    out.push('순환 참조 데이터가 있을 때 재귀가 끝나는가 (재귀 깊이 제한 확인)');
  }
  if (has('ROWNUM')) out.push('`ROWNUM` 페이징이 `LIMIT/OFFSET` 또는 `Pageable` 로 바뀌고, 정렬 후 자르는 순서가 유지되는가');
  if (has('(+) 외부조인')) out.push('`(+)` 외부조인이 ANSI `LEFT/RIGHT OUTER JOIN` 으로 바뀌었고 조건이 `ON` 절로 옮겨졌는가');
  if (has('MERGE INTO')) out.push('`MERGE INTO` 가 `INSERT ... ON DUPLICATE KEY UPDATE` 등으로 바뀌었고 유니크 키가 준비되었는가');
  if (has('|| 문자열 연결')) out.push('`||` 문자열 연결이 `CONCAT()` 으로 바뀌었는가 (MySQL 에서 `||` 는 OR)');
  const rest = f.oracle.filter((x) => !HIERARCHY.includes(x) && !['ROWNUM', '(+) 외부조인', 'MERGE INTO', '|| 문자열 연결', '.NEXTVAL', '.CURRVAL'].includes(x));
  if (rest.length) out.push(`그 밖의 Oracle 전용 문법(${rest.map((x) => `\`${x}\``).join(', ')})이 MySQL 문법으로 바뀌었는가`);
  if (f.selectKeys.length || has('.NEXTVAL') || has('.CURRVAL')) out.push('시퀀스 → `AUTO_INCREMENT` 전환 후 채번 로직이 유지되는가');
  if (f.callable.length) out.push('프로시저 본문(DB)을 확인하고 Java 서비스 로직으로 옮겼는가');
  out.push('기존 결과와 신규 결과를 동일 데이터로 비교 테스트했는가');
  return out.map((x) => `- [ ] ${x}`);
}

export function buildMockReport(prompt: string): string {
  const f = parseFacts(prompt);
  const L: string[] = [];
  L.push('> ⚠️ **Mock 응답입니다.** 실제 AI 분석이 아니라 1단계 정적 분석 팩트를 규칙 기반으로 재구성한 예시 설계서입니다. [설정]에서 사내 Agent API 를 연결하면 AI 가 소스를 분석해 작성합니다.', '');
  L.push(REPORT_SECTIONS[0], '');
  L.push(`- 분석 대상: ${f.target}`);
  L.push(`- 연결된 쿼리: ${f.queries.map((q) => `\`${q.key}\``).join(', ') || '없음'}`);
  L.push('- 유지할 핵심 비즈니스 로직: (Mock) 정적 분석으로는 조건 분기·계산 로직을 판단할 수 없습니다. 소스 조각을 기준으로 개발자가 확인해 주세요.', '');

  L.push(REPORT_SECTIONS[1], '');
  if (f.functions.length === 0) L.push('- 이 단위에서 호출하는 `FC_*` 함수가 없습니다.', '');
  else {
    L.push('| 함수 | 호출 위치 | 인자 | Java 메서드 시그니처 제안 |', '|---|---|---|---|');
    for (const fn of f.functions) {
      const base = fn.raw.split('.').pop()!.replace(/^FC_/i, '');
      L.push(`| \`${fn.raw}\` | ${fn.at} | \`${fn.args}\` | \`public Object ${camel(base)}(/* 인자 타입 확인 필요 */)\` |`);
    }
    L.push('', '> **DB 함수 본문 확인 필요** — 함수 내부 로직은 추측하지 않았습니다. 본문을 확인한 뒤 도메인/서비스 메서드로 이관하세요.', '');
  }

  L.push(REPORT_SECTIONS[2], '');
  for (const q of f.queries) L.push(`- \`${q.key}\` (${q.kind}) → 권장 **${q.recommendation}** — ${q.reason}`);
  L.push('');
  if (f.dollar.length) L.push(`- ⚠ \`\${}\` 동적 치환: ${f.dollar.join(', ')} — 화이트리스트 검증 또는 \`Sort\` 객체로 전환`);
  for (const s of f.selectKeys) L.push(`- ⚠ selectKey/시퀀스: ${s} → MySQL \`AUTO_INCREMENT\` / \`GenerationType.IDENTITY\``);
  for (const c of f.callable) L.push(`- ⚠ 프로시저 호출: ${c} → Java 서비스 로직으로 이관 (본문 확인 필요)`);
  if (/\/\*\+/.test(prompt.split('# [소스 조각]')[0])) L.push('- ⚠ 옵티마이저 힌트: MySQL 에서는 제거하거나 인덱스 힌트로 재검토');
  L.push('');

  L.push(REPORT_SECTIONS[3], '');
  const segment = f.target.match(/\/([\w-]+)(?:\.\w+)?(?:,|$)/)?.[1] ?? 'Sample';
  L.push('```java', '@Getter', '@Builder', '@NoArgsConstructor', '@AllArgsConstructor', `public class ${dtoClassName(segment)}Request {`, '    // TODO: #{} 파라미터 기준으로 필드 정의', '}', '```', '');

  L.push(REPORT_SECTIONS[4], '');
  L.push(...buildChecklist(f), '');
  return L.join('\n');
}

/** 그룹 분석의 메모 요청에 대한 Mock 응답 — 이번 그룹 소스 조각 제목만 정리한다 */
export function buildMockMemo(prompt: string): string {
  const group = /\*\*그룹 (\d+\/\d+)\*\*/.exec(prompt)?.[1] ?? '?';
  const parts = [...(prompt.split('# [소스 조각]')[1] ?? '').matchAll(/^### (.+)$/gm)].map((m) => m[1]);
  return [
    `### 호출 경로`,
    `(Mock) 그룹 ${group}: ${parts.join(' → ') || '소스 조각 없음'}`,
    '### 핵심 비즈니스 규칙 (조건 분기·계산·상태 변경)',
    '(Mock) AI 분석이 아니므로 비즈니스 규칙은 확인 필요',
    '### 쿼리별 동작과 전환 주의점',
    '(Mock) 정적 분석 팩트 참고',
    '### 다른 그룹과의 연결점',
    '(Mock) 확인 필요',
    '### 확인 필요',
    '- (Mock) 실제 메모는 사내 Agent API 로 생성됩니다.',
  ].join('\n');
}

export function createMockBackend(opts: { delayMs?: number } = {}): MockBackend {
  const delay = opts.delayMs ?? 400;
  return {
    mode: 'mock',
    async ping(signal) {
      await sleep(Math.min(delay, 150), signal);
    },
    async generate(prompt: string, o: GenerateOptions = {}): Promise<GenerateOutput> {
      await sleep(delay, o.signal);
      return { text: prompt.includes(MEMO_MARK) ? buildMockMemo(prompt) : buildMockReport(prompt) };
    },
  };
}
