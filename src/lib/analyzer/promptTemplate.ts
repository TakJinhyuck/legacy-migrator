/**
 * 프롬프트 템플릿 — Node API 를 쓰지 않는 순수 모듈 (브라우저에서도 동일하게 조립 가능)
 */

export const REPORT_SECTIONS = [
  '## 1. AS-IS 호출 흐름 및 유지할 핵심 비즈니스 로직',
  '## 2. Oracle 함수(FC_*) → Java 로직 분리 설계',
  '## 3. Oracle → MySQL 쿼리 전환 초안',
  '## 4. TO-BE Spring Boot 구조 초안',
  '## 5. 개발자 수동 점검 체크리스트',
] as const;

export type ContextLayer = 'controller' | 'service' | 'dao' | 'mapper' | 'xml';

export interface ContextFile {
  /** 체크박스 식별자 */
  id: string;
  layer: ContextLayer;
  label: string;
  file: string;
  startLine: number;
  endLine: number;
  language: 'java' | 'xml';
  content: string;
  /**
   * 이 조각이 속한 호출 경로(체인의 루트→끝 경로) 번호들. 그룹 분석에서 경로별로 묶을 때 쓴다.
   * 공통 상위 코드(Controller·Service 등)는 여러 경로에 속한다. 없으면 그룹 분석을 하지 않는다.
   */
  branches?: number[];
}

export const PROMPT_HEADER = [
  '당신은 Java 1.6 + Oracle + MyBatis 3.0 레거시를 Spring Boot(Java 17/21) + MySQL + Spring Data JPA/QueryDSL 로 전환하는 수석 아키텍트입니다.',
  '아래 [정적 분석 팩트]와 [소스 조각]만 근거로 이 API 1건의 **전환 설계서**를 한국어 Markdown 으로 작성하세요.',
  '',
  '## 작성 규칙',
  '- 반드시 아래 5개 섹션 제목을 그대로, 순서대로 사용합니다. 다른 최상위 섹션은 추가하지 않습니다.',
  '- 핵심 비즈니스 로직(조건 분기, 계산, 상태 변경)은 TO-BE 에서도 유지되도록 명시합니다.',
  '- `FC_*` 등 DB 사용자 정의 함수의 내부 로직은 절대 추측하지 말고, 호출 위치·인자·Java 메서드 시그니처만 제안한 뒤 **"DB 함수 본문 확인 필요"** 라고 명시합니다.',
  '- 소스·팩트에 없는 내용은 지어내지 말고 "확인 필요"로 표시합니다.',
  '- `${}` 동적 치환, `<selectKey>`/`NEXTVAL`, 옵티마이저 힌트, `||` 연결, `(+)` 외부조인은 반드시 주의사항으로 다룹니다.',
  '- JPA 와 QueryDSL 중 무엇을 쓸지 쿼리별로 근거와 함께 제시합니다.',
  '- TO-BE DTO 는 `@Builder` 기반 Request/Response DTO 로 작성합니다.',
  '',
  '## 출력 섹션 (고정)',
  REPORT_SECTIONS[0],
  '   - AS-IS 호출 흐름(Controller → Service → DAO/Mapper → SQL)과 유지해야 할 비즈니스 규칙',
  REPORT_SECTIONS[1],
  '   - 함수별 호출 위치·인자, 제안 Java 메서드 시그니처(도메인 서비스/유틸), "DB 함수 본문 확인 필요"',
  REPORT_SECTIONS[2],
  '   - 쿼리별 AS-IS(Oracle) vs TO-BE(MySQL) 비교 초안, 주의사항, JPA vs QueryDSL 근거',
  REPORT_SECTIONS[3],
  '   - Controller, @Builder Request/Response DTO, JPA Entity / Repository / QueryDSL 초안 코드',
  REPORT_SECTIONS[4],
  '   - 개발자가 직접 확인해야 할 항목(체크박스 목록)',
].join('\n');

/**
 * 소스 조각 공백 정리 — 줄 수는 그대로 두어 "파일: … (a-b행)" 의 행 번호가 맞게 한다.
 * 줄 끝 공백 제거 → 탭을 4칸으로 → 공통 들여쓰기 제거 → 남은 들여쓰기를 절반으로.
 */
