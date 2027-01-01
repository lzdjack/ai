// 编辑页面（docs/10 §8.1～§8.3，设计 PC-编辑页面）：左边一份名单，右边就是正开着的这张单照草稿画出来的样子。
// 点保存才存成新的一版，大家才看到；两个人同时改，后存的先看到提醒。
import {
  checkLayout,
  DEFAULT_ITEM_PAGE,
  dropEntry,
  isItemPage,
  isMyTab,
  ITEM_PAGE_SLOT,
  MY_TAB,
  MY_TABS_MAX,
  placeEntry,
  renameEntry,
  tidyItemPage,
  withEntries,
  type ItemPage,
  type ItemPageView,
  type LayoutCatalog,
  type LayoutView,
  type PagePart,
  type UiSpec,
} from '@cloudcraft/core-protocol';
import {
  CloseIcon,
  EyeIcon,
  HistoryIcon,
  PencilIcon,
  PlusIcon,
  ScrollArea,
  Seg,
  SparkleOutlineIcon,
  useT,
  WarnIcon,
} from '@cloudcraft/ui-kit';
import { UiLayout } from '@cloudcraft/ui-spec-react';
import { useCallback, useEffect, useState, type ReactNode, type SyntheticEvent } from 'react';
import { ago } from './intake-parts.tsx';
import {
  pageLines,
  shownRows,
  spareRows,
  spreadPart,
  type PagePlugins,
} from './item-page-parts.ts';
import { LayoutConfirm } from './layout-confirm.tsx';
import { insertPart } from './layout-editor-parts.ts';
import type { OwnTabEdit } from './layout-editor.tsx';
import {
  LayoutContent,
  useLayoutView,
  type LayoutCalls,
  type LayoutHost,
  type LayoutPage,
} from './layout-slot.tsx';
import { errText } from './onboarding-parts.tsx';

interface Draft {
  was: ItemPage;
  now: ItemPage;
  base: number | null;
  draft_id?: string;
}
type Newer = NonNullable<LayoutView['layout']>;

/** 现在用的事项页，别人改了马上跟着变；正在编辑的时候给草稿 */
export function useItemPage(p: {
  calls: LayoutCalls;
  follow: (read: () => Promise<unknown>) => () => void;
  /** 打开着的搭界面的页 */
  at: LayoutPage | null;
}) {
  const { calls, follow, at } = p;
  const t = useT();
  const [view, setView] = useState<ItemPageView>();
  const load = useCallback(() => calls.itemPage().then(setView, () => {}), [calls]);
  useEffect(() => follow(load), [follow, load]);
  const editing = at?.slot === ITEM_PAGE_SLOT && at.page === 'edit';
  const from = editing ? at.draft : undefined;
  const [draft, setDraft] = useState<Draft | null>(null);
  const [part, setPart] = useState<PagePart>('tabs');
  const [catalog, setCatalog] = useState<LayoutCatalog>();
  const [newer, setNewer] = useState<Newer | null>(null);
  /** 正在看别人刚存的那一版 */
  const [looking, setLooking] = useState<ItemPage | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!editing) return;
    let live = true;
    void Promise.all([
      calls.source(ITEM_PAGE_SLOT),
      from ? calls.draft(from) : null,
      calls.catalog(ITEM_PAGE_SLOT),
    ])
      .then(([r, d, cat]) => {
        if (!live) return;
        const was = r.layout && isItemPage(r.layout.spec) ? r.layout.spec : DEFAULT_ITEM_PAGE;
        const now = d && isItemPage(d.spec) ? d.spec : was;
        setCatalog(cat);
        setDraft({
          was,
          now,
          base: d ? d.base_version_no : (r.layout?.version_no ?? null),
          ...(from ? { draft_id: from } : {}),
        });
      })
      .catch((e) => live && setError(errText(e)));
    return () => {
      live = false;
      setDraft(null);
      setNewer(null);
      setLooking(null);
      setError('');
      setPart('tabs');
    };
  }, [editing, from, calls]);
  const dirty =
    !!draft &&
    (!!draft.draft_id ||
      JSON.stringify(tidyItemPage(draft.now)) !== JSON.stringify(tidyItemPage(draft.was)));
  const change = (fn: (page: ItemPage) => ItemPage) => {
    setError('');
    setLooking(null);
    setDraft((d) => d && { ...d, now: fn(d.now) });
  };
  /** 存成新的一版；`over` 是看过别人那一版以后还要用自己的 */
  const save = async (over?: number) => {
    if (!draft) return false;
    setBusy(true);
    setError('');
    try {
      await calls.save(ITEM_PAGE_SLOT, {
        spec: tidyItemPage(draft.now),
        base_version_no: over ?? draft.base,
        ...(draft.draft_id ? { draft_id: draft.draft_id } : {}),
      });
      await load();
      return true;
    } catch (e) {
      const x = e as { code?: string; status?: number; data?: Newer };
      if (x.code === 'layout.stale' && x.data) setNewer(x.data);
      else setError(x.status ? errText(e) : t('ip.offline'));
      return false;
    } finally {
      setBusy(false);
    }
  };
  const look = async () => {
    if (!newer) return;
    if (looking) return setLooking(null);
    try {
      const r = await calls.source(ITEM_PAGE_SLOT, newer.version_no);
      if (r.layout && isItemPage(r.layout.spec)) setLooking(r.layout.spec);
    } catch (e) {
      setError(errText(e));
    }
  };
  return {
    /** 现在该照哪份画 */
    page: (editing && (looking ?? draft?.now)) || (view?.page ?? DEFAULT_ITEM_PAGE),
    /** 读到过了：还没读到之前先用默认的 */
    ready: !!view,
    canEdit: !!view?.can_edit,
    editing,
    draft: editing ? draft : null,
    part,
    setPart,
    catalog,
    dirty,
    change,
    save,
    look,
    newer,
    looking,
    error,
    busy,
  };
}
export type ItemPageEdit = ReturnType<typeof useItemPage>;

