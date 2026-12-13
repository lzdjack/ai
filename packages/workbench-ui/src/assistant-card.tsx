// The confirm card of the global assistant (06 §11.3; 01 §4): what it would change, one line per
// ticket, and what became of it. The card shows what the database says each time it is read; the
// caller confirms or cancels with the card's own token. The ticket's AI shows the same card for what it
// would tell the Bot (bot_instruct): one ticket, the one it is on, so without the list of tickets. A
// plugin's tool (plugin_call) is one thing about one ticket or project, with what the plugin answered.
import type {
  AssistantActionItem,
  AssistantActionView,
  AssistantPluginCall,
} from '@cloudcraft/core-protocol';
import {
  BotIcon,
  Button,
  CheckBoldIcon,
  CloseIcon,
  LoaderIcon,
  PlugIcon,
  UndoIcon,
  WarnIcon,
  useT,
  type Translate,
} from '@cloudcraft/ui-kit';
import { useEffect, useState, type ReactNode } from 'react';
import { errText } from './onboarding-parts.tsx';
import { shortTime } from './ticket-map.ts';

const TAG = {
  pending: 'b',
  executed: 'g',
  partial_failed: 'o',
  expired: 'n',
  cancelled: 'n',
} as const;

function Mark({ item }: { item: AssistantActionItem }) {
  if (item.result === 'done')
    return (
      <span className="ast-ck is-done">
        <CheckBoldIcon width={11} height={11} />
      </span>
    );
  if (item.result === 'failed')
    return (
      <span className="ast-ck is-failed">
        <CloseIcon width={11} height={11} strokeWidth={2.6} />
      </span>
    );
  return <span className="ast-ck" />;
}

const CHANGED = 'assistant_action.changed';

function note(item: AssistantActionItem, closed: boolean, t: Translate) {
  if (item.result === 'done') return t('ast.card.item_done');
  if (item.error === CHANGED) return t('ast.card.item_changed');
  if (item.result === 'failed') return itemError(item.error, t);
  if (item.result === 'skipped')
    return t('ast.card.item_skipped', { why: itemError(item.error, t) });
  return closed ? t('ast.card.item_not_run') : '';
}