export function compactSource(text: string): string {
  const lines = text.replace(/\r\n?/g, '\n').split('\n').map((l) => l.replace(/\s+$/, '').replace(/^\t+/, (t) => '    '.repeat(t.length)));
  const indents = lines.filter((l) => l.length > 0).map((l) => /^ */.exec(l)![0].length);
  const common = indents.length ? Math.min(...indents) : 0;
  return lines
    .map((l) => {
      if (!l) return l;
      const n = /^ */.exec(l)![0].length - common;
      return ' '.repeat(Math.ceil(n / 2)) + l.slice(common + n);
    })
    .join('\n');
}

function block(f: ContextFile, content: string): string[] {
  return ['', `### ${f.label}`, `파일: ${f.file} (${f.startLine}-${f.endLine}행)`, '```' + f.language, content, '```'];
}

/** 헤더 + 팩트 + 선택된 소스 조각으로 최종 프롬프트 조립 (notice 는 [소스 조각] 바로 아래에 들어감) */
export function assemblePrompt(facts: string, selected: ContextFile[], notice?: string, header: string = PROMPT_HEADER): string {
  const out: string[] = [header, '', '---', '# [정적 분석 팩트]', facts, '', '---', '# [소스 조각]'];
  if (notice) out.push(notice);
  if (selected.length === 0) out.push('(선택된 소스 조각 없음 — 정적 분석 팩트만으로 작성)');
  for (const f of selected) out.push(...block(f, compactSource(f.content)));
  return out.join('\n');
}

// ---------------- 길이 제한 맞추기 ----------------

/** 길이 제한에 걸렸을 때 먼저 지키는 순서: SQL(XML) → Mapper → DAO → Service → Controller */
const PRIORITY: Record<ContextLayer, number> = { xml: 0, mapper: 1, dao: 2, service: 3, controller: 4 };
/** 이보다 적게 남으면 줄이지 않고 뺀다 (앞뒤 몇 줄만으로는 쓸모가 없음) */
const MIN_TRIM_CHARS = 800;

export interface TrimmedPart {
  id: string;
  label: string;
  /** 원본 줄 수 / 남긴 줄 수 */
  totalLines: number;
  keptLines: number;
}

export interface FitResult {
  prompt: string;
  /** 0 이면 제한 없음 */
  limit: number;
  /** 줄이기 전(공백 정리 후) 길이 */
  originalLength: number;
  trimmed: TrimmedPart[];
  omitted: { id: string; label: string }[];
  /** 팩트만으로도 제한을 넘어 맞출 수 없음 */
  overLimit: boolean;
}

/** 앞 70%·뒤 30% 를 남기고 가운데를 중략 표시로 바꾼다. maxChars 안에 들어가는 최대한의 줄을 남긴다. */
function trimContent(content: string, language: ContextFile['language'], maxChars: number): { text: string; kept: number; total: number } {
  const lines = content.split('\n');
  const marker = (omit: number) => (language === 'xml' ? `<!-- … 중략: 원본 ${lines.length}행 중 ${omit}행 생략 … -->` : `// … 중략: 원본 ${lines.length}행 중 ${omit}행 생략 …`);
  const avail = Math.max(0, maxChars - marker(lines.length).length - 2);
  const head: string[] = [];
  const tail: string[] = [];
  let used = 0;
  let h = 0;
  let t = lines.length - 1;
  while (h <= t) {
    const takeHead = used === 0 || (head.length + 1) / (head.length + tail.length + 1) <= 0.7;
    const line = takeHead ? lines[h] : lines[t];
    if (used + line.length + 1 > avail) break;
    used += line.length + 1;
    if (takeHead) head.push(lines[h++]);
    else tail.unshift(lines[t--]);
  }
  const kept = head.length + tail.length;
  if (kept >= lines.length) return { text: content, kept, total: lines.length };
  return { text: [...head, marker(lines.length - kept), ...tail].join('\n'), kept, total: lines.length };
}

