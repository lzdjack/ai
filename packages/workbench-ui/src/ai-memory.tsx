// 「AI 记住的」（SE5a，docs/06 §16.20.1 第 16 条，01 §10.20，图 PC-AI同事-AI记住的 和它的各种状态）：左栏最下面一行
// 点进来，一个列表，每条一句话。等我点头的排最前；能原地改字、能删（几秒内能撤销）；最下面教它一句。
import type {
  AiConstraint,
  CreatedLesson,
  RememberedList,
  RememberedRow,
} from '@cloudcraft/core-protocol';
import {
  ArrowUpIcon,
  BookIcon,
  ScrollArea,
  SearchIcon,
  Seg,
  WarnIcon,
  useT,
  type Translate,
} from '@cloudcraft/ui-kit';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import type { AiCalls } from './ai-data.ts';
import { shortTime } from './ticket-map.ts';

const EXPIRY = ['never', 'today', 'week'] as const;
type Expiry = (typeof EXPIRY)[number];
function expiryAt(e: Expiry, now = new Date()): string | null {
  if (e === 'never') return null;
  const d = new Date(now);
  if (e === 'today') d.setHours(23, 59, 0, 0);
  else d.setDate(d.getDate() + 7);
  return d.toISOString();
}

/** 一条记住的要求：改范围、改期限、删除（对话右栏） */
export function ConstraintRow(p: { c: AiConstraint; calls: AiCalls; onChanged: () => void }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const c = p.c;
  const until = c.expires_at
    ? t('aic.rule.until', { at: shortTime(c.expires_at, t) })
    : t('aic.rule.forever');
  const scope =
    c.scope === 'session' && c.session_title
      ? t('aic.rule.scope.in', { title: c.session_title })
      : t(`aic.rule.scope.${c.scope}`);
  return (
    <div className="col aic-rule">
      <div className="row g8 aic-rule-top">
        <span className="f13 grow aic-rule-txt">
          {t('aic.rule.quote', { text: c.text })}
          <br />
          <span className="f12 t3">
            {scope} · {until}
          </span>
        </span>
        <button type="button" className="f12 wb-link rv-plain w6" onClick={() => setOpen(!open)}>
          {t(open ? 'aic.rule.done' : 'aic.rule.edit')}
        </button>
      </div>
      {open ? <ConstraintEdit c={c} calls={p.calls} onChanged={p.onChanged} /> : null}
    </div>
  );
}

/** 什么时候用、用到哪天、删除：对话右栏和「AI 记住的」页共用 */
function ConstraintEdit(p: { c: AiConstraint; calls: AiCalls; onChanged: () => void }) {
  const t = useT();
  const [busy, setBusy] = useState(false);
  const c = p.c;
  const save = (fn: () => Promise<unknown>) => {
    setBusy(true);
    fn()
      .then(p.onChanged)
      .catch(() => {})
      .finally(() => setBusy(false));
  };
  return (
    <div className="col g8 aic-rule-edit">
      <Seg
        size="xs"
        value={c.scope}
        onChange={(s) =>
          save(() =>
            p.calls.change(c.id, {
              scope: s as AiConstraint['scope'],
              expires_at: c.expires_at,
            }),
          )
        }
        items={[
          { key: 'session', label: t('aic.rule.scope.session') },
          { key: 'user', label: t('aic.rule.scope.user') },
        ]}
      />
      <div className="row g6 wrap">
        {EXPIRY.map((e) => (
          <button
            key={e}
            type="button"
            className="cc-btn cc-btn-xs cc-btn-sec"
            disabled={busy}
            onClick={() =>
              save(() => p.calls.change(c.id, { scope: c.scope, expires_at: expiryAt(e) }))
            }
          >
            {t(`aic.rule.expiry.${e}`)}
          </button>
        ))}
        <span className="grow" />
        <button
          type="button"
          className="cc-btn cc-btn-xs cc-btn-red"
          disabled={busy}
          onClick={() => save(() => p.calls.forget(c.id))}
        >
          {t('aic.rule.forget')}
        </button>
      </div>
    </div>
  );
}

