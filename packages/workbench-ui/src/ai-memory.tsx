// AI 同事的记忆与规则（AC7c，docs/06 §16.2 D12）：左栏最下面一行点进来。待你确认的记忆（AI 在读过外部内容的
// 那一轮记下的）、记住的要求（全部列出，含只在某个话题的）、我的记忆（我写的、AI 记下的）、团队知识（成员提、
// 能管 AI 设置的人批准）。右栏说清回答时带上哪些、AI 什么时候自己记、谁看得到。
import type { AiConstraint, AiMemory, AiMemoryList } from '@cloudcraft/core-protocol';
import { BookIcon, PlusIcon, ScrollArea, Seg, useT, type Translate } from '@cloudcraft/ui-kit';
import { useCallback, useEffect, useState, type ReactNode } from 'react';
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

/** 一条记住的要求：改范围、改期限、删除（对话右栏和记忆与规则页共用） */
export function ConstraintRow(p: { c: AiConstraint; calls: AiCalls; onChanged: () => void }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const c = p.c;
  const until = c.expires_at
    ? t('aic.rule.until', { at: shortTime(c.expires_at, t) })
    : t('aic.rule.forever');
  const scope =
    c.scope === 'session' && c.session_title
      ? t('aic.rule.scope.in', { title: c.session_title })
      : t(`aic.rule.scope.${c.scope}`);
  const save = (fn: () => Promise<unknown>) => {
    setBusy(true);
    fn()
      .then(p.onChanged)
      .catch(() => {})
      .finally(() => setBusy(false));
  };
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
      {open ? (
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
      ) : null}
    </div>
  );
}

/** 记忆与规则页要的两份：我的记忆和团队知识、我所有记住的要求；左栏那一行的数字也用它 */
export function useAiMemoryBook(calls: AiCalls) {
  const [memories, setMemories] = useState<AiMemoryList | null>(null);
  const [rules, setRules] = useState<AiConstraint[]>([]);
  const reload = useCallback(async () => {
    const [m, r] = await Promise.all([calls.memories(), calls.constraints()]);
    setMemories(m);
    setRules(r.items);
  }, [calls]);
  useEffect(() => {
    void reload().catch(() => {});
  }, [reload]);
  const pending = (memories?.items ?? []).filter(
    (x) => x.scope === 'user' && x.status === 'pending_confirm',
  ).length;
  return { memories, rules, pending, reload };
}
export type AiMemoryBook = ReturnType<typeof useAiMemoryBook>;

function memoryMeta(m: AiMemory, t: Translate): string {
  const at = shortTime(m.updated_at, t);
  if (m.scope === 'space') {
    if (m.status === 'pending_confirm')
      return t('aic.mem.team.asked', { who: m.author ?? t('aic.mem.someone') });
    return m.author
      ? t('aic.mem.team.by', { who: m.author, at })
      : t('aic.mem.team.approved', { at });
  }
  if (m.by === 'ai')
    return m.source_title
      ? t('aic.mem.by_ai_in', { title: m.source_title, at })
      : t('aic.mem.by_ai', { at });
  return t('aic.mem.by_me', { at });
}

