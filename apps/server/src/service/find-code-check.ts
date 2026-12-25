// 找代码的依据怎么核对、怎么排先后（docs/06 §16.20.1 第 35 条）：不信 AI 说的「有把握」。读库、重读那一行由
// 调用方做好交进来，这里只判断。
import type { RequestCandidate, RequestEvidence } from '@cloudcraft/core-protocol';
import type { UiCalls } from '@cloudcraft/ui-spec';
import type { CodePlace } from '../repo/find-code-repo.ts';
import { parseToolJson } from './triage-check.ts';

export const LIST_PLACES_TOOL = 'list_code_places';
export const SEARCH_CODE_TOOL = 'search_code';
export const READ_CODE_TOOL = 'read_code';
export const SUBMIT_PLACE_TOOL = 'submit_place';
export const SUBMIT_SAME_TOOL = 'submit_same';
export const VIEW_ATTACHMENT_TOOL = 'view_attachment';
/** view_attachment 真的把图给了模型时返回的开头 */
export const PICTURE_SHOWN = 'The picture follows.';

/** 太短的词哪里都有，不能当依据：拉丁字母至少 4 个，有汉字的至少 2 个 */
const longEnough = (s: string) => (/[^ -~\s]/.test(s) ? s.length >= 2 : s.length >= 4);

export interface SubmittedEvidence {
  kind: 'code' | 'lesson' | 'similar';
  place: string;
  path?: string;
  line?: number;
  quote?: string;
  from?: 'report' | 'picture' | 'guess';
  ref?: string;
}

/** 这一回合搜过的一次（search_code 的返回） */
export interface SearchMade {
  place: string;
  query: string;
  looked: boolean;
  items: { path: string; line: number; text: string }[];
}

export function searchesOf(calls: UiCalls): SearchMade[] {
  const out: SearchMade[] = [];
  for (const c of calls.values()) {
    if (!c.ok || c.tool !== SEARCH_CODE_TOOL) continue;
    const j = parseToolJson(c.text);
    if (typeof j?.place !== 'string' || typeof j.query !== 'string') continue;
    out.push({
      place: j.place,
      query: j.query,
      looked: j.looked === true,
      items: Array.isArray(j.items) ? (j.items as SearchMade['items']) : [],
    });
  }
  return out;
}

export const sawPicture = (calls: UiCalls) =>
  [...calls.values()].some(
    (c) => c.ok && c.tool === VIEW_ATTACHMENT_TOOL && c.text.includes(PICTURE_SHOWN),
  );

export interface EvidenceFacts {
  /** 本人能建单的地方 */
  places: ReadonlyMap<string, CodePlace>;
  /** 报告里人写的全部文字 */
  report: string;
  /** 这一回合看过截图 */
  sawPicture: boolean;
  searches: SearchMade[];
  /** 对得上这份报告的、说代码在哪的条目 → 指向的项目和那句话 */
  lessons: ReadonlyMap<string, { projectId: string | null; text: string }>;
  /** 这一回合查到的相似单里审核通过过的：编号（内部编号或单号）→ 那张单 */
  similar: ReadonlyMap<string, { ticketId: string; no: string; title: string; projectId: string }>;
}

/** 代码依据还要去读的那一行 */
export interface LineToRead {
  place: CodePlace;
  path: string;
  line: number;
  quote: string;
  from: 'report' | 'picture';
}

/** 代码依据里不用读代码就能判掉的先判掉；剩下的才去读那一行 */
export function linesToRead(evidence: readonly SubmittedEvidence[], f: EvidenceFacts) {
  const out: LineToRead[] = [];
  for (const e of evidence) {
    if (e.kind !== 'code' || e.from === 'guess') continue;
    const place = f.places.get(e.place);
    const quote = e.quote?.trim() ?? '';
    if (!place || !e.path || !e.line || !longEnough(quote)) continue;
    // 报告里逐字有的就是报告里的；没有的只能是从看过的截图上读到的
    const from = f.report.includes(quote)
      ? ('report' as const)
      : e.from === 'picture' && f.sawPicture
        ? ('picture' as const)
        : null;
    if (from) out.push({ place, path: e.path, line: e.line, quote, from });
  }
  return out;
}

export type CheckedEvidence = RequestEvidence;

export interface LineFound {
  line: number;
  text: string;
}

/** 这一回合的搜索已经搜到过这一行的不用再读；行号差几行的以搜到的为准 */
export function lineSeen(l: LineToRead, searches: readonly SearchMade[]): LineFound | null {
  for (const s of searches)
    if (s.place === l.place.place)
      for (const i of s.items)
        if (i.path === l.path && Math.abs(i.line - l.line) <= 3 && i.text.includes(l.quote))
          return i;
  return null;
}

