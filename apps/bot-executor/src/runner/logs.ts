// Log files on this executor's computer (docs/06 §16.23.1 第 7～13 条): `/check` says what is at each
// location, `/search` finds the records that contain some words. Read here by this process, stream by
// stream: no other program is started, no command is put together, and the words are looked for byte by
// byte as they are written, never as a pattern. Only folders somebody at this computer allowed
// (log-roots.ts) are read, whatever the server asks for.
import fs, { type FileHandle } from 'node:fs/promises';
import { constants, createReadStream } from 'node:fs';
import path from 'node:path';
import type { Readable } from 'node:stream';
import { createGunzip } from 'node:zlib';
import {
  cutLog,
  type LogEntry,
  type LogPathProblem,
  maskedHit,
  maskLog,
  type RunnerLogCheck,
  type RunnerLogFound,
  RunnerLogPlace,
  RunnerLogSearch,
} from '@cloudcraft/core-protocol';
import Value from 'typebox/value';
import { realOf, within } from './log-roots.ts';
import { timeReader, type TimeOf } from './log-time.ts';

/** a search and what it waits for, together */
export const LOG_WAIT_MS = 20_000;
const AT_ONCE = 2;
const MAX_FILES = 200;
const MAX_LINES = 60;
/** read at once; what a record may reach beyond it on either side */
const BLOCK = 1024 * 1024;
const REACH = 64 * 1024;
/** all the records of one answer together: more than the AI is ever given */
const MAX_CHARS = 200_000;
/** in a file larger than this the time span is looked for first, by halves */
const SEEK_FROM = 32 * 1024 * 1024;

export interface LogReaderOptions {
  /** the folders allowed now, as real paths; asked for every call */
  roots(): string[];
  /** never read, allowed or not: the executor's own directories */
  never: string[];
  /** a search stops after reading this much */
  maxBytes: number;
  /** a search stops after this long, waiting for its turn included */
  waitMs: number;
}

interface LogFile {
  real: string;
  size: number;
  mtime: number;
}
interface Found {
  problem: LogPathProblem | null;
  files: LogFile[];
}

const codeOf = (e: unknown) => (e as NodeJS.ErrnoException | null)?.code;

class Late extends Error {}