/** 列表和左栏那一行的数字；搜索在服务端做，重读时把已经翻出来的几页一起读回来 */
export function useRemembered(calls: AiCalls) {
  const [list, setList] = useState<RememberedList | null>(null);
  const [q, setQ] = useState('');
  const [failed, setFailed] = useState(false);
  const seq = useRef(0);
  const shown = useRef(0);
  const asked = useRef('');
  const read = useCallback(
    async (text: string, atLeast: number) => {
      const mine = ++seq.current;
      asked.current = text;
      try {
        let page = await calls.remembered({ q: text });
        const items = [...page.items];
        while (page.next_cursor && items.length < atLeast) {
          page = await calls.remembered({ q: text, cursor: page.next_cursor });
          items.push(...page.items);
        }
        const next = { ...page, items };
        if (mine !== seq.current) return next;
        shown.current = items.length;
        setList(next);
        setFailed(false);
        return next;
      } catch (e) {
        if (mine === seq.current) setFailed(true);
        throw e;
      }
    },
    [calls],
  );
  const reload = useCallback(() => read(asked.current, shown.current), [read]);
  /** 再往下看一页；all 是全读出来 */
  const more = useCallback(
    (all = false) => read(asked.current, all ? Infinity : shown.current + 1),
    [read],
  );
  const first = useRef(true);
  useEffect(() => {
    if (first.current) {
      first.current = false;
      void read('', 0).catch(() => {});
      return;
    }
    const timer = setTimeout(() => void read(q.trim(), 0).catch(() => {}), 250);
    return () => clearTimeout(timer);
  }, [q, read]);
  return { list, q, setQ, failed, reload, more };
}
export type RememberedBook = ReturnType<typeof useRemembered>;

/** 左栏那一行的小字 */
export const rememberedSub = (l: RememberedList, t: Translate) =>
  l.to_decide
    ? t('remembered.row_pending', { n: l.total, m: l.to_decide })
    : t('remembered.row', { n: l.total });

const DAY = 86_400_000;
const UNUSED_DAYS = 60;
const UNDO_MS = 6_000;
const MAX = { shared: 300, mine: 500 } as const;

/** 等谁点头：最多写三个人，没有人能点就写管理员 */
export const namesOf = (names: string[], t: Translate) =>
  names.length ? names.slice(0, 3).join(t('remembered.names_sep')) : t('remembered.admin');
const dateOf = (iso: string, t: Translate) => {
  const d = new Date(iso);
  return t('remembered.date', { m: d.getMonth() + 1, d: d.getDate() });
};
/** 全队用的、生效满 60 天、这 60 天一张单都没带过 */
const unused = (r: RememberedRow) =>
  r.used_60d === 0 && Date.now() - new Date(r.updated_at).getTime() > UNUSED_DAYS * DAY;

function metaOf(r: RememberedRow, me: string, t: Translate): string {
  const parts = [r.scope_text];
  if (r.ref.kind !== 'shared') {
    parts.push(
      r.expires_at
        ? t('remembered.until', { at: dateOf(r.expires_at, t) })
        : dateOf(r.updated_at, t),
    );
    return parts.join(' · ');
  }
  const refs = r.from.ticket_refs;
  // 打回时勾了「以后都这样」的有教的人；AI 自己学到的没有
  if (r.from.kind === 'feedback' && refs.length)
    parts.push(t('remembered.learned', { n: refs.length }));
  else if (r.by) {
    const by =
      r.by.user_id === me
        ? t('remembered.by_me')
        : t(r.by.left ? 'remembered.by_left' : 'remembered.by', { name: r.by.name });
    parts.push(
      r.status === 'pending' && refs[0] ? t('remembered.from_ticket', { by, no: refs[0] }) : by,
    );
  }
  if (r.used_60d) parts.push(t('remembered.used', { n: r.used_60d }));
  else if (unused(r)) parts.push(t('remembered.unused'));
  return parts.join(' · ');
}

export interface Failure {
  code?: string;
  message?: string;
  data?: Record<string, unknown>;
}
export const failureOf = (e: unknown) => e as Failure;