export function ConfirmCard(p: {
  action: AssistantActionView;
  onResolve: (decision: 'confirm' | 'cancel') => Promise<void>;
  /** its time is up while it is on screen: read it again */
  onExpire: () => void;
  onOpenTicket?: (id: string) => void;
}) {
  const t = useT();
  const a = p.action;
  const [busy, setBusy] = useState<'confirm' | 'cancel' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const live = !!a.token;
  const { onExpire } = p;
  useEffect(() => {
    if (!live) return;
    const left = new Date(a.expires_at).getTime() - Date.now();
    const id = setTimeout(onExpire, Math.max(1000, left + 500));
    return () => clearTimeout(id);
  }, [live, a.expires_at, onExpire]);
  const call = a.plugin;
  // the plugin works on after a reload: read the card again until it has answered
  useEffect(() => {
    if (!a.plugin?.running) return;
    const id = setTimeout(onExpire, 3000);
    return () => clearTimeout(id);
  }, [a, onExpire]);
  const run = async (d: 'confirm' | 'cancel') => {
    setBusy(d);
    setError(null);
    try {
      await p.onResolve(d);
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy(null);
    }
  };
  const included = a.items.filter((i) => i.included);
  const done = included.filter((i) => i.result === 'done').length;
  const left = included.filter((i) => i.result !== 'done').length;
  const changed = a.items.some((i) => i.error === CHANGED);
  const off = included.some((i) => i.off_target);
  const retry = a.status === 'partial_failed';
  // an item whose ticket changed is not run again (06 §11.3)
  const again = included.filter(
    (i) => i.result === 'pending' || (i.result === 'failed' && i.error !== CHANGED),
  ).length;
  // what the Bot is told, and the way it reaches it
  const how = a.action_type === 'bot_instruct' ? included[0]?.how : undefined;
  const bot = a.action_type === 'bot_instruct';
  const failed = bot ? included.find((i) => i.result === 'failed' || i.result === 'skipped') : null;
  const missed = call && a.items[0]?.result === 'failed';
  let foot: ReactNode = null;
  if (call)
    foot = call.running
      ? t('ast.card.plugin.running')
      : live
        ? null
        : changed
          ? t('ast.card.plugin.foot.changed')
          : missed
            ? t('ast.card.plugin.foot.failed')
            : a.status === 'partial_failed' || a.status === 'pending'
              ? t('ast.card.plugin.foot.expired')
              : a.status === 'cancelled'
                ? t('ast.card.plugin.foot.cancelled')
                : null;
  else if (bot)
    foot =
      a.status === 'executed'
        ? t(`ast.card.bot.executed.${how}`)
        : a.status === 'cancelled'
          ? t('ast.card.bot.cancelled')
          : changed
            ? t('ast.card.bot.changed')
            : a.status === 'expired' || !live
              ? t('ast.card.bot.expired')
              : null;
  else if (a.status === 'executed') foot = t('ast.card.foot.executed', { n: done });
  else if (a.status === 'cancelled')
    foot = t(done ? 'ast.card.foot.cancelled_part' : 'ast.card.foot.cancelled', { done, left });
  else if (a.status === 'expired')
    foot = t(changed ? 'ast.card.foot.changed' : 'ast.card.foot.expired');
  else if (retry && !live)
    foot = t(again ? 'ast.card.foot.part_expired' : 'ast.card.foot.part_changed', { done, left });
  return (
    <div className="card ast-card">
      <div className="row g8">
        <span
          className={`wb-icbox ${call || (bot && how !== 'reject') ? 'is-blue' : 'is-red'}`}
          style={{ width: 26, height: 26, borderRadius: 8 }}
        >
          {call ? (
            <PlugIcon width={14} height={14} />
          ) : bot ? (
            <BotIcon width={14} height={14} />
          ) : (
            <UndoIcon width={14} height={14} strokeWidth={2.2} />
          )}
        </span>
        <span className="f14 w7 grow">
          {call
            ? t('ast.card.plugin.title', { name: call.module_name, title: call.title })
            : bot
              ? t('ast.card.bot.title')
              : t('ast.card.reject', { n: included.length })}
        </span>
        <span className={`cc-tag cc-tag-${call?.running ? 'b' : TAG[a.status]}`}>
          {t(
            call?.running
              ? 'ast.card.running'
              : call && a.status === 'partial_failed'
                ? 'ast.card.plugin.failed'
                : `ast.card.status.${a.status}`,
          )}
        </span>
      </div>
      {a.comment ? (
        <div className="ast-card-cm">
          <div className="f11 t3">{t(bot ? 'ast.card.bot.comment' : 'ast.card.comment')}</div>
          <div className="f13" style={{ marginTop: 3 }}>
            {a.comment}
          </div>
        </div>
      ) : null}
      {off && live ? (
        <div className="cc-banner cc-banner-err" style={{ marginTop: 10 }}>
          <WarnIcon width={14} height={14} />
          <span>{t('ast.card.off_target')}</span>
        </div>
      ) : null}
      {call ? (
        <PluginBody
          action={a}
          call={call}
          live={live}
          {...(p.onOpenTicket ? { onOpenTicket: p.onOpenTicket } : {})}
        />
      ) : bot ? (
        live ? (
          <div className="f12 t2" style={{ marginTop: 10, lineHeight: 1.6 }}>
            {t(`ast.card.bot.way.${how}`)}
          </div>
        ) : null
      ) : (
        <div className="col ast-card-items">
          {a.items.map((i) => {
            const why = note(i, !live, t);
            return (
              <div key={i.target_id} className="row g8 ast-card-it">
                <Mark item={i} />
                <span className="col grow" style={{ minWidth: 0 }}>
                  <span className="row g6">
                    <span className={`f13 w6 ell${i.included ? '' : ' t3'}`}>{i.label}</span>
                    {i.off_target ? (
                      <span className="cc-tag cc-tag-r">{t('ast.card.off_tag')}</span>
                    ) : null}
                  </span>
                  {why ? (
                    <span
                      className={`f12 ${i.result === 'failed' ? 'ast-red' : i.result === 'done' ? 'ast-green' : 't3'}`}
                    >
                      {why}
                    </span>
                  ) : null}
                </span>
                <button
                  type="button"
                  className="f12 wb-link rv-plain"
                  onClick={() => p.onOpenTicket?.(i.target_id)}
                >
                  {t('ast.row.open')}
                </button>
              </div>
            );
          })}
        </div>
      )}
      {live && failed ? (
        <div className="cc-banner cc-banner-err" style={{ marginTop: 10 }}>
          <WarnIcon width={14} height={14} />
          <span>{itemError(failed.error, t)}</span>
        </div>
      ) : null}
      {live && a.drifted ? (
        <div className="cc-banner cc-banner-warn" style={{ marginTop: 10 }}>
          <WarnIcon width={14} height={14} />
          <span>
            {t(
              call ? 'ast.card.plugin.drifted' : bot ? 'ast.card.bot.drifted' : 'ast.card.drifted',
            )}
          </span>
        </div>
      ) : null}
      {live && error ? (
        <div className="cc-banner cc-banner-err" style={{ marginTop: 10 }} role="alert">
          <WarnIcon width={14} height={14} />
          <span>{error}</span>
        </div>
      ) : null}
      {live ? (
        <div className="row g8" style={{ marginTop: 12 }}>
          <Button
            size="sm"
            variant={call || (bot && how !== 'reject') ? 'pri' : 'red'}
            disabled={!!busy || a.drifted}
            onClick={() => void run('confirm')}
          >
            {busy === 'confirm' ? <LoaderIcon width={13} height={13} className="ast-spin" /> : null}
            {t(
              busy === 'confirm'
                ? 'ast.card.running'
                : call
                  ? retry
                    ? 'ast.card.plugin.again'
                    : 'ast.card.plugin.confirm'
                  : bot
                    ? retry
                      ? 'ast.card.bot.again'
                      : `ast.card.bot.confirm.${how}`
                    : retry
                      ? 'ast.card.retry'
                      : 'ast.card.confirm',
              { n: retry ? again : included.length },
            )}
          </Button>
          <Button size="sm" disabled={!!busy} onClick={() => void run('cancel')}>
            {t(retry && !bot && !call ? 'ast.card.cancel_left' : 'ast.card.cancel')}
          </Button>
          <span className="grow" />
          <span className="f12 t3">{t('ast.card.valid', { at: shortTime(a.expires_at, t) })}</span>
        </div>
      ) : foot ? (
        <div className="f12 t3" style={{ marginTop: 10 }}>
          {foot}
        </div>
      ) : null}
    </div>
  );
}