function noticeFor(limit: number, trimmed: TrimmedPart[], omitted: { label: string }[]): string | undefined {
  if (!trimmed.length && !omitted.length) return undefined;
  const fmt = (n: number) => n.toLocaleString('ko-KR');
  const out = [`> ⚠ 길이 제한(최대 ${fmt(limit)}자) 때문에 소스 일부를 줄였습니다. 아래 부분의 로직은 추측하지 말고 "확인 필요"로 표시하세요.`];
  if (trimmed.length) out.push(`> - 앞뒤만 남긴 조각: ${trimmed.map((t) => `${t.label} (${t.totalLines}행 중 ${t.keptLines}행)`).join(', ')}`);
  if (omitted.length) out.push(`> - 뺀 조각: ${omitted.map((o) => o.label).join(', ')}`);
  return out.join('\n');
}

/**
 * 선택한 소스 조각으로 프롬프트를 만들되, limit(글자 수)를 넘으면 우선순위대로 조각을 줄이거나 뺀다.
 * 화면(미리보기)과 서버(실제 호출)가 같은 함수를 쓰므로 결과가 같다.
 */
export function fitPrompt(facts: string, selected: ContextFile[], limit: number, header: string = PROMPT_HEADER): FitResult {
  const compacted = selected.map((f) => ({ f, content: compactSource(f.content) }));
  const full = assemblePrompt(facts, selected, undefined, header);
  const base = { limit: limit > 0 ? limit : 0, originalLength: full.length };
  if (limit <= 0 || full.length <= limit) return { ...base, prompt: full, trimmed: [], omitted: [], overLimit: false };

  const order = [...compacted].sort((a, b) => PRIORITY[a.f.layer] - PRIORITY[b.f.layer]);
  const render = (parts: Map<string, string>, notice?: string) => {
    const out: string[] = [header, '', '---', '# [정적 분석 팩트]', facts, '', '---', '# [소스 조각]'];
    if (notice) out.push(notice);
    if (parts.size === 0) out.push('(선택된 소스 조각 없음 — 정적 분석 팩트만으로 작성)');
    for (const { f } of compacted) if (parts.has(f.id)) out.push(...block(f, parts.get(f.id)!));
    return out.join('\n');
  };

  let slack = 0;
  for (let attempt = 0; attempt < 8; attempt++) {
    const parts = new Map<string, string>();
    const trimmed: TrimmedPart[] = [];
    const omitted: { id: string; label: string }[] = [];
    // 안내문 자리를 넉넉히 잡고 시작한다 (모든 조각을 뺀다고 가정한 길이)
    const reserve = (noticeFor(limit, [], order.map(({ f }) => f))?.length ?? 0) + 200 + slack;
    let remaining = limit - render(new Map()).length - reserve;
    const pending: typeof order = [];
    for (const item of order) {
      const len = block(item.f, item.content).join('\n').length + 1;
      if (len <= remaining) {
        parts.set(item.f.id, item.content);
        remaining -= len;
      } else pending.push(item);
    }
    for (const item of pending) {
      const overhead = block(item.f, '').join('\n').length + 1;
      const avail = remaining - overhead;
      if (avail >= MIN_TRIM_CHARS) {
        const t = trimContent(item.content, item.f.language, avail);
        parts.set(item.f.id, t.text);
        remaining -= overhead + t.text.length;
        trimmed.push({ id: item.f.id, label: item.f.label, totalLines: t.total, keptLines: t.kept });
      } else omitted.push({ id: item.f.id, label: item.f.label });
    }
    const prompt = render(parts, noticeFor(limit, trimmed, omitted));
    if (prompt.length <= limit) return { ...base, prompt, trimmed, omitted, overLimit: false };
    if (parts.size === 0) return { ...base, prompt, trimmed, omitted, overLimit: true };
    slack += prompt.length - limit + 200;
  }
  const prompt = render(new Map(), noticeFor(limit, [], order.map(({ f }) => f)));
  return { ...base, prompt, trimmed: [], omitted: order.map(({ f }) => ({ id: f.id, label: f.label })), overLimit: prompt.length > limit };
}