/** 没存上：像密码的说清去掉什么，别的照服务端说的 */
function Failed(p: { e: Failure; onUnused?: () => void }) {
  const t = useT();
  const secret = p.e.code === 'lesson.text_invalid' && p.e.data?.reason === 'secret';
  if (secret)
    return (
      <div className="row g10 rm-note" role="alert">
        <WarnIcon className="rm-red" width={15} height={15} />
        <div className="col g2 grow">
          <span className="f13 w6">{t('remembered.secret')}</span>
          <span className="f12 t2">{t('remembered.secret_sub')}</span>
        </div>
      </div>
    );
  return (
    <div className="cc-banner cc-banner-warn rm-full" role="alert">
      <WarnIcon width={14} height={14} />
      <span className="grow">{p.e.message ?? t('remembered.failed')}</span>
      {p.e.code === 'lesson.active_limit' && p.onUnused ? (
        <button type="button" className="cc-btn cc-btn-xs cc-btn-sec" onClick={p.onUnused}>
          {t('remembered.unused_see')}
        </button>
      ) : null}
    </div>
  );
}

/** 原地改字：一个输入框，左下说改完会怎样 */
export function EditText(p: {
  text: string;
  max: number;
  hint: string;
  error: Failure | null;
  busy: boolean;
  onUnused: () => void;
  onSave: (text: string) => void;
  onClose: () => void;
}) {
  const t = useT();
  const [text, setText] = useState(p.text);
  const can = !p.busy && !!text.trim();
  return (
    <div className="col g8 rm-editing">
      {p.error ? <Failed e={p.error} onUnused={p.onUnused} /> : null}
      <div className="card rm-edit">
        <textarea
          className="cc-textarea rm-text"
          rows={1}
          maxLength={p.max}
          value={text}
          autoFocus
          aria-label={t('remembered.edit')}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Escape') p.onClose();
            if (e.key !== 'Enter' || e.shiftKey || e.nativeEvent.isComposing) return;
            e.preventDefault();
            if (can) p.onSave(text.trim());
          }}
        />
        <div className="row g8 rm-edit-foot">
          <span className="f12 t3 grow">{p.error ? null : p.hint}</span>
          <button
            type="button"
            className="cc-btn cc-btn-sm cc-btn-sec"
            disabled={p.busy}
            onClick={p.onClose}
          >
            {t('remembered.cancel')}
          </button>
          <button
            type="button"
            className="cc-btn cc-btn-sm cc-btn-pri"
            disabled={!can}
            onClick={() => p.onSave(text.trim())}
          >
            {t('remembered.save')}
          </button>
        </div>
      </div>
    </div>
  );
}