export function logReader(o: LogReaderOptions) {
  const never = o.never.map(realOf);
  let busy = 0;
  const waiting: (() => void)[] = [];

  /** One of the two places; those waiting go in the order they came. */
  async function turn<T>(signal: AbortSignal, fn: () => Promise<T>): Promise<T> {
    if (busy >= AT_ONCE)
      await new Promise<void>((resolve, reject) => {
        const go = () => {
          signal.removeEventListener('abort', leave);
          resolve();
        };
        const leave = () => {
          waiting.splice(waiting.indexOf(go), 1);
          reject(new Late());
        };
        waiting.push(go);
        signal.addEventListener('abort', leave, { once: true });
      });
    else busy++;
    try {
      return await fn();
    } finally {
      const next = waiting.shift();
      if (next) next();
      else busy--;
    }
  }

  const allowed = (real: string, roots: string[]) =>
    roots.some((r) => within(real, r)) && !never.some((n) => within(real, n));

  /**
   * The files at a location, newest first; every one of them is, by its real path, in an allowed folder.
   * Late when its time ran out: a folder may hold very many.
   */
  async function filesAt(pattern: string, roots: string[], signal: AbortSignal): Promise<Found> {
    const none = (problem: LogPathProblem): Found => ({ problem, files: [] });
    const parts = pattern.split(/[\\/]/);
    const name = path.basename(pattern);
    const folder = path.dirname(pattern);
    if (
      !path.isAbsolute(pattern) ||
      pattern.includes('\0') ||
      parts.includes('..') ||
      !name ||
      /[\\/]$/.test(pattern) ||
      folder.includes('*')
    )
      return none('path_invalid');
    let dir: string;
    try {
      dir = await fs.realpath(folder);
    } catch (e) {
      // what is there is said only of allowed folders; of the rest, that they are not allowed
      if (!allowed(await nearest(folder), roots)) return none('path_not_allowed');
      return none(codeOf(e) === 'EACCES' ? 'not_readable' : 'no_files');
    }
    if (!allowed(dir, roots)) return none('path_not_allowed');
    let names: string[];
    try {
      names = (await fs.readdir(dir)).filter((n) => matches(n, name));
    } catch (e) {
      return none(codeOf(e) === 'EACCES' ? 'not_readable' : 'no_files');
    }
    const files: LogFile[] = [];
    let outside = false;
    let shut = false;
    for (const n of names) {
      if (signal.aborted) throw new Late();
      try {
        const real = await fs.realpath(path.join(dir, n));
        if (!allowed(real, roots)) {
          outside = true;
          continue;
        }
        const s = await fs.stat(real);
        if (s.isFile()) files.push({ real, size: s.size, mtime: s.mtimeMs });
      } catch (e) {
        if (codeOf(e) === 'EACCES') shut = true;
      }
    }
    if (!files.length)
      return none(outside ? 'path_not_allowed' : shut ? 'not_readable' : 'no_files');
    return { problem: null, files: files.sort((a, b) => b.mtime - a.mtime) };
  }

  /**
   * Opened without following a link, then looked at again as what was opened: a file swapped for a link,
   * or a folder above it, between the two is not read.
   */
  async function open(file: LogFile, roots: string[]) {
    const h = await fs.open(
      file.real,
      // not on Windows; a pipe put in its place would keep the open waiting
      constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0),
    );
    try {
      const s = await h.stat();
      const real =
        process.platform === 'linux'
          ? await fs.readlink(`/proc/self/fd/${h.fd}`)
          : await fs.realpath(file.real);
      const now = await fs.stat(real);
      if (!s.isFile() || !allowed(real, roots) || now.ino !== s.ino || now.dev !== s.dev)
        throw Object.assign(new Error('this file is not the one allowed'), { code: 'EACCES' });
      return { h, size: s.size };
    } catch (e) {
      await h.close();
      throw e;
    }
  }

  async function check(a: RunnerLogPlace, signal: AbortSignal): Promise<RunnerLogCheck> {
    const roots = o.roots();
    const timeOf = timeReader(a.timezone);
    const at: Found[] = [];
    for (const p of a.paths) at.push(await filesAt(p, roots, signal));
    let last: { at: number | null; text: string } | null = null;
    const newest = at
      .flatMap((x, i) => x.files.map((f) => ({ f, i })))
      .sort((x, y) => y.f.mtime - x.f.mtime);
    const read = new Set<number>();
    for (const { f, i } of newest.slice(0, MAX_FILES)) {
      // each location is opened once at least: whether it can be read is what is being asked
      if (last && read.has(i)) continue;
      if (signal.aborted) throw new Late();
      try {
        const { h, size } = await open(f, roots);
        try {
          read.add(i);
          last ??= await lastRecord(h, f, size, timeOf, signal);
        } finally {
          await h.close();
        }
      } catch {
        if (!read.has(i)) at[i]!.problem ??= 'not_readable';
      }
    }
    if (signal.aborted) throw new Late();
    for (const i of read) at[i]!.problem = null;
    return {
      paths: at.map((x, i) => ({
        path: a.paths[i]!,
        files: x.files.length,
        latest_at: x.files[0] ? new Date(x.files[0].mtime).toISOString() : null,
        problem: x.problem,
      })),
      last: last
        ? {
            at: last.at === null ? null : new Date(last.at).toISOString(),
            text: cutLog(maskLog(last.text, a.mask_fields)),
          }
        : null,
      timed: last?.at != null,
    };
  }

  async function lastRecord(
    h: FileHandle,
    f: LogFile,
    size: number,
    timeOf: TimeOf,
    signal: AbortSignal,
  ): Promise<{ at: number | null; text: string } | null> {
    let buf: Buffer;
    if (isGzip(f)) {
      buf = Buffer.alloc(0);
      let left = o.maxBytes;
      for await (const c of unzipped(h)) {
        buf = Buffer.concat([buf, c]).subarray(-REACH);
        if ((left -= c.length) <= 0 || signal.aborted) break;
      }
    } else buf = await slice(h, Math.max(0, size - REACH), size);
    let end = buf.length;
    while (end > 0 && (buf[end - 1] === 10 || buf[end - 1] === 13 || buf[end - 1] === 32)) end--;
    if (!end) return null;
    const r = recordAt(buf, end - 1, timeOf, new Walked());
    const text = buf.toString('utf8', r.from, Math.min(r.to, end));
    return text.trim() ? { at: r.at, text } : null;
  }

  async function search(a: RunnerLogSearch, signal: AbortSignal): Promise<RunnerLogFound> {
    const roots = o.roots();
    const timeOf = timeReader(a.timezone);
    const from = a.from ? Date.parse(a.from) : null;
    const to = a.to ? Date.parse(a.to) : null;
    const query = Buffer.from(a.query);
    const at: Found[] = [];
    for (const p of a.paths) at.push(await filesAt(p, roots, signal));
    const all = [...new Map(at.flatMap((x) => x.files).map((f) => [f.real, f])).values()].sort(
      (x, y) => y.mtime - x.mtime,
    );
    if (!all.length) return { problem: at.find((x) => x.problem)!.problem! };

    // nothing written since `from`: nothing of that time in it
    const files = all.filter((f) => from === null || f.mtime >= from);
    let truncated = files.length > MAX_FILES;
    let left = o.maxBytes;
    let opened = 0;
    const found: { key: number; at: number | null; text: string }[] = [];
    const inSpan = (r: Raw) =>
      r.at === null || ((from === null || r.at >= from) && (to === null || r.at <= to));
    const sort = () => found.sort((x, y) => y.key - x.key);

    for (const f of files.slice(0, MAX_FILES)) {
      sort();
      if (found.length >= a.limit) {
        // full, and all there is newer than what this file and those after it can hold
        if (f.mtime < found[a.limit - 1]!.key) {
          truncated = true;
          break;
        }
        if (found.length > a.limit) {
          found.length = a.limit;
          truncated = true;
        }
      }
      if (left <= 0 || signal.aborted) {
        truncated = true;
        break;
      }
      let file: Awaited<ReturnType<typeof open>>;
      try {
        file = await open(f, roots);
      } catch {
        continue;
      }
      opened++;
      try {
        let mine = 0;
        /** one record, unless it is of another time or only what is masked of it matched */
        const take = (r: Raw) => {
          if (!inSpan(r)) return;
          const text = maskedHit(r.text, a.query, a.mask_fields);
          if (text === null) return;
          found.push({ key: r.at ?? f.mtime, at: r.at, text: cutLog(text, a.query) });
          mine++;
        };
        if (isGzip(f)) {
          // read from its start: the newest are the last ones kept
          let raws: Raw[] = [];
          for await (const b of forwards(file.h, left)) {
            left -= b.hi - b.lo;
            // those of another time first: they would push out the ones asked for
            raws = raws.concat(hits(b, query, timeOf).filter(inSpan));
            if (raws.length > a.limit * 4) {
              raws = raws.slice(-a.limit * 2);
              truncated = true;
            }
            if (left <= 0 || signal.aborted) {
              truncated = true;
              break;
            }
          }
          for (const r of raws.reverse()) {
            if (mine >= a.limit) {
              truncated = true;
              break;
            }
            take(r);
          }
        } else {
          const span = await spanOf(file.h, file.size, from, to, timeOf);
          const seen = new Set<number>();
          let end = span.to;
          while (end > span.from) {
            if (left <= 0 || signal.aborted || mine >= a.limit) {
              truncated = true;
              break;
            }
            const start = Math.max(span.from, end - Math.min(BLOCK, left));
            const base = Math.max(0, start - REACH);
            const buf = await slice(file.h, base, Math.min(file.size, end + REACH));
            left -= end - start;
            const rs = hits({ buf, base, lo: start - base, hi: end - base }, query, timeOf);
            for (const r of rs.reverse()) {
              if (seen.has(r.start)) continue;
              seen.add(r.start);
              if (mine >= a.limit) {
                truncated = true;
                break;
              }
              take(r);
            }
            end = start;
          }
        }
      } catch {
        // cut short or damaged: what was found in it stays
        truncated = true;
      } finally {
        await file.h.close();
      }
    }
    if (files.length && !opened) {
      // no file was looked in: that is no answer, never that there is nothing
      if (signal.aborted) throw new Late();
      if (!truncated) return { problem: 'not_readable' };
    }
    sort();
    if (found.length > a.limit) truncated = true;
    const items: LogEntry[] = [];
    let chars = 0;
    for (const x of found.slice(0, a.limit)) {
      if ((chars += x.text.length) > MAX_CHARS) {
        truncated = true;
        break;
      }
      items.push({ at: x.at === null ? null : new Date(x.at).toISOString(), text: x.text });
    }
    return { items, truncated };
  }

  /** One call down the tunnel (KERNEL_LOGS); 504: its turn did not come, or it was not done, in time. */
  return async function answer(
    method: string,
    body: Buffer,
  ): Promise<{ status: number; body: object }> {
    let a: unknown;
    try {
      a = JSON.parse(body.toString('utf8'));
    } catch {
      return { status: 400, body: { error: 'not JSON' } };
    }
    const known =
      method === '/check'
        ? Value.Check(RunnerLogPlace, a)
        : method === '/search' && Value.Check(RunnerLogSearch, a);
    if (!known) return { status: 400, body: { error: 'bad request' } };
    const signal = AbortSignal.timeout(o.waitMs);
    try {
      return {
        status: 200,
        body: await turn<object>(signal, () =>
          method === '/check'
            ? check(a as RunnerLogPlace, signal)
            : search(a as RunnerLogSearch, signal),
        ),
      };
    } catch (e) {
      if (e instanceof Late) return { status: 504, body: { error: 'out of time' } };
      return { status: 500, body: { error: codeOf(e) ?? 'failed' } };
    }
  };
}

