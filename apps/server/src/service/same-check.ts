// Whether two reports are the same problem, as far as the system can tell by itself (docs/06 §16.22 第 7～9
// 条). The AI's word alone puts nothing together: there must be something here that both have and hardly
// anyone else has. How sure the AI says it is counts for nothing.
import type { IntakeItem, RequestEvidence, SameEvidence } from '@cloudcraft/core-protocol';
import type { SameCandidate, OtherTicket } from '../repo/same-repo.ts';
import { codeIn, wordsIn } from '../repo/same-repo.ts';

const HAN_MIN = 6;
const LATIN_MIN = 12;
/** what this many other tickets have too is no evidence */
const COMMON = 3;
export const NEAR_LINES = 3;
/** a report may be a whole log */
const TEXT_MAX = 20_000;

const HAN = /\p{Script=Han}/u;
const LETTER = /[\p{L}\p{N}]/u;
const isLatin = (c: string) => /[a-z0-9]/.test(c);

/** Without spaces, punctuation and case; `at` is where each character stood. */
export function plain(s: string): { text: string; at: number[] } {
  let text = '';
  const at: number[] = [];
  for (let i = 0; i < Math.min(s.length, TEXT_MAX); i++) {
    const c = s[i]!.toLowerCase();
    if (c.length !== 1 || !LETTER.test(c)) continue;
    text += c;
    at.push(i);
  }
  return { text, at };
}

/** Long enough to be the same words: six Chinese characters, or twelve letters and digits, in a row. */
function telling(s: string): boolean {
  let han = 0;
  let latin = 0;
  for (const c of s) {
    han = HAN.test(c) ? han + 1 : 0;
    latin = isLatin(c) ? latin + 1 : 0;
    if (han >= HAN_MIN || latin >= LATIN_MIN) return true;
  }
  return false;
}

/** The stretches of `a` that stand in `b` word for word, as `a` has them, the longest first. */
export function commonWords(a: string, b: string): string[] {
  const [x, y] = [plain(a), plain(b)];
  const starts = new Map<string, number[]>();
  for (let j = 0; j + HAN_MIN <= y.text.length; j++) {
    const k = y.text.slice(j, j + HAN_MIN);
    const known = starts.get(k);
    if (!known) starts.set(k, [j]);
    // a text of one repeated line would be compared with itself over and over
    else if (known.length < 50) known.push(j);
  }
  const runs = new Map<string, string>();
  for (let i = 0; i + HAN_MIN <= x.text.length;) {
    let best = 0;
    for (const j of starts.get(x.text.slice(i, i + HAN_MIN)) ?? []) {
      let n = HAN_MIN;
      while (i + n < x.text.length && x.text[i + n] === y.text[j + n]) n++;
      best = Math.max(best, n);
    }
    if (best) {
      const run = x.text.slice(i, i + best);
      if (telling(run)) runs.set(run, a.slice(x.at[i], x.at[i + best - 1]! + 1));
    }
    i += best || 1;
  }
  return [...runs].sort((p, q) => q[0].length - p[0].length).map(([, shown]) => shown);
}

const escaped = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The ticket's number, a report's number on its platform, or a link to one of them, as a word of its own. */
export function namesTicket(text: string, c: SameCandidate): string | null {
  const names = [
    c.ticket.seqNo === null ? null : `M-${c.ticket.seqNo}`,
    c.ticket.id,
    ...c.reports.flatMap((r) => {
      const item = r.item as IntakeItem | null;
      return item ? [item.key, item.url] : [];
    }),
  ];
  for (const n of names) {
    // a bare 「3」 of an issue list names nothing
    if (!n || n.length < 3) continue;
    const m = new RegExp(`(?<![a-z0-9-])${escaped(n)}(?![a-z0-9-])`, 'iu').exec(text);
    if (m) return m[0];
  }
  return null;
}

const sameSpot = (a: RequestEvidence, b: RequestEvidence) =>
  a.repo === b.repo && a.path === b.path && Math.abs(a.line! - b.line!) <= NEAR_LINES;

export interface Mine {
  text: string;
  /** words the AI read in a picture it opened */
  inPicture?: string;
  /** what is in its pictures */
  pictures: string[];
  /** where the search found its words, checked */
  code: RequestEvidence[];
}

/** What both have; of the same kind the most telling one. `others` is read only when there is something. */
export async function sameEvidence(
  mine: Mine,
  c: SameCandidate,
  theirPictures: { sha256: string; name: string }[],
  others: () => Promise<OtherTicket[]>,
): Promise<SameEvidence[]> {
  const out: SameEvidence[] = [];
  const named = namesTicket(mine.text, c);
  if (named) out.push({ kind: 'named', text: named });

  const pictures = theirPictures.filter((p) => mine.pictures.includes(p.sha256));
  const theirs = c.reports.flatMap(wordsIn).join('\n');
  const words = [
    ...commonWords(mine.text, theirs),
    ...(mine.inPicture ? commonWords(mine.inPicture, theirs) : []),
  ];
  const code = mine.code.filter((e) =>
    c.reports.some((r) => codeIn(r).some((x) => sameSpot(e, x))),
  );
  if (!pictures.length && !words.length && !code.length) return out;

  const rest = await others();
  const rare = (has: (o: OtherTicket) => boolean) => rest.filter(has).length < COMMON;
  const picture = pictures.find((p) => rare((o) => o.pictures.has(p.sha256)));
  if (picture) out.push({ kind: 'picture', text: picture.name });
  if (words.length) {
    const said = rest.map((o) => plain(o.words).text);
    const word = words.find((w) => {
      const p = plain(w).text;
      return said.filter((s) => s.includes(p)).length < COMMON;
    });
    if (word) out.push({ kind: 'words', text: word.slice(0, 200) });
  }
  const spot = code.find((e) => rare((o) => o.code.some((x) => sameSpot(e, x))));
  if (spot)
    out.push({
      kind: 'code',
      path: spot.path!,
      line: spot.line!,
      ...(spot.text ? { text: spot.text } : {}),
    });
  return out;
}
