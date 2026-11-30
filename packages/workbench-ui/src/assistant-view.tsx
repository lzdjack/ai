// The global assistant's page (Dock's first icon; 01 §4, §10.10; designs PC-AI助手, PC-空状态-2): the
// caller's conversations, the answers with their ticket rows, code places and confirm cards, and what
// this conversation did. Nothing here is the model's HTML: each block is one typed payload.
import type {
  ActionProgressStep,
  AssistantActionView,
  AssistantMessage,
  Citation,
  CodeRef,
  GlobalAiSession,
  GlobalAiThread,
  MessageBlock,
  TicketSummary,
} from '@cloudcraft/core-protocol';
import {
  ArrowUpIcon,
  Avatar,
  Button,
  CheckBoldIcon,
  CloseIcon,
  LayersIcon,
  LoaderIcon,
  PlusIcon,
  ScrollArea,
  SearchIcon,
  SparkleOutlineIcon,
  WarnIcon,
  useT,
} from '@cloudcraft/ui-kit';
import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import { ConfirmCard } from './assistant-card.tsx';
import {
  answerError,
  answerRow,
  dayPart,
  doneInThread,
  examplesOf,
  groupSessions,
  overviewOf,
  overviewText,
  suggestionsOf,
  type AnswerRowVM,
  type AssistantExample,
} from './assistant-map.ts';
import { errText } from './onboarding-parts.tsx';
import { CodeText } from './review-parts.tsx';
import { shortTime, type SourceNames } from './ticket-map.ts';

const DOT: Record<string, string> = {
  blue: 'var(--blue)',
  orange: 'var(--orange)',
  teal: 'var(--teal)',
  green: 'var(--green)',
  red: 'var(--red)',
  gray: 'var(--text-3)',
};
const TAG: Record<string, string> = {
  blue: 'b',
  orange: 'o',
  teal: 't',
  green: 'g',
  red: 'r',
  gray: 'n',
};
const KIND = { look: 'b', do: 'p', why: 't' } as const;

/** Where a link of an answer leads. */
export type AssistantTarget =
  | { kind: 'ticket'; id: string }
  | { kind: 'release'; id: string }
  | { kind: 'round'; id: string; round: number; what: 'code' | 'evidence' | 'log'; file?: string }
  | { kind: 'intake' }
  | { kind: 'list' }
  | { kind: 'settings_ai' };

function Orb({ size }: { size: number }) {
  return (
    <span className="ast-orb" style={{ width: size, height: size }}>
      <SparkleOutlineIcon width={Math.round(size / 2.1)} height={Math.round(size / 2.1)} />
    </span>
  );
}

// ---------- left: the conversations ----------

export function AssistantSessions(p: {
  /** null while they are read */
  items: GlobalAiSession[] | null;
  selected: string | null;
  onSelect: (id: string) => void;
  onNew: () => void;
}) {
  const t = useT();
  const [q, setQ] = useState('');
  const items = p.items ?? [];
  const groups = useMemo(() => groupSessions(items, q), [items, q]);
  return (
    <section className="glass panel col ast-list">
      <div className="row" style={{ padding: '0 8px 8px' }}>
        <span className="f18 w7 grow">{t('ast.title')}</span>
        {items.length ? (
          <Button size="sm" onClick={p.onNew}>
            <PlusIcon width={14} height={14} strokeWidth={2.2} />
            {t('ast.new')}
          </Button>
        ) : null}
      </div>
      <label className="cc-search cc-search-sm" style={{ margin: '0 6px' }}>
        <SearchIcon width={14} height={14} />
        <input
          value={q}
          placeholder={t('ast.search')}
          aria-label={t('ast.search')}
          onChange={(e) => setQ(e.target.value)}
        />
        {q ? (
          <button
            type="button"
            className="cc-search-clear"
            aria-label={t('ast.search_clear')}
            onClick={() => setQ('')}
          >
            <CloseIcon width={10} height={10} strokeWidth={2.6} />
          </button>
        ) : null}
      </label>
      {p.items && !items.length ? (
        <div className="wb-rel-ph col g6" style={{ marginTop: 10 }}>
          <span />
          <span />
          <span className="is-short" />
          <div className="f12 t3" style={{ padding: '4px 6px 0' }}>
            {t('ast.none_yet')}
          </div>
        </div>
      ) : (
        <ScrollArea className="grow" style={{ minHeight: 0 }}>
          {groups.map((g) => (
            <Fragment key={g.key}>
              <div className="wb-group">{t(`ast.group.${g.key}`)}</div>
              {g.items.map((s) => (
                <button
                  key={s.id}
                  type="button"
                  className={`ast-sess${s.id === p.selected ? ' is-on' : ''}`}
                  aria-current={s.id === p.selected ? 'true' : undefined}
                  title={s.title}
                  onClick={() => p.onSelect(s.id)}
                >
                  <span className="f13 w6 ell">{s.title}</span>
                  <span className="row g6">
                    <span className="cc-tag cc-tag-n">{t('ast.scope')}</span>
                    <span className="grow" />
                    <span className="f11 ast-sess-at">{shortTime(s.updated_at, t)}</span>
                  </span>
                </button>
              ))}
            </Fragment>
          ))}
          {q && !groups.length ? (
            <div className="f12 t3" style={{ padding: '14px 10px' }}>
              {t('ast.search_none', { q })}
            </div>
          ) : null}
        </ScrollArea>
      )}
    </section>
  );
}