// ---------------- 그룹 분석 (길이 제한을 넘을 때 선택) ----------------
//
// 호출 경로(Controller → Service → DAO → SQL)별로 소스 조각을 묶어 그룹마다 "분석 메모"를 받고,
// 마지막에 정적 분석 팩트 + 모든 메모로 설계서를 쓴다. 공통 상위 코드는 모든 그룹에 함께 넣으므로
// 그룹 안에서는 "이 쿼리를 언제, 왜 부르는지"가 끊기지 않는다.

/** Mock 등이 메모 요청을 알아보는 표식 */
export const MEMO_MARK = '[그룹 분석 메모 요청]';
const MEMO_MAX_CHARS = 6000;
const MEMO_MIN_CHARS = 500;

export function memoHeader(k: number, n: number, memoChars: number): string {
  return [
    MEMO_MARK,
    '당신은 Java 1.6 + Oracle + MyBatis 3.0 레거시를 Spring Boot(Java 17/21) + MySQL + Spring Data JPA/QueryDSL 로 전환하는 수석 아키텍트입니다.',
    `이 API 는 소스가 길어 호출 경로별로 ${n}개 그룹으로 나눠 읽습니다. 지금은 **그룹 ${k}/${n}** 입니다.`,
    '[정적 분석 팩트]는 API 전체의 지도(호출 체인·쿼리·함수)이고, [소스 조각]은 이번 그룹의 호출 경로에 해당하는 코드입니다.',
    '아직 설계서를 쓰지 말고, 마지막 단계에서 설계서를 쓸 수 있도록 이번 그룹의 **분석 메모**만 작성하세요.',
    '',
    '## 메모 규칙',
    `- 한국어 Markdown, 최대 ${memoChars.toLocaleString('ko-KR')}자.`,
    '- 소스에 있는 내용만 쓰고 근거 위치(파일:행)를 붙입니다. 추측이 필요한 부분은 "확인 필요"로 표시합니다.',
    '- `FC_*` 등 DB 함수의 내부 로직은 추측하지 않습니다.',
    '- 다른 그룹과 이어지는 지점(이 경로로 들어오는 입력, 다른 경로로 넘기는 값·상태)을 꼭 적습니다.',
    '',
    '## 메모 형식 (제목 그대로)',
    '### 호출 경로',
    '### 핵심 비즈니스 규칙 (조건 분기·계산·상태 변경)',
    '### 쿼리별 동작과 전환 주의점',
    '### 다른 그룹과의 연결점',
    '### 확인 필요',
  ].join('\n');
}

/** 마지막 단계(설계서 작성) 헤더 — 소스 조각 대신 그룹별 분석 메모를 근거로 쓴다 */
export const FINAL_HEADER = PROMPT_HEADER.replace('[소스 조각]만 근거로', '[그룹별 분석 메모]만 근거로').replace(
  '## 작성 규칙',
  '## 작성 규칙\n- [그룹별 분석 메모]는 같은 API 를 호출 경로별로 나눠 읽은 결과입니다. 하나의 흐름으로 합쳐 쓰고, 그룹 사이 연결점을 1번 섹션에 반영합니다.',
);

export interface GroupPart {
  /** 1부터 */
  index: number;
  /** 사람이 읽는 그룹 이름 (주로 이 경로의 SQL) */
  title: string;
  fileIds: string[];
  /** 이 그룹의 메모 요청 프롬프트 (제한을 넘으면 이 안에서 줄인다) */
  fit: FitResult;
}

export interface GroupPlan {
  limit: number;
  memoChars: number;
  groups: GroupPart[];
  /** AI 호출 횟수 = 그룹 수 + 1(마지막 설계서 작성) */
  calls: number;
}

function groupTitle(files: ContextFile[]): string {
  const sql = files.filter((f) => f.layer === 'xml' && !/^xml:(sql|resultMap):/.test(f.id)).map((f) => f.label.replace(/^XML — /, ''));
  if (sql.length) return sql.join(', ');
  return files.at(-1)?.label ?? '(빈 그룹)';
}

