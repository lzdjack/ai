import {
  isItemPage,
  isPageSlot,
  kindOfPage,
  PAGE_PARTS,
  type ItemPage,
  type LayoutContent,
  type LayoutVersion,
  type LayoutView,
  type OpLogItem,
  type UiSpec,
} from '@cloudcraft/core-protocol';
import { HistoryIcon, PencilIcon, ScrollArea, UndoIcon, useT } from '@cloudcraft/ui-kit';
import { UiLayout } from '@cloudcraft/ui-spec-react';
import { useEffect, useState } from 'react';
import { errText } from './onboarding-parts.tsx';
import { dayTime } from './intake-parts.tsx';
import type { SlotProps } from './layout-slot.tsx';
import { compareTabs } from './layout-editor-parts.ts';
import { LayoutConfirm } from './layout-confirm.tsx';
import { pageLines, shownRows, slotTitle, type PagePlugins } from './item-page-parts.ts';

/** 「第 N 版和现在比」: one line per kind of change, tab names after a tag (design PC-可搭界面-历史版本). */
function Compare(p: { old: LayoutContent; now: LayoutContent; plugins: PagePlugins }) {
  const t = useT();
  if (!isItemPage(p.old) && !isItemPage(p.now)) return <CompareTabs old={p.old} now={p.now} />;
  if (!isItemPage(p.old) || !isItemPage(p.now)) return null;
  const lines = pageLines(t, p.now, p.old, p.plugins);
  if (!lines.length) return <div>{t('ly.same')}</div>;
  return <Lines xs={lines} />;
}
const Lines = ({ xs }: { xs: string[] }) => (
  <div className="col g6 f13">
    {xs.map((x) => (
      <span key={x}>{x}</span>
    ))}
  </div>
);
/** 事项页那时候的样子：每一处放了什么，按先后 */
function PageThen({ page, plugins }: { page: ItemPage; plugins: PagePlugins }) {
  const t = useT();
  return (
    <div className="col g12">
      {PAGE_PARTS.map((part) => (
        <div key={part} className="col g6">
          <b className="f12 t3">{t('ip.part.' + part)}</b>
          <div className="row g6 ly-wrap">
            {shownRows(t, page, part, plugins).map((x) => (
              <span key={x.id} className="cc-tag cc-tag-n">
                {x.name}
              </span>
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}
function CompareTabs({ old, now }: { old: UiSpec; now: UiSpec }) {
  const t = useT();
  const d = compareTabs(old, now);
  if (!d.missing.length && !d.added.length && !d.changed.length) return <div>{t('ly.same')}</div>;
  if (d.same[0] === '' || d.changed[0] === '') return <div>{t('ly.changed_content')}</div>;
  const names = (xs: string[]) => xs.map((name) => t('ly.quote', { name })).join(t('ly.sep'));
  return (
    <div className="col g8">
      {(
        [
          ['missing', 'cc-tag-r', names(d.missing) + t('ly.tab_word')],
          ['added', 'cc-tag-g', names(d.added) + t('ly.tab_word')],
          ['changed', 'cc-tag-o', names(d.changed) + t('ly.tab_word')],
          ['same', 'cc-tag-n', d.same.join(t('ly.sep'))],
        ] as const
      )
        .filter(([k]) => d[k].length)
        .map(([k, tone, text]) => (
          <div key={k} className="row g10">
            <span className={'cc-tag ' + tone}>{t('ly.diff.' + k)}</span>
            <span>{text}</span>
          </div>
        ))}
    </div>
  );
}

export function LayoutHistory({
  slot,
  ticket,
  host,
  plugins = {},
  kindName = (kind) => kind,
}: SlotProps & { plugins?: PagePlugins; kindName?: (kind: string) => string }) {
  const t = useT(),
    c = host.calls;
  const title = slotTitle(t, slot, kindName);
  const ofKind = kindOfPage(slot);
  /** 事项页的说法；某一种单独的那份又不一样 */
  const say = (key: string) => (ofKind ? `ip.kind_${key}` : `ip.${key}`);
  const [rev, refresh] = useState(0);
  const [items, setItems] = useState<LayoutVersion[]>([]);
  const [cursor, next] = useState<string | null>(null);
  const [removed, setRemoved] = useState<OpLogItem[]>([]);
  const [selected, select] = useState(0);
  const [source, setSource] = useState<LayoutContent>();
  const [now, setNow] = useState<LayoutContent>();
  const [view, show] = useState<LayoutView | null>(null);
  const [error, fail] = useState('');
  const [busy, setBusy] = useState(false);
  const [deleting, askDelete] = useState(false);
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
          if (isItemPage(r.layout.spec)) return;
          const v = await c.preview(slot, { spec: r.layout.spec, ticket });
          if (live) show(v);
        })
        .catch((e) => live && fail(errText(e)));
    return () => {
      live = false;
    };
  }, [slot, c, selected, ticket]);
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
        <div className="row g10 ly-head">
          <HistoryIcon width={22} height={22} />
          <div className="grow col g4">
            <b className="f18">
              {title} · {t('ly.history')}
            </b>
            <span className="t3 f12">
              {[current ? t('ly.versions_n', { n: current }) : '', t('ly.history_hint')]
                .filter(Boolean)
                .join(' · ')}
            </span>
          </div>
          <button className="cc-btn cc-btn-sm cc-btn-sec" onClick={() => go('board')}>
            {t('ly.back')}
          </button>
          <button className="cc-btn cc-btn-sm cc-btn-sec" onClick={() => go('edit')}>
            <PencilIcon width={14} height={14} />
            {t('ly.back_edit')}
          </button>
        </div>
        <ScrollArea className="grow">
          <div className="ly-body col g12">
            {error && <div className="cc-uis-fail">{error}</div>}
            {selected ? (
              <>
                <div className="row">
                  <b className="grow">{t('ly.selected', { n: selected })}</b>
                  <span className="t3 f12">
                    {t(isPageSlot(slot) ? 'ip.history_preview' : 'ly.history_preview')}
                  </span>
                </div>
                <div className="cc-card ly-body">
                  {source && isItemPage(source) ? (
                    <PageThen page={source} plugins={plugins} />
                  ) : (
                    <UiLayout
                      view={view}
                      onRetry={() => {
                        const n = selected;
                        select(0);
                        setTimeout(() => select(n));
                      }}
                      onRef={host.onRef}
                      onLink={host.onLink}
                      onAction={() => {}}
                      busy
                    />
                  )}
                </div>
              </>
            ) : (
              !error &&
              (current ? (
                <UiLayout view={null} />
              ) : (
                <div className="cc-uis-empty">
                  {t(removed.length ? 'ly.history_gone' : 'ly.history_none')}
                </div>
              ))
            )}
          </div>
        </ScrollArea>
      </main>
      <aside className="glass panel col wb-rail">
        <ScrollArea className="grow">
          <div className="col g12">
            {!!current && (
              <div className="cc-card col g8 ly-stack">
                <b className="t3 f12">{t('ly.versions')}</b>
                {items.map((x) => (
                  <button
                    key={x.version_no}
                    className={
                      'col g4 ly-item ly-ver' + (x.version_no === selected ? ' is-on' : '')
                    }
                    onClick={() => {
                      fail('');
                      select(x.version_no);
                    }}
                  >
                    <span className="row g6 ly-nowrap">
                      <b className="f14">{t('ly.version', { n: x.version_no })}</b>
                      {x.is_current && <span className="cc-tag cc-tag-g">{t('ly.current')}</span>}
                      <span className="grow" />
                      <span className="t3 f12 ly-ellipsis">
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
              <div className="cc-card col g10 ly-stack ly-compare">
                <b className="t2 f13">{t('ly.compare', { n: selected })}</b>
                <Compare old={source} now={now} plugins={plugins} />
                <span className="t2 f13 ly-rule">
                  {t('ly.revert_hint_named', {
                    n: current + 1,
                    name: title,
                    old: current,
                  })}
                </span>
                <button
                  className="cc-btn cc-btn-pri"
                  disabled={busy}
                  onClick={() => void run(() => c.revert(slot, selected, current))}
                >
                  <UndoIcon width={15} height={15} />
                  {t('ly.revert', { n: selected })}
                </button>
              </div>
            ) : null}
            {removed.length > 0 && (
              <div className="cc-card col g8 ly-stack">
                <b className="t3 f12">{t(isPageSlot(slot) ? 'ip.reset_before' : 'ly.deleted')}</b>
                {removed.map((r) => (
                  <div key={r.id} className="row g6">
                    <div className="col grow g4">
                      <b>
                        {r.entity_display && r.entity_display !== 'layout.deleted'
                          ? slotTitle(t, r.entity_display, kindName)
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
                onClick={() => askDelete(true)}
              >
                {t(isPageSlot(slot) ? say('reset') : 'ly.delete')}
              </button>
            )}
          </div>
        </ScrollArea>
      </aside>
      {deleting && (
        <LayoutConfirm
          danger
          title={
            isPageSlot(slot)
              ? t(say('reset_title'), { name: kindName(ofKind ?? '') })
              : t('ly.delete_title', { name: title })
          }
          text={
            isPageSlot(slot)
              ? t(say('reset_text'), { name: kindName(ofKind ?? '') })
              : t('ly.delete_confirm', { name: title })
          }
          ok={t(isPageSlot(slot) ? say('reset') : 'ly.delete')}
          onOk={() => void run(() => c.remove(slot))}
          onClose={() => askDelete(false)}
        />
      )}
    </>
  );
}
