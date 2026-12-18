// AI 同事的「动态」收件箱与主动检查（AC7d，docs/06 §16.2 D13，定稿图 PC-AI同事-动态）：
// 左栏「主对话」正下方点进来。中间按时间收主动检查的发现卡和定时跑完的结果，支持全部 / 未读 / 主动检查 / 定时
// 筛选、单条暂时忽略（24h）、标已读与全部标为已读；右栏配置主动检查（默认关、4 项只读核对、检查频率与超时判定、
// 立即检查一次）以及免打扰联动。
import {
  AI_PROACTIVE_INTERVALS,
  AI_PROACTIVE_STALE_HOURS,
  type AiFeedItem,
  type AiFeedList,
  type AiProactiveCheck,
  type AiProactiveConfig,
  type AiProactiveInterval,
  type UpdateAiProactiveConfigRequest,
} from '@cloudcraft/core-protocol';
import {
  BellIcon,
  CheckIcon,
  ChevronRightIcon,
  Pick,
  RefreshIcon,
  ScrollArea,
  Seg,
  useT,
} from '@cloudcraft/ui-kit';
import { UiCardBlocks } from '@cloudcraft/ui-spec-react';
import { useCallback, useEffect, useState } from 'react';
import type { AiCardHandlers } from './ai-routine.tsx';
import type { AiCalls } from './ai-data.ts';
import { shortTime } from './ticket-map.ts';

export type FeedFilter = 'all' | 'unread' | 'proactive' | 'routine';

const CHECK_ORDER: readonly AiProactiveCheck[] = [
  'stale_reviews',
  'stuck_tasks',
  'pending_releases',
  'ops_health',
];

/** 动态收件箱数据：左栏未读角标、中间列表和右栏主动检查配置共用一份 */
export function useAiFeed(calls: AiCalls) {
  const [data, setData] = useState<AiFeedList | null>(null);
  const [filter, setFilter] = useState<FeedFilter>('all');
  const reload = useCallback(
    async (f: FeedFilter = filter) => {
      const next = await calls.feed({ filter: f });
      setData(next);
    },
    [calls, filter],
  );
  useEffect(() => {
    void reload(filter).catch(() => {});
  }, [reload, filter]);
  return {
    data,
    filter,
    setFilter,
    unread: data?.unread_count ?? 0,
    proactive: data?.proactive ?? null,
    reload,
  };
}
export type AiFeedBook = ReturnType<typeof useAiFeed>;

function errMessage(e: unknown): string {
  if (e instanceof Error && e.message) return e.message;
  return String(e);
}