function MemoryRow(p: {
  m: AiMemory;
  /** 能改、能删 */
  edit: boolean;
  /** 团队知识待批准，这个人能批 */
  approve: boolean;
  calls: AiCalls;
  onChanged: () => void;
}) {
  const t = useT();
  const [text, setText] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const run = (fn: () => Promise<unknown>) => {
    setBusy(true);
    fn()
      .then(() => {
        setText(null);
        p.onChanged();
      })
      .catch(() => {})
      .finally(() => setBusy(false));
  };
  const m = p.m;
  if (text !== null)
    return (
      <div className="col g8 aic-mem-row">
        <textarea
          className="f14 aic-mem-input"
          rows={2}
          maxLength={500}
          value={text}
          aria-label={t('aic.mem.edit')}
          onChange={(e) => setText(e.target.value)}
        />
        <div className="row g6">
          <span className="grow" />
          <button
            type="button"
            className="cc-btn cc-btn-xs cc-btn-sec"
            disabled={busy}
            onClick={() => setText(null)}
          >
            {t('aic.mem.cancel')}
          </button>
          <button
            type="button"
            className="cc-btn cc-btn-xs cc-btn-pri"
            disabled={busy || !text.trim()}
            onClick={() => run(() => p.calls.editMemory(m.id, { text: text.trim() }))}
          >
            {t('aic.mem.save')}
          </button>
        </div>
      </div>
    );
  return (
    <div className="row g10 aic-mem-row">
      <div className="col grow aic-mem-txt">
        <span className="f14">{m.text}</span>
        <span className="f12 t3">{memoryMeta(m, t)}</span>
      </div>
      {p.approve ? (
        <span className="row g6 aic-mem-acts">
          <button
            type="button"
            className="f12 t3 rv-plain"
            disabled={busy}
            onClick={() => run(() => p.calls.deleteMemory(m.id))}
          >
            {t('aic.mem.reject')}
          </button>
          <button
            type="button"
            className="f12 w6 wb-link rv-plain"
            disabled={busy}
            onClick={() => run(() => p.calls.confirmMemory(m.id))}
          >
            {t('aic.mem.approve')}
          </button>
        </span>
      ) : p.edit ? (
        <span className="row g6 aic-mem-acts">
          <button type="button" className="f12 t3 rv-plain" onClick={() => setText(m.text)}>
            {t('aic.mem.edit')}
          </button>
          <button
            type="button"
            className="f12 t3 rv-plain"
            disabled={busy}
            onClick={() => run(() => p.calls.deleteMemory(m.id))}
          >
            {t('aic.mem.delete')}
          </button>
        </span>
      ) : null}
    </div>
  );
}

function AddMemory(p: { placeholder: string; onAdd: (text: string) => Promise<unknown> }) {
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const add = () => {
    if (!text.trim() || busy) return;
    setBusy(true);
    p.onAdd(text.trim())
      .then(() => setText(''))
      .catch(() => {})
      .finally(() => setBusy(false));
  };
  return (
    <label className="row g8 aic-mem-add">
      <PlusIcon width={14} height={14} />
      <input
        className="f13 grow"
        value={text}
        maxLength={500}
        placeholder={p.placeholder}
        aria-label={p.placeholder}
        disabled={busy}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.nativeEvent.isComposing) add();
        }}
      />
    </label>
  );
}

function Sec(p: {
  title: string;
  sub: string;
  count?: number;
  tone?: 'n' | 'o';
  className?: string;
  children: ReactNode;
}) {
  return (
    <div className={`card aic-mem-sec${p.className ? ` ${p.className}` : ''}`}>
      <div className="row g8">
        <span className="f15 w7">{p.title}</span>
        {p.count ? (
          <span className={`cc-tag cc-tag-${p.tone ?? 'n'} aic-tag`}>{p.count}</span>
        ) : null}
      </div>
      <div className="f12 t3 aic-mem-sub">{p.sub}</div>
      {p.children}
    </div>
  );
}