/** 一行：一句话、谁用谁教的、右边能做的。改、点头、两个人同时改都在这一行里处理 */
function Row(p: {
  r: RememberedRow;
  me: string;
  calls: AiCalls;
  onChanged: () => Promise<RememberedList | undefined>;
  onDelete: (r: RememberedRow) => void;
  onUnused: () => void;
  onOpenTicket: (id: string) => void;
}) {
  const t = useT();
  const { r, calls } = p;
  const [editing, setEditing] = useState(false);
  const [rule, setRule] = useState<AiConstraint | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<Failure | null>(null);
  /** 别人刚改过：我写的先留着，等我选用哪句 */
  const [clash, setClash] = useState<{ who: string; text: string } | null>(null);
  const { kind, id } = r.ref;
  const decide = r.can.decide;

  const run = (fn: () => Promise<unknown>, text?: string) => {
    setBusy(true);
    setError(null);
    fn()
      .then(async () => {
        setEditing(false);
        setClash(null);
        await p.onChanged();
      })
      .catch(async (e: unknown) => {
        const f = failureOf(e);
        if (f.code === 'common.rev_conflict' && text !== undefined) {
          const who = typeof f.data?.by === 'string' ? f.data.by : t('remembered.someone');
          await p.onChanged().catch(() => {});
          setEditing(false);
          setClash({ who, text });
          return;
        }
        setError(f);
        // 已经不在了、别人处理过了：列表跟上
        if (f.code === 'lesson.not_found' || f.code === 'lesson.not_pending')
          await p.onChanged().catch(() => {});
      })
      .finally(() => setBusy(false));
  };
  const save = (text: string) => {
    if (text === r.text && !decide) return setEditing(false);
    run(
      () =>
        kind === 'mine'
          ? calls.editMemory(id, { text })
          : decide
            ? calls.approveLesson(id, { rev: r.rev, text })
            : calls.editLesson(id, { rev: r.rev, text }),
      text,
    );
  };
  const yes = () =>
    run(() =>
      kind === 'mine' ? calls.confirmMemory(id) : calls.approveLesson(id, { rev: r.rev }),
    );
  const no = () =>
    run(() => (kind === 'mine' ? calls.deleteMemory(id) : calls.rejectLesson(id, { rev: r.rev })));
  const edit = () => {
    setError(null);
    if (kind !== 'rule') return setEditing(true);
    if (rule) return setRule(null);
    calls
      .constraints()
      .then((l) => setRule(l.items.find((c) => c.id === id) ?? null))
      .catch((e: unknown) => setError(failureOf(e)));
  };

  if (editing)
    return (
      <EditText
        text={r.text}
        max={kind === 'mine' ? MAX.mine : MAX.shared}
        hint={t(
          kind === 'mine'
            ? 'remembered.edit_hint_mine'
            : decide
              ? 'remembered.edit_hint_yes'
              : r.status === 'pending'
                ? 'remembered.edit_hint_pending'
                : 'remembered.edit_hint',
        )}
        error={error}
        busy={busy}
        onUnused={p.onUnused}
        onSave={save}
        onClose={() => {
          setEditing(false);
          setError(null);
        }}
      />
    );
  const waits = r.status === 'pending' && !decide;
  const who = waits ? namesOf(r.deciders, t) : '';
  return (
    <div className="rm-item">
      {clash ? (
        <div className="cc-banner cc-banner-warn" role="alert">
          <WarnIcon width={14} height={14} />
          <span>{t('remembered.changed', { who: clash.who })}</span>
        </div>
      ) : null}
      {error ? <Failed e={error} onUnused={p.onUnused} /> : null}
      <div className="row g10 rm-row">
        <div className="col grow rm-txt">
          {decide && r.can.edit ? (
            <button type="button" className="f14 rv-plain rm-say" onClick={edit}>
              {r.text}
            </button>
          ) : (
            <span className="f14">{r.text}</span>
          )}
          <span className="f12 t3">
            {clash
              ? `${r.scope_text} · ${t('remembered.changed_by', { who: clash.who })}`
              : metaOf(r, p.me, t)}
          </span>
          {r.from.said.map((x) => (
            <span key={`${x.ticket_id}|${x.at}`} className="f12 t2 rm-said" title={x.text}>
              <button
                type="button"
                className="rv-plain mono wb-link"
                onClick={() => p.onOpenTicket(x.ticket_id)}
              >
                {x.ticket_ref}
              </button>
              {t('remembered.said', {
                text: x.text,
                who: x.by.user_id === p.me ? t('remembered.you') : x.by.name,
                at: dateOf(x.at, t),
              })}
            </span>
          ))}
          {waits ? <span className="f12 t3">{t('remembered.wait_note', { who })}</span> : null}
        </div>
        {waits ? <span className="f12 rm-wait">{t('remembered.wait', { who })}</span> : null}
        {decide ? (
          <span className="row g8 rm-acts">
            <button
              type="button"
              className="cc-btn cc-btn-sm cc-btn-sec"
              disabled={busy}
              onClick={no}
            >
              {t('remembered.no')}
            </button>
            <button
              type="button"
              className="cc-btn cc-btn-sm cc-btn-pri"
              disabled={busy}
              onClick={yes}
            >
              {t('remembered.yes')}
            </button>
          </span>
        ) : r.can.edit || r.can.delete ? (
          <span className="row g6 rm-acts">
            {r.can.edit ? (
              <button type="button" className="f12 t3 rv-plain rm-act" onClick={edit}>
                {t('remembered.edit')}
              </button>
            ) : null}
            {r.can.delete ? (
              <button
                type="button"
                className="f12 t3 rv-plain rm-act"
                disabled={busy}
                onClick={() => p.onDelete(r)}
              >
                {t('remembered.delete')}
              </button>
            ) : null}
          </span>
        ) : null}
      </div>
      {rule ? (
        <ConstraintEdit
          c={rule}
          calls={calls}
          onChanged={() => {
            setRule(null);
            void p.onChanged().catch(() => {});
          }}
        />
      ) : null}
      {clash ? (
        <div className="row g8 rm-clash">
          <span className="grow" />
          <button
            type="button"
            className="cc-btn cc-btn-sm cc-btn-sec"
            disabled={busy}
            onClick={() => save(clash.text)}
          >
            {t('remembered.overwrite')}
          </button>
          <button
            type="button"
            className="cc-btn cc-btn-sm cc-btn-pri"
            disabled={busy}
            onClick={() => setClash(null)}
          >
            {t('remembered.keep', { who: clash.who })}
          </button>
        </div>
      ) : null}
    </div>
  );
}

