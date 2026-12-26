// Keeps screens in step with the server (docs/06 §3.7): one WebSocket carries "this changed" and the
// screens that show it ask again. What a screen shows is computed for the caller, so it is re-read
// rather than patched from the change. A page reads its screens at once, before its socket is up; when
// it is, the server sends what changed since those reads, so nothing is read twice for having
// connected. While the socket is down the screens ask on a timer. Shared
// by the workbench's stream (/v1/ws) and the enterprise admin's (/admin/api/ws); each app opens its
// own socket URL with a one-time ticket.
import { useEffect, useMemo } from 'react';

const OFFLINE_MS = 4000;
/** Also asked this often while connected: settings edited elsewhere do not send a change. */
const SAFETY_MS = 60_000;
const RETRY_MAX_MS = 30_000;
/**
 * The first connection asks for the changes since the first read and this much more: the way to the
 * server, and a change under way during that read (it carries the time it began).
 */
const SLACK_MS = 15_000;
/**
 * Opening took longer than this: too little of the slack is left, everything is read again. Until then a
 * first connection still being made is not taken for one that is down.
 */
const OPEN_MAX_MS = 10_000;

export interface Live<C> {
  /** Reads now, and again whenever `wants` matches or changes may have been missed. */
  follow(read: () => Promise<unknown>, wants: (c: C) => boolean): () => void;
  /** every change as it arrives (not the ones from before this connection) */
  onChange(fn: (c: C) => void): () => void;
  /**
   * Another conversation on the same socket (the AI colleague's, docs/06 §16.9): `hello` on every
   * (re)connect with a way to send, then every message that is not a change. `send` drops what it
   * is given while offline: the next `hello` says it again. `recent`: what was read on attaching
   * still holds but for the changes of the last so many ms; null: changes were missed, read again.
   */
  attach(a: LiveChannel): { send(m: unknown): void; detach(): void };
}

export interface LiveChannel {
  hello(send: (m: unknown) => void, recent: number | null): void;
  message(m: { op: string; data: unknown }): void;
}

/** One read at a time; whatever arrives during it makes one more, so the last answer is current. */
function oneAtATime(read: () => Promise<unknown>) {
  let busy = false;
  let again = false;
  let failed = false;
  const run = async () => {
    again = true;
    if (busy) return;
    busy = true;
    while (again) {
      again = false;
      // a failed read keeps what is on screen; the next change or timer asks again
      failed = await read().then(
        () => false,
        () => true,
      );
    }
    busy = false;
  };
  return { run, failed: () => failed };
}

interface Watcher<C> {
  run(): unknown;
  /** its last read did not succeed */
  failed(): boolean;
  /** when it was first read */
  since: number;
  wants(c: C): boolean;
}

/** what the change stream says; `head`: the latest change when the connection was made */
type Said<C> =
  | { op: 'change'; data: C }
  | { op: 'hello'; data: { head: number } }
  | { op: 'resync_required'; data: unknown };

/** The stream without React: `connect` opens it and returns how to close it. */
export function createLive<C extends { seq: number }>() {
  const watchers = new Set<Watcher<C>>();
  const listeners = new Set<(c: C) => void>();
  const channels = new Set<LiveChannel>();
  // the open socket, once it said hello
  let send: ((m: unknown) => void) | null = null;
  // only the first connection goes on from the reads made while it was being opened
  let first = true;

  const live: Live<C> = {
    follow(read, wants) {
      const w = { ...oneAtATime(read), since: Date.now(), wants };
      watchers.add(w);
      void w.run();
      return () => void watchers.delete(w);
    },
    onChange(fn) {
      listeners.add(fn);
      return () => void listeners.delete(fn);
    },
    attach(a) {
      channels.add(a);
      if (send) a.hello(send, 0);
      return {
        send: (m) => send?.(m),
        detach: () => void channels.delete(a),
      };
    },
  };

  const connect = (open: () => Promise<string>) => {
    let socket: WebSocket | null = null;
    let closed = false;
    let online = false;
    // the first connection is being made: it goes on from what was just read
    let opening = first;
    let quiet = 0;
    let wait = 1000;
    let retry: ReturnType<typeof setTimeout> | undefined;
    const started = Date.now();
    const all = () => {
      quiet = 0;
      for (const w of watchers) void w.run();
    };
    const unread = () => {
      for (const w of watchers) if (w.failed()) void w.run();
    };
    const later = () => {
      if (closed) return;
      retry = setTimeout(() => void dial(), wait);
      wait = Math.min(wait * 2, RETRY_MAX_MS);
    };
    const dial = async () => {
      try {
        const url = await open();
        if (closed) return;
        const asked = Date.now();
        const reach = asked - Math.min(started, ...[...watchers].map((w) => w.since)) + SLACK_MS;
        const recent = first && reach <= SAFETY_MS ? reach : null;
        const ws = new WebSocket(recent === null ? url : `${url}&recent=${recent}`);
        socket = ws;
        // changes up to here are from before this connection: read again for, not told to listeners
        let head = 0;
        ws.onmessage = (e) => {
          const m = JSON.parse(String(e.data)) as Said<C>;
          if (m.op === 'change') {
            for (const w of watchers) if (w.wants(m.data)) void w.run();
            if (m.data.seq > head) for (const fn of listeners) fn(m.data);
          } else if (m.op === 'hello') {
            online = true;
            wait = 1000;
            first = false;
            head = m.data.head;
            const say = (x: unknown) => {
              if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(x));
            };
            send = say;
            const goesOn = recent !== null && Date.now() - asked <= OPEN_MAX_MS;
            if (!goesOn) all();
            else unread();
            for (const c of channels) c.hello(say, goesOn ? recent : null);
          } else if (m.op === 'resync_required') all();
          else for (const c of channels) c.message(m);
        };
        ws.onclose = () => {
          online = false;
          opening = false;
          send = null;
          later();
        };
      } catch {
        opening = false;
        later();
      }
    };
    const timer = setInterval(() => {
      quiet += OFFLINE_MS;
      if (!online && opening && Date.now() - started <= OPEN_MAX_MS) unread();
      else if (!online || quiet >= SAFETY_MS) all();
    }, OFFLINE_MS);
    void dial();
    return () => {
      closed = true;
      send = null;
      // another stream after this one: what is on screen was not read for it
      first = false;
      clearInterval(timer);
      clearTimeout(retry);
      socket?.close();
    };
  };
  return { live, connect };
}

/**
 * The change stream at the URL `open` gives (a fresh ticket each time), reopened with backoff.
 * `key` names the stream: a new key closes the old socket and opens another.
 */
export function useLiveStream<C extends { seq: number }>(
  open: () => Promise<string>,
  key: string,
): Live<C> {
  const { live, connect } = useMemo(() => createLive<C>(), []);
  // `open` is read when connecting; the stream is renamed by `key`
  useEffect(() => connect(open), [key, connect]);
  return live;
}