const isGzip = (f: LogFile) => /\.gz$/i.test(f.real);

/** `*` stands for any characters of the name; everything else for itself. */
function matches(name: string, pattern: string): boolean {
  const parts = pattern.split('*');
  if (parts.length === 1) return name === pattern;
  const first = parts.shift()!;
  const last = parts.pop()!;
  if (!name.startsWith(first)) return false;
  let at = first.length;
  for (const p of parts) {
    const i = name.indexOf(p, at);
    if (i < 0) return false;
    at = i + p.length;
  }
  return name.length - last.length >= at && name.endsWith(last);
}

/** The real path `p` would have: its nearest folder that is there, and the rest as written. */
async function nearest(p: string): Promise<string> {
  const rest: string[] = [];
  for (let at = p; ; at = path.dirname(at)) {
    try {
      return path.join(await fs.realpath(at), ...rest);
    } catch {
      if (path.dirname(at) === at) return p;
      rest.unshift(path.basename(at));
    }
  }
}

async function slice(h: FileHandle, from: number, to: number): Promise<Buffer> {
  const buf = Buffer.alloc(Math.max(0, to - from));
  let n = 0;
  while (n < buf.length) {
    const { bytesRead } = await h.read(buf, n, buf.length - n, from + n);
    if (!bytesRead) break;
    n += bytesRead;
  }
  return buf.subarray(0, n);
}