/** 中间：动态收件箱列表 */
export function AiFeedMain(p: {
  book: AiFeedBook;
  calls: AiCalls;
  h: AiCardHandlers;
  onOpenRoutine: (scheduleId: string) => void;
  onReadChanged?: () => void;
}) {
  const t = useT();
  const [busyId, setBusyId] = useState<string | null>(null);
  const [readingAll, setReadingAll] = useState(false);
  const items = p.book.data?.items ?? [];
  const unread = p.book.unread;
  const enabled = p.book.proactive?.enabled ?? false;

  const markRead = async (item: AiFeedItem) => {
    setBusyId(item.id);
    try {
      await p.calls.readFeedItem(item.id);
      await p.book.reload();
      p.onReadChanged?.();
    } finally {
      setBusyId(null);
    }
  };

  const dismiss = async (item: AiFeedItem) => {
    setBusyId(item.id);
    try {
      await p.calls.dismissFeedItem(item.id);
      await p.book.reload();
      p.onReadChanged?.();
    } finally {
      setBusyId(null);
    }
  };

  const markAllRead = async () => {
    if (!unread || readingAll) return;
    setReadingAll(true);
    try {
      await p.calls.readAllFeed();
      await p.book.reload();
      p.onReadChanged?.();
    } finally {
      setReadingAll(false);
    }
  };

  const emptyText =
    p.book.filter !== 'all'
      ? t('aic.feed.empty_filter')
      : enabled
        ? t('aic.feed.empty_ok')
        : t('aic.feed.empty_off');

  return (
    <main className="glass panel col grow wb-main">
      <div className="row g10 aic-head">
        <span className="aic-ic is-lg">
          <BellIcon width={16} height={16} />
        </span>
        <div className="col grow aic-head-txt">
          <span className="f16 w7 ell">{t('aic.feed.title')}</span>
          <span className="f12 t3 ell">{t('aic.feed.head')}</span>
        </div>
        <button
          type="button"
          className="cc-btn cc-btn-sm cc-btn-sec"
          disabled={!unread || readingAll}
          onClick={() => void markAllRead()}
        >
          <CheckIcon width={13} height={13} strokeWidth={2.4} />
          {t('aic.feed.mark_all_read')}
        </button>
      </div>

      <div className="row g10 aic-feed-bar">
        <Seg<FeedFilter>
          size="sm"
          value={p.book.filter}
          onChange={(k) => p.book.setFilter(k)}
          items={[
            { key: 'all', label: t('aic.feed.filter.all') },
            {
              key: 'unread',
              label:
                unread > 0
                  ? t('aic.feed.filter.unread_n', { n: unread })
                  : t('aic.feed.filter.unread'),
            },
            { key: 'proactive', label: t('aic.feed.filter.proactive') },
            { key: 'routine', label: t('aic.feed.filter.routine') },
          ]}
        />
        <span className="grow" />
        <span className="f12 t3">{t('aic.feed.hint_retention')}</span>
      </div>

      <ScrollArea className="grow aic-mem-scroll" style={{ minHeight: 0 }}>
        <div className="col g12 aic-feed-list">
          {items.length ? (
            items.map((item) => {
              const isUnread = !item.read_at;
              const isBusy = busyId === item.id;
              const isProactive = item.kind === 'proactive';
              const canDismiss = isProactive && item.source_key !== 'paused';
              const isDismissed =
                !!item.dismissed_until && new Date(item.dismissed_until).getTime() > Date.now();
              const footLeft = isProactive
                ? t('aic.feed.foot.proactive')
                : item.skill
                  ? `${t('aic.routine.by_skill', { name: item.skill.name })} · ${t('aic.feed.foot.routine')}`
                  : t('aic.feed.foot.routine');
              return (
                <div
                  key={item.id}
                  className={`card cc-uis aic-feed-card${isUnread ? ' is-unread' : ''}`}
                >
                  <div className="row g8 aic-feed-card-hd">
                    {isUnread ? <span className="aic-feed-dot" aria-hidden="true" /> : null}
                    <span className={`cc-tag ${isProactive ? 'cc-tag-b' : 'cc-tag-n'} aic-tag`}>
                      {t(isProactive ? 'aic.feed.tag.proactive' : 'aic.feed.tag.routine')}
                    </span>
                    <span className="f14 w7 grow ell">{item.title}</span>
                    <span className="f12 t3 aic-feed-when">{shortTime(item.created_at, t)}</span>
                  </div>

                  <div className="col g8">
                    {item.card ? (
                      <UiCardBlocks spec={item.card} onRef={p.h.onRef} onLink={p.h.onLink} />
                    ) : item.summary ? (
                      <div
                        className={`cc-uis-text${item.tone === 'orange' ? ' is-orange' : item.tone === 'red' ? ' is-red' : ''}`}
                      >
                        {item.summary}
                      </div>
                    ) : null}
                  </div>

                  <div className="row g8 aic-feed-card-ft">
                    <span className="f12 t3 grow ell">{footLeft}</span>
                    {canDismiss ? (
                      <button
                        type="button"
                        className="cc-btn cc-btn-xs cc-btn-sec"
                        disabled={isBusy || isDismissed}
                        onClick={() => void dismiss(item)}
                      >
                        {t(isDismissed ? 'aic.feed.dismissed' : 'aic.feed.dismiss')}
                      </button>
                    ) : null}
                    {item.kind === 'routine' && item.schedule_id ? (
                      <button
                        type="button"
                        className="f12 wb-link rv-plain w6 row g4"
                        onClick={() => p.onOpenRoutine(item.schedule_id!)}
                      >
                        {t('aic.feed.to_routine')}
                        <ChevronRightIcon width={12} height={12} />
                      </button>
                    ) : null}
                    {isUnread ? (
                      <button
                        type="button"
                        className="cc-btn cc-btn-xs cc-btn-sec"
                        disabled={isBusy}
                        onClick={() => void markRead(item)}
                      >
                        {t('aic.feed.mark_read')}
                      </button>
                    ) : (
                      <span className="f12 t3">{t('aic.feed.read_done')}</span>
                    )}
                  </div>
                </div>
              );
            })
          ) : (
            <div className="card aic-feed-empty f13 t3">{emptyText}</div>
          )}
        </div>
      </ScrollArea>
    </main>
  );
}

