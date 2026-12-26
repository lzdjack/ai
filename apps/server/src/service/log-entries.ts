// The records of a log as the AI reads them, and back (docs/06 §16.23.1 第 17、23 条): what a person is
// shown later is taken from what the AI was given, so the two are written and read here together. A line of a
// log that looks like the line above a record gets one more space, and loses it again.
import type { LogEntry } from '@cloudcraft/core-protocol';
import { fence } from './ticket-material.ts';

const HEAD = /^#(\d+) (\S+)$/;
const LIKE_HEAD = /^( *#\d+ )/;
const OPEN = '<material ref="server log">';
const CLOSE = '</material>';

const block = (e: LogEntry, i: number) =>
  `#${i + 1} ${e.at ?? '-'}\n${fence(e.text)
    .split('\n')
    .map((l) => l.replace(LIKE_HEAD, ' $1'))
    .join('\n')}`;

/** As many of the newest as fit in `chars`; at least one. */
export function writeEntries(items: LogEntry[], chars: number): { text: string; given: number } {
  const out: string[] = [];
  let size = 0;
  for (const [i, e] of items.entries()) {
    const b = block(e, i);
    size += b.length + 1;
    if (i && size > chars) break;
    out.push(b);
  }
  return { text: [OPEN, ...out, CLOSE].join('\n'), given: out.length };
}

/** Text of the outside put where records go: what a service said about itself. */
export const quoted = (text: string) => [OPEN, fence(text), CLOSE].join('\n');

export function readEntries(text: string): LogEntry[] {
  const from = text.indexOf(`${OPEN}\n`);
  const to = text.lastIndexOf(`\n${CLOSE}`);
  if (from < 0 || to < from) return [];
  const out: { at: string | null; lines: string[] }[] = [];
  for (const line of text.slice(from + OPEN.length + 1, to).split('\n')) {
    const [, no, at] = HEAD.exec(line) ?? [];
    if (Number(no) === out.length + 1) out.push({ at: at === '-' ? null : at!, lines: [] });
    else out.at(-1)?.lines.push(line.replace(/^ ( *#\d+ )/, '$1'));
  }
  return out.map((e) => ({ at: e.at, text: e.lines.join('\n') }));
}