// ---------- records ----------

/** Part of a file: what is looked through is [lo, hi), the rest is there for records that reach out of it. */
interface Block {
  buf: Buffer;
  /** where buf starts in the file */
  base: number;
  lo: number;
  hi: number;
}
interface Raw {
  /** where it starts in the file */
  start: number;
  at: number | null;
  text: string;
}

const NL = 10;
const lineStart = (buf: Buffer, i: number) => (i <= 0 ? 0 : buf.lastIndexOf(NL, i - 1) + 1);
const lineEnd = (buf: Buffer, i: number) => {
  const e = buf.indexOf(NL, i);
  return e < 0 ? buf.length : e + 1;
};
const lineAt = (buf: Buffer, from: number) =>
  buf.toString('utf8', from, Math.min(lineEnd(buf, from), from + REACH)).trimEnd();

/** The last line looked back from, and what was found there: many hits in a row are not walked back anew. */
class Walked {
  line = -1;
  first = -1;
  lines = 0;
  at: number | null = null;
}

/** The record the byte at `hit` is in. Without a time above it, it is that one line. */
function recordAt(buf: Buffer, hit: number, timeOf: TimeOf, was: Walked) {
  const here = lineStart(buf, hit);
  let line = here;
  let lines = 0;
  let first = -1;
  let at: number | null;
  for (;;) {
    if (line <= was.line) {
      ({ first, at } = was);
      lines += was.lines;
      break;
    }
    at = timeOf(lineAt(buf, line));
    if (at !== null) {
      first = line;
      break;
    }
    if (line === 0 || here - line > REACH) break;
    line = lineStart(buf, line - 1);
    lines++;
  }
  was.line = here;
  was.first = first;
  was.lines = lines;
  was.at = at;
  if (at === null) return { from: here, to: lineEnd(buf, here), at };
  // more lines below one time than a record holds: from the line it was found in
  const from = lines < MAX_LINES ? first : here;
  let to = lineEnd(buf, from);
  for (let n = 1; n < MAX_LINES && to < buf.length && to - from < REACH; n++) {
    if (timeOf(lineAt(buf, to)) !== null) break;
    to = lineEnd(buf, to);
  }
  return { from, to, at };
}