function Empty(p: { icon: ReactNode; title: string; children: ReactNode }) {
  return (
    <div className="col g8 rm-empty">
      <span className="rm-empty-ic">{p.icon}</span>
      <span className="f15 w7">{p.title}</span>
      <span className="f13 t2 rm-empty-sub">{p.children}</span>
    </div>
  );
}

/** 最下面：教它一句，全队都用；换掉了旧的、要等人点头、没存上都写在上面 */
function Teach(p: {
  calls: AiCalls;
  onChanged: () => Promise<RememberedList | undefined>;
  onUnused: () => void;
}) {
  const t = useT();
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<Failure | null>(null);
  const [done, setDone] = useState<CreatedLesson | null>(null);
  const send = (body: Parameters<AiCalls['teach']>[0], clear: boolean) => {
    setBusy(true);
    setError(null);
    setDone(null);
    p.calls
      .teach(body)
      .then(async (l) => {
        if (clear) setText('');
        setDone(l);
        await p.onChanged().catch(() => {});
      })
      .catch((e: unknown) => setError(failureOf(e)))
      .finally(() => setBusy(false));
  };
  const teach = () => {
    if (text.trim() && !busy) send({ text: text.trim() }, true);
  };
  const old = done?.status === 'active' ? done.replaces : null;
  return (
    <div className="col g8 rm-teach">
      {error ? <Failed e={error} onUnused={p.onUnused} /> : null}
      {done ? (
        <div className="row g8 rm-bar" role="status">
          <span className="f13 grow">
            {done.status === 'pending'
              ? t('remembered.asked', { who: namesOf(done.deciders, t) })
              : old
                ? t('remembered.replaced', { text: old.text })
                : t('remembered.saved')}
          </span>
          {old ? (
            <button
              type="button"
              className="f13 w6 wb-link rv-plain"
              disabled={busy}
              onClick={() => send({ text: old.text, replaces_id: null }, false)}
            >
              {t('remembered.keep_both')}
            </button>
          ) : null}
        </div>
      ) : null}
      <div className="row g10 aic-box">
        <input
          className="f14 grow aic-input"
          value={text}
          maxLength={MAX.shared}
          placeholder={t('remembered.ph')}
          aria-label={t('remembered.ph')}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.nativeEvent.isComposing) teach();
          }}
        />
        <button
          type="button"
          className="aic-send"
          aria-label={t('remembered.teach')}
          disabled={busy || !text.trim()}
          onClick={teach}
        >
          <ArrowUpIcon width={17} height={17} strokeWidth={2.4} />
        </button>
      </div>
    </div>
  );
}

const keyOf = (r: RememberedRow) => `${r.ref.kind}:${r.ref.id}`;