const fresh = () => {
  const spec: UiSpec = {
    root: 'p',
    elements: { p: { type: 'page', props: {}, children: [] } },
  };
  return spec;
};

/** 搭某一个标签时交给编辑器的 */
export function ownTabEdit(edit: ItemPageEdit, host: LayoutHost, id: string): OwnTabEdit | null {
  const spec = edit.draft?.now.built[id];
  if (!spec) return null;
  const back = () => host.open({ slot: ITEM_PAGE_SLOT, page: 'edit' });
  return {
    spec,
    name: edit.draft!.now.tabs.find((e) => e.id === id)?.name ?? '',
    dirty: edit.dirty,
    onDone: (next) => {
      edit.change((p) => ({ ...p, built: { ...p.built, [id]: next } }));
      back();
    },
    onBack: back,
  };
}

const PARTS: { key: string; parts: PagePart[] }[] = [
  { key: 'tabs', parts: ['tabs'] },
  { key: 'actions', parts: ['actions'] },
  { key: 'list', parts: ['fields', 'groups'] },
  { key: 'side', parts: ['side'] },
];
const segOf = (part: PagePart) => PARTS.find((x) => x.parts.includes(part))!.key;

/** 左边的名单 */
export function ItemPageEditor(p: {
  host: LayoutHost;
  edit: ItemPageEdit;
  plugins: PagePlugins;
  /** 右边正看着的标签 */
  tab: string;
  onTab: (id: string) => void;
}) {
  const t = useT();
  const { host, edit, plugins } = p;
  const { draft, part, dirty, busy, newer, catalog } = edit;
  const [naming, setNaming] = useState<string | null>(null);
  const [over, setOver] = useState<string | null>(null);
  const [leaving, askLeave] = useState<(() => void) | null>(null);
  useEffect(() => {
    host.guard(dirty ? (go) => askLeave(() => go) : null);
    return () => host.guard(null);
  }, [dirty, host]);
  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = true;
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);
  const leave = (go: () => void) => (dirty ? askLeave(() => go) : go());
  const close = () => host.open(null);
  const save = async (over?: number) => {
    if (await edit.save(over)) close();
  };
  const build = (id: string) => host.open({ slot: ITEM_PAGE_SLOT, page: 'edit', tab: id });
  const addMine = () => {
    if (!draft) return;
    const id = MY_TAB + crypto.randomUUID().replaceAll('-', '').slice(0, 8);
    const spec = fresh();
    insertPart(spec, 'card', spec.root, t);
    const name = t('ip.new_tab');
    edit.change((page) => ({
      ...withEntries(
        page,
        'tabs',
        renameEntry(placeEntry(spreadPart(page, 'tabs', plugins), id), id, name),
      ),
      built: { ...page.built, [id]: JSON.parse(JSON.stringify(spec)) as UiSpec },
    }));
    p.onTab(id);
    build(id);
  };
  const broken = (id: string) => {
    const spec = draft?.now.built[id];
    return !!spec && !!catalog && !checkLayout(spec, { slot: ITEM_PAGE_SLOT, catalog }).ok;
  };

  function list(at: PagePart) {
    if (!draft) return null;
    const rows = shownRows(t, draft.now, at, plugins);
    const spare = spareRows(t, draft.now, at, plugins);
    const put = (fn: (all: ReturnType<typeof spreadPart>) => ReturnType<typeof spreadPart>) =>
      edit.change((page) => withEntries(page, at, fn(spreadPart(page, at, plugins))));
    const mayName = at === 'tabs' || at === 'actions';
    const full = at === 'fields' && rows.length >= 2;
    const move = (id: string, to: number) => {
      const rest = rows.filter((x) => x.id !== id);
      put((all) => placeEntry(all, id, rest[to]?.id ?? null));
    };
    const mine = draft.now.tabs.filter((e) => isMyTab(e.id) && !e.off).length;
    return (
      <>
        {rows.map((x, i) => (
          <div
            key={x.id}
            className={`cc-ip-row${(at === 'tabs' && p.tab === x.id) || over === x.id ? ' is-on' : ''}`}
            style={x.gone ? { opacity: 0.6 } : undefined}
            draggable={naming !== x.id}
            onDragStart={(e) => {
              e.dataTransfer.setData('text/plain', x.id);
              e.dataTransfer.effectAllowed = 'move';
            }}
            onDragOver={(e) => {
              e.preventDefault();
              setOver(x.id);
            }}
            onDragLeave={() => setOver(null)}
            onDragEnd={() => setOver(null)}
            onDrop={(e) => {
              e.preventDefault();
              setOver(null);
              const id = e.dataTransfer.getData('text/plain');
              // 放到谁身上，就占谁的位置
              if (id !== x.id && rows.some((y) => y.id === id)) move(id, i);
            }}
          >
            <button
              type="button"
              className="cc-ip-grip rv-plain"
              aria-label={t('ip.move', { name: x.name })}
              title={t('ip.move_hint')}
              onKeyDown={(e) => {
                const by = e.key === 'ArrowUp' ? -1 : e.key === 'ArrowDown' ? 1 : 0;
                if (!by) return;
                e.preventDefault();
                if (i + by >= 0 && i + by < rows.length) move(x.id, i + by);
              }}
            >
              ⋮⋮
            </button>
            {naming === x.id ? (
              <input
                className="cc-input cc-input-sm grow"
                autoFocus
                maxLength={20}
                aria-label={t('ly.caption')}
                defaultValue={x.name}
                onFocus={(e) => e.currentTarget.select()}
                onBlur={(e) => {
                  const name = e.target.value.trim();
                  setNaming(null);
                  // 自己搭的一定要有名字；别的空着就是用回原来的
                  if (name === x.name || (!name && x.mine)) return;
                  put((all) => renameEntry(all, x.id, name === (x.was ?? '') ? '' : name));
                }}
                onKeyDown={(e) => {
                  if (e.nativeEvent.isComposing) return;
                  if (e.key === 'Enter') e.currentTarget.blur();
                  if (e.key === 'Escape') {
                    e.currentTarget.value = x.name;
                    e.currentTarget.blur();
                  }
                }}
              />
            ) : (
              <button
                type="button"
                className="rv-plain grow ell"
                style={{ textAlign: 'left', font: 'inherit', color: 'inherit', minWidth: 0 }}
                title={mayName ? t('ip.rename_hint') : undefined}
                onClick={() => {
                  if (at === 'tabs' && !x.gone && p.tab !== x.id) p.onTab(x.id);
                  else if (mayName && !x.gone) setNaming(x.id);
                }}
              >
                {x.name}
              </button>
            )}
            {naming === x.id ? null : x.gone ? (
              <span className="f11" style={{ flex: 'none', color: 'var(--ink-orange)' }}>
                {t('ip.plugin_off')}
              </span>
            ) : x.mine ? (
              <button
                type="button"
                className="cc-uis-link f11"
                style={{ flex: 'none', ...(broken(x.id) ? { color: 'var(--ink-red)' } : {}) }}
                onClick={() => build(x.id)}
              >
                {t(broken(x.id) ? 'ip.mine_broken' : 'ip.mine')}
              </button>
            ) : x.was || x.from ? (
              <span className="f11 t3 ell" style={{ maxWidth: 120 }}>
                {x.was ? t('ip.was', { name: x.was }) : x.from}
              </span>
            ) : null}
            {mayName && !x.gone && naming !== x.id && (at !== 'tabs' || p.tab === x.id) ? (
              <button
                type="button"
                className="cc-ip-x"
                aria-label={t('ip.rename', { name: x.name })}
                title={t('ip.rename_hint')}
                onClick={() => setNaming(x.id)}
              >
                <PencilIcon width={12} height={12} />
              </button>
            ) : null}
            {at === 'groups' ? null : x.kept ? (
              <span className="f11 t3" style={{ flex: 'none' }}>
                {t('ip.always')}
              </span>
            ) : (
              <button
                type="button"
                className="cc-ip-x"
                aria-label={t('uis.take_off', { name: x.name })}
                onClick={() => {
                  put((all) =>
                    at === 'fields' ? all.filter((e) => e.id !== x.id) : dropEntry(all, x.id),
                  );
                  if (at === 'tabs' && p.tab === x.id) p.onTab('chat');
                }}
              >
                <CloseIcon width={12} height={12} />
              </button>
            )}
          </div>
        ))}
        {at === 'tabs' && mine < MY_TABS_MAX ? (
          <button
            type="button"
            className="cc-uis-link row g6 f13"
            style={{ padding: '7px 4px' }}
            onClick={addMine}
          >
            <PlusIcon width={13} height={13} />
            {t('ip.add_tab')}
          </button>
        ) : null}
        {spare.length ? <div className="ip-sec">{t('ip.spare')}</div> : null}
        {spare.map((x) => (
          <div key={x.id} className="cc-ip-more">
            <span className="grow ell">{x.name}</span>
            {x.from ? <span className="f11 t3">{x.from}</span> : null}
            <button
              type="button"
              className="cc-uis-link row g4 f12"
              disabled={full}
              title={full ? t('ip.fields_full') : undefined}
              onClick={() => {
                put((all) => {
                  // 去掉过的放回原处
                  const i = all.findIndex((e) => e.id === x.id);
                  return placeEntry(all, x.id, i < 0 ? null : (all[i + 1]?.id ?? null));
                });
                if (at === 'tabs') p.onTab(x.id);
              }}
            >
              <PlusIcon width={12} height={12} />
              {t('ip.put_on')}
            </button>
          </div>
        ))}
      </>
    );
  }

  return (
    <section className="glass panel col ip-panel">
      <div className="row g8 ip-head">
        <span className="f16 w7 grow">{t('ip.edit')}</span>
        <button
          type="button"
          className="cc-btn cc-btn-xs cc-btn-sec"
          title={t('ly.history')}
          aria-label={t('ly.history')}
          onClick={() => leave(() => host.open({ slot: ITEM_PAGE_SLOT, page: 'history' }))}
        >
          <HistoryIcon width={13} height={13} />
        </button>
        <button
          type="button"
          className="cc-btn cc-btn-xs cc-btn-sec"
          onClick={() => leave(() => host.ask(t('ly.item_page')))}
        >
          <SparkleOutlineIcon width={13} height={13} />
          {t('ip.say')}
        </button>
      </div>
      <div className="ip-seg">
        <Seg
          size="sm"
          value={segOf(part)}
          onChange={(k) => {
            const next = PARTS.find((x) => x.key === k)!.parts[0]!;
            edit.setPart(next);
            setNaming(null);
            // 右栏只在「对话」旁边看得到
            if (next === 'side') p.onTab('chat');
          }}
          items={PARTS.map((x) => ({ key: x.key, label: t('ip.seg.' + x.key) }))}
        />
      </div>
      {newer ? (
        <div className="col g8 ip-warn" role="alert">
          <span className="row g6">
            <WarnIcon width={15} height={15} />
            <span className="grow">
              {t('ly.conflict', {
                n: newer.version_no,
                base: draft?.base ?? 0,
                who: newer.saved_by,
                date: ago(t, newer.saved_at),
              })}
            </span>
          </span>
          <span className="row g8">
            <button
              type="button"
              className="cc-btn cc-btn-xs cc-btn-sec"
              onClick={() => void edit.look()}
            >
              {edit.looking ? t('ip.see_mine') : t('ly.see', { n: newer.version_no })}
            </button>
            <button
              type="button"
              className="cc-btn cc-btn-xs cc-btn-sec"
              disabled={busy}
              onClick={() => void save(newer.version_no)}
            >
              {t('ip.use_mine', { n: newer.version_no + 1 })}
            </button>
          </span>
          {edit.looking && draft ? (
            <span className="col g4 f12 t2">
              {pageLines(t, draft.now, edit.looking, plugins).map((x) => (
                <span key={x}>{x}</span>
              ))}
            </span>
          ) : null}
        </div>
      ) : null}
      {edit.error ? (
        <div className="cc-uis-fail ip-warn" role="alert">
          {edit.error}
        </div>
      ) : null}
      <ScrollArea className="grow">
        <div className="col g4 ip-list">
          {!draft && !edit.error ? <UiLayout view={null} /> : null}
          {segOf(part) === 'list' && draft ? (
            <>
              <div className="ip-sec">{t('ip.per_row')}</div>
              {list('fields')}
              <div className="ip-sec">{t('ip.group_order')}</div>
              {list('groups')}
              <label className="ly-field" style={{ paddingTop: 10 }}>
                <span>{t('ip.default_scope')}</span>
                <select
                  className="cc-select cc-select-sm"
                  value={draft.now.list.filter.scope}
                  onChange={(e) => {
                    const scope = e.target.value === 'all' ? 'all' : 'mine';
                    edit.change((page) => ({
                      ...page,
                      list: { ...page.list, filter: { ...page.list.filter, scope } },
                    }));
                  }}
                >
                  <option value="mine">{t('wb.list.mine')}</option>
                  <option value="all">{t('wb.list.all')}</option>
                </select>
              </label>
            </>
          ) : (
            list(part)
          )}
          {part === 'actions' ? <div className="f12 t3 ip-note">{t('ip.actions_note')}</div> : null}
          {part === 'side' ? <div className="f12 t3 ip-note">{t('ip.side_note')}</div> : null}
        </div>
      </ScrollArea>
      <div className="row g8 ip-foot">
        <span className="t3 f12 grow">{t(dirty ? 'ip.draft' : 'ip.no_change')}</span>
        <button type="button" className="cc-btn cc-btn-sm cc-btn-sec" onClick={() => leave(close)}>
          {t('ip.drop')}
        </button>
        <button
          type="button"
          className="cc-btn cc-btn-sm cc-btn-pri"
          disabled={busy || !dirty || !!newer}
          onClick={() => void save()}
        >
          {t(edit.error ? 'ip.retry' : 'ly.save')}
        </button>
      </div>
      {leaving ? (
        <LayoutConfirm
          title={t('ly.leave')}
          text={t('ly.leave_note')}
          ok={t('ly.leave_ok')}
          onOk={leaving}
          onClose={() => askLeave(null)}
        />
      ) : null}
    </section>
  );
}