function finalBase(facts: string): string {
  return [FINAL_HEADER, '', '---', '# [정적 분석 팩트]', facts, '', '---', '# [그룹별 분석 메모]'].join('\n');
}

/**
 * 그룹 분석 계획. 제한이 없거나, 전체가 제한 안이거나, 경로가 하나뿐이라 나눌 수 없으면 null.
 * 화면(미리보기)과 서버(실제 호출)가 같은 함수를 쓴다.
 */
export function planGroups(facts: string, selected: ContextFile[], limit: number): GroupPlan | null {
  if (limit <= 0 || !selected.some((f) => f.branches?.length)) return null;
  if (assemblePrompt(facts, selected).length <= limit) return null;

  const max = Math.max(...selected.flatMap((f) => f.branches ?? [-1]));
  let sets: ContextFile[][] = [];
  for (let b = 0; b <= max; b++) {
    const set = selected.filter((f) => !f.branches || f.branches.includes(b));
    if (set.length && !sets.some((o) => o.length === set.length && o.every((x, i) => x === set[i]))) sets.push(set);
  }
  // 다른 경로에 모두 포함되는 경로(예: 끝이 연결되지 않은 경로)는 따로 묶지 않는다
  sets = sets.filter((set, i) => !sets.some((o, j) => j !== i && o.length > set.length && set.every((x) => o.includes(x))));
  if (sets.length < 2) return null;

  // 이웃한 경로끼리 제한 안에서 최대한 합쳐 호출 횟수를 줄인다 (공통 상위 코드는 한 번만 들어간다)
  const estimate = (files: ContextFile[]) => assemblePrompt(facts, files, undefined, memoHeader(99, 99, MEMO_MAX_CHARS)).length;
  const merged: ContextFile[][] = [];
  let cur: ContextFile[] = [];
  for (const set of sets) {
    const cand = selected.filter((f) => cur.includes(f) || set.includes(f));
    if (!cur.length || estimate(cand) <= limit) cur = cand;
    else {
      merged.push(cur);
      cur = set;
    }
  }
  merged.push(cur);
  const n = merged.length;
  if (n < 2) return null;

  // 마지막 단계에서 모든 메모가 제한 안에 들어가도록 메모 길이를 정한다
  const memoChars = Math.min(MEMO_MAX_CHARS, Math.floor((limit - finalBase(facts).length - n * 150) / n));
  if (memoChars < MEMO_MIN_CHARS) return null;

  const groups = merged.map((files, i) => ({
    index: i + 1,
    title: groupTitle(files),
    fileIds: files.map((f) => f.id),
    fit: fitPrompt(facts, files, limit, memoHeader(i + 1, n, memoChars)),
  }));
  if (groups.some((g) => g.fit.overLimit)) return null;
  return { limit, memoChars, groups, calls: n + 1 };
}

/** 마지막 단계 프롬프트: 팩트 + 그룹별 메모. 넘으면 메모 뒷부분을 똑같이 나눠 자른다. */
export function assembleFinalPrompt(facts: string, titles: string[], memos: string[], limit: number): { prompt: string; truncated: number; overLimit: boolean } {
  const n = memos.length;
  const render = (texts: string[]) => [finalBase(facts), ...texts.flatMap((t, i) => ['', `## [그룹 ${i + 1}/${n}] ${titles[i] ?? ''}`, t])].join('\n');
  const full = render(memos);
  if (limit <= 0 || full.length <= limit) return { prompt: full, truncated: 0, overLimit: false };
  const cut = '\n… (길이 제한으로 메모 뒷부분 생략 — 확인 필요)';
  const share = Math.floor((limit - render(memos.map(() => '')).length) / Math.max(1, n)) - cut.length;
  if (share < 200) return { prompt: full, truncated: 0, overLimit: true };
  let truncated = 0;
  const texts = memos.map((m) => {
    if (m.length <= share) return m;
    truncated++;
    return m.slice(0, share) + cut;
  });
  const prompt = render(texts);
  return { prompt, truncated, overLimit: prompt.length > limit };
}