export function RememberedMain(p: {
  book: RememberedBook;
  calls: AiCalls;
  /** 我是谁：「你教的」 */
  me: string;
  onOpenTicket: (id: string) => void;
}) {
  const t = useT();
  const { book, calls } = p;
  const { list, reload } = book;
  const q = book.q.trim();
  const [onlyUnused, setOnlyUnused] = useState(false);
  const [error, setError] = useState<Failure | null>(null);
  /** 刚删的先藏起来，过几秒（或离开这页）才真的删，这之间能撤销 */
  const [gone, setGone] = useState<RememberedRow | null>(null);
  const pending = useRef<{ r: RememberedRow; timer: ReturnType<typeof setTimeout> } | null>(null);

  const flush = useCallback(async () => {
    const x = pending.current;
    if (!x) return;
    pending.current = null;
    clearTimeout(x.timer);
    const { kind, id } = x.r.ref;
    await (kind === 'shared'
      ? calls.deleteLesson(id, x.r.rev)
      : kind === 'mine'
        ? calls.deleteMemory(id)
        : calls.forget(id));
  }, [calls]);
  useEffect(() => () => void flush().catch(() => {}), [flush]);
  const settle = () =>
    flush()
      .catch((e: unknown) => setError(failureOf(e)))
      .then(() => reload())
      .catch(() => {});
  const remove = (r: RememberedRow) => {
    setError(null);
    void settle();
    setGone(r);
    const timer = setTimeout(
      () => void settle().then(() => setGone((g) => (g === r ? null : g))),
      UNDO_MS,
    );
    pending.current = { r, timer };
  };
  const undo = () => {
    if (pending.current) clearTimeout(pending.current.timer);
    pending.current = null;
    setGone(null);
  };
  const seeUnused = () => {
    book.setQ('');
    setOnlyUnused(true);
    void book.more(true).catch(() => {});
  };

  const items = (list?.items ?? []).filter((r) => !onlyUnused || unused(r));
  const first = items.filter((r) => r.can.decide);
  const rest = items.filter((r) => !r.can.decide);
  const row = (r: RememberedRow) =>
    gone && keyOf(gone) === keyOf(r) ? (
      <div key={keyOf(r)} className="col g8 rm-item rm-gone">
        <div className="row g8 rm-bar" role="status">
          <span className="f13 grow">{t('remembered.forgot', { text: r.text })}</span>
          <button type="button" className="f13 w6 wb-link rv-plain" onClick={undo}>
            {t('remembered.undo')}
          </button>
        </div>
        {r.ref.kind === 'shared' && r.status === 'active' ? (
          <span className="f12 t3">{t('remembered.forgot_note')}</span>
        ) : null}
      </div>
    ) : (
      <Row
        key={keyOf(r)}
        r={r}
        me={p.me}
        calls={calls}
        onChanged={reload}
        onDelete={remove}
        onUnused={seeUnused}
        onOpenTicket={p.onOpenTicket}
      />
    );
  return (
    <main className="glass panel col grow wb-main">
      <div className="row g10 aic-head">
        <span className="aic-ic is-lg">
          <BookIcon width={16} height={16} />
        </span>
        <div className="col grow aic-head-txt">
          <span className="f16 w7 ell">{t('remembered.title')}</span>
          <span className="f12 t3 ell">{t('remembered.sub')}</span>
        </div>
        <label className="cc-search cc-search-sm rm-search">
          <SearchIcon width={14} height={14} />
          <input
            value={book.q}
            maxLength={100}
            placeholder={t('remembered.search')}
            aria-label={t('remembered.search')}
            onChange={(e) => {
              setOnlyUnused(false);
              book.setQ(e.target.value);
            }}
          />
        </label>
      </div>
      <ScrollArea className="grow rm-scroll" style={{ minHeight: 0 }}>
        <div className="col g12 rm-list">
          {error ? <Failed e={error} /> : null}
          {onlyUnused ? (
            <div className="row g8 rm-bar">
              <span className="f13 grow">{t('remembered.unused_on', { n: items.length })}</span>
              <button
                type="button"
                className="f13 w6 wb-link rv-plain"
                onClick={() => setOnlyUnused(false)}
              >
                {t('remembered.unused_off')}
              </button>
            </div>
          ) : null}
          {first.length ? <div className="card rm-card is-first">{first.map(row)}</div> : null}
          {rest.length ? <div className="card rm-card">{rest.map(row)}</div> : null}
          {list?.has_more ? (
            <button
              type="button"
              className="cc-btn cc-btn-sm cc-btn-sec rm-more"
              onClick={() => void book.more().catch(() => {})}
            >
              {t('remembered.more')}
            </button>
          ) : null}
          {!list && book.failed ? (
            <Empty icon={<BookIcon width={21} height={21} />} title={t('remembered.failed')}>
              <button
                type="button"
                className="cc-btn cc-btn-sm cc-btn-sec"
                onClick={() => void reload().catch(() => {})}
              >
                {t('remembered.retry')}
              </button>
            </Empty>
          ) : null}
          {list && !list.items.length ? (
            q && list.total ? (
              <Empty
                icon={<SearchIcon width={21} height={21} />}
                title={t('remembered.none', { q })}
              >
                {t('remembered.none_sub')}
              </Empty>
            ) : (
              <Empty icon={<BookIcon width={21} height={21} />} title={t('remembered.empty')}>
                {t('remembered.empty_sub')}
                <br />
                {t('remembered.empty_sub2')}
              </Empty>
            )
          ) : null}
        </div>
      </ScrollArea>
      <Teach calls={calls} onChanged={reload} onUnused={seeUnused} />
    </main>
  );
}
