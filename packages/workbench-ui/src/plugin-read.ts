// Reading through a plugin's tools for what the core still draws itself (the top-bar capsule of today's
// cost, M2s-4) and saying what a refused call said (the plugin's own interfaces, plugin-app-frame.tsx).
import { useCallback, useEffect, useRef, useState } from 'react';

/** What a refused call said: the plugin puts the code in front of the message. */
export function refusal(e: unknown): { code: string; text: string } {
  const x = e as { code?: string; message?: string; data?: { error?: string } };
  const said = x.data?.error;
  if (!said) return { code: x.code ?? '', text: x.message ?? String(e) };
  const m = /^([a-z_]+\.[a-z_]+): ([\s\S]*)$/.exec(said);
  return m ? { code: m[1]!, text: m[2]! } : { code: '', text: said };
}

/** Reads once per key (null: nothing to read); an answer for an earlier key is dropped. */
export function useRead<T>(key: string | null, read: () => Promise<T>) {
  const [got, setGot] = useState<{
    key: string;
    data?: T;
    error?: string;
    code?: string;
  } | null>(null);
  const [round, setRound] = useState(0);
  const fn = useRef(read);
  fn.current = read;
  useEffect(() => {
    if (key === null) return;
    let live = true;
    setGot(null);
    fn.current().then(
      (data) => live && setGot({ key, data }),
      (e: unknown) => {
        const r = refusal(e);
        if (live) setGot({ key, error: r.text, code: r.code });
      },
    );
    return () => {
      live = false;
    };
  }, [key, round]);
  const reload = useCallback(() => setRound((n) => n + 1), []);
  const mine = got?.key === key ? got : null;
  return {
    loading: key !== null && !mine,
    data: mine?.data,
    error: mine?.error,
    /** the refusal's code, when it gave one */
    code: mine?.code,
    reload,
  };
}
