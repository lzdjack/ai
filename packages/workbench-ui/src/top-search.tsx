// 顶栏搜索 (06 §18, 01 §10.23, design PC-顶栏搜索): the box in the top bar and what it finds. What is
// typed goes to the server after a pause; the list answers to the arrow keys while the caret stays in
// the box.
import type {
  MergeRequestHit,
  ReleaseHit,
  ReleaseStage,
  SearchResult,
  TicketHit,
} from '@cloudcraft/core-protocol';
import {
  BranchIcon,
  CloseIcon,
  InboxIcon,
  IS_MAC,
  RocketIcon,
  ScrollArea,
  SEARCH_KEY,
  SearchIcon,
  useT,
  type Translate,
} from '@cloudcraft/ui-kit';
import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { ago } from './intake-parts.tsx';

/** where a result goes: the ticket, or one round and environment of its release tab */
export interface SearchTarget {
  ticketId: string;
  release?: { roundNo: number; stage: ReleaseStage };
}

const PAUSE_MS = 200;
const wordsOf = (q: string) => q.split(/\s+/).filter(Boolean);

/** `text` with what was typed marked in it */
function Marked({ text, words }: { text: string; words: string[] }) {
  if (!words.length) return text;
  const found = new RegExp(
    `(${words.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})`,
    'gi',
  );
  // split with one group: every second piece is a hit
  return text
    .split(found)
    .map((piece, i) => (i % 2 ? <mark key={i}>{piece}</mark> : piece)) as ReactNode;
}

interface Row {
  key: string;
  kind: 'ticket' | 'mr' | 'release';
  title: string;
  quote?: string;
  /** joined with 「·」; only what the search looks at gets marked */
  sub: { text: string; found?: boolean }[];
  at: string;
  to: SearchTarget;
}
interface Group {
  name: string;
  more: boolean;
  rows: Row[];
}

const ticketState = (x: TicketHit, t: Translate) =>
  x.close_reason === 'no_code_fix'
    ? t('srch.tk.no_code')
    : x.close_reason === 'cancelled'
      ? t('srch.tk.cancelled')
      : t(`srch.tk.${x.status}`);

function groupsOf(r: SearchResult, t: Translate): Group[] {
  const releaseOf = (x: MergeRequestHit | ReleaseHit): SearchTarget => ({
    ticketId: x.ticket_id,
    release: { roundNo: x.round_no, stage: x.stage },
  });
  return [
    {
      name: t('srch.group.tickets'),
      more: r.tickets.has_more,
      rows: r.tickets.items.map((x) => ({
        key: x.id,
        kind: 'ticket' as const,
        title: x.title,
        ...(x.excerpt ? { quote: x.excerpt } : {}),
        sub: [
          { text: x.no, found: true },
          ...(x.external_key ? [{ text: x.external_key, found: true }] : []),
          { text: ticketState(x, t) },
          ...(x.current_round && x.status !== 'done' && x.status !== 'pending'
            ? [{ text: t('srch.round', { round: x.current_round }) }]
            : []),
          { text: x.project_name },
        ],
        at: x.updated_at,
        to: { ticketId: x.id },
      })),
    },
    {
      name: t('srch.group.merge_requests'),
      more: r.merge_requests.has_more,
      rows: r.merge_requests.items.map((x) => ({
        key: x.id,
        kind: 'mr' as const,
        title: x.number ? `!${x.number} · ${x.ticket_title}` : x.ticket_title,
        sub: [
          { text: x.ticket_no, found: true },
          { text: t(`srch.mr.${x.state}`) },
          { text: `${x.source_branch} → ${x.target_branch}`, found: true },
          { text: x.repo_path, found: true },
        ],
        at: x.updated_at,
        to: releaseOf(x),
      })),
    },
    {
      name: t('srch.group.releases'),
      more: r.releases.has_more,
      rows: r.releases.items.map((x) => ({
        key: x.id,
        kind: 'release' as const,
        title: `${x.no} · ${x.ticket_title}`,
        sub: [
          { text: x.ticket_no, found: true },
          { text: x.environment_name, found: true },
          { text: t(`srch.rel.${x.status}`) },
          ...(x.version ? [{ text: x.version, found: true }] : []),
          { text: x.repo_path, found: true },
        ],
        at: x.updated_at,
        to: releaseOf(x),
      })),
    },
  ].filter((g) => g.rows.length);
}