// ---------- the blocks of an answer ----------

function Steps({ steps, running }: { steps: ActionProgressStep[]; running: boolean }) {
  return (
    <div className="row wrap ast-steps">
      {steps.map((s, i) => {
        // the answer is over: nothing of it still runs
        const st =
          !running && (s.status === 'running' || s.status === 'pending') ? 'done' : s.status;
        return (
          <Fragment key={s.key}>
            {i ? <span className={`ast-steps-ln${st === 'pending' ? '' : ' is-on'}`} /> : null}
            <span className={`row g6 f12 ast-step is-${st}`}>
              <span className={`ast-ck is-${st}`}>
                {st === 'done' ? (
                  <CheckBoldIcon width={11} height={11} />
                ) : st === 'failed' ? (
                  <CloseIcon width={11} height={11} strokeWidth={2.6} />
                ) : st === 'running' ? (
                  <LoaderIcon width={11} height={11} strokeWidth={2.6} className="ast-spin" />
                ) : null}
              </span>
              {s.label}
            </span>
          </Fragment>
        );
      })}
    </div>
  );
}

function AnswerRow({ row, onOpen }: { row: AnswerRowVM; onOpen: () => void }) {
  const t = useT();
  return (
    <div className="ast-row">
      <span className="wb-row-av">
        <Avatar name={row.reporter} label={row.reporter.slice(0, 2)} size={34} />
        <span className="wb-row-dot" style={{ background: DOT[row.tone] }} />
      </span>
      <div className="grow">
        <div className="wb-row-title ell">{row.title}</div>
        <div className="row g6" style={{ marginTop: 3 }}>
          {row.source ? (
            <span className={`wb-src${row.source.outline ? ' is-outline' : ''}`}>
              {row.source.name}
            </span>
          ) : null}
          <span className={`cc-tag cc-tag-${TAG[row.tone]} ast-tag`}>{row.tag}</span>
          <span className="wb-row-note ell">{row.note}</span>
        </div>
      </div>
      <button
        type="button"
        className={`ast-go${row.action === 'open' ? ' is-sec' : ''}`}
        onClick={onOpen}
      >
        {t(`ast.row.${row.action}`)}
      </button>
    </div>
  );
}

function CodeRefCard({ c, onOpen }: { c: CodeRef; onOpen: () => void }) {
  const t = useT();
  const from = c.lines?.from ?? null;
  return (
    <div className="card ast-code">
      <div className="row g8 ast-code-hd">
        <span className="mono f12 w6 ell" title={c.path}>
          {c.path}
        </span>
        {c.lines ? (
          <span className="f12 t3 num" style={{ flex: 'none' }}>
            {t('ast.code.lines', { from: c.lines.from, to: c.lines.to })}
          </span>
        ) : null}
        <span className="grow" />
        <span className="f12 t3" style={{ flex: 'none' }}>
          {t('ast.code.where', { no: c.ticket_no, n: c.round_no })}
        </span>
        <button type="button" className="f12 wb-link rv-plain" onClick={onOpen}>
          {t('ast.code.open')}
        </button>
      </div>
      <div className="rv-lines ast-code-ln">
        {c.snippet.split('\n').map((text, i) => (
          <div key={i} className="rv-cl">
            <span className="n">{from !== null ? from + i : ''}</span>
            <CodeText path={c.path} text={text} />
          </div>
        ))}
      </div>
      {c.explanation ? <div className="f13 t2 ast-code-ex">{c.explanation}</div> : null}
    </div>
  );
}