/** 右栏：主动检查设置（默认关）与免打扰联动 */
export function AiFeedRail(p: { book: AiFeedBook; calls: AiCalls; onOpenNotify?: () => void }) {
  const t = useT();
  const cfg: AiProactiveConfig | null = p.book.proactive;
  const [saving, setSaving] = useState(false);
  const [running, setRunning] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const patch = async (body: UpdateAiProactiveConfigRequest) => {
    setSaving(true);
    setErr(null);
    try {
      await p.calls.updateProactive(body);
      await p.book.reload();
    } catch (e) {
      setErr(errMessage(e));
    } finally {
      setSaving(false);
    }
  };

  const runNow = async () => {
    if (running) return;
    setRunning(true);
    setErr(null);
    setNotice(null);
    try {
      const r = await p.calls.runProactiveNow();
      setNotice(
        r.findings === 0
          ? t('aic.proactive.run_done_ok')
          : t('aic.proactive.run_done_found', { n: r.findings }),
      );
      await p.book.reload();
    } catch (e) {
      setErr(errMessage(e));
    } finally {
      setRunning(false);
    }
  };

  if (!cfg) return null;
  const visibleChecks = CHECK_ORDER.filter((c) => c !== 'ops_health' || cfg.can_ops_health);
  const toggleCheck = (key: AiProactiveCheck) => {
    const has = cfg.checks.includes(key);
    const next = has ? cfg.checks.filter((x) => x !== key) : [...cfg.checks, key];
    void patch({ checks: next });
  };

  const lastSummaryText = cfg.last_checked_at
    ? cfg.last_summary && !cfg.last_summary.ok
      ? t('aic.proactive.last_found', {
          at: shortTime(cfg.last_checked_at, t),
          n: cfg.last_summary.findings,
        })
      : t('aic.proactive.last_ok', { at: shortTime(cfg.last_checked_at, t) })
    : t('aic.proactive.last_never');

  return (
    <>
      <div className="card aic-mini">
        <div className="row g8">
          <span className="f14 w7">{t('aic.proactive.title')}</span>
          {!cfg.enabled ? (
            <span className="cc-tag cc-tag-n aic-feed-default-tag">
              {t('aic.proactive.default_off')}
            </span>
          ) : null}
          <span className="grow" />
          <button
            type="button"
            role="switch"
            aria-checked={cfg.enabled}
            aria-label={t('aic.proactive.title')}
            className={`cc-switch${cfg.enabled ? ' on' : ''}`}
            disabled={saving}
            onClick={() => void patch({ enabled: !cfg.enabled })}
          />
        </div>
        <div className="f12 t3 aic-proactive-desc">{t('aic.proactive.desc')}</div>

        {cfg.pause_reason ? (
          <div className="f12 aic-proactive-warn">
            {cfg.pause_reason === 'unseen'
              ? t('aic.proactive.paused_unseen', { n: cfg.unseen_pause_limit })
              : t('aic.proactive.paused_owner_left')}
          </div>
        ) : null}

        <div className="wb-mini">{t('aic.proactive.checks_title')}</div>
        <div className="col">
          {visibleChecks.map((key) => {
            const on = cfg.checks.includes(key);
            return (
              <label key={key} className="row g8 aic-proactive-chk">
                <button
                  type="button"
                  role="checkbox"
                  aria-checked={on}
                  className={`cc-checkbox${on ? ' is-checked' : ''}`}
                  disabled={saving}
                  onClick={() => toggleCheck(key)}
                >
                  {on ? <CheckIcon width={10} height={10} strokeWidth={3} /> : null}
                </button>
                <span className="col grow" style={{ gap: 1, minWidth: 0 }}>
                  <span className="row g6">
                    <span className="f13 w6 ell">{t(`aic.proactive.check.${key}`)}</span>
                    {key === 'ops_health' ? (
                      <span className="cc-tag cc-tag-n aic-feed-default-tag">
                        {t('aic.proactive.check.admin_only')}
                      </span>
                    ) : null}
                  </span>
                  <span className="f11 t3 aic-proactive-sub">
                    {t(`aic.proactive.check.${key}_sub`)}
                  </span>
                </span>
              </label>
            );
          })}
        </div>

        <div className="row g8 aic-proactive-opt">
          <span className="f12 t2 grow">{t('aic.proactive.interval')}</span>
          <Pick<AiProactiveInterval>
            value={cfg.interval_kind}
            className="cc-select-xs"
            style={{ width: 118, flex: 'none' }}
            disabled={saving}
            label={t('aic.proactive.interval')}
            options={AI_PROACTIVE_INTERVALS.map(
              (k) => [k, t(`aic.proactive.interval.${k}`)] as const,
            )}
            onChange={(v) => void patch({ interval_kind: v })}
          />
        </div>

        {cfg.interval_kind === 'daily' ? (
          <div className="row g8 aic-proactive-opt is-compact">
            <span className="f12 t2 grow">{t('aic.proactive.daily_time')}</span>
            <input
              type="time"
              className="cc-input cc-input-xs mono"
              style={{ width: 118, flex: 'none' }}
              value={cfg.daily_time}
              disabled={saving}
              onChange={(e) => {
                if (/^([01]\d|2[0-3]):[0-5]\d$/.test(e.target.value)) {
                  void patch({ daily_time: e.target.value });
                }
              }}
            />
          </div>
        ) : null}

        <div className="row g8 aic-proactive-opt is-compact">
          <span className="f12 t2 grow">{t('aic.proactive.stale_hours')}</span>
          <Pick<string>
            value={String(cfg.stale_hours)}
            className="cc-select-xs"
            style={{ width: 118, flex: 'none' }}
            disabled={saving}
            label={t('aic.proactive.stale_hours')}
            options={AI_PROACTIVE_STALE_HOURS.map(
              (h) => [String(h), t('aic.proactive.hours_n', { n: h })] as const,
            )}
            onChange={(v) => void patch({ stale_hours: Number(v) })}
          />
        </div>

        <button
          type="button"
          className="cc-btn cc-btn-sm cc-btn-sec aic-proactive-run"
          disabled={running || saving}
          onClick={() => void runNow()}
        >
          <RefreshIcon width={13} height={13} />
          {t(running ? 'aic.proactive.running' : 'aic.proactive.run_now')}
        </button>

        {notice ? <div className="f11 aic-proactive-ok">{notice}</div> : null}
        {err ? <div className="f11 aic-proactive-err">{err}</div> : null}
        <div className="f11 t3 aic-proactive-last">{lastSummaryText}</div>
      </div>

      <div className="card aic-mini">
        <div className="wb-mini">{t('aic.proactive.dnd.title')}</div>
        <div className="row g8 aic-proactive-dnd-row">
          <span className="f12 t2">{t('aic.proactive.dnd.range')}</span>
          <span
            className="f13 w6"
            style={{ color: cfg.dnd.enabled ? 'var(--ink-blue)' : 'var(--text-3)' }}
          >
            {cfg.dnd.enabled ? `${cfg.dnd.start} – ${cfg.dnd.end}` : t('aic.proactive.dnd.off')}
          </span>
        </div>
        <div className="f12 t2 aic-proactive-note">
          {cfg.dnd.enabled
            ? t('aic.proactive.dnd.note_on', { end: cfg.dnd.end })
            : t('aic.proactive.dnd.note_off')}
        </div>
        <div className="f12 t3 aic-proactive-pause-foot">
          {t('aic.proactive.dnd.pause_note', { n: cfg.unseen_pause_limit })}
        </div>
        {p.onOpenNotify ? (
          <button
            type="button"
            className="f12 wb-link rv-plain w6 row g4 aic-proactive-goto"
            onClick={p.onOpenNotify}
          >
            {t('aic.proactive.dnd.goto_notify')}
            <ChevronRightIcon width={12} height={12} />
          </button>
        ) : null}
      </div>
    </>
  );
}