const ICONS = { ticket: InboxIcon, mr: BranchIcon, release: RocketIcon };
const TINT = { ticket: '', mr: ' is-mr', release: ' is-release' };

function Note(p: { title: string; children: ReactNode; action?: ReactNode }) {
  return (
    <div className="cc-find-note" role="status">
      <b>{p.title}</b>
      <span>{p.children}</span>
      {p.action}
    </div>
  );
}

export function TopSearch(p: {
  search: (q: string) => Promise<SearchResult>;
  onOpen: (to: SearchTarget) => void;
}) {
  const t = useT();
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const [text, setText] = useState('');
  const [open, setOpen] = useState(false);
  // an input method is still spelling: neither a question nor a choice yet
  const [spelling, setSpelling] = useState(false);
  const [answer, setAnswer] = useState<{ q: string; result: SearchResult | null } | null>(null);
  const [active, setActive] = useState(0);
  const [attempt, setAttempt] = useState(0);
  /** Enter pressed before the answer to this question came: its first result opens when it does */
  const early = useRef<string | null>(null);
  const q = text.trim();
  const { search, onOpen } = p;

  const choose = (to: SearchTarget) => {
    setText('');
    setAnswer(null);
    setOpen(false);
    input.current?.blur();
    onOpen(to);
  };
  const chosen = useRef(choose);
  chosen.current = choose;

  useEffect(() => {
    early.current = null;
    if (!open || !q || spelling) return;
    let dropped = false;
    const got = (result: SearchResult | null) => {
      if (dropped) return;
      setAnswer({ q, result });
      setActive(0);
      const first = result && early.current === q && groupsOf(result, t)[0]?.rows[0];
      if (first) chosen.current(first.to);
    };
    const wait = setTimeout(
      () =>
        search(q).then(got, () => {
          got(null);
        }),
      PAUSE_MS,
    );
    return () => {
      dropped = true;
      clearTimeout(wait);
    };
  }, [q, open, spelling, attempt, search, t]);

  // ⌘F / Ctrl+F: the box, unless something modal is open or the caret is already in it (then the
  // browser's own find opens)
  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key.toLowerCase() !== 'f' || e.shiftKey || e.altKey) return;
      if (IS_MAC ? !e.metaKey || e.ctrlKey : !e.ctrlKey || e.metaKey) return;
      if (e.defaultPrevented || document.activeElement === input.current) return;
      if (document.querySelector('.cc-scrim, [aria-modal="true"]')) return;
      e.preventDefault();
      input.current?.focus();
      input.current?.select();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const shown = q ? answer : null;
  const groups = shown?.result ? groupsOf(shown.result, t) : [];
  const rows = groups.flatMap((g) => g.rows);
  const words = shown ? wordsOf(shown.q) : [];
  const optionId = (i: number) => `${id}-${i}`;
  useEffect(() => {
    list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' });
  }, [active]);

  const onKeyDown = (e: KeyboardEvent) => {
    // 229: Safari has already ended the composition when its Enter arrives
    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      input.current?.blur();
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (rows.length)
        setActive((active + (e.key === 'ArrowDown' ? 1 : rows.length - 1)) % rows.length);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (shown?.q === q) {
        if (rows[active]) choose(rows[active].to);
      } else early.current = q;
    }
  };

  let at = -1;
  return (
    <div
      className="cc-topsearch-box"
      role="search"
      onBlur={() => {
        // the window lost the focus, not the box
        if (document.activeElement !== input.current) setOpen(false);
      }}
    >
      <label className="row g8 cc-topsearch">
        <SearchIcon />
        <input
          ref={input}
          className="f13 grow"
          role="combobox"
          aria-expanded={open}
          aria-controls={`${id}-list`}
          aria-autocomplete="list"
          aria-label={t('shell.search.placeholder')}
          {...(open && rows.length ? { 'aria-activedescendant': optionId(active) } : {})}
          placeholder={t('shell.search.placeholder')}
          maxLength={200}
          autoComplete="off"
          spellCheck={false}
          value={text}
          onFocus={() => setOpen(true)}
          onChange={(e) => {
            setText(e.target.value);
            setOpen(true);
          }}
          onCompositionStart={() => setSpelling(true)}
          onCompositionEnd={() => setSpelling(false)}
          onKeyDown={onKeyDown}
        />
        {text ? (
          <button
            type="button"
            className="cc-topsearch-x"
            aria-label={t('srch.clear')}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => {
              setText('');
              input.current?.focus();
            }}
          >
            <CloseIcon width={13} height={13} />
          </button>
        ) : (
          <span className="kbd">{SEARCH_KEY}</span>
        )}
      </label>
      {open ? (
        // the caret stays in the box while the list is clicked
        <div className="cc-menu cc-find" onMouseDown={(e) => e.preventDefault()}>
          {!shown ? (
            <Note title={t('srch.hint')}>
              {t('srch.hint_tickets')}
              <br />
              {t('srch.hint_merge_requests')}
              <br />
              {t('srch.hint_releases')}
            </Note>
          ) : !shown.result ? (
            <Note
              title={t('srch.failed')}
              action={
                <button
                  type="button"
                  className="cc-btn cc-btn-sm cc-btn-sec"
                  onClick={() => setAttempt(attempt + 1)}
                >
                  {t('srch.retry')}
                </button>
              }
            >
              {t('srch.failed_sub')}
            </Note>
          ) : !rows.length ? (
            <Note title={t('srch.none', { q: shown.q })}>{t('srch.none_sub')}</Note>
          ) : (
            <>
              <ScrollArea viewportClassName="cc-find-view">
                <div
                  className="cc-find-list"
                  role="listbox"
                  id={`${id}-list`}
                  aria-label={t('srch.results')}
                  ref={list}
                >
                  {groups.map((g) => (
                    <div key={g.name} role="group" aria-label={g.name}>
                      <div className="cc-find-h">
                        <span>{g.name}</span>
                        {g.more ? <span>{t('srch.more', { n: g.rows.length })}</span> : null}
                      </div>
                      {g.rows.map((r) => {
                        const i = ++at;
                        const Icon = ICONS[r.kind];
                        return (
                          <div
                            key={r.key}
                            id={optionId(i)}
                            role="option"
                            aria-selected={i === active}
                            className="cc-menu-item cc-find-row"
                            onMouseMove={() => i !== active && setActive(i)}
                            onClick={() => choose(r.to)}
                          >
                            <span className={`cc-find-ic${TINT[r.kind]}`}>
                              <Icon width={15} height={15} />
                            </span>
                            <span className="grow" style={{ minWidth: 0 }}>
                              <span className="cc-find-t">
                                <Marked text={r.title} words={words} />
                              </span>
                              {r.quote ? (
                                <span className="cc-find-s is-quote">
                                  {t('srch.quote')}
                                  <Marked text={r.quote} words={words} />
                                </span>
                              ) : null}
                              <span className="cc-find-s">
                                {r.sub.map((s, n) => (
                                  <span key={n}>
                                    {n ? ' · ' : ''}
                                    <Marked text={s.text} words={s.found ? words : []} />
                                  </span>
                                ))}
                              </span>
                            </span>
                            <span className="cc-find-at">{ago(t, r.at)}</span>
                          </div>
                        );
                      })}
                    </div>
                  ))}
                </div>
              </ScrollArea>
              <div className="cc-find-f">
                <span>{t('srch.key.move')}</span>
                <span>{t('srch.key.open')}</span>
                <span>{t('srch.key.close')}</span>
              </div>
            </>
          )}
        </div>
      ) : null}
    </div>
  );
}