function targetOf(c: Citation): AssistantTarget | null {
  if (c.kind === 'intake') return { kind: 'intake' };
  if (!c.ticket_id) return null;
  if (c.kind === 'release') return { kind: 'release', id: c.ticket_id };
  if (c.round_no !== null && (c.kind === 'diff' || c.kind === 'log' || c.kind === 'evidence'))
    return {
      kind: 'round',
      id: c.ticket_id,
      round: c.round_no,
      what: c.kind === 'diff' ? 'code' : c.kind,
      ...(c.kind === 'diff' && c.target ? { file: c.target } : {}),
    };
  return { kind: 'ticket', id: c.ticket_id };
}

interface BlockProps {
  tickets: Map<string, TicketSummary>;
  sources: SourceNames;
  onOpen: (to: AssistantTarget) => void;
  onResolve: (a: AssistantActionView, decision: 'confirm' | 'cancel') => Promise<void>;
  onExpire: () => void;
}

function Block({ b, p }: { b: MessageBlock; p: BlockProps }) {
  const t = useT();
  switch (b.block_type) {
    case 'text':
      return <div className="f14 ast-text">{b.text}</div>;
    case 'ticket_list':
      return (
        <>
          <div className="card ast-rows">
            {b.items.map((x) => {
              const row = answerRow(x, p.tickets.get(x.id), t, p.sources);
              return (
                <AnswerRow
                  key={x.id}
                  row={row}
                  onOpen={() =>
                    p.onOpen(
                      row.action === 'retest' || row.action === 'merge'
                        ? { kind: 'release', id: x.id }
                        : { kind: 'ticket', id: x.id },
                    )
                  }
                />
              );
            })}
          </div>
          <button
            type="button"
            className="f12 wb-link rv-plain"
            style={{ alignSelf: 'flex-start' }}
            onClick={() => p.onOpen({ kind: 'list' })}
          >
            {t('ast.row.in_list')}
          </button>
        </>
      );
    case 'code_ref':
      return (
        <CodeRefCard
          c={b}
          onOpen={() =>
            p.onOpen({
              kind: 'round',
              id: b.ticket_id,
              round: b.round_no,
              what: 'code',
              file: `${b.repo}/${b.path}`,
            })
          }
        />
      );
    case 'confirm_card':
      return b.action ? (
        <ConfirmCard
          key={b.action.id}
          action={b.action}
          onResolve={(d) => p.onResolve(b.action!, d)}
          onExpire={p.onExpire}
          onOpenTicket={(id) => p.onOpen({ kind: 'ticket', id })}
        />
      ) : null;
    case 'citations':
      return (
        <div className="row g6 wrap f12 t3">
          <span>{t('wb.ai.sources')}</span>
          {b.items.map((c) => {
            const to = targetOf(c);
            return to ? (
              <button
                key={c.ref}
                type="button"
                className="f12 wb-link rv-plain"
                onClick={() => p.onOpen(to)}
              >
                {c.label}
              </button>
            ) : (
              <span key={c.ref}>{c.label}</span>
            );
          })}
        </div>
      );
    // drawn over the answer, see Answer
    case 'action_progress':
      return null;
    default:
      return <div className="f14 ast-text">{(b as MessageBlock).fallback_text}</div>;
  }
}

function Answer({ m, p }: { m: AssistantMessage; p: BlockProps }) {
  const t = useT();
  const steps = m.blocks.flatMap((b) => (b.block_type === 'action_progress' ? b.steps : []));
  return (
    <div className="col g8">
      <div className="row g8">
        <span className="ast-aid">
          <SparkleOutlineIcon width={12} height={12} />
        </span>
        <span className="f12 t3">{t('ast.answer.who', { at: shortTime(m.created_at, t) })}</span>
      </div>
      {steps.length ? <Steps steps={steps} running={m.status === 'pending'} /> : null}
      {m.status === 'pending' ? (
        <div className="f13 t3">{t('ast.answer.thinking')}</div>
      ) : m.status === 'failed' ? (
        <div className="row g8">
          <span className="f13 ast-red">{answerError(m.error, t)}</span>
          {m.error === 'global_ai.no_model' ? (
            <button
              type="button"
              className="f12 wb-link rv-plain"
              onClick={() => p.onOpen({ kind: 'settings_ai' })}
            >
              {t('ast.to_settings')}
            </button>
          ) : null}
        </div>
      ) : null}
      {m.blocks.map((b) => (
        <Block key={b.id} b={b} p={p} />
      ))}
    </div>
  );
}

// ---------- the middle ----------

