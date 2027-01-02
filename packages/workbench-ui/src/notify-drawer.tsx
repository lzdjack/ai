// The bell in the top bar and its drawer (P10c; design PC-插件运行态规范 tile 3, 01 §10.8): the
// person's notices, newest first, a burst merged into one entry; 全部 / 待我处理; reading one (or all)
// on any device clears the unread mark everywhere through the change stream.
import type {
  DecideConfirmRequest,
  NotificationItem,
  NotificationList,
  NotifySettingsView,
  UpdateNotifySettings,
} from '@cloudcraft/core-protocol';
import { extPluginOf } from '@cloudcraft/core-protocol';
import { BellIcon, DockTile, ScrollArea, useT, type DockKind } from '@cloudcraft/ui-kit';
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { ago } from './intake-parts.tsx';

/** The caller's notices and notification settings in one workspace (06 §2.8, §3.7). */
export interface NotifyCalls {
  notifications(): Promise<NotificationList>;
  markRead(id: string): Promise<unknown>;
  markAllRead(): Promise<unknown>;
  /** writes a notice that pops up on every device of the caller (「发条测试通知」) */
  sendTest(): Promise<unknown>;
  settings(): Promise<NotifySettingsView>;
  saveSettings(body: UpdateNotifySettings): Promise<NotifySettingsView>;
}

/** steps of the release flow: the notice comes from Dock 发布 */
const RELEASE_EVENTS = new Set([
  'release_relay',
  'merge_review',
  'approval_waiting',
  'retest_ready',
  'retest_passed',
  'released',
  'released_test',
  'delivery_failed',
]);

/** Which module a notice comes from, shown as that module's Dock icon. */
export function noticeSource(n: Pick<NotificationItem, 'event_type' | 'ref_type'>): DockKind {
  if (n.event_type.startsWith('ext:')) return 'market';
  if (n.ref_type?.startsWith('ai_')) return 'ai';
  if (n.ref_type === 'request') return 'project';
  if (n.ref_type !== 'ticket') return 'settings';
  return RELEASE_EVENTS.has(n.event_type) ? 'release' : 'project';
}

export function NotifyBell(p: {
  calls: NotifyCalls;
  /** reads now and again whenever a notice of the caller changes (live.follow) */
  follow: (read: () => Promise<unknown>) => () => void;
  /** a clicked notice: open what it is about */
  onOpen: (n: NotificationItem) => void;
  /** answers a plugin's confirmation card (06 §12.3 item 5) */
  onDecide?: (id: string, answer: DecideConfirmRequest) => Promise<unknown>;
  /** a plugin's own mark, for the notices it sent */
  pluginMark?: (moduleId: string) => ReactNode;
}) {
  const t = useT();
  const { calls, follow } = p;
  const [list, setList] = useState<NotificationList | null>(null);
  const [open, setOpen] = useState(false);
  const [only, setOnly] = useState<'all' | 'mine'>('all');
  const load = useCallback(() => calls.notifications().then(setList), [calls]);
  useEffect(() => follow(load), [follow, load]);
  useEffect(() => {
    if (!open) return;
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    window.addEventListener('keydown', esc);
    return () => window.removeEventListener('keydown', esc);
  }, [open]);

  const unread = list?.unread ?? 0;
  const items = (list?.items ?? []).filter((n) => only === 'all' || (n.actionable && !n.read_at));
  const minutes = Math.round((list?.burst_window_sec ?? 300) / 60);
  // the confirmation card being answered, and what went wrong answering one
  const [deciding, setDeciding] = useState<string | null>(null);
  const [refusal, setRefusal] = useState<{ id: string; text: string } | null>(null);
  const decide = (n: NotificationItem, answer: DecideConfirmRequest) => {
    if (!p.onDecide || !n.confirm || deciding) return;
    setDeciding(n.confirm.id);
    setRefusal(null);
    p.onDecide(n.confirm.id, answer)
      .catch((e: unknown) =>
        setRefusal({ id: n.id, text: (e as { message?: string }).message ?? String(e) }),
      )
      .finally(() => {
        setDeciding(null);
        void load();
      });
  };
  // a plugin's own notice carries the plugin's mark
  const pluginTile = (n: NotificationItem) => {
    const by = n.ref_type === 'ticket' ? null : extPluginOf(n.event_type);
    return by ? p.pluginMark?.(by) : undefined;
  };
  const click = (n: NotificationItem) => {
    if (!n.read_at) void calls.markRead(n.id).then(load, () => {});
    setOpen(false);
    p.onOpen(n);
  };

  return (
    <div style={{ position: 'relative' }}>
      <button
        type="button"
        className={`cc-bell${open ? ' is-on' : ''}`}
        aria-label={unread ? t('nt.bell.unread', { count: unread }) : t('nt.bell')}
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        <BellIcon width={15} height={15} strokeWidth={2} />
        {unread ? <b /> : null}
      </button>
      {open ? (
        <>
          <div className="nt-scrim" onClick={() => setOpen(false)} />
          <div className="nt-drawer" role="dialog" aria-label={t('nt.title')}>
            <div className="row g8 nt-drawer-h">
              <span className="f15 w7 grow">{t('nt.title')}</span>
              <span className="cc-seg cc-seg-xs" role="tablist">
                <span
                  role="tab"
                  aria-selected={only === 'all'}
                  className={only === 'all' ? 'on' : undefined}
                  onClick={() => setOnly('all')}
                >
                  {unread ? t('nt.tab.all_n', { count: unread }) : t('nt.tab.all')}
                </span>
                <span
                  role="tab"
                  aria-selected={only === 'mine'}
                  className={only === 'mine' ? 'on' : undefined}
                  onClick={() => setOnly('mine')}
                >
                  {list?.unread_actionable
                    ? t('nt.tab.mine_n', { count: list.unread_actionable })
                    : t('nt.tab.mine')}
                </span>
              </span>
            </div>
            <ScrollArea style={{ flex: 1, minHeight: 0 }}>
              {items.length ? (
                <div className="col">
                  {items.map((n) =>
                    n.confirm ? (
                      <ConfirmRow
                        key={n.id}
                        n={n}
                        mark={p.pluginMark?.(n.confirm.module_id)}
                        busy={deciding === n.confirm.id}
                        refusal={refusal?.id === n.id ? refusal.text : null}
                        onDecide={p.onDecide ? (answer) => decide(n, answer) : undefined}
                      />
                    ) : (
                      <button
                        key={n.id}
                        type="button"
                        className={`nt-row${n.severity === 'critical' ? ' is-critical' : ''}${n.read_at ? ' is-read' : ''}`}
                        onClick={() => click(n)}
                      >
                        {pluginTile(n) ?? <DockTile kind={noticeSource(n)} />}
                        <div className="col grow" style={{ minWidth: 0 }}>
                          <div className="row g6">
                            <span className="f12 w7 grow ell">
                              {n.count > 1
                                ? t('nt.merged.title', { title: n.title, count: n.count })
                                : n.title}
                            </span>
                            <span className="f11 t3" style={{ flex: 'none' }}>
                              {ago(t, n.created_at)}
                            </span>
                            {n.read_at ? null : (
                              <span className="nt-unread" aria-label={t('nt.unread')} />
                            )}
                          </div>
                          <div className="row g6" style={{ marginTop: 3 }}>
                            <span className={`f11 grow ell ${n.count > 1 ? 't3' : 't2'}`}>
                              {n.count > 1 ? t('nt.merged.hint', { minutes }) : n.body}
                            </span>
                            {n.severity === 'critical' ? (
                              <span className="cc-tag cc-tag-r" style={{ flex: 'none' }}>
                                {t('nt.critical')}
                              </span>
                            ) : null}
                          </div>
                        </div>
                      </button>
                    ),
                  )}
                </div>
              ) : (
                <div className="f12 t3 nt-empty">
                  {list ? t(only === 'all' ? 'nt.empty.all' : 'nt.empty.mine') : t('set.loading')}
                </div>
              )}
            </ScrollArea>
            {unread ? (
              <div className="row nt-drawer-f">
                <span className="grow" />
                <button
                  type="button"
                  className="ob-lnk f12 w6"
                  onClick={() => void calls.markAllRead().then(load, () => {})}
                >
                  {t('nt.read_all')}
                </button>
              </div>
            ) : null}
          </div>
        </>
      ) : null}
    </div>
  );
}

