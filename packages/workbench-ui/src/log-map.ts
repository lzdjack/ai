// What the pages say of the AI's looks into the server logs (docs/06 §16.23.1; 01 §10.25). Nothing there,
// not all of it read, and nobody looked are three different things: only the first may say 没找到.
import type { LogEntry, LogLastLookup, LogLookup } from '@cloudcraft/core-protocol';
import type { Translate } from '@cloudcraft/ui-kit';

const two = (n: number) => String(n).padStart(2, '0');
export const hourMinute = (d: Date) => `${two(d.getHours())}:${two(d.getMinutes())}`;

/** 今天, 昨天, 12-20 */
export function dayWord(d: Date, t: Translate, now = new Date()) {
  const day = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diff = Math.round((day(now) - day(d)) / 86_400_000);
  if (diff === 0) return t('logs.day.today');
  if (diff === 1) return t('logs.day.yesterday');
  return `${two(d.getMonth() + 1)}-${two(d.getDate())}`;
}

/** 今天 14:03 */
export const logTime = (iso: string, t: Translate, now = new Date()) => {
  const d = new Date(iso);
  return t('logs.at', { day: dayWord(d, t, now), hm: hourMinute(d) });
};

/** 今天 13:50～14:10; the day is said again only where the span goes into another one */
export function logSpan(from: string | null, to: string | null, t: Translate, now = new Date()) {
  if (!from || !to) return '';
  const [a, b] = [new Date(from), new Date(to)];
  const same = a.toDateString() === b.toDateString();
  return t('logs.span', {
    from: logTime(from, t, now),
    to: same ? hourMinute(b) : logTime(to, t, now),
  });
}

type Outcome = LogLookup['outcome'];
/** somebody did look, whatever was there */
export const looked = (o: Outcome) => o === 'found' || o === 'none';

/** Windows 笔记本没连上: why nobody looked */
export const whyNot = (x: { outcome: Outcome; place: string | null }, t: Translate) =>
  t(`logs.why.${x.outcome}`, { place: x.place || t('logs.somewhere') });

/** 找到 3 条, 只看了最近 100 条, 没找到, or that it was not read to the end */
export const foundText = (x: Pick<LogLookup, 'outcome' | 'found' | 'truncated'>, t: Translate) =>
  x.outcome === 'found'
    ? t(x.truncated ? 'logs.found_latest' : 'logs.found', { n: x.found })
    : t(x.truncated ? 'logs.none_unfinished' : 'logs.none');

/** the same at the end of a row: 3 条, 没找到, 没搜完, 没查成 */
export const foundShort = (x: Pick<LogLookup, 'outcome' | 'found' | 'truncated'>, t: Translate) =>
  x.outcome === 'found'
    ? t('logs.n', { n: x.found })
    : !looked(x.outcome)
      ? t('logs.not_looked')
      : t(x.truncated ? 'logs.unfinished' : 'logs.none');

/** 今天 14:03 查过，找到 3 条: the last look into one log, on its own row */
export function lastLookText(
  x: LogLastLookup,
  place: string,
  unfinished: boolean,
  t: Translate,
  now = new Date(),
) {
  const at = logTime(x.at, t, now);
  if (!looked(x.outcome))
    return t('logs.last.not_looked', { at, why: whyNot({ outcome: x.outcome, place }, t) });
  return t('logs.last.looked', {
    at,
    what: foundText({ outcome: x.outcome, found: x.found, truncated: unfinished }, t),
  });
}

/** One look as its line in the conversation: what was looked for (or that nobody looked), and where. */
export function lookupVM(x: LogLookup, t: Translate, now = new Date()) {
  if (!looked(x.outcome))
    return {
      title: t('logs.not_looked_why', {
        why: whyNot({ outcome: x.outcome, place: x.place_name }, t),
      }),
      meta: t('logs.go_on'),
      raw: false,
    };
  return {
    title: t('logs.searched', { query: x.query }),
    meta: [
      x.source_name,
      x.environment_name,
      logSpan(x.time_from, x.time_to, t, now),
      foundText(x, t),
    ]
      .filter(Boolean)
      .join(t('rt.dot')),
    raw: x.can_see_raw && x.found > 0,
  };
}

/** What the rail of a ticket says of them: the words looked for, once each; null: nobody ever did. */
export function lookupRail(all: LogLookup[], t: Translate, now = new Date()) {
  if (!all.length) return null;
  const sorted = [...all].sort((a, b) => a.at.localeCompare(b.at));
  const byWords = new Map<string, LogLookup>();
  for (const x of sorted) byWords.set(x.query, x);
  const hit = sorted.findLast((x) => x.outcome === 'found');
  return {
    /** 测试环境日志 · 今天 14:01: the log something was last found in, and when it was written */
    from: hit
      ? [
          t('logs.of_env', { env: hit.environment_name }),
          ...(hit.first_at ? [logTime(hit.first_at, t, now)] : []),
        ].join(t('rt.dot'))
      : null,
    words: [...byWords.values()].map((x) => ({ query: x.query, result: foundShort(x, t) })),
  };
}

/** 没看到服务器日志：Windows 笔记本没连上: the round looked, and nobody ever got to look */
export function noLogs(xs: LogLookup[], t: Translate) {
  const last = xs.at(-1);
  if (!last || xs.some((x) => looked(x.outcome))) return null;
  return t('logs.never_looked', {
    why: whyNot({ outcome: last.outcome, place: last.place_name }, t),
  });
}

/** PatchService.java:88 of what the AI wrote; it names the place in its words and nowhere else */
export const codePlace = (text: string) => /[\w$.-]+\.[A-Za-z]\w*:\d+/.exec(text)?.[0] ?? null;

const STAMP =
  /^\[?(?:\d{4}[-/]\d\d[-/]\d\d[T ])?\d\d:\d\d:\d\d(?:[.,]\d+)?(?: ?(?:Z|[+-]\d\d:?\d\d))?\]?\s+/;
const LEVEL = /^\[?(FATAL|ERROR|SEVERE|CRITICAL|WARN(?:ING)?|INFO|DEBUG|TRACE)\]?(?=\s|$)/;

/** A record as it is shown: its time, its level, the rest of its first line, and the lines under it. */
export function entryParts(x: LogEntry) {
  const [first = '', ...more] = x.text.split('\n');
  const at = x.at ? new Date(x.at) : null;
  const rest = at ? first.replace(STAMP, '') : first;
  const level = LEVEL.exec(rest);
  return {
    at: at ? `${hourMinute(at)}:${two(at.getSeconds())}` : null,
    level: level?.[1] ?? null,
    tone: /^(FATAL|ERROR|SEVERE|CRITICAL)$/.test(level?.[1] ?? '')
      ? ('red' as const)
      : level?.[1]?.startsWith('WARN')
        ? ('orange' as const)
        : null,
    text: level ? rest.slice(level[0].length).trimStart() : rest,
    more: more.filter((l) => l.trim()),
  };
}
