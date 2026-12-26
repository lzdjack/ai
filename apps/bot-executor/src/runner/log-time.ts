// When a line of a log was written (docs/06 §16.23.1 第 12 条): ISO 8601, `2026-10-10 13:55:36[.,123]`,
// `2026/10/10 13:55:36`, the access logs' `10/Oct/2026:13:55:36 +0800`, and the time field of a line that is
// JSON. A time without an offset is one of the log's timezone, or this computer's.

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const PLAIN =
  /(?:^|[^\d])(\d{4})([-/])(\d{2})\2(\d{2})[T ](\d{2}):(\d{2}):(\d{2})(?:[.,](\d{1,9}))?(?: ?(Z|[+-]\d{2}:?\d{2})(?!\d))?/;
const ACCESS = /\[(\d{2})\/([A-Za-z]{3})\/(\d{4}):(\d{2}):(\d{2}):(\d{2})(?: ([+-]\d{4}))?\]/;
const FIELDS = ['@timestamp', 'timestamp', 'time', 'ts'];
/** how far into a line its own time is looked for: a line of a stack may name another further on */
const HEAD = 100;
/** an access log says who asked before it says when */
const ACCESS_HEAD = 400;

const EARLIEST = Date.UTC(2000, 0, 1);
const LATEST = Date.UTC(2100, 0, 1);
const sane = (ms: number) => (ms >= EARLIEST && ms < LATEST ? ms : null);

/** The time a line starts with, in milliseconds; null: it says none, so it belongs to the line above. */
export type TimeOf = (line: string) => number | null;

export function timeReader(timezone: string | null): TimeOf {
  const zone = timezone
    ? new Intl.DateTimeFormat('en-US', { timeZone: timezone, timeZoneName: 'longOffset' })
    : null;
  /** minutes east of UTC, by the hour: asking for each line is slow */
  const offsets = new Map<number, number>();
  const offsetAt = (ms: number): number => {
    const hour = Math.floor(ms / 3_600_000);
    let v = offsets.get(hour);
    if (v === undefined) {
      const name = zone!.formatToParts(ms).find((p) => p.type === 'timeZoneName')?.value ?? '';
      const m = /([+-])(\d{2}):(\d{2})/.exec(name);
      v = m ? (m[1] === '-' ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3])) : 0;
      if (offsets.size > 5000) offsets.clear();
      offsets.set(hour, v);
    }
    return v;
  };
  const local = (y: number, mo: number, d: number, h: number, mi: number, s: number, f: number) => {
    if (!zone) return new Date(y, mo, d, h, mi, s, f).getTime();
    const utc = Date.UTC(y, mo, d, h, mi, s, f);
    // the offset an hour or so off could be the one before a clock change
    return utc - offsetAt(utc - offsetAt(utc) * 60_000) * 60_000;
  };
  const at = (n: number[], frac: string | undefined, offset: string | undefined) => {
    const [y, mo, d, h, mi, s] = n as [number, number, number, number, number, number];
    if (mo < 0 || mo > 11 || d < 1 || d > 31 || h > 23 || mi > 59 || s > 60) return null;
    const f = frac ? Math.floor(Number(`0.${frac}`) * 1000) : 0;
    if (!offset) return sane(local(y, mo, d, h, mi, s, f));
    const o = /([+-])(\d{2}):?(\d{2})/.exec(offset);
    const east = o ? (o[1] === '-' ? -1 : 1) * (Number(o[2]) * 60 + Number(o[3])) : 0;
    return sane(Date.UTC(y, mo, d, h, mi, s, f) - east * 60_000);
  };
  const written = (text: string): number | null => {
    const m = PLAIN.exec(text.slice(0, HEAD));
    if (m)
      return at(
        [+m[1]!, +m[3]! - 1, +m[4]!, +m[5]!, +m[6]!, +m[7]!],
        m[8],
        m[9] === undefined ? undefined : m[9],
      );
    const a = ACCESS.exec(text.slice(0, ACCESS_HEAD));
    return a
      ? at(
          [+a[3]!, MONTHS.indexOf(a[2]!.toLowerCase()), +a[1]!, +a[4]!, +a[5]!, +a[6]!],
          undefined,
          a[7],
        )
      : null;
  };
  const field = (line: string): number | null => {
    let j: Record<string, unknown>;
    try {
      j = JSON.parse(line) as Record<string, unknown>;
    } catch {
      return null;
    }
    for (const k of FIELDS) {
      const v = j[k];
      const n =
        typeof v === 'number' ? v : typeof v === 'string' && /^\d+(\.\d+)?$/.test(v) ? +v : 0;
      const t = n ? sane(n > 1e11 ? n : n * 1000) : typeof v === 'string' ? written(v) : null;
      if (t !== null) return Math.floor(t);
    }
    return null;
  };
  return (line) => {
    const c = line[0];
    // a record starts at the margin; what is set in belongs to the one above
    if (!c || c === ' ' || c === '\t') return null;
    return (c === '{' ? field(line) : null) ?? (c === '{' ? null : written(line));
  };
}