/** `read` 是那一行现在的字；空是没有这个文件、没有这一行或这会儿读不到。对上了的「记住的」AI 没提也算 */
export function checkedEvidence(
  evidence: readonly SubmittedEvidence[],
  f: EvidenceFacts,
  read: ReadonlyMap<LineToRead, LineFound | null>,
): CheckedEvidence[] {
  const out: CheckedEvidence[] = [];
  for (const [l, at] of read)
    if (at?.text.includes(l.quote))
      out.push({
        kind: 'code',
        project_id: l.place.projectId,
        repo: l.place.repoPath,
        path: l.path,
        line: at.line,
        text: at.text.trim().slice(0, 200),
        quote: l.quote,
        from: l.from,
      });
  const seen = new Set<string>();
  for (const e of evidence) {
    const place = f.places.get(e.place);
    if (!place || !e.ref || seen.has(e.ref)) continue;
    if (e.kind === 'similar') {
      const t = f.similar.get(e.ref);
      if (t?.projectId !== place.projectId) continue;
      if (out.some((x) => x.kind === 'similar' && x.ref === t.ticketId)) continue;
      out.push({ kind: 'similar', project_id: place.projectId, ref: t.ticketId, label: t.no });
      seen.add(e.ref);
    }
  }
  const known = new Set([...f.places.values()].map((p) => p.projectId));
  for (const [ref, l] of f.lessons)
    if (l.projectId && known.has(l.projectId))
      out.push({ kind: 'lesson', project_id: l.projectId, ref, label: l.text });
  return out;
}

/** 从高到低：记住的 > 只有这一处有的代码 > 两张以上相似单 > 几处都有的代码 > 一张相似单 */
const RANK = { lesson: 5, only_code: 4, similars: 3, code: 2, similar: 1 } as const;
/** 前三种写「在考勤」，后两种写「先按考勤修了」 */
const SURE_FROM = RANK.similars;

export interface RankedPlace {
  projectId: string;
  rank: number;
  sure: boolean;
  evidence: CheckedEvidence[];
}

/** 核对过的依据按项目去重、排先后；`recent` 是最近处理过单的在前的项目 */
export function rankPlaces(
  evidence: readonly CheckedEvidence[],
  searches: readonly SearchMade[],
  places: ReadonlyMap<string, CodePlace>,
  recent: readonly string[],
): RankedPlace[] {
  /** 有这段字的项目：核对过的依据和搜到的都算，搜到两处就不是「只有这一处」 */
  const having = (quote: string) =>
    new Set([
      ...evidence.flatMap((e) => (e.kind === 'code' && e.quote === quote ? [e.project_id] : [])),
      ...searches.flatMap((s) => {
        const p = places.get(s.place);
        return p && s.items.some((i) => i.text.includes(quote)) ? [p.projectId] : [];
      }),
    ]);
  const remote = new Set([...places.values()].flatMap((p) => (p.remote ? [p.projectId] : [])));
  const at = (id: string) => {
    const i = recent.indexOf(id);
    return i < 0 ? recent.length : i;
  };
  return [...new Set(evidence.map((e) => e.project_id))]
    .map((projectId): RankedPlace => {
      const own = evidence.filter((e) => e.project_id === projectId);
      const code = own.filter((e) => e.kind === 'code');
      const similar = own.filter((e) => e.kind === 'similar').length;
      const rank = own.some((e) => e.kind === 'lesson')
        ? RANK.lesson
        : code.some((e) => having(e.quote!).size === 1)
          ? RANK.only_code
          : similar > 1
            ? RANK.similars
            : code.length
              ? RANK.code
              : RANK.similar;
      return { projectId, rank, sure: rank >= SURE_FROM, evidence: own };
    })
    .sort(
      (a, b) =>
        b.rank - a.rank ||
        // 一样像的，先去已经接进来的
        Number(remote.has(a.projectId)) - Number(remote.has(b.projectId)) ||
        at(a.projectId) - at(b.projectId),
    );
}

/** 没有依据时拿来问人的：AI 说像的、搜到过东西的、有相似单的；最多 `max` 个 */
export function candidatesOf(
  others: readonly { place: string; why: string }[],
  f: Pick<EvidenceFacts, 'places' | 'searches' | 'similar'>,
  why: { found: (words: string) => string; similar: (no: string) => string },
  max = 3,
): RequestCandidate[] {
  const out = new Map<string, string>();
  const add = (id: string | undefined, reason: string) => {
    if (id && !out.has(id) && out.size < max) out.set(id, reason.slice(0, 80));
  };
  for (const o of others) add(f.places.get(o.place)?.projectId, o.why);
  for (const s of f.searches)
    if (s.items.length) add(f.places.get(s.place)?.projectId, why.found(s.query));
  for (const t of f.similar.values()) add(t.projectId, why.similar(t.no));
  return [...out].map(([project_id, reason]) => ({ project_id, why: reason }));
}
