import {
  checkLayout,
  isItemPage,
  LAYOUT_CHILDREN,
  onItem,
  type LayoutCatalog,
  type UiSpec,
  type LayoutView,
  type Member,
} from '@cloudcraft/core-protocol';
import {
  ScrollArea,
  Seg,
  useT,
  CheckIcon,
  SearchIcon,
  LayersIcon,
  FolderIcon,
  FileIcon,
  BoltIcon,
  MessageIcon,
  LinkIcon,
  PlayIcon,
  PlusIcon,
  HistoryIcon,
  WarnIcon,
  PencilIcon,
  ImageIcon,
  BookIcon,
} from '@cloudcraft/ui-kit';
import { UiLayout, UiCardBlocks } from '@cloudcraft/ui-spec-react';
import { useEffect, useState, type ReactNode } from 'react';
import { ago } from './intake-parts.tsx';
import { errText } from './onboarding-parts.tsx';
import { slotTitle } from './item-page-parts.ts';
import { ancestor, dropPart, insertPart, nameOf, parent } from './layout-editor-parts.ts';
import { Properties } from './layout-editor-props.tsx';
import { LayoutConfirm } from './layout-confirm.tsx';
import type { SlotProps } from './layout-slot.tsx';

const partIcons: Record<string, typeof LayersIcon> = {
  cols: LayersIcon,
  tabs: FolderIcon,
  card: FileIcon,
  stats: BoltIcon,
  text: MessageIcon,
  link: LinkIcon,
  button: PlayIcon,
  fields: PencilIcon,
  image: ImageIcon,
  longtext: BookIcon,
};
/** 搭的是事项页里的一个标签：先放回编辑页面的草稿里，不在这里存 */
export interface OwnTabEdit {
  spec: UiSpec;
  name: string;
  /** 编辑页面里还有没保存的 */
  dirty: boolean;
  onDone: (spec: UiSpec) => void;
  onBack: () => void;
}
function PartIcon({ type }: { type: string }) {
  const Icon = partIcons[type];
  if (Icon) return <Icon width={16} height={16} />;
  const path =
    type === 'table'
      ? 'M3 4h18v16H3z M3 10h18 M10 10v10'
      : type === 'group'
        ? 'M3 4h18v6H3z M3 14h18v6H3z'
        : 'M4 5h1m4 0h11M4 12h1m4 0h11M4 19h1m4 0h11';
  return (
    <svg
      aria-hidden
      width="16"
      height="16"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={path} />
    </svg>
  );
}
export function LayoutEditor({
  host,
  slot,
  ticket,
  draft,
  own,
  kindName,
}: SlotProps & { draft?: string; own?: OwnTabEdit; kindName: (kind: string) => string }) {
  const c = host.calls,
    t = useT();
  const [catalog, setCatalog] = useState<LayoutCatalog>();
  const [members, setMembers] = useState<Member[]>([]);
  const [as, who] = useState('');
  const [device, deviceTo] = useState('desktop');
  const [spec, set] = useState<UiSpec>(
    own?.spec ?? {
      root: 'p',
      elements: { p: { type: 'page', props: {}, children: [] } },
    },
  );
  const inTab = !!own;
  const [base, version] = useState<number | null>(null);
  const [conflict, stale] = useState<LayoutView['layout']>();
  const [comparison, compare] = useState<LayoutView>();
  const [cell, chooseCell] = useState(0);
  const [selected, pick] = useState('p');
  const [view, show] = useState<LayoutView>();
  const [tab, switchTo] = useState('');
  const [dirty, mark] = useState(false);
  const unsaved = dirty || !!own?.dirty;
  const [busy, saving] = useState(false);
  const [error, fail] = useState('');
  const [editing, fix] = useState(true);
  const [leaving, askLeave] = useState<(() => void) | null>(null);
  useEffect(() => {
    let live = true;
    void c
      .members()
      .then(
        (m) => live && setMembers(m.filter((x) => x.status === 'active' && x.user_id !== host.me)),
      )
      .catch((e) => live && fail(errText(e)));
    void Promise.all([c.catalog(slot), inTab ? null : draft ? c.draft(draft) : c.source(slot)])
      .then(([cat, r]) => {
        if (!live) return;
        const loaded = r && ('layout' in r ? r.layout : r);
        if (loaded && !isItemPage(loaded.spec)) {
          const was = loaded.spec;
          if ('slot' in loaded && loaded.slot !== slot)
            throw new Error(t('error.layout.draft_not_found'));
          set(was);
          pick(
            Object.keys(was.elements).find((k) => was.elements[k]?.type === 'stats') ?? was.root,
          );
          version('version_no' in loaded ? loaded.version_no : loaded.base_version_no);
        }
        setCatalog(cat);
      })
      .catch((e) => live && fail(errText(e)));
    return () => {
      live = false;
    };
  }, [slot, draft, c, t, host.me, inTab]);
  useEffect(() => {
    if (!unsaved) return;
    const warn = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = true;
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [unsaved]);
  useEffect(() => {
    if (!catalog) return;
    let live = true;
    show(undefined);
    if (!checkLayout(spec, { slot, catalog }).ok) return;
    const timer = setTimeout(() => {
      void c
        .preview(slot, { spec, as_user: as || undefined, ticket })
        .then((v) => live && show(v))
        .catch((e) => live && fail(errText(e)));
    }, 220);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [spec, catalog, as, c, slot, ticket]);
  const e = spec.elements;
  const root = e[spec.root]!;
  const tabs = e[root.children?.[0] ?? ''];
  const keys = tabs?.type === 'tabs' ? (tabs.children ?? []) : [];
  const here = keys.includes(tab) ? tab : (keys[0] ?? spec.root);
  function select(id: string) {
    pick(id);
    fix(true);
    const tab = ancestor(spec, id, 'tab');
    if (tab) switchTo(tab);
  }
  function edit(fn: (s: UiSpec) => string) {
    const s = structuredClone(spec);
    const id = fn(s);
    const clean = JSON.parse(JSON.stringify(s)) as UiSpec;
    set(clean);
    mark(true);
    fail('');
    pick(id);
    fix(checkLayout(clean, { slot, catalog: catalog! }).ok);
    const tab = ancestor(clean, id, 'tab');
    if (tab) switchTo(tab);
  }
  const leave = (go: () => void) => (dirty ? askLeave(() => go) : go());
  useEffect(() => {
    host.guard(unsaved ? (go) => askLeave(() => go) : null);
    return () => host.guard(null);
  }, [unsaved, host]);
  const back = () =>
    own ? own.onBack() : host.open(slot === 'board' ? { slot, page: 'board' } : null);
  async function save(base_version_no: number | null) {
    saving(true);
    fail('');
    try {
      await c.save(slot, { spec, base_version_no, draft_id: draft });
      mark(false);
      back();
    } catch (e) {
      const err = e as { code?: string; data?: LayoutView['layout'] };
      if (err.code === 'layout.stale' && err.data) stale(err.data);
      else fail(errText(e));
    } finally {
      saving(false);
    }
  }
  if (!catalog)
    return (
      <main className="glass panel grow ly-body">
        <button className="cc-uis-link" onClick={back}>
          {t('ly.back')}
        </button>
        {error || <UiLayout view={null} />}
      </main>
    );
  const check = checkLayout(spec, { slot, catalog });
  const problems = check.ok ? [] : check.problems;
  function add(type: string, target = selected) {
    if (!catalog?.parts.includes(type)) return;
    edit((s) =>
      insertPart(s, type, target === spec.root ? here : target, t, catalog.item_fields[0]?.key),
    );
  }
  const box = (id: string, children: ReactNode) => {
    const bad = problems.some((x) => x.element === id || ancestor(spec, x.element, 'card') === id);
    return (
      <div
        key={id}
        role="button"
        tabIndex={0}
        className={bad ? 'cc-uis-bad' : selected === id ? 'cc-uis-pick' : ''}
        onClick={(ev) => {
          ev.stopPropagation();
          select(id);
        }}
        onKeyDown={(ev) => {
          if (ev.key === 'Enter') {
            ev.stopPropagation();
            select(id);
          }
        }}
        draggable
        onDragStart={(ev) => {
          ev.stopPropagation();
          ev.dataTransfer.setData('text/plain', id);
        }}
        onDragOver={(ev) => ev.preventDefault()}
        onDrop={(ev) => {
          ev.preventDefault();
          ev.stopPropagation();
          const key = ev.dataTransfer.getData('text/plain');
          if (!Object.hasOwn(e, key)) {
            add(key, id);
            return;
          }
          const owner = parent(spec, key);
          if (owner && owner === parent(spec, id) && id !== key)
            edit((s) => {
              const a = s.elements[owner]!.children!;
              const i = a.indexOf(id);
              a.splice(a.indexOf(key), 1);
              a.splice(i, 0, key);
              return key;
            });
        }}
      >
        {children}
      </div>
    );
  };
  function draw(id: string): ReactNode {
    const x = e[id]!;
    const children = x.children ?? [];
    if (x.type === 'cols' || x.type === 'group')
      return box(
        id,
        <div
          className={x.type === 'cols' && device !== 'mobile' ? 'cc-uis-cols' : 'cc-uis-group'}
          style={{
            gridTemplateColumns: 'repeat(' + Math.max(1, children.length) + ',minmax(0,1fr))',
          }}
        >
          {x.type === 'group' && !!x.props.title && <b>{String(x.props.title)}</b>}
          {children.map(draw)}
        </div>,
      );
    if (x.type !== 'card') return null;
    const content = view?.spec?.elements[id];
    const state = content?.props.state;
    const pluginBlocked =
      as &&
      state === 'failed' &&
      children.some((key) => {
        const props = e[key]!.props;
        const binds =
          e[key]!.type === 'stats'
            ? (props.items as { bind: { query: string } }[]).map((item) => item.bind)
            : [props.bind as { query: string } | undefined];
        return binds.some(
          (bind) =>
            bind && catalog?.queries.some((q) => q.name === bind.query && q.source !== 'core'),
        );
      });
    return box(
      id,
      <div className="cc-card cc-uis" style={{ width: '100%', height: '100%' }}>
        {(!!x.props.title || !!x.props.note) && (
          <div className="cc-uis-hd">
            <span className="cc-uis-title">{String(x.props.title ?? '')}</span>
            <span className="cc-uis-note">{String(x.props.note ?? '')}</span>
          </div>
        )}
        {state === 'failed' || state === 'empty' ? (
          <div className={'col g6 ' + (state === 'failed' ? 'cc-uis-fail' : 'cc-uis-empty')}>
            <span className="row g6">
              {state === 'failed' && <WarnIcon width={14} height={14} />}
              {state === 'failed'
                ? t(pluginBlocked ? 'ly.plugin_preview' : 'ly.failed')
                : String(
                    x.props.empty ||
                      t(
                        children.length && children.every((k) => e[k]?.type === 'image')
                          ? 'uis.no_images'
                          : 'ly.empty',
                      ),
                  )}
            </span>
            <span className="row g8 ly-wrap">
              {children.map((k) => (
                <button
                  key={k}
                  className="cc-uis-link f12"
                  onClick={(ev) => {
                    ev.stopPropagation();
                    select(k);
                  }}
                >
                  {t('ly.part.' + e[k]!.type)} ›
                </button>
              ))}
            </span>
          </div>
        ) : (
          children.map((k) => {
            const resolved = view?.spec?.elements[k];
            if (!resolved || !view?.spec)
              return box(k, <div className="cc-uis-empty">{t('ly.part.' + e[k]!.type)}</div>);
            return box(
              k,
              <UiCardBlocks
                spec={{
                  root: id,
                  elements: { [id]: { type: 'card', props: {}, children: [k] }, [k]: resolved },
                }}
                onLink={() => select(k)}
                onAction={() => select(k)}
                item={host.item && { save: () => Promise.resolve(), image: host.item.image }}
              />,
            );
          })
        )}
        {!children.length && <div className="cc-uis-drop">{t('ly.drop')}</div>}
      </div>,
    );
  }
  const target = e[selected] ?? root;
  const before = parent(spec, selected);
  const cells = target.type === 'stats' ? (target.props.items as unknown[]) : [];
  const canRemoveCell = cells.length > 2;
  const index = cell < cells.length ? cell : 0;
  return (
    <>
      <aside className="glass panel col ly-parts">
        <ScrollArea className="grow">
          <div className="col g10 ly-stack">
            <div className="row">
              <b className="grow f18">{t('ly.parts')}</b>
              <span className="t3 f12">{t('ly.drag')}</span>
            </div>
            {['structure', 'content'].map((group) => (
              <div key={group} className="col g8">
                <b className="f12 t3">{t('ly.' + group)}</b>
                {(group === 'structure' ? ['cols', 'tabs', 'group', 'card'] : LAYOUT_CHILDREN.card!)
                  .filter((k) => catalog.parts.includes(k))
                  .map((k) => (
                    <button
                      key={k}
                      className="cc-uis-part"
                      draggable
                      onDragStart={(ev) => ev.dataTransfer.setData('text/plain', k)}
                      onClick={() => add(k)}
                    >
                      <PartIcon type={k} />
                      {t('ly.part.' + k)}
                      <span className="grow" />⋮
                    </button>
                  ))}
              </div>
            ))}
            <b className="f12 t3">{t('ly.data')}</b>
            {catalog.queries.map((q) => (
              <div key={q.name} className="row g8">
                <span className="cc-uis-ic">
                  <SearchIcon width={14} height={14} />
                </span>
                <div className="col g4">
                  <b>{nameOf(t, q)}</b>
                  <span className="f12 t3">
                    {q.source === 'core' ? t('ly.core') : q.source} · {t('ly.readonly')}
                  </span>
                </div>
              </div>
            ))}
          </div>
        </ScrollArea>
      </aside>
      <main className="glass panel col grow wb-main">
        <div className="ly-head row g8">
          <button
            className="cc-uis-link"
            style={{ alignSelf: 'center' }}
            onClick={() => leave(back)}
          >
            ‹ {t(own ? 'ip.edit' : 'ly.' + slot)}
          </button>
          <b className="f18">{own ? t('ip.build_title', { name: own.name }) : t('ly.edit')}</b>
          <span className="grow">
            <span className="cc-tag cc-tag-o">{t('ly.draft')}</span>
          </span>
          {own ? null : (
            <>
              <button
                className="cc-btn cc-btn-sm cc-btn-sec"
                onClick={() => leave(() => host.open({ page: 'history', slot, ticket }))}
              >
                <HistoryIcon width={14} height={14} />
                {t('ly.history')}
              </button>
              <button
                className="cc-btn cc-btn-sm cc-btn-sec"
                onClick={() => leave(() => host.ask(slotTitle(t, slot, kindName), !!own))}
              >
                {t('ly.change')}
              </button>
            </>
          )}
          <button
            className="cc-btn cc-btn-sm cc-btn-pri"
            disabled={busy || !check.ok}
            onClick={() => (own ? own.onDone(spec) : void save(base))}
          >
            {t(own ? 'ip.build_done' : 'ly.save')}
          </button>
        </div>
        {conflict && (
          <div className="row g8 ly-warn" role="alert">
            <WarnIcon width={16} height={16} />
            <span className="grow">
              {t('ly.conflict', {
                n: conflict.version_no,
                base: base ?? 0,
                who: conflict.saved_by,
                date: ago(t, conflict.saved_at),
              })}
            </span>
            <button
              className="cc-btn cc-btn-xs cc-btn-sec"
              onClick={() =>
                comparison
                  ? compare(undefined)
                  : void c
                      .source(slot, conflict.version_no)
                      .then((r) => c.preview(slot, { spec: r.layout!.spec, ticket }))
                      .then(compare)
                      .catch((e) => fail(errText(e)))
              }
            >
              {comparison ? t('ly.back') : t('ly.see', { n: conflict.version_no })}
            </button>
            <button
              disabled={!check.ok || busy}
              className="cc-btn cc-btn-xs cc-btn-sec"
              onClick={() => void save(conflict.version_no)}
            >
              {t('ly.overwrite', { n: conflict.version_no + 1 })}
            </button>
          </div>
        )}
        <ScrollArea className="grow">
          <div className="ly-body col g14">
            {error && <div className="cc-uis-fail">{error}</div>}
            {comparison ? (
              <UiLayout view={comparison} />
            ) : (
              <>
                <div className="row g8 ly-wrap">
                  {keys.length > 0 && (
                    <Seg
                      size="xs"
                      value={here}
                      onChange={select}
                      items={keys.map((key) => ({ key, label: String(e[key]!.props.label ?? '') }))}
                    />
                  )}
                  <button className="cc-uis-link" onClick={() => add('tabs')}>
                    + {t('ly.add_tab')}
                  </button>
                  <span className="grow" />
                  <label className="row g6">
                    {t('ly.as')}
                    <select
                      className="cc-select cc-select-sm"
                      value={as}
                      onChange={(ev) => who(ev.target.value)}
                    >
                      <option value="">{t('ly.self')}</option>
                      {members.map((m) => (
                        <option key={m.user_id} value={m.user_id}>
                          {m.display_name}
                        </option>
                      ))}
                    </select>
                  </label>
                  <Seg
                    size="xs"
                    value={device}
                    items={['desktop', 'mobile'].map((key) => ({ key, label: t('ly.' + key) }))}
                    onChange={deviceTo}
                  />
                </div>
                <div
                  className="cc-uis-page"
                  style={{
                    width: '100%',
                    maxWidth: device === 'mobile' ? 390 : undefined,
                    margin: '0 auto',
                  }}
                >
                  {e[here]?.children?.map(draw)}
                  <button
                    className="cc-uis-drop"
                    onClick={() => add('card', here)}
                    onDragOver={(ev) => ev.preventDefault()}
                    onDrop={(ev) => {
                      ev.preventDefault();
                      add(ev.dataTransfer.getData('text/plain'), here);
                    }}
                  >
                    <PlusIcon width={15} height={15} />
                    {t('ly.drop')}
                  </button>
                </div>
              </>
            )}
          </div>
        </ScrollArea>
        <div className="row ly-head g8 f12">
          <button
            className="cc-uis-link"
            style={{ color: check.ok ? 'var(--ink-green)' : 'var(--ink-red)' }}
            onClick={() => fix(false)}
          >
            {check.ok ? (
              <span className="row g6">
                <span className="cc-btn-pri ly-ok">
                  <CheckIcon width={14} height={14} />
                </span>
                {t('ly.passed')}
              </span>
            ) : (
              t('ly.blocked', { n: problems.length })
            )}
          </button>
          <span className="grow t3">
            {t('ly.size', {
              tabs: keys.length,
              cards: Object.values(e).filter((x) => x.type === 'card').length,
              size: (new TextEncoder().encode(JSON.stringify(spec)).length / 1024).toFixed(1),
            })}
          </span>
          {as &&
            t('ly.shared', { name: members.find((x) => x.user_id === as)?.display_name ?? '' })}
        </div>
      </main>
      <aside className="glass panel col ly-props">
        <ScrollArea className="grow">
          <div className="col g10 ly-stack">
            {!check.ok && !editing ? (
              <div className="cc-card col g10 ly-stack">
                <b>{t('ly.problems')}</b>
                {problems.map((x, i) => (
                  <div key={i} className="col g6">
                    <div className="row">
                      <b className="grow">{t('ly.part.' + (e[x.element]?.type ?? 'page'))}</b>
                      <button
                        className="cc-uis-link"
                        onClick={() => select(e[x.element] ? x.element : spec.root)}
                      >
                        {t('ly.fix')}
                      </button>
                    </div>
                    {t(x.code.replace('layout.', 'ly.problem.'), x.params)}
                  </div>
                ))}
              </div>
            ) : (
              <>
                <div className="cc-card col g8 ly-stack">
                  <div className="row g6">
                    {before && (
                      <button className="cc-uis-link" onClick={() => select(before)}>
                        ‹ {t('ly.part.' + e[before]!.type)}
                      </button>
                    )}
                    <b>{t('ly.part.' + target.type)}</b>
                  </div>
                  <Properties
                    key={selected}
                    el={target}
                    index={index}
                    set={chooseCell}
                    side={onItem(slot)}
                    catalog={catalog}
                    change={(props) =>
                      edit((s) => {
                        s.elements[selected]!.props = props;
                        return selected;
                      })
                    }
                  />
                </div>
                {['why', 'action_hint'].map((k, i) => (
                  <div className="cc-card col g8 ly-stack" key={k}>
                    <b className="f13">{t('ly.' + k)}</b>
                    <span className="f13 t2">{t(i ? 'ly.action_note' : 'ly.why_note')}</span>
                  </div>
                ))}
                {before && (
                  <button
                    className="cc-uis-link ly-delete"
                    onClick={() =>
                      edit((s) => {
                        if (canRemoveCell) {
                          s.elements[selected]!.props.items = cells.filter((_, i) => i !== index);
                          chooseCell(0);
                          return selected;
                        }
                        dropPart(s, selected);
                        return before;
                      })
                    }
                  >
                    × {t(canRemoveCell ? 'ly.remove_cell' : 'ly.remove')}
                  </button>
                )}
              </>
            )}
          </div>
        </ScrollArea>
      </aside>
      {leaving && (
        <LayoutConfirm
          title={t('ly.leave')}
          text={t('ly.leave_note')}
          ok={t('ly.leave_ok')}
          onOk={() => {
            mark(false);
            leaving();
          }}
          onClose={() => askLeave(null)}
        />
      )}
    </>
  );
}