function Suggestions(p: { items: string[]; disabled: boolean; onPick: (s: string) => void }) {
  return (
    <>
      {p.items.map((s) => (
        <button
          key={s}
          type="button"
          className="ast-sug"
          disabled={p.disabled}
          onClick={() => p.onPick(s)}
        >
          <SparkleOutlineIcon width={12} height={12} />
          {s}
        </button>
      ))}
    </>
  );
}

export function AssistantMain(
  p: BlockProps & {
    me: string;
    thread: GlobalAiThread | null;
    /** the page could not read the conversation */
    failed: string | null;
    title: string | null;
    /** null while they are read; none: the first visit */
    sessions: GlobalAiSession[] | null;
    items: TicketSummary[];
    /** what keeps an answer from coming, known before it is asked */
    notReady: 'no_model' | 'proxy_offline' | null;
    onAsk: (text: string) => Promise<void>;
  },
) {
  const t = useT();
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const end = useRef<HTMLDivElement>(null);
  const messages = p.thread?.items ?? [];
  const busy = sending || !!p.thread?.busy;
  const last = messages.at(-1);
  const at = `${p.thread?.session_id}:${last?.id}:${last?.status}`;
  useEffect(() => void end.current?.scrollIntoView({ block: 'end' }), [at]);
  useEffect(() => setError(null), [p.thread?.session_id]);

  const send = async (s: string) => {
    const q = s.trim();
    if (!q || busy) return;
    setSending(true);
    setError(null);
    try {
      await p.onAsk(q);
      setText('');
    } catch (e) {
      setText(q);
      setError(errText(e));
    } finally {
      setSending(false);
    }
  };
  const pick = (x: AssistantExample) => {
    if (x.ask) return void send(x.ask);
    setText(x.fill ?? '');
    input.current?.focus();
  };

  const first = !p.failed && !!p.sessions && !p.sessions.length && !messages.length;
  const suggestions = suggestionsOf(t);
  const compose = (
    <div className={`row g10 ast-box${first ? ' is-first' : ''}`}>
      <input
        ref={input}
        className="f14 grow ast-input"
        value={text}
        maxLength={2000}
        aria-label={t(first ? 'ast.ph_first' : 'ast.ph')}
        placeholder={t(busy ? 'ast.ph_busy' : first ? 'ast.ph_first' : 'ast.ph')}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.nativeEvent.isComposing) void send(text);
        }}
      />
      {first ? <span className="cc-tag cc-tag-n">{t('ast.linked')}</span> : null}
      <button
        type="button"
        className="ast-send"
        aria-label={t('wb.ai.send')}
        disabled={busy || !text.trim()}
        onClick={() => void send(text)}
      >
        <ArrowUpIcon width={17} height={17} strokeWidth={2.4} />
      </button>
    </div>
  );
  const notice = p.notReady ? (
    <div className="cc-banner cc-banner-warn ast-notice">
      <WarnIcon width={14} height={14} />
      <span className="grow">{answerError(p.notReady, t)}</span>
      {p.notReady === 'no_model' ? (
        <button
          type="button"
          className="f12 wb-link rv-plain"
          onClick={() => p.onOpen({ kind: 'settings_ai' })}
        >
          {t('ast.to_settings')}
        </button>
      ) : null}
    </div>
  ) : null;
  const wrong = error ? (
    <div className="f12 ast-red" role="alert" style={{ marginTop: 8 }}>
      {error}
    </div>
  ) : null;

  if (first)
    return (
      <main className="glass panel col grow wb-main ast-first">
        <div className="ast-first-in">
          <Orb size={52} />
          <div className="ast-first-h">{t('ast.first.title')}</div>
          <div className="f13 t2" style={{ marginTop: 6 }}>
            {t('ast.first.sub')}
          </div>
          {notice ? <div style={{ marginTop: 14 }}>{notice}</div> : null}
          <div className="ast-first-ex">
            {examplesOf(
              p.items,
              Object.values(p.sources).map((x) => x.name),
              t,
            ).map((x) => (
              <button
                key={x.label}
                type="button"
                className="ast-ex"
                disabled={busy}
                onClick={() => pick(x)}
              >
                <span className={`cc-tag cc-tag-${KIND[x.kind]}`}>{t(`ast.kind.${x.kind}`)}</span>
                <span className="grow">{x.label}</span>
              </button>
            ))}
          </div>
          {compose}
          {wrong}
          <div className="f12 t3" style={{ marginTop: 8 }}>
            {t('ast.first.note')}
          </div>
        </div>
      </main>
    );

  const empty = !messages.length;
  return (
    <main className="glass panel col grow wb-main">
      <div className="row g10 ast-head">
        <Orb size={30} />
        <span className="f16 w7 ell grow">{p.title ?? t('ast.new_title')}</span>
        <span className="cc-pill">
          <LayersIcon width={13} height={13} />
          {t('ast.linked')}
        </span>
      </div>
      {empty ? (
        <div className="col grow ast-hello">
          {p.failed ? (
            <div className="f13 t3">{p.failed}</div>
          ) : p.thread && p.sessions ? (
            <>
              <Orb size={68} />
              <div className="ast-first-h">{t(`ast.hello.${dayPart()}`, { name: p.me })}</div>
              <div className="f13 t3" style={{ marginTop: 4 }}>
                {overviewText(overviewOf(p.items), t)}
              </div>
              <div className="row g8 wrap ast-hello-sug">
                <Suggestions items={suggestions} disabled={busy} onPick={(s) => void send(s)} />
              </div>
            </>
          ) : null}
        </div>
      ) : (
        <ScrollArea className="grow ast-flow-scroll" style={{ minHeight: 0 }}>
          <div className="col g14 ast-flow">
            {messages.map((m) =>
              m.role === 'user' ? (
                <div key={m.id} className="wb-me">
                  {m.blocks.map((b) => (b.block_type === 'text' ? b.text : b.fallback_text))}
                </div>
              ) : (
                <Answer key={m.id} m={m} p={p} />
              ),
            )}
            <div ref={end} />
          </div>
        </ScrollArea>
      )}
      <div className="ast-foot">
        {notice}
        {empty ? null : (
          <div className="row g8 ast-foot-sug">
            <Suggestions
              items={suggestions.slice(0, 3)}
              disabled={busy}
              onPick={(s) => void send(s)}
            />
          </div>
        )}
        {compose}
        {wrong}
      </div>
    </main>
  );
}

