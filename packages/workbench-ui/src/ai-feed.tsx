// 全局 AI 的「动态」与主动检查（AC7d，docs/06 §16.2 D13；docs/10 §17.16 第 32 条）：主动检查发现的和定时跑完的结果，按时间列，能只看没看过的、
// 暂时忽略（24h）、都标成看过；下面配主动检查（默认关、4 项只读核对、多久查一次、立即查一次）以及免打扰。
import {
  AI_PROACTIVE_INTERVALS,
  AI_PROACTIVE_STALE_HOURS,
  type AiFeedList,
  type AiProactiveCheck,
  type AiProactiveConfig,
  type AiProactiveInterval,
  type UpdateAiProactiveConfigRequest,
} from '@cloudcraft/core-protocol';
import {
  CheckIcon,
  ChevronRightIcon,
  Pick,
  RefreshIcon,
  ScrollArea,
  Seg,
  useT,
} from '@cloudcraft/ui-kit';
import { UiCardBlocks } from '@cloudcraft/ui-spec-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { AiCardHandlers } from './ai-routine.tsx';
import type { AiCalls } from './ai-data.ts';
import { shortTime } from './ticket-map.ts';
import { Waiting } from './work-list.tsx';

export type FeedFilter = 'all' | 'unread' | 'proactive' | 'routine';

const CHECK_ORDER: readonly AiProactiveCheck[] = [
  'stale_reviews',
  'stuck_tasks',
  'pending_releases',
  'ops_health',
];

/** 动态：按钮上没看过的件数、列表和主动检查的设置共用一份 */
export function useAiFeed(calls: AiCalls) {
  const [data, setData] = useState<AiFeedList | null>(null);
  const [failed, setFailed] = useState(false);
  const [filter, setFilter] = useState<FeedFilter>('all');
  const reload = useCallback(
    async (f: FeedFilter = filter) => {
      try {
        setData(await calls.feed({ filter: f }));
        setFailed(false);
      } catch (e) {
        setFailed(true);
        throw e;
      }
    },
    [calls, filter],
  );
  useEffect(() => {
    void reload(filter).catch(() => {});
  }, [reload, filter]);
  return {
    data,
    failed,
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

/** 对话头上「动态」点开的浮层（图 PC-全局AI-动态）：点一条看全、标成看过；下面能改主动检查的设置 */
export function AiFeedPop(p: {
  book: AiFeedBook;
  calls: AiCalls;
  h: AiCardHandlers;
  onOpenRoutine: (scheduleId: string) => void;
  onReadChanged?: () => void;
  onOpenNotify?: () => void;
  onClose: () => void;
}) {
  const t = useT();
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  const [setting, setSetting] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => box.current?.focus(), []);
  const items = p.book.data?.items ?? null;
  const act = async (what: () => Promise<unknown>) => {
    setBusy(true);
    try {
      await what();
      await p.book.reload();
      p.onReadChanged?.();
    } catch {
      // 没成就还是原来的样子，能再点
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <div className="ik-popscrim" onClick={p.onClose} />
      <div
        ref={box}
        className="cc-menu gl-feed"
        role="dialog"
        aria-label={t('aic.feed.title')}
        tabIndex={-1}
        onKeyDown={(e) => {
          if (e.key !== 'Escape') return;
          e.stopPropagation();
          p.onClose();
        }}
      >
        <div className="row g8 gl-feed-hd">
          <b className="f15 grow">{t('aic.feed.title')}</b>
          <button
            type="button"
            className="cc-btn cc-btn-sm cc-btn-ghost"
            aria-expanded={setting}
            onClick={() => setSetting(!setting)}
          >
            {t('gl.feed.settings')}
          </button>
          <button
            type="button"
            className="cc-btn cc-btn-sm cc-btn-ghost"
            disabled={busy || !p.book.unread}
            onClick={() => void act(() => p.calls.readAllFeed())}
          >
            {t('gl.feed.read_all')}
          </button>
        </div>
        {setting ? (
          <ScrollArea className="gl-feed-bd">
            <div className="col g12 gl-feed-set">
              <AiFeedRail book={p.book} calls={p.calls} onOpenNotify={p.onOpenNotify} />
            </div>
          </ScrollArea>
        ) : (
          <>
            <div className="gl-feed-seg">
              <Seg<FeedFilter>
                size="xs"
                value={p.book.filter}
                onChange={(k) => p.book.setFilter(k)}
                items={(['all', 'unread', 'proactive', 'routine'] as const).map((key) => ({
                  key,
                  label: t(`aic.feed.filter.${key}`),
                }))}
              />
            </div>
            <ScrollArea className="gl-feed-bd">
              {items?.map((x) => {
                const on = open === x.id;
                const dismissed =
                  !!x.dismissed_until && new Date(x.dismissed_until).getTime() > Date.now();
                return (
                  <div key={x.id} className={`gl-news${x.read_at ? ' is-old' : ''}`}>
                    <i />
                    <div className="grow" style={{ minWidth: 0 }}>
                      <button
                        type="button"
                        className="rv-plain gl-news-hd"
                        aria-expanded={on}
                        onClick={() => {
                          setOpen(on ? null : x.id);
                          if (!x.read_at) void act(() => p.calls.readFeedItem(x.id));
                        }}
                      >
                        <b>{x.title}</b>
                        <span className={`f12 t3${on ? '' : ' ell'}`}>
                          {[
                            t(
                              x.kind === 'proactive'
                                ? 'aic.feed.tag.proactive'
                                : 'aic.feed.tag.routine',
                            ),
                            shortTime(x.created_at, t),
                            on && x.card ? null : x.summary,
                          ]
                            .filter(Boolean)
                            .join(' · ')}
                        </span>
                      </button>
                      {on ? (
                        <div className="col g8 cc-uis gl-news-bd">
                          {x.card ? (
                            <UiCardBlocks spec={x.card} onRef={p.h.onRef} onLink={p.h.onLink} />
                          ) : null}
                          <div className="row g8">
                            {x.kind === 'proactive' ? (
                              <button
                                type="button"
                                className="cc-btn cc-btn-xs cc-btn-sec"
                                disabled={busy || dismissed}
                                onClick={() => void act(() => p.calls.dismissFeedItem(x.id))}
                              >
                                {t(dismissed ? 'aic.feed.dismissed' : 'aic.feed.dismiss')}
                              </button>
                            ) : null}
                            {x.schedule_id ? (
                              <button
                                type="button"
                                className="cc-btn cc-btn-xs cc-btn-sec"
                                onClick={() => p.onOpenRoutine(x.schedule_id!)}
                              >
                                {t('aic.feed.to_routine')}
                              </button>
                            ) : null}
                          </div>
                        </div>
                      ) : null}
                    </div>
                  </div>
                );
              })}
              {items && !items.length ? (
                <div className="f13 t3 gl-feed-none">
                  {t(
                    p.book.filter !== 'all'
                      ? 'aic.feed.empty_filter'
                      : p.book.proactive?.enabled
                        ? 'aic.feed.empty_ok'
                        : 'gl.feed.empty_off',
                  )}
                </div>
              ) : null}
              {items ? null : p.book.failed ? (
                <div className="f13 t3 gl-feed-none">{t('pj.failed')}</div>
              ) : (
                <Waiting rows={3} />
              )}
            </ScrollArea>
          </>
        )}
      </div>
    </>
  );
}

/** 主动检查设置（默认关）与免打扰联动 */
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
                    {t(`aic.proactive.check.${key}_sub`, { hours: cfg.stuck_idle_hours })}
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