/** 中间：页头和四块 */
export function AiMemoryMain(p: { book: AiMemoryBook; calls: AiCalls }) {
  const t = useT();
  const { memories, rules } = p.book;
  const reload = () => void p.book.reload().catch(() => {});
  const items = memories?.items ?? [];
  const pending = items.filter((x) => x.scope === 'user' && x.status === 'pending_confirm');
  const mine = items.filter((x) => x.scope === 'user' && x.status === 'active');
  const team = items.filter((x) => x.scope === 'space');
  const can = !!memories?.can_approve;
  const [busy, setBusy] = useState(false);
  const decide = (fn: () => Promise<unknown>) => {
    setBusy(true);
    fn()
      .then(reload)
      .catch(() => {})
      .finally(() => setBusy(false));
  };
  return (
    <main className="glass panel col grow wb-main">
      <div className="row g10 aic-head">
        <span className="aic-ic is-lg">
          <BookIcon width={16} height={16} />
        </span>
        <div className="col grow aic-head-txt">
          <span className="f16 w7 ell">{t('aic.mem.title')}</span>
          <span className="f12 t3 ell">{t('aic.mem.head')}</span>
        </div>
      </div>
      <ScrollArea className="grow aic-mem-scroll" style={{ minHeight: 0 }}>
        <div className="col g12 aic-mem">
          {pending.length ? (
            <Sec
              title={t('aic.mem.pending')}
              sub={t('aic.mem.pending_sub')}
              count={pending.length}
              tone="o"
              className="is-pending"
            >
              {pending.map((m) => (
                <div key={m.id} className="row g10 aic-mem-row">
                  <div className="col grow aic-mem-txt">
                    <span className="f14">{m.text}</span>
                    <span className="f12 t3">{memoryMeta(m, t)}</span>
                  </div>
                  <button
                    type="button"
                    className="cc-btn cc-btn-sm cc-btn-sec"
                    disabled={busy}
                    onClick={() => decide(() => p.calls.deleteMemory(m.id))}
                  >
                    {t('aic.mem.pending_no')}
                  </button>
                  <button
                    type="button"
                    className="cc-btn cc-btn-sm cc-btn-pri"
                    disabled={busy}
                    onClick={() => decide(() => p.calls.confirmMemory(m.id))}
                  >
                    {t('aic.mem.pending_yes')}
                  </button>
                </div>
              ))}
            </Sec>
          ) : null}
          <Sec title={t('aic.rule.title')} sub={t('aic.mem.rules_sub')} count={rules.length}>
            {rules.length ? (
              rules.map((c) => (
                <div key={c.id} className="aic-mem-rule">
                  <ConstraintRow c={c} calls={p.calls} onChanged={reload} />
                </div>
              ))
            ) : (
              <div className="f12 t3 aic-mem-none">{t('aic.rule.none')}</div>
            )}
          </Sec>
          <Sec
            title={t('aic.mem.mine')}
            sub={t('aic.mem.mine_sub', { n: memories?.keeps ?? 30 })}
            count={mine.length}
          >
            {mine.map((m) => (
              <MemoryRow key={m.id} m={m} edit approve={false} calls={p.calls} onChanged={reload} />
            ))}
            <AddMemory
              placeholder={t('aic.mem.add')}
              onAdd={(text) => p.calls.addMemory({ scope: 'user', text }).then(reload)}
            />
          </Sec>
          <Sec title={t('aic.mem.team')} sub={t('aic.mem.team_sub')} count={team.length}>
            {team.map((m) => (
              <MemoryRow
                key={m.id}
                m={m}
                edit={can || (m.mine && m.status === 'pending_confirm')}
                approve={can && m.status === 'pending_confirm'}
                calls={p.calls}
                onChanged={reload}
              />
            ))}
            <AddMemory
              placeholder={t(can ? 'aic.mem.team_add' : 'aic.mem.team_ask')}
              onAdd={(text) => p.calls.addMemory({ scope: 'space', text }).then(reload)}
            />
          </Sec>
        </div>
      </ScrollArea>
    </main>
  );
}

/** 右栏：回答时带上哪些、AI 什么时候自己记、谁看得到 */
export function AiMemoryRail(p: { keeps: number }) {
  const t = useT();
  return (
    <>
      <div className="card aic-mini">
        <div className="wb-mini">{t('aic.mem.rail.used')}</div>
        {(
          [
            ['aic.rule.title', t('aic.mem.rail.always')],
            ['aic.mem.mine', t('aic.mem.rail.recent', { n: p.keeps })],
            ['aic.mem.team', t('aic.mem.rail.approved')],
          ] as const
        ).map(([k, v], i) => (
          <div key={k} className={`row f13 aic-rt-kv${i ? ' is-sep' : ''}`}>
            <span className="grow t2">{t(k)}</span>
            <span className="w6">{v}</span>
          </div>
        ))}
        <div className="f12 t3 aic-rt-foot">{t('aic.mem.rail.used_foot')}</div>
      </div>
      <div className="card aic-mini">
        <div className="wb-mini">{t('aic.mem.rail.when')}</div>
        <div className="f13 t2 aic-mem-note">{t('aic.mem.rail.when_note')}</div>
      </div>
      <div className="card aic-mini">
        <div className="wb-mini">{t('aic.mem.rail.who')}</div>
        <div className="f13 t2 aic-mem-note">{t('aic.mem.rail.who_note')}</div>
      </div>
    </>
  );
}