/**
 * A plugin asks to confirm one of its actions (design tile 3): 不同意 / its own label. Once someone
 * answered, it stays struck through with who did, for everyone it was asked of. The plugin gave no answer:
 * it waits for somebody to look and say whether it is run again.
 */
function ConfirmRow(p: {
  n: NotificationItem;
  mark: ReactNode;
  busy: boolean;
  refusal: string | null;
  onDecide?: (answer: DecideConfirmRequest) => void;
}) {
  const t = useT();
  const c = p.n.confirm!;
  const unsure = c.state === 'unsure';
  const done = c.state !== 'pending' && !unsure;
  return (
    <div className={`nt-row nt-confirm${done ? ' is-gone' : ''}${unsure ? ' is-unsure' : ''}`}>
      {p.mark ?? <DockTile kind="market" />}
      <div className="col grow" style={{ minWidth: 0 }}>
        <div className="row g6">
          <span className="f12 w7 grow ell nt-confirm-t">{p.n.title}</span>
          <span className="f11 t3" style={{ flex: 'none' }}>
            {ago(t, p.n.created_at)}
          </span>
        </div>
        <div className="row g8" style={{ marginTop: 4 }}>
          <span className="f11 t2 grow" style={{ minWidth: 0 }}>
            {done
              ? t(c.state === 'approved' ? 'nt.confirm.approved' : 'nt.confirm.declined', {
                  name: c.decided_by ?? '',
                })
              : unsure
                ? t('nt.confirm.unsure', { name: c.decided_by ?? '' })
                : p.n.body}
          </span>
          {done || !p.onDecide ? null : (
            <>
              <button
                type="button"
                className="cc-btn cc-btn-xs cc-btn-sec"
                disabled={p.busy}
                onClick={() =>
                  p.onDecide?.(unsure ? { approve: true, looked: 'done' } : { approve: false })
                }
              >
                {t(unsure ? 'nt.confirm.done' : 'nt.confirm.decline')}
              </button>
              <button
                type="button"
                className="cc-btn cc-btn-xs cc-btn-pri"
                disabled={p.busy}
                onClick={() =>
                  p.onDecide?.(unsure ? { approve: true, looked: 'again' } : { approve: true })
                }
              >
                {unsure ? t('nt.confirm.again') : (c.confirm_label ?? t('nt.confirm.approve'))}
              </button>
            </>
          )}
        </div>
        {p.refusal ? <div className="f11 nt-confirm-err">{p.refusal}</div> : null}
      </div>
    </div>
  );
}