// ---------- right: what it is about, what it did, what it may do ----------

export function AssistantRail(p: {
  thread: GlobalAiThread | null;
  tickets: TicketSummary[];
  projects: string[];
}) {
  const t = useT();
  const done = doneInThread(p.thread?.items ?? [], t, (x) => shortTime(x, t));
  return (
    <aside className="glass panel col g12 wb-rail ast-rail">
      <div className="card ast-mini">
        <div className="wb-mini">{t('ast.rail.linked')}</div>
        <div className="row g10">
          <span className="wb-icbox ast-ic">
            <LayersIcon width={16} height={16} />
          </span>
          <div className="grow">
            <div className="f13 w6">{t('ast.rail.global')}</div>
            <div className="f12 t3">
              {t('ast.rail.counts', { n: p.tickets.length, m: p.projects.length })}
            </div>
          </div>
        </div>
      </div>
      <div className="card ast-mini ast-done">
        <div className="wb-mini">{t('ast.rail.done')}</div>
        {done.length ? (
          <ScrollArea style={{ maxHeight: 260 }}>
            {done.map((d, i) => (
              <div key={d.key} className="wb-tl">
                <div className="wb-tl-rail">
                  <span
                    className={`wb-tl-bul${d.tone === 'teal' ? ' ast-bul-run' : ''}`}
                    style={{ background: DOT[d.tone] }}
                  />
                  {i < done.length - 1 ? <i /> : null}
                </div>
                <div style={{ paddingBottom: 8, minWidth: 0 }}>
                  <div className="f13 w6">{d.title}</div>
                  <div className="f12 t3">{d.note}</div>
                </div>
              </div>
            ))}
          </ScrollArea>
        ) : (
          <div className="f12 t3">{t('ast.rail.done_none')}</div>
        )}
      </div>
      <div className="card ast-mini">
        <div className="wb-mini">{t('ast.rail.can')}</div>
        <div className="wb-kv">
          <span className="t2">{t('ast.rail.look')}</span>
          <span className="f12 t3">{t('ast.rail.look_v')}</span>
        </div>
        <div className="wb-kv">
          <span className="t2">{t('ast.rail.reject')}</span>
          <span className="f12 ast-orange">{t('ast.rail.reject_v')}</span>
        </div>
        <div className="wb-kv">
          <span className="t2">{t('ast.rail.other')}</span>
          <span className="f12 t3">{t('ast.rail.other_v')}</span>
        </div>
        <div className="wb-kv g10">
          <span className="t2" style={{ flex: 'none' }}>
            {t('ast.rail.projects')}
          </span>
          <span className="f12 t3 ell" title={p.projects.join(' · ')}>
            {p.projects.join(' · ') || t('ast.rail.projects_none')}
          </span>
        </div>
      </div>
    </aside>
  );
}