/** The records of a block that contain the words, in the order they stand. */
function hits(b: Block, query: Buffer, timeOf: TimeOf): Raw[] {
  const out: Raw[] = [];
  const was = new Walked();
  let i = b.lo;
  while ((i = b.buf.indexOf(query, i)) >= 0 && i < b.hi) {
    const r = recordAt(b.buf, i, timeOf, was);
    out.push({
      start: b.base + r.from,
      at: r.at,
      text: b.buf.toString('utf8', r.from, r.to).trimEnd(),
    });
    i = Math.max(r.to, i + query.length);
  }
  return out;
}

function unzipped(h: FileHandle): AsyncIterable<Buffer> {
  // the handle is closed by who opened it
  const file = createReadStream('', { fd: h, autoClose: false, start: 0 });
  const gz = createGunzip();
  file.on('error', (e) => gz.destroy(e));
  gz.on('close', () => file.destroy());
  return file.pipe(gz) as Readable;
}

/** A zipped file block by block, from its start; `max`: how much of what is in it is read. */
async function* forwards(h: FileHandle, max: number): AsyncGenerator<Block> {
  let buf: Buffer = Buffer.alloc(0);
  let base = 0;
  let lo = 0;
  let read = 0;
  let parts: Buffer[] = [];
  let size = 0;
  for await (const c of unzipped(h)) {
    parts.push(c);
    size += c.length;
    read += c.length;
    if (size < BLOCK && read < max) continue;
    buf = Buffer.concat([buf, ...parts]);
    parts = [];
    size = 0;
    const hi = buf.length - REACH;
    if (hi > lo) {
      yield { buf, base, lo, hi };
      const keep = Math.max(0, hi - REACH);
      buf = buf.subarray(keep);
      base += keep;
      lo = hi - keep;
    }
    if (read >= max) break;
  }
  buf = Buffer.concat([buf, ...parts]);
  if (buf.length > lo) yield { buf, base, lo, hi: buf.length };
}

/**
 * The part of a large file a time span is in, looked for by halves: its times go up from start to end.
 * All of it when the file is small, has no times, or no span is asked for.
 */
async function spanOf(
  h: FileHandle,
  size: number,
  from: number | null,
  to: number | null,
  timeOf: TimeOf,
): Promise<{ from: number; to: number }> {
  const all = { from: 0, to: size };
  if (size < SEEK_FROM || (from === null && to === null)) return all;
  /** the first time written at or after `pos`; undefined: none within reach */
  const timeFrom = async (pos: number) => {
    const buf = await slice(h, pos, Math.min(size, pos + REACH));
    for (let i = pos === 0 ? 0 : lineEnd(buf, 0); i < buf.length; i = lineEnd(buf, i)) {
      const t = timeOf(lineAt(buf, i));
      if (t !== null) return t;
    }
    return undefined;
  };
  /** the last place all before which is earlier than `ms` */
  const before = async (ms: number) => {
    let a = 0;
    let b = size;
    while (b - a > BLOCK) {
      const mid = Math.floor((a + b) / 2);
      const t = await timeFrom(mid);
      if (t === undefined) return null;
      if (t < ms) a = mid;
      else b = mid;
    }
    return { a, b };
  };
  const lower = from === null ? { a: 0, b: 0 } : await before(from);
  const upper = to === null ? { a: size, b: size } : await before(to + 1);
  if (!lower || !upper) return all;
  // lines of several threads are a little out of order
  return {
    from: Math.max(0, lower.a - BLOCK),
    to: Math.min(size, upper.b + BLOCK),
  };
}