const stop = (e: SyntheticEvent) => {
  e.preventDefault();
  e.stopPropagation();
};
/** 编辑的时候右边是真的页面，只能看：点了、打字都不会真的执行，滚动照常 */
export function SeeOnly({ on, children }: { on: boolean; children: ReactNode }) {
  if (!on) return children;
  return (
    <div
      className="ip-see"
      onClickCapture={stop}
      onMouseDownCapture={stop}
      onDoubleClickCapture={stop}
      onSubmitCapture={stop}
      onDropCapture={stop}
      onPasteCapture={stop}
      onKeyDownCapture={(e) => {
        if (e.key !== 'Tab') stop(e);
      }}
    >
      {children}
    </div>
  );
}
export function SeeNote() {
  const t = useT();
  return (
    <div className="row g8 f12 t2 ip-see-note">
      <EyeIcon width={13} height={13} />
      <span className="grow">{t('ip.see_note')}</span>
    </div>
  );
}

/** 自己搭的一个标签：打开时按看的人现查；编辑的时候按草稿里的样子查 */
export function OwnTab(p: { host: LayoutHost; id: string; ticket: string; draft?: UiSpec }) {
  return (
    <ScrollArea className="grow" style={{ minHeight: 0 }}>
      <div className="ly-body">
        {p.draft ? <DraftTab {...p} draft={p.draft} /> : <SavedTab {...p} />}
      </div>
    </ScrollArea>
  );
}
function SavedTab(p: { host: LayoutHost; id: string; ticket: string }) {
  const state = useLayoutView(p.host.calls, ITEM_PAGE_SLOT, { ticket: p.ticket, tab: p.id });
  return (
    <LayoutContent host={p.host} slot={ITEM_PAGE_SLOT} ticket={p.ticket} tab={p.id} state={state} />
  );
}
function DraftTab(p: { host: LayoutHost; ticket: string; draft: UiSpec }) {
  const { calls, item } = p.host;
  const [view, setView] = useState<LayoutView | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    let live = true;
    setView(null);
    setError('');
    calls.preview(ITEM_PAGE_SLOT, { spec: p.draft, ticket: p.ticket }).then(
      (v) => live && setView(v),
      (e) => live && setError(errText(e)),
    );
    return () => {
      live = false;
    };
  }, [calls, p.draft, p.ticket]);
  if (error) return <div className="cc-uis-fail">{error}</div>;
  return <UiLayout view={view} {...(item ? { item } : {})} />;
}