/** What a plugin would run, about what and with what; afterwards what it answered, as plain text. */
function PluginBody(p: {
  action: AssistantActionView;
  call: AssistantPluginCall;
  live: boolean;
  onOpenTicket?: (id: string) => void;
}) {
  const t = useT();
  const { call } = p;
  const i = p.action.items[0]!;
  const bad = i.result === 'failed';
  return (
    <>
      <div className="col ast-card-items">
        <div className="wb-kv">
          <span className="t3">{t(`ast.card.plugin.about.${call.about}`)}</span>
          <span className="row g6" style={{ minWidth: 0 }}>
            <span className="ell w6">{i.label}</span>
            {i.off_target ? <span className="cc-tag cc-tag-r">{t('ast.card.off_tag')}</span> : null}
            {call.about === 'ticket' ? (
              <button
                type="button"
                className="f12 wb-link rv-plain"
                onClick={() => p.onOpenTicket?.(i.target_id)}
              >
                {t('ast.row.open')}
              </button>
            ) : null}
          </span>
        </div>
        {call.arguments.map((x) => (
          <div key={x.name} className="wb-kv">
            <span className="t3 mono">{x.name}</span>
            <span className="ast-card-arg">{x.value}</span>
          </div>
        ))}
      </div>
      {p.live ? (
        <div className="f12 t2" style={{ marginTop: 10, lineHeight: 1.6 }}>
          {t(call.read_only ? 'ast.card.plugin.reads' : 'ast.card.plugin.writes')}
        </div>
      ) : null}
      {i.output ? (
        <div className="ast-card-cm">
          <div className={`f11 ${bad ? 'ast-red' : 't3'}`}>
            {t(bad ? 'ast.card.plugin.error' : 'ast.card.plugin.output')}
          </div>
          <div className="f13 ast-card-out">{i.output}</div>
        </div>
      ) : null}
    </>
  );
}

/** An item's reason on a confirm card: the server's error words, or a plain sentence. */
function itemError(code: string | null, t: Translate): string {
  if (!code) return '';
  const key = `error.${code}`;
  const text = t(key);
  return text === key ? t('error.assistant_action.item_failed') : text;
}
