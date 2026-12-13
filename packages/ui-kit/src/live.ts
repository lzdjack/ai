// Keeps screens in step with the server (docs/06 §3.7): one WebSocket carries "this changed" and the
// screens that show it ask again. What a screen shows is computed for the caller, so it is re-read
// rather than patched from the change. While the socket is down the screens ask on a timer. Shared
// by the workbench's stream (/v1/ws) and the enterprise admin's (/admin/api/ws); each app opens its
// own socket URL with a one-time ticket.
import { useEffect, useMemo } from 'react';

const OFFLINE_MS = 4000;
/** Also asked this often while connected: settings edited elsewhere do not send a change. */
const SAFETY_MS = 60_000;
const RETRY_MAX_MS = 30_000;

export interface Live<C> {
  /** Reads now, and again whenever `wants` matches or changes may have been missed. */
  follow(read: () => Promise<unknown>, wants: (c: C) => boolean): () => void;
  /** every change as it arrives (not the ones missed while offline: those are re-read) */
  onChange(fn: (c: C) => void): () => void;
  /**
   * Another conversation on the same socket (the AI colleague's, docs/06 §16.9): `hello` on every
   * (re)connect with a way to send, then every message that is not a change. `send` drops what it
   * is given while offline: the next `hello` says it again.
   */
  attach(a: LiveChannel): { send(m: unknown): void; detach(): void };
}

export interface LiveChannel {
  hello(send: (m: unknown) => void): void;
  message(m: { op: string; data: unknown }): void;
}

/** One read at a time; whatever arrives during it makes one more, so the last answer is current. */
function oneAtATime(read: () => Promise<unknown>) {
  let busy = false;
  let again = false;
  return async () => {
    again = true;
    if (busy) return;
    busy = true;
    while (again) {
      again = false;
      // a failed read keeps what is on screen; the next change or timer asks again
      await read().catch(() => {});
    }
    busy = false;
  };
}

/**
 * The change stream at the URL `open` gives (a fresh ticket each time), reopened with backoff.
 * `key` names the stream: a new key closes the old socket and opens another.
 */
export function useLiveStream<C>(open: () => Promise<string>, key: string): Live<C> {
  const watchers = useMemo(() => new Set<{ run: () => unknown; wants: (c: C) => boolean }>(), []);
  const listeners = useMemo(() => new Set<(c: C) => void>(), []);
  const channels = useMemo(() => new Set<LiveChannel>(), []);
  // the open socket, once it said hello
  const sender = useMemo(() => ({ send: null as ((m: unknown) => void) | null }), []);

  useEffect(() => {
    let socket: WebSocket | null = null;
    let closed = false;
    let online = false;
    let quiet = 0;
    let wait = 1000;
    let retry: ReturnType<typeof setTimeout> | undefined;
    const all = () => {
      quiet = 0;
      for (const w of watchers) void w.run();
    };
    const later = () => {
      if (closed) return;
      retry = setTimeout(() => void connect(), wait);
      wait = Math.min(wait * 2, RETRY_MAX_MS);
    };
    const connect = async () => {
      try {
        const url = await open();
        if (closed) return;
        socket = new WebSocket(url);
        socket.onmessage = (e) => {
          const m = JSON.parse(String(e.data)) as { op: string; data: C };
          if (m.op === 'change') {
            for (const w of watchers) if (w.wants(m.data)) void w.run();
            for (const fn of listeners) fn(m.data);
          } else if (m.op === 'hello') {
            online = true;
            wait = 1000;
            const open = socket!;
            sender.send = (x) => open.readyState === WebSocket.OPEN && open.send(JSON.stringify(x));
            // whatever happened before this connection
            all();
            for (const c of channels) c.hello(sender.send);
          } else if (m.op === 'resync_required') all();
          else for (const c of channels) c.message(m);
        };
        socket.onclose = () => {
          online = false;
          sender.send = null;
          later();
        };
      } catch {
        later();
      }
    };
    const timer = setInterval(() => {
      quiet += OFFLINE_MS;
      if (!online || quiet >= SAFETY_MS) all();
    }, OFFLINE_MS);
    void connect();
    return () => {
      closed = true;
      sender.send = null;
      clearInterval(timer);
      clearTimeout(retry);
      socket?.close();
    };
    // `open` is read when connecting; the stream is renamed by `key`
  }, [key, watchers, listeners, channels, sender]);

  return useMemo(
    () => ({
      follow(read, wants) {
        const w = { run: oneAtATime(read), wants };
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
        if (sender.send) a.hello(sender.send);
        return {
          send: (m) => sender.send?.(m),
          detach: () => void channels.delete(a),
        };
      },
    }),
    [watchers, listeners, channels, sender],
  );
}
