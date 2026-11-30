// Dock's first icon, the global assistant (M2d-2; 01 §4, docs/06 §11.3): reads the caller's
// conversations, waits for an answer on its way, and confirms or cancels the cards.
import type {
  AssistantActionView,
  GlobalAiSession,
  GlobalAiThread,
  Me,
  TicketSummary,
} from '@cloudcraft/core-protocol';
import { useT } from '@cloudcraft/ui-kit';
import {
  AssistantMain,
  AssistantRail,
  AssistantSessions,
  type AssistantTarget,
  type PlatformCalls,
  type SourceNames,
} from '@cloudcraft/workbench-ui';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { assistantCalls } from './api.ts';
import { aboutTickets, type Live } from './live.ts';

const NEW: GlobalAiThread = { session_id: null, items: [], busy: false };

export function AssistantPage(p: {
  ws: string;
  me: Me;
  live: Live;
  items: TicketSummary[];
  sources: SourceNames;
  projects: string[];
  platform: PlatformCalls;
  onOpen: (to: AssistantTarget) => void;
  /** a card sent tickets back: the lists are read again */
  onChanged: () => void;
}) {
  const t = useT();
  const calls = useMemo(() => assistantCalls(p.ws), [p.ws]);
  const [sessions, setSessions] = useState<GlobalAiSession[] | null>(null);
  const [thread, setThread] = useState<GlobalAiThread | null>(null);
  // reads of it that failed in a row
  const [failed, setFailed] = useState(0);
  const [notReady, setNotReady] = useState<'no_model' | 'proxy_offline' | null>(null);
  // the conversation on screen: an id, a new one, or whichever was used last (until it is read)
  const [picked, setPicked] = useState<string | 'new' | null>(null);
  const shown = useRef(picked);
  shown.current = picked;

  const loadSessions = useCallback(() => calls.sessions().then(setSessions), [calls]);
  const loadThread = useCallback(async () => {
    const want = shown.current;
    if (want === 'new') return;
    try {
      const got = await calls.thread(want ?? undefined);
      if (shown.current !== want) return;
      setThread(got);
      setFailed(0);
    } catch {
      if (shown.current === want) setFailed((n) => n + 1);
    }
  }, [calls]);
  useEffect(() => {
    void loadSessions().catch(() => setSessions([]));
  }, [loadSessions]);
  useEffect(() => {
    void loadThread();
  }, [loadThread, picked]);
  // a card says whether its tickets changed since: read again when one does
  const { live } = p;
  const hasCard = !!thread?.items.some((m) =>
    m.blocks.some((b) => b.block_type === 'confirm_card' && !!b.action?.token),
  );
  useEffect(
    () => (hasCard ? live.follow(loadThread, aboutTickets) : undefined),
    [live, hasCard, loadThread],
  );
  useEffect(() => {
    if (!thread?.busy && !failed) return;
    const id = setTimeout(() => {
      void loadThread();
      // offline from the start: the list of conversations was not read either
      if (failed) void loadSessions().catch(() => {});
    }, 1500);
    return () => clearTimeout(id);
  }, [thread, failed, loadThread, loadSessions]);
  // is there a model at all; whoever may not look finds out from the answer
  const { platform } = p;
  useEffect(() => {
    platform.ai().then(
      (x) =>
        setNotReady(
          !x.proxy_online ? 'proxy_offline' : x.gateway.source === 'none' ? 'no_model' : null,
        ),
      () => {},
    );
  }, [platform]);

  const ask = async (text: string) => {
    const want = shown.current;
    const id = thread?.session_id;
    try {
      const got = await calls.ask({
        text,
        ...(want === 'new' ? { new_session: true } : id ? { session_id: id } : {}),
      });
      if (shown.current === want) {
        setThread(got);
        setPicked(got.session_id);
      }
      void loadSessions().catch(() => {});
    } catch (e) {
      // the answer before it is still on its way: show where it stands
      void loadThread();
      throw e;
    }
  };
  const resolve = async (a: AssistantActionView, decision: 'confirm' | 'cancel') => {
    try {
      await calls.resolve(a.id, { decision, token: a.token ?? '' });
    } finally {
      // also after a refusal: the card then says what became of it
      await loadThread();
      p.onChanged();
    }
  };
  const tickets = useMemo(() => new Map(p.items.map((x) => [x.id, x])), [p.items]);
  const current = thread?.session_id ?? null;
  return (
    <>
      <AssistantSessions
        items={sessions}
        selected={current}
        onSelect={(id) => {
          if (id === current) return;
          setThread(null);
          setPicked(id);
        }}
        onNew={() => {
          setThread(NEW);
          setFailed(0);
          setPicked('new');
        }}
      />
      <AssistantMain
        me={p.me.display_name}
        thread={thread}
        failed={failed ? t('ast.failed') : null}
        title={sessions?.find((s) => s.id === current)?.title ?? null}
        sessions={sessions}
        items={p.items}
        tickets={tickets}
        sources={p.sources}
        notReady={notReady}
        onAsk={ask}
        onOpen={p.onOpen}
        onResolve={resolve}
        onExpire={() => void loadThread()}
      />
      <AssistantRail thread={thread} tickets={p.items} projects={p.projects} />
    </>
  );
}
