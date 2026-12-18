import type { LayoutVersion, LayoutView, OpLogItem, UiSpec } from '@cloudcraft/core-protocol';
import { HistoryIcon, ScrollArea, useT } from '@cloudcraft/ui-kit';
import { UiLayout } from '@cloudcraft/ui-spec-react';
import { useEffect, useState } from 'react';
import { errText } from './onboarding-parts.tsx';
import { dayTime } from './intake-parts.tsx';
import type { SlotProps } from './layout-slot.tsx';
const count = (spec?: UiSpec) =>
  Object.values(spec?.elements ?? {}).filter((x) => x.type === 'card').length;

export function LayoutHistory({ slot, ticket, host }: SlotProps) {
  const t = useT(),
    c = host.calls;
  const [rev, refresh] = useState(0);
  const [items, setItems] = useState<LayoutVersion[]>([]);
  const [cursor, next] = useState<string | null>(null);
  const [removed, setRemoved] = useState<OpLogItem[]>([]);
  const [selected, select] = useState(0);
  const [source, setSource] = useState<UiSpec>();
  const [now, setNow] = useState<UiSpec>();
  const [view, show] = useState<LayoutView | null>(null);
  const [error, fail] = useState('');
  const [busy, setBusy] = useState(false);
  const current = items[0]?.version_no;
  const go = (page: 'board' | 'edit') =>
    host.open(page === 'board' && slot !== 'board' ? null : { slot, page, ticket });
  useEffect(() => {
    let live = true;
    void c
      .versions(slot)
      .then((r) => {
        if (!live) return;
        setItems(r.items);
        next(r.next_cursor);
        select(r.items[0]?.version_no ?? 0);
      })
      .catch((e) => live && fail(errText(e)));
    void c
      .operationLogs({ segment: 'deleted', entity_type: 'ui_layouts' })
      .then((r) => live && setRemoved(r.items))
      .catch((e) => {
        if (live && e.status !== 403) fail(errText(e));
      });
    void c
      .source(slot)
      .then((r) => live && setNow(r.layout?.spec))
      .catch((e) => live && fail(errText(e)));
    return () => {
      live = false;
    };
  }, [slot, c, rev]);
  useEffect(() => {
    let live = true;
    show(null);
    setSource(undefined);
    if (selected)
      void c
        .source(slot, selected)
        .then(async (r) => {
          if (!live || !r.layout) return;
          setSource(r.layout.spec);
          const v = await c.preview(slot, { spec: r.layout.spec, ticket });
          if (live) show(v);
        })
        .catch((e) => live && fail(errText(e)));
    return () => {
      live = false;
    };
  }, [slot, c, selected, ticket, rev]);
  async function run(fn: () => Promise<unknown>) {
    setBusy(true);
    fail('');
    try {
      await fn();
      select(0);
      refresh((x) => x + 1);
    } catch (e) {
      fail(errText(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <main className="glass panel col grow wb-main">
        <div className="row g10 cc-uis-layout-head">
          <HistoryIcon width={22} height={22} />
          <div className="grow col g4">
            <b className="f18">
              {t('ly.' + slot)} · {t('ly.history')}
            </b>
            <span className="t3 f12">{t('ly.history_hint')}</span>
          </div>
          <button className="cc-btn cc-btn-sm cc-btn-sec" onClick={() => go('board')}>
            {t('ly.back')}
          </button>
          <button className="cc-btn cc-btn-sm cc-btn-sec" onClick={() => go('edit')}>
            {t('ly.back_edit')}
          </button>
        </div>
        <ScrollArea className="grow">
          <div className="cc-uis-layout-body col g12">
            {error && <div className="cc-uis-fail">{error}</div>}
            {selected ? (
              <>
                <div className="row">
                  <b className="grow">{t('ly.selected', { n: selected })}</b>
                  <span className="t3 f12">{t('ly.history_preview')}</span>
                </div>
                <div className="cc-card cc-uis-layout-body">
                  <UiLayout
                    view={view}
                    onRetry={() => refresh((x) => x + 1)}
                    onRef={host.onRef}
                    onLink={host.onLink}
                    onAction={() => {}}
                    busy
                  />
                </div>
              </>
            ) : null}
          </div>
        </ScrollArea>
      </main>
      <aside className="glass panel col wb-rail">
        <ScrollArea className="grow">
          <div className="col g12">
            {!!current && (
              <div className="cc-card col g8 cc-uis-layout-stack">
                <b className="t3 f12">{t('ly.versions')}</b>
                {items.map((x) => (
                  <button
                    key={x.version_no}
                    className={
                      'col g6 cc-uis-layout-item' +
                      (x.version_no === selected ? ' cc-uis-pick' : '')
                    }
                    onClick={() => {
                      fail('');
                      select(x.version_no);
                    }}
                  >
                    <span className="row g6">
                      <b className="f14">{t('ly.version', { n: x.version_no })}</b>
                      {x.is_current && (
                        <span className="f12" style={{ color: 'var(--ink-green)' }}>
                          {t('ly.current')}
                        </span>
                      )}
                      <span className="grow" />
                      <span className="t3 f12">
                        {x.created_by} · {dayTime(x.created_at)}
                      </span>
                    </span>
                    <span className="t2 f13">
                      {[
                        x.reverted_from ? t('ly.reverted', { n: x.reverted_from }) : x.note,
                        x.origin === 'ai_draft' ? t('ly.ai_draft') : '',
                      ]
                        .filter(Boolean)
                        .join(' · ')}
                    </span>
                  </button>
                ))}
                {cursor && (
                  <button
                    className="cc-uis-link"
                    onClick={() =>
                      void c
                        .versions(slot, cursor)
                        .then((r) => {
                          setItems(items.concat(r.items));
                          next(r.next_cursor);
                        })
                        .catch((e) => fail(errText(e)))
                    }
                  >
                    {t('ly.more')}
                  </button>
                )}
              </div>
            )}
            {current && current !== selected && source && now ? (
              <div className="cc-card col g10 cc-uis-layout-stack cc-uis-pick">
                <b>{t('ly.compare', { n: selected })}</b>
                <div>
                  {JSON.stringify(source) === JSON.stringify(now)
                    ? t('ly.same')
                    : count(source) === count(now)
                      ? t('ly.changed_content')
                      : t('ly.changed', { from: count(now), to: count(source) })}
                </div>
                <span className="t2 f13">{t('ly.revert_hint', { n: current + 1 })}</span>
                <button
                  className="cc-btn cc-btn-pri"
                  disabled={busy}
                  onClick={() => void run(() => c.revert(slot, selected, current))}
                >
                  {t('ly.revert', { n: selected })}
                </button>
              </div>
            ) : null}
            {removed.length > 0 && (
              <div className="cc-card col g8 cc-uis-layout-stack">
                <b className="t3 f12">{t('ly.deleted')}</b>
                {removed.map((r) => (
                  <div key={r.id} className="row g6">
                    <div className="col grow g4">
                      <b>
                        {r.entity_display && r.entity_display !== 'layout.deleted'
                          ? t('ly.' + r.entity_display)
                          : t('ly.deleted')}
                      </b>
                      <span className="t3 f12">
                        {r.actor?.name} · {dayTime(r.created_at)}
                      </span>
                    </div>
                    <button
                      className="cc-btn cc-btn-xs cc-btn-sec"
                      disabled={busy}
                      onClick={() =>
                        void run(async () => {
                          const p = await c.restorePreview(r.id);
                          await c.restoreOperation(r.id, p.state_digest, crypto.randomUUID());
                        })
                      }
                    >
                      {t('ly.restore')}
                    </button>
                  </div>
                ))}
              </div>
            )}
            {current && (
              <button
                className="cc-btn cc-btn-red cc-btn-sm"
                disabled={busy}
                onClick={() => {
                  if (window.confirm(t('ly.delete_confirm', { name: t('ly.' + slot) })))
                    void run(() => c.remove(slot));
                }}
              >
                {t('ly.delete')}
              </button>
            )}
          </div>
        </ScrollArea>
      </aside>
    </>
  );
}
