// Dock「插件市场」(01 §15.1; design PC-插件市场): every plugin of the workspace on the left, what the
// open one adds in the middle, what it may reach and which events it hears on the right. Installing,
// switching on and off, upgrading and uninstalling need `core:plugins:manage` (the row's `manage`
// gate); everybody else reads. What a plugin shows elsewhere follows by itself (aboutModules).
import {
  CALL_LIMIT_DEFAULTS,
  CUSTOM_KINDS,
  type AddMarketRequest,
  type ApproveModulePermissionsRequest,
  type CallLimits,
  type CustomKind,
  type HostScope,
  type InstallModuleRequest,
  moduleKinds,
  type ModuleFilter,
  type ModuleList,
  type ModuleListQuery,
  type ModuleExecutor,
  type ModuleRow,
  type SetModuleRuntimeRequest,
  type PluginMarket as MarketRepo,
  type ReviewItem,
  type PluginMarketList,
  type AiPluginToolMode,
  type SetAiToolsRequest,
  type SetNoConfirmRequest,
  type SetInstallPolicyRequest,
  type SetModuleStateRequest,
  type UpgradeModuleRequest,
  type ModuleWaits,
} from '@cloudcraft/core-protocol';
import {
  CheckBoldIcon,
  ChevronRightIcon,
  GitIcon,
  HistoryIcon,
  LockIcon,
  RefreshIcon,
  ScrollArea,
  PlusIcon,
  SearchIcon,
  Seg,
  useT,
} from '@cloudcraft/ui-kit';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { errText } from './onboarding-parts.tsx';
import { Drawer } from './onboarding-drawers.tsx';
import { KindMark, OwnPluginDrawer, type OwnPluginCalls } from './own-plugin-drawers.tsx';
import {
  ConfigCard,
  fieldsOf,
  ForMeCard,
  InstallDrawer,
  ExecutorBanner,
  RuntimeDrawer,
  UpgradeEnvFields,
  addedEnv,
  useUpgradeEnv,
  ServiceBanner,
  waysOf,
  PolicyDialog,
  useAudience,
  type Audience,
} from './plugin-install.tsx';
import { Breaks, LinksCard, NewLinks, useBreaks, type LinkCalls } from './plugin-links.tsx';
import { PublishDrawer, type PublishCalls } from './plugin-publish.tsx';
import { PluginSettingsDrawer, type PluginSettingsCalls } from './plugin-settings.tsx';
import { PluginMark } from './plugin-slots.tsx';
import { Dialog } from './review-dialogs.tsx';
import { SmallDialog } from './settings-parts.tsx';

export interface MarketCalls extends PluginSettingsCalls, LinkCalls {
  own: OwnPluginCalls;
  /** 发布: who sees one of the workspace's own (06 §12.6 第 2 条) */
  publish: PublishCalls;
  /** a page of the market (06 §12.6 第 2 条) */
  modules(q: ModuleListQuery): Promise<ModuleList>;
  /** every installed one */
  installed(): Promise<ModuleRow[]>;
  /** one plugin, whichever page it is on */
  module(id: string): Promise<ModuleRow>;
  install(id: string, body: InstallModuleRequest): Promise<ModuleRow>;
  setState(id: string, body: SetModuleStateRequest): Promise<ModuleRow>;
  /** the tickets that would stop at a step of it */
  waits(id: string): Promise<ModuleWaits>;
  /** the executors that may run a plugin's service (M3t, 06 §12.6 第 4 条) */
  executors(): Promise<ModuleExecutor[]>;
  /** 改运行方式: whose service an installed plugin uses */
  setRuntime(id: string, body: SetModuleRuntimeRequest): Promise<ModuleRow>;
  /** `approve`: 同意并升级, everything the new version brings that needs the review (06 §12.7 第 2 条) */
  upgrade(id: string, body: UpgradeModuleRequest): Promise<ModuleRow>;
  approve(id: string, body: ApproveModulePermissionsRequest): Promise<ModuleRow>;
  /** 市场上也没有它了，就没有返回 */
  uninstall(id: string, rev: number | null): Promise<ModuleRow | undefined>;
  setAiTools(id: string, body: SetAiToolsRequest): Promise<ModuleRow>;
  setNoConfirm(id: string, body: SetNoConfirmRequest): Promise<ModuleRow>;
  /** 谁能用上 of an installed plugin */
  setPolicy(id: string, body: SetInstallPolicyRequest): Promise<ModuleRow>;
  /** 可安装: the caller installs it for themselves (true) or takes it off */
  selfInstall(id: string, on: boolean): Promise<ModuleRow>;
  /** the roles and departments 谁能用上 names */
  audience(): Promise<Audience>;
  /** external markets (06 §12.6 第 2 条) */
  markets(): Promise<PluginMarketList>;
  addMarket(body: AddMarketRequest): Promise<MarketRepo>;
  syncMarket(id: string): Promise<MarketRepo>;
  removeMarket(id: string, rev: number): Promise<void>;
}

const installed = (m: ModuleRow) => m.state === 'enabled' || m.state === 'disabled';
const markOf = (m: ModuleRow) => ({ module_id: m.id, module_name: m.name, icon: m.icon });
/** what it may be allowed yet: scopes left out so far and permissions an upgrade added or raised */
const waiting = (m: ModuleRow) => ({
  scopes: m.state === 'enabled' ? m.host_scopes.filter((x) => !x.approved) : [],
  keys: m.state === 'enabled' ? m.permissions.filter((x) => x.pending) : [],
});
const waitingCount = (m: ModuleRow) => waiting(m).scopes.length + waiting(m).keys.length;

const capsOf = (m: ModuleRow) =>
  (m.contributes.capabilities ?? []).filter((c) => c.kind !== 'event');

/** the external market of a group, null for the platform's own */
const groupKey = (g: { key: string; market: { id: string } | null }) =>
  g.market ? `market:${g.market.id}` : g.key;
const keyOf = (m: ModuleRow) => (m.market ? `market:${m.market.id}` : m.origin);

const PAGE = 50;

/**
 * The list as far as it was read. A search or filter starts over; a live change reads as many again as
 * were shown, so nobody loses their place.
 */
function useModulePages(
  calls: Pick<MarketCalls, 'modules'>,
  follow: (read: () => Promise<unknown>) => () => void,
  filter: ModuleFilter,
  q: string,
) {
  const [list, setList] = useState<ModuleList | null>(null);
  /** what did not load: the list itself, or what comes after the rows shown */
  const [failed, setFailed] = useState<'list' | 'more' | null>(null);
  const [busy, setBusy] = useState(false);
  /** the read whose answer counts, and how many rows it is for */
  const turn = useRef(0);
  const want = useRef(PAGE);
  const key = `${filter}:${q}`;
  const shownKey = useRef('');

  const load = useCallback(async () => {
    const mine = ++turn.current;
    if (shownKey.current !== key) want.current = PAGE;
    try {
      let r = await calls.modules({ filter, q, limit: PAGE });
      let items = r.items;
      while (r.next_cursor && items.length < want.current && mine === turn.current) {
        r = await calls.modules({ filter, q, limit: PAGE, cursor: r.next_cursor });
        items = joined(items, r.items);
      }
      if (mine !== turn.current) return;
      shownKey.current = key;
      setList({ ...r, items });
      setFailed(null);
      setBusy(false);
    } catch {
      if (mine !== turn.current) return;
      setBusy(false);
      // rows already shown for this search stay
      if (shownKey.current !== key) setFailed('list');
      else if (want.current > PAGE) setFailed('more');
    }
  }, [calls, filter, q, key]);
  useEffect(() => follow(load), [follow, load]);

  const more = async () => {
    if (!list?.next_cursor) return;
    const mine = ++turn.current;
    want.current = list.items.length + PAGE;
    setBusy(true);
    setFailed(null);
    try {
      const r = await calls.modules({ filter, q, limit: PAGE, cursor: list.next_cursor });
      if (mine !== turn.current) return;
      setList({ ...r, items: joined(list.items, r.items) });
      setBusy(false);
    } catch {
      if (mine !== turn.current) return;
      setBusy(false);
      setFailed('more');
    }
  };
  return { list, setList, failed, busy, load, more };
}
/** a plugin that moved while the list was read shows once */
const joined = (a: ModuleRow[], b: ModuleRow[]) => {
  const had = new Set(a.map((m) => m.id));
  return [...a, ...b.filter((m) => !had.has(m.id))];
};

export function PluginMarket(p: {
  calls: MarketCalls;
  /** runs a read now and again whenever a plugin changes; returns the stop */
  follow: (read: () => Promise<unknown>) => () => void;
  /** 设置 → 连接器 */
  onConnectors: () => void;
}) {
  const t = useT();
  const { calls, follow } = p;
  const [markets, setMarkets] = useState<PluginMarketList | null>(null);
  /** 导入外部市场 (null) or the one managed */
  const [market, setMarket] = useState<{ id: string | null } | null>(null);
  const [filter, setFilter] = useState<ModuleFilter>('all');
  const [q, setQ] = useState('');
  const [word, setWord] = useState('');
  const [picked, setPicked] = useState<string | null>(null);
  const [act, setAct] = useState<{ kind: Act; id: string } | null>(null);
  /** a plugin of the workspace's own that is made or changed */
  /** just installed: whom it works with is agreed to once */
  const [fresh, setFresh] = useState<ModuleRow | null>(null);
  const [making, setMaking] = useState<{ kind: CustomKind; id: string | null } | null>(null);
  /** the plugin whose 发布 drawer is open */
  const [publishing, setPublishing] = useState<string | null>(null);

  useEffect(() => {
    const id = setTimeout(() => setWord(q.trim()), 250);
    return () => clearTimeout(id);
  }, [q]);
  const pages = useModulePages(calls, follow, filter, word);
  const { list, setList } = pages;
  const items = list?.items ?? [];

  // the open plugin stays open when the rows read so far do not hold it
  const [kept, setKept] = useState<ModuleRow | null>(null);
  const keptIs = (id: string | null) => (id && kept?.id === id ? kept : null);
  const open = picked
    ? (items.find((m) => m.id === picked) ?? keptIs(picked) ?? items[0] ?? null)
    : (items[0] ?? (word ? null : kept));
  useEffect(() => {
    if (open) setKept(open);
  }, [open]);
  const beyond = list && open && !items.some((m) => m.id === open.id) ? open.id : null;
  useEffect(() => {
    if (!beyond) return;
    return follow(() =>
      calls.module(beyond).then(setKept, (e: unknown) => {
        if ((e as { status?: number }).status === 404) {
          setKept(null);
          setPicked(null);
        }
      }),
    );
  }, [beyond, calls, follow]);

  const loadMarkets = useCallback(
    // without the market list the plugins still show, grouped by what their rows say
    () => calls.markets().then(setMarkets, () => {}),
    [calls],
  );
  useEffect(() => follow(loadMarkets), [follow, loadMarkets]);
  const load = () => Promise.all([pages.load(), loadMarkets()]);

  const groups = (list?.groups ?? [])
    .map((g) => ({
      key: groupKey(g),
      label: g.market ? t('mk.group.market', { name: g.market.name }) : t(`mk.group.${g.key}`),
      market: g.market?.id ?? null,
      count: g.count,
      items: items.filter((m) => keyOf(m) === groupKey(g)),
    }))
    .filter((g) => g.items.length);
  const canImport = !!markets?.import.allowed;
  const managed = market?.id ? markets?.items.find((x) => x.id === market.id) : undefined;
  const failedFirst = pages.failed === 'list';
  const canMake = !!list?.manage.allowed;
  const acting = act ? (items.find((m) => m.id === act.id) ?? keptIs(act.id)) : undefined;
  const audience = useAudience(calls.audience);

  /** what came back takes the row's place; the live event reads the list again after it */
  const done = (m: ModuleRow) => {
    setList((l) => l && { ...l, items: l.items.map((x) => (x.id === m.id ? m : x)) });
    setKept(m);
    setPicked(m.id);
    setAct(null);
  };

  return (
    <>
      <section className="glass panel col wb-list mk-list">
        <div className="row" style={{ padding: '0 8px 8px' }}>
          <span className="f18 w7 grow">{t('mk.title')}</span>
          {canMake ? (
            <MakeMenu
              label={t('mk.own.add')}
              className="cc-btn cc-btn-sm cc-btn-sec"
              plus
              onPick={(kind) => setMaking({ kind, id: null })}
              onMarket={canImport ? () => setMarket({ id: null }) : undefined}
            />
          ) : null}
        </div>
        <label className="cc-search cc-search-sm mk-search">
          <SearchIcon width={14} height={14} />
          <input
            value={q}
            placeholder={t('mk.search')}
            aria-label={t('mk.search')}
            onChange={(e) => setQ(e.target.value)}
          />
        </label>
        <div className="sk-filter mk-filter">
          <Seg
            size="sm"
            value={filter}
            onChange={setFilter}
            items={(['all', 'installed', 'mine'] as const).map((key) => ({
              key,
              label: t(`mk.filter.${key}`, { n: list?.counts[key] ?? 0 }),
            }))}
          />
        </div>
        <ScrollArea className="grow">
          {(failedFirst ? [] : groups).map((g) => (
            <div key={g.key}>
              <div className="wb-group mk-group">
                {g.label}
                <span>{g.count}</span>
                {g.market ? <SyncLink id={g.market} markets={markets} onOpen={setMarket} /> : null}
              </div>
              {g.items.map((m) => (
                <Row
                  key={m.id}
                  m={m}
                  on={open?.id === m.id}
                  onSelect={() => setPicked(m.id)}
                  onInstall={() => setAct({ kind: 'install', id: m.id })}
                />
              ))}
            </div>
          ))}
          {failedFirst ? (
            <div className="mk-failed">
              <span className="f12 mk-failed-text">{t('mk.page.failed_all')}</span>
              <button
                type="button"
                className="cc-btn cc-btn-sm cc-btn-sec"
                onClick={() => void pages.load()}
              >
                {t('mk.page.retry')}
              </button>
            </div>
          ) : !list ? (
            <div className="f12 t3 mk-none">{t('set.loading')}</div>
          ) : !groups.length ? (
            <div className="f12 t3 mk-none">
              {t(word ? 'mk.none.search' : filter === 'mine' ? 'mk.none.mine' : 'mk.none.all')}
            </div>
          ) : list.has_more ? (
            <div className="mk-more row g8 f12">
              {pages.failed ? (
                <span className="grow mk-failed-text">{t('mk.page.failed')}</span>
              ) : (
                <span className="t3 grow">
                  {t('mk.page.shown', { n: items.length, total: list.total })}
                </span>
              )}
              <button
                type="button"
                className={`cc-btn cc-btn-sm cc-btn-sec${pages.busy ? ' is-loading' : ''}`}
                disabled={pages.busy}
                onClick={() => void pages.more()}
              >
                {pages.busy ? <span className="cc-spinner cc-spinner-sm" /> : null}
                {t(
                  pages.busy ? 'mk.page.loading' : pages.failed ? 'mk.page.retry' : 'mk.page.more',
                )}
              </button>
            </div>
          ) : null}
        </ScrollArea>
      </section>
      {open ? (
        <>
          <Detail
            key={open.id}
            m={open}
            onAct={(kind) => setAct({ kind, id: open.id })}
            onEdit={() => open.custom && setMaking({ kind: open.custom.kind, id: open.id })}
            onPublish={() => setPublishing(open.id)}
            onConnectors={p.onConnectors}
            calls={calls}
            follow={follow}
            audience={audience}
            onRow={done}
            onFailed={load}
          />
          <Rail
            m={open}
            onReview={() => setAct({ kind: 'review', id: open.id })}
            onLimits={() => setAct({ kind: 'limits', id: open.id })}
            onMake={canMake ? (kind) => setMaking({ kind, id: null }) : undefined}
          />
        </>
      ) : (
        <main className="glass panel col grow wb-main" />
      )}
      {act && acting ? (
        <ActDialog
          key={act.kind + act.id}
          kind={act.kind}
          m={acting}
          calls={calls}
          audience={audience}
          onDone={(m) => {
            done(m);
            if (act.kind === 'install') setFresh(m);
          }}
          onFailed={load}
          onGone={() => {
            setList((l) => l && { ...l, items: l.items.filter((x) => x.id !== acting.id) });
            setKept(null);
            setPicked(null);
            void load();
            setAct(null);
          }}
          onClose={() => setAct(null)}
        />
      ) : null}
      {fresh ? <NewLinks m={fresh} calls={calls} onClose={() => setFresh(null)} /> : null}
      {market && !market.id ? (
        <AddMarketDialog
          calls={calls}
          onDone={(x) =>
            void load().then(() => {
              setMarket({ id: x.id });
            })
          }
          onClose={() => setMarket(null)}
        />
      ) : null}
      {managed ? (
        <MarketDialog
          key={managed.id}
          m={managed}
          calls={calls}
          onChanged={() => void load()}
          onGone={() => {
            setMarket(null);
            void load();
          }}
          onClose={() => setMarket(null)}
        />
      ) : null}
      {publishing ? (
        <PublishDrawer
          id={publishing}
          calls={calls.publish}
          audience={audience}
          onDone={() => void load().then(() => setPublishing(null))}
          onClose={() => setPublishing(null)}
        />
      ) : null}
      {making ? (
        <OwnPluginDrawer
          kind={making.kind}
          id={making.id}
          calls={calls.own}
          onSaved={(x) =>
            void load().then(() => {
              setPicked(x.id);
              setMaking(null);
            })
          }
          onClose={() => setMaking(null)}
        />
      ) : null}
    </>
  );
}

/** 「私有插件」: which of the two ways. */
function MakeMenu(p: {
  label: string;
  className: string;
  plus?: boolean;
  up?: boolean;
  onPick: (kind: CustomKind) => void;
  /** 导入外部市场: only for whoever may (`PluginMarketList.import`) */
  onMarket?: () => void;
}) {
  const t = useT();
  const [open, setOpen] = useState(false);
  return (
    <span className="own-menu">
      <button
        type="button"
        className={p.className}
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        {p.plus ? <PlusIcon width={13} height={13} strokeWidth={2.3} /> : null}
        {p.label}
      </button>
      {open ? (
        <>
          <div className="ik-popscrim" onClick={() => setOpen(false)} />
          <div className={`cc-menu ik-pop${p.up ? ' is-up' : ''}`}>
            {CUSTOM_KINDS.map((k) => (
              <button
                key={k}
                type="button"
                className="cc-menu-item"
                onClick={() => {
                  setOpen(false);
                  p.onPick(k);
                }}
              >
                <KindMark kind={k} size="sm" />
                <span className="col">
                  <span className="f13 w6">{t(`mk.own.${k}`)}</span>
                  <span className="f12 t3">{t(`mk.own.${k}_sub`)}</span>
                </span>
              </button>
            ))}
            {p.onMarket ? (
              <button
                type="button"
                className="cc-menu-item"
                onClick={() => {
                  setOpen(false);
                  p.onMarket?.();
                }}
              >
                <span className="ob-mark own-mark is-market is-sm">
                  <GitIcon width={16} height={16} />
                </span>
                <span className="col">
                  <span className="f13 w6">{t('mk.market.add')}</span>
                  <span className="f12 t3">{t('mk.market.add_sub')}</span>
                </span>
              </button>
            ) : null}
          </div>
        </>
      ) : null}
    </span>
  );
}

/** an installed plugin's service on an executor, when it is not running */
const EXEC_BADGE = {
  failed: ['r', 'mk.badge.exec_failed'],
  offline: ['n', 'mk.badge.exec_offline'],
  starting: ['b', 'mk.badge.exec_starting'],
} as const;

function Row(p: { m: ModuleRow; on: boolean; onSelect: () => void; onInstall: () => void }) {
  const t = useT();
  const { m } = p;
  const exec = installed(m) && m.service?.run_by === 'executor' ? m.service.executor : null;
  const badge: readonly [string, string] | null =
    m.state === 'disabled'
      ? ['n', 'mk.badge.disabled']
      : exec && exec.state !== 'running'
        ? EXEC_BADGE[exec.state]
        : waitingCount(m)
          ? ['o', 'mk.badge.waiting']
          : toReview(m)
            ? ['b', 'mk.badge.review']
            : m.upgradable
              ? ['o', 'mk.badge.upgrade']
              : m.undeclared
                ? ['o', 'mk.badge.undeclared']
                : m.official && installed(m)
                  ? ['b', 'mk.badge.official']
                  : m.state === 'enabled'
                    ? ['g', 'mk.badge.enabled']
                    : m.state === 'uninstalled'
                      ? ['n', 'mk.badge.uninstalled']
                      : m.origin === 'community'
                        ? ['n', 'mk.badge.community']
                        : null;
  return (
    <div
      className={`wb-row mk-row${p.on ? ' is-on' : ''}`}
      role="button"
      tabIndex={0}
      aria-current={p.on ? 'true' : undefined}
      onClick={p.onSelect}
      onKeyDown={(e) => e.key === 'Enter' && e.target === e.currentTarget && p.onSelect()}
    >
      <PluginMark item={markOf(m)} size={34} />
      <div className="grow">
        <div className="row g6">
          <span className="wb-row-title ell grow">{m.name}</span>
          {badge ? (
            <span className={`cc-tag ${p.on ? 'sk-tag-on' : `cc-tag-${badge[0]}`}`}>
              {t(badge[1])}
            </span>
          ) : null}
          {!installed(m) && m.manage.allowed && m.origin !== 'community' ? (
            <button
              type="button"
              className={`cc-btn cc-btn-xs mk-inst${p.on ? ' is-on' : ''}`}
              onClick={(e) => {
                e.stopPropagation();
                p.onInstall();
              }}
            >
              {t(m.state === 'uninstalled' ? 'mk.reinstall' : 'mk.install')}
            </button>
          ) : null}
        </div>
        <div className="f12 t3 ell mk-sub">
          {exec ? t('mk.svc.on_exec', { name: exec.name }) : moduleKinds(m, t)}
        </div>
      </div>
    </div>
  );
}

// ---------- the open plugin ----------

const SLOT_TONE = {
  'dock.items': 'r',
  'ticket.tabs': 'p',
  'ticket.sidebar.cards': 'o',
  'ticket.timeline.cards': 'g',
  'ticket.actions': 'b',
  'ticket.header.banner': 'o',
  'topbar.widgets': 't',
} as const;

function Place(p: { tone: string; tag: string; title: string; sub: string; onOpen?: () => void }) {
  const head = (
    <>
      <div className="row g6">
        <span className={`cc-tag cc-tag-${p.tone}`}>{p.tag}</span>
        <span className="f13 w6 ell">{p.title}</span>
        {p.onOpen ? <ChevronRightIcon width={13} height={13} className="mk-go" /> : null}
      </div>
      <div className="f12 t3" style={{ marginTop: 5 }}>
        {p.sub}
      </div>
    </>
  );
  return p.onOpen ? (
    <button type="button" className="mk-place" onClick={p.onOpen}>
      {head}
    </button>
  ) : (
    <div className="mk-place">{head}</div>
  );
}

function Detail(p: {
  m: ModuleRow;
  onAct: (k: Act) => void;
  /** one of the workspace's own */
  onEdit: () => void;
  /** 发布: one of the workspace's own, not from an external market */
  onPublish: () => void;
  onConnectors: () => void;
  calls: MarketCalls;
  follow: (read: () => Promise<unknown>) => () => void;
  audience: Audience | null;
  onRow: (m: ModuleRow) => void;
  onFailed: () => Promise<unknown>;
}) {
  const t = useT();
  const { m } = p;
  const c = m.contributes;
  const can = m.manage.allowed;
  const caps = capsOf(m);
  const craft = caps.flatMap((x) => (x.craft ?? []).map((slot) => ({ slot, cap: x })));
  const places: ReactNode[] = [
    ...(c.views ?? []).map((v) => (
      <Place
        key={v.id}
        tone={SLOT_TONE[v.slot]}
        tag={t(`mk.slot.${v.slot}`)}
        title={v.title ?? m.name}
        sub={t(`mk.slot_sub.${v.slot}`)}
      />
    )),
    ...(m.custom && m.custom.place !== 'ticket'
      ? [
          <Place
            key="flow"
            tone="b"
            tag={t('mk.place.flow')}
            title={m.name}
            sub={t('mk.place.flow_sub')}
          />,
        ]
      : []),
    ...(c.connectors ?? []).map((x) => (
      <Place
        key={x.category}
        tone="p"
        tag={t('mk.place.connector')}
        title={t(
          `cn.f.${x.category === 'code_source' ? 'code' : x.category === 'ticket_source' ? 'ticket' : 'other'}`,
        )}
        sub={t('mk.place.connector_sub')}
        onOpen={p.onConnectors}
      />
    )),
    ...(c.runtimes ?? []).map((x) => (
      <Place
        key={x.id}
        tone="b"
        tag={t('mk.place.runtime')}
        title={m.name}
        sub={t('mk.place.runtime_sub')}
      />
    )),
    ...(c.themes ?? []).map((x) => (
      <Place
        key={x.id}
        tone="t"
        tag={t('mk.place.theme')}
        title={x.name}
        sub={t('mk.place.theme_sub')}
      />
    )),
  ];
  const note =
    m.state === 'disabled'
      ? t('mk.note.disabled')
      : m.state === 'uninstalled'
        ? t('mk.note.uninstalled')
        : m.market
          ? t('mk.note.market', { name: m.market.name })
          : null;
  const onExec = installed(m) && m.service?.run_by === 'executor' ? m.service.executor : null;
  return (
    <main className="glass panel col grow wb-main mk-main">
      <div className="row g14 mk-head">
        <PluginMark item={markOf(m)} size={52} />
        <div className="col grow" style={{ gap: 5 }}>
          <div className="row g8 mk-title">
            <h1 className="mk-name ell">{m.name}</h1>
            <span className={`cc-tag ${m.state === 'enabled' ? 'cc-tag-g' : 'cc-tag-n'}`}>
              {[t(`mk.state.${m.state}`), m.official ? t('mk.badge.official') : null]
                .filter(Boolean)
                .join(' · ')}
            </span>
            {m.origin === 'community' ? (
              <span className="cc-tag cc-tag-n">{t('mk.badge.community')}</span>
            ) : null}
            <span className="cc-tag cc-tag-n mono">v{m.installed_version ?? m.version}</span>
            {m.undeclared ? (
              <span className="cc-tag cc-tag-o">{t('mk.badge.undeclared')}</span>
            ) : null}
            {installed(m) ? (
              <span className="cc-tag cc-tag-n" title={t('mk.projects_tip')}>
                {t('mk.projects')}
              </span>
            ) : null}
          </div>
          <div className="f12 t2" style={{ lineHeight: 1.5 }}>
            {[
              moduleKinds(m, t),
              note,
              onExec ? t('mk.svc.on_exec', { name: onExec.name }) : null,
              can ? null : t('mk.read_only'),
            ]
              .filter(Boolean)
              .join(' · ')}
          </div>
        </div>
        <div className="row g8" style={{ flex: 'none' }}>
          {can &&
          installed(m) &&
          m.service &&
          (waysOf(m.service).length > 1 || m.service.run_by === 'executor') ? (
            <button type="button" className="cc-btn mk-set" onClick={() => p.onAct('runtime')}>
              {t('mk.runtime.open')}
            </button>
          ) : null}
          {m.state === 'enabled' && c.configuration ? (
            <button type="button" className="cc-btn mk-set" onClick={() => p.onAct('settings')}>
              {t('mk.settings')}
            </button>
          ) : null}
          {can && m.custom && installed(m) ? (
            <button type="button" className="cc-btn mk-set" onClick={p.onEdit}>
              {t('mk.own.edit')}
            </button>
          ) : null}
          {m.custom && m.package?.from_here && !m.market ? (
            <button type="button" className="cc-btn mk-set" onClick={p.onPublish}>
              {t('pub.open')}
            </button>
          ) : null}
          {!can ? null : !installed(m) ? (
            <>
              <button
                type="button"
                className="cc-btn cc-btn-pri"
                onClick={() => p.onAct('install')}
              >
                {t(m.state === 'uninstalled' ? 'mk.reinstall' : 'mk.install')}
              </button>
              {m.custom ? (
                <button
                  type="button"
                  className="cc-btn cc-btn-red"
                  onClick={() => p.onAct('delete')}
                >
                  {t('mk.own.delete')}
                </button>
              ) : null}
            </>
          ) : (
            <>
              {m.upgradable ? (
                <button type="button" className="cc-btn mk-set" onClick={() => p.onAct('upgrade')}>
                  {toReview(m) ? t('mk.rv.open') : t('mk.upgrade', { v: m.version })}
                </button>
              ) : null}
              {m.state === 'disabled' ? (
                <button
                  type="button"
                  className="cc-btn cc-btn-pri"
                  onClick={() => p.onAct('enable')}
                >
                  {t('mk.enable')}
                </button>
              ) : null}
              <button type="button" className="cc-btn cc-btn-red" onClick={() => p.onAct('off')}>
                {t(m.state === 'disabled' ? 'mk.uninstall' : 'mk.off')}
              </button>
            </>
          )}
        </div>
      </div>
      <ScrollArea className="grow">
        <div className="col mk-body">
          {toReview(m) ? (
            <div className="cc-banner cc-banner-info">
              <RefreshIcon width={15} height={15} style={{ flex: 'none', marginTop: 2 }} />
              <span className="col" style={{ gap: 2 }}>
                <b>{t('mk.rv.banner', { v: m.version })}</b>
                <span>
                  {t(
                    !addedEnv(m).length
                      ? 'mk.rv.banner_sub'
                      : m.review?.length
                        ? 'mk.rv.banner_both'
                        : 'mk.rv.banner_env',
                    {
                      n: m.review?.length ?? 0,
                      env: addedEnv(m).length,
                      old: m.installed_version ?? '',
                    },
                  )}
                </span>
              </span>
            </div>
          ) : null}
          <ServiceBanner m={m} />
          <ExecutorBanner
            m={m}
            {...(can ? { onEnv: () => p.onAct('runtime'), onMove: () => p.onAct('move') } : {})}
          />
          <LinksCard m={m} calls={p.calls} follow={p.follow} />
          <AiTools m={m} calls={p.calls} onRow={p.onRow} onFailed={p.onFailed} />
          <NoConfirm m={m} calls={p.calls} onRow={p.onRow} onFailed={p.onFailed} />
          <ForMeCard
            m={m}
            audience={p.audience}
            onEdit={() => p.onAct('policy')}
            onMine={(on) =>
              p.calls.selfInstall(m.id, on).then(p.onRow, (e: unknown) => {
                void p.onFailed();
                throw e;
              })
            }
          />
          <ConfigCard m={m} />
          <div className="card mk-card">
            <div className="row">
              <span className="mk-sec">{t('mk.places')}</span>
              <span className="grow" />
              <span className="f12 t3">{t('mk.places_sub')}</span>
            </div>
            {places.length ? (
              <div className="mk-places">{places}</div>
            ) : (
              <div className="f12 t3" style={{ marginTop: 8 }}>
                {t('mk.places_none')}
              </div>
            )}
          </div>
          {craft.length ? (
            <div className="card mk-card">
              <div className="row" style={{ marginBottom: 9 }}>
                <span className="mk-sec">{t('mk.craft')}</span>
                <span className="grow" />
                <span className="f12 t3">{t('mk.craft_sub')}</span>
              </div>
              {craft.map((x) => (
                <div key={`${x.slot}/${x.cap.name}`} className="mk-cmd">
                  <span className="mk-cmd-k">craft {x.slot}</span>
                  <span className="mk-cmd-v ell">{x.cap.name}</span>
                  <span className="mk-cmd-n">{x.cap.title ?? ''}</span>
                </div>
              ))}
            </div>
          ) : null}
          {caps.length ? (
            <div className="card mk-card">
              <div className="row" style={{ marginBottom: 8 }}>
                <span className="mk-sec">{t('mk.caps')}</span>
                <span className="grow" />
                <span className="f12 t3">{t('mk.caps_sub')}</span>
              </div>
              <div className="row g8 wrap">
                {caps.map((x) => (
                  <span key={x.name} className="mk-cap" title={x.description ?? x.title}>
                    ✦ {x.name}
                    {x.title ? <em>{x.title}</em> : null}
                    {x.read_only ? null : <i>{t('mk.caps_write')}</i>}
                  </span>
                ))}
              </div>
            </div>
          ) : null}
        </div>
      </ScrollArea>
    </main>
  );
}

/**
 * 「AI 同事能用的工具」(定稿图 `PC-插件市场-AI同事能用的工具`, 06 §16.13): each tool off, after a card or at
 * once; only reading tools run at once. Who manages plugins changes it, everybody else reads it.
 */
const TOOL_MODES = ['off', 'ask', 'direct'] as const;
const KIND_TAG = { read: 'g', write: 'o', message: 'b', delete: 'r' } as const;

function AiTools(p: {
  m: ModuleRow;
  calls: MarketCalls;
  onRow: (m: ModuleRow) => void;
  onFailed: () => Promise<unknown>;
}) {
  const t = useT();
  const { m } = p;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const tools = m.ai_tools;
  if (!tools?.length || m.state !== 'enabled') return null;
  const set = (name: string, mode: AiPluginToolMode) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    p.calls
      .setAiTools(m.id, { tools: { [name]: mode }, ...(m.rev === null ? {} : { rev: m.rev }) })
      .then(p.onRow, (e: unknown) => {
        setError(errText(e));
        return p.onFailed();
      })
      .finally(() => setBusy(false));
  };
  return (
    <div className="card mk-card mk-tools">
      <div className="row" style={{ marginBottom: 2 }}>
        <span className="mk-sec">{t('mk.ai')}</span>
        <span className="grow" />
        <span className="f12 t3">{t('mk.ai_sub')}</span>
      </div>
      {tools.map((x) => (
        <div key={x.name} className="row g12 mk-tool">
          <span className="col grow mk-tool-txt">
            <span className="row g8">
              <span className="f13 w6 ell">{x.title}</span>
              <span className={`cc-tag cc-tag-${KIND_TAG[x.kind]}`}>
                {t(`mk.ai_kind.${x.kind}`)}
              </span>
              {x.added ? <span className="cc-tag cc-tag-b">{t('mk.ai_new')}</span> : null}
            </span>
            <span className="f12 t3 mono ell">{`${m.id}.${x.name}`}</span>
          </span>
          <span
            className={`cc-seg cc-seg-sm mk-tool-seg${m.manage.allowed ? '' : ' is-disabled'}`}
            role="radiogroup"
            aria-label={`${t('mk.ai')} ${x.title}`}
          >
            {TOOL_MODES.map((mode) => (
              <button
                key={mode}
                type="button"
                role="radio"
                aria-checked={x.mode === mode}
                disabled={busy || !m.manage.allowed || (mode === 'direct' && x.kind !== 'read')}
                onClick={() => set(x.name, mode)}
              >
                {t(`mk.ai_mode.${mode}`)}
              </button>
            ))}
          </span>
        </div>
      ))}
      {error ? <div className="wb-err">{error}</div> : null}
      <div className="row g6 f12 t3 mk-tool-foot">
        <LockIcon width={12} height={12} />
        {t('mk.ai_foot')}
      </div>
    </div>
  );
}

/**
 * 「流程里免确认」(定稿图 `PC-插件市场-流程免确认`, 06 §12.7 第 4 条): the tools flows ask about first, each
 * with a switch that waives the card; what deletes, is high-risk or gave no manifest keeps its card.
 */
function NoConfirm(p: {
  m: ModuleRow;
  calls: MarketCalls;
  onRow: (m: ModuleRow) => void;
  onFailed: () => Promise<unknown>;
}) {
  const t = useT();
  const { m } = p;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!m.flow_tools || m.state !== 'enabled') return null;
  const set = (name: string, on: boolean) => {
    setBusy(true);
    setError(null);
    p.calls
      .setNoConfirm(m.id, { tools: { [name]: on }, ...(m.rev === null ? {} : { rev: m.rev }) })
      .then(p.onRow, (e: unknown) => {
        setError(errText(e));
        return p.onFailed();
      })
      .finally(() => setBusy(false));
  };
  return (
    <div className="card mk-card mk-tools">
      <div className="row" style={{ marginBottom: 2 }}>
        <span className="mk-sec">{t('mk.nc')}</span>
        <span className="grow" />
        <span className="f12 t3">{t('mk.nc_sub')}</span>
      </div>
      {m.flow_tools.map((x) => (
        <div key={x.name} className="row g12 mk-tool">
          <span className="col grow mk-tool-txt">
            <span className="row g8">
              <span className="f13 w6 ell">{x.title}</span>
              <span className={`cc-tag cc-tag-${KIND_TAG[x.kind]}`}>
                {t(`mk.ai_kind.${x.kind}`)}
              </span>
              {x.changed ? <span className="cc-tag cc-tag-o">{t('mk.nc_changed')}</span> : null}
            </span>
            <span className="f12 t3 mono ell">{`${m.id}.${x.name}`}</span>
          </span>
          <span className={`f12 ${x.no_confirm ? 't2' : 't3'}`}>
            {x.always_asked
              ? t(`mk.nc_always.${x.always_asked}`)
              : t(x.no_confirm ? 'mk.nc_on' : 'mk.nc_off')}
          </span>
          <button
            type="button"
            role="switch"
            className="cc-switch"
            aria-label={`${t('mk.nc')} ${x.title}`}
            aria-checked={x.no_confirm}
            disabled={busy || !m.manage.allowed || !!x.always_asked}
            onClick={() => set(x.name, !x.no_confirm)}
          />
        </div>
      ))}
      {error ? <div className="wb-err">{error}</div> : null}
      <div className="row g6 f12 t3 mk-tool-foot">
        <LockIcon width={12} height={12} />
        {t('mk.nc_foot')}
      </div>
    </div>
  );
}

/** 右栏「要重新勾」：勾过免确认、升级后变了的工具，先回到每次确认 */
function ChangedTools({ m }: { m: ModuleRow }) {
  const t = useT();
  const changed = m.state === 'enabled' ? (m.flow_tools ?? []).filter((x) => x.changed) : [];
  if (!changed.length) return null;
  return (
    <div className="card mk-rcard">
      <div className="wb-mini row">
        <span className="grow">{t('mk.nc_again')}</span>
        <span className="cc-tag cc-tag-b">{changed.length}</span>
      </div>
      <div className="f13" style={{ lineHeight: 1.6 }}>
        {t('mk.nc_again_what', {
          version: m.installed_version ?? m.version,
          tools: changed.map((x) => t('mk.ai_wait_tool', { title: x.title })).join(''),
        })}
      </div>
      <div className="f12 t3" style={{ lineHeight: 1.6 }}>
        {t('mk.nc_again_sub')}
      </div>
    </div>
  );
}

/** 右栏「等你批准」：升级新加的工具，给不给用等管理插件的人决定 */
function NewTools({ m }: { m: ModuleRow }) {
  const t = useT();
  const added = m.state === 'enabled' ? (m.ai_tools ?? []).filter((x) => x.added) : [];
  if (!added.length) return null;
  return (
    <div className="card mk-rcard">
      <div className="wb-mini row">
        <span className="grow">{t('mk.ai_wait')}</span>
        <span className="cc-tag cc-tag-b">{added.length}</span>
      </div>
      <div className="f13" style={{ lineHeight: 1.6 }}>
        {t('mk.ai_wait_what', {
          version: m.installed_version ?? m.version,
          tools: added.map((x) => t('mk.ai_wait_tool', { title: x.title })).join(''),
        })}
      </div>
      <div className="f12 t3" style={{ lineHeight: 1.6 }}>
        {t('mk.ai_wait_sub')}
      </div>
    </div>
  );
}

// ---------- what it may reach, what it hears ----------

/**
 * 来源 (定稿图 `PC-插件市场-按来源` right column): who it is shown to, whether it is 官方认证, and whose
 * servers it runs on — the phone's detail shows the same (apps/mobile/lib/pages/market_detail_page.dart).
 */
const EXEC_DOT = {
  running: 'var(--green)',
  starting: 'var(--blue)',
  failed: 'var(--red)',
  offline: 'var(--text-3)',
} as const;

function SourceCard(p: { m: ModuleRow }) {
  const t = useT();
  const { m } = p;
  const s = m.service;
  const exec = s && installed(m) && s.run_by === 'executor' ? s.executor : null;
  const author = s ? (installed(m) ? s.run_by === 'author' : s.hosted) : false;
  const runsOn = !s
    ? null
    : exec
      ? exec.name
      : installed(m)
        ? t(s.run_by === 'self' ? 'mk.src.run_self' : 'mk.src.run_author')
        : t(s.hosted ? 'mk.src.run_author' : 'mk.src.run_deploy');
  return (
    <div className="card mk-rcard">
      <div className="wb-mini">{t('mk.src.title')}</div>
      {m.package ? (
        <div className="wb-kv">
          <span className="t2">{t('pub.who')}</span>
          <span className="f12 w6">{t(`pub.level.${m.package.visibility}`)}</span>
        </div>
      ) : null}
      <div className="wb-kv">
        <span className="t2">{t('mk.group.official')}</span>
        <span className={m.official ? 'f12 w6' : 'f12 w6 t3'}>
          {t(m.official ? 'mk.src.yes' : 'mk.src.no')}
        </span>
      </div>
      {runsOn ? (
        <div className="wb-kv">
          <span className="t2">{t('mk.src.run')}</span>
          <span className={author ? 'f12 w6 mk-wait' : 'f12 w6'}>{runsOn}</span>
        </div>
      ) : null}
      {exec ? (
        <div className="wb-kv">
          <span className="t2">{t('mk.src.state')}</span>
          <span className={`row g6 f12 w6${exec.state === 'failed' ? ' mk-exec-bad' : ''}`}>
            <span className="cc-dot" style={{ background: EXEC_DOT[exec.state] }} aria-hidden />
            {t(`mk.src.state_${exec.state}`)}
          </span>
        </div>
      ) : null}
      <div className="f12 t3 mk-foot">{t(exec ? 'mk.src.foot_exec' : 'mk.src.foot')}</div>
    </div>
  );
}

const LIMITS = [
  ['timeout_seconds', 600],
  ['concurrency', 50],
  ['per_minute', 6000],
] as const;

/** 调用上限 (定稿图 `PC-插件市场-调用上限`): how long, how many at once and how many a minute its calls may be. */
function LimitsCard(p: { m: ModuleRow; onEdit: () => void }) {
  const t = useT();
  const limits = p.m.call_limits;
  // only tools are called: an engine or a theme has none
  if (!limits || !(p.m.contributes.capabilities ?? []).some((c) => c.kind !== 'event')) return null;
  return (
    <div className="card mk-rcard">
      <div className="row">
        <div className="wb-mini grow">{t('mk.lim.title')}</div>
        {p.m.manage.allowed ? (
          <button type="button" className="f12 w6 wb-link rv-plain" onClick={p.onEdit}>
            {t('mk.lim.edit')}
          </button>
        ) : null}
      </div>
      {LIMITS.map(([k]) => (
        <div key={k} className="wb-kv">
          <span className="t2">{t(`mk.lim.${k}`)}</span>
          <span className="f12 w6">{`${limits[k]} ${t(`mk.lim.${k}_unit`)}`}</span>
        </div>
      ))}
      <div className="f12 t3 mk-foot">{t('mk.lim.foot')}</div>
    </div>
  );
}

function LimitsDialog(p: {
  m: ModuleRow;
  busy: boolean;
  error: string | null;
  onClose: () => void;
  /** null: what is recommended, whatever that becomes */
  onSubmit: (limits: CallLimits | null) => void;
}) {
  const t = useT();
  const texts = (l: CallLimits) =>
    Object.fromEntries(LIMITS.map(([k]) => [k, String(l[k])])) as Record<keyof CallLimits, string>;
  const [text, setText] = useState(() => texts(p.m.call_limits ?? CALL_LIMIT_DEFAULTS));
  const wrong = LIMITS.find(([k, max]) => !(Number(text[k]) >= 1 && Number(text[k]) <= max));
  const same = LIMITS.every(([k]) => Number(text[k]) === CALL_LIMIT_DEFAULTS[k]);
  return (
    <Dialog
      width={460}
      title={t('mk.lim.dlg', { name: p.m.name })}
      sub={t('mk.lim.dlg_sub')}
      onClose={p.onClose}
      footer={
        <>
          <button
            type="button"
            className="f12 w6 wb-link rv-plain"
            disabled={same}
            onClick={() => setText(texts(CALL_LIMIT_DEFAULTS))}
          >
            {t('mk.lim.reset')}
          </button>
          <span className="grow" />
          <button type="button" className="cc-btn cc-btn-md cc-btn-sec" onClick={p.onClose}>
            {t('mk.cancel')}
          </button>
          <button
            type="button"
            className="cc-btn cc-btn-md cc-btn-pri"
            disabled={p.busy || !!wrong}
            onClick={() =>
              p.onSubmit(
                same
                  ? null
                  : {
                      timeout_seconds: Number(text.timeout_seconds),
                      concurrency: Number(text.concurrency),
                      per_minute: Number(text.per_minute),
                    },
              )
            }
          >
            {t('mk.lim.save')}
          </button>
        </>
      }
    >
      <div className="col g16" style={{ marginTop: 16 }}>
        {LIMITS.map(([k, max]) => (
          <div key={k} className="row g12">
            <span className="col grow" style={{ gap: 2, minWidth: 0 }}>
              <span className="f13 w6">{t(`mk.lim.${k}`)}</span>
              {wrong?.[0] === k ? (
                <span className="f12 mk-exec-bad">{t('mk.lim.range', { max })}</span>
              ) : (
                <span className="f12 t3">{t(`mk.lim.${k}_sub`)}</span>
              )}
            </span>
            <label className="ob-dinp mk-lim-in">
              <input
                inputMode="numeric"
                aria-label={t(`mk.lim.${k}`)}
                value={text[k]}
                onChange={(e) =>
                  setText({ ...text, [k]: e.target.value.replace(/\D/g, '').slice(0, 4) })
                }
              />
              <span className="f12 t3">{t(`mk.lim.${k}_unit`)}</span>
            </label>
          </div>
        ))}
      </div>
      {p.error ? <div className="wb-err">{p.error}</div> : null}
    </Dialog>
  );
}

function Rail(p: {
  m: ModuleRow;
  onReview: () => void;
  onLimits: () => void;
  onMake?: (kind: CustomKind) => void;
}) {
  const t = useT();
  const { m } = p;
  const events = (m.contributes.capabilities ?? []).filter((c) => c.kind === 'event');
  const on = installed(m);
  const left = waitingCount(m);
  return (
    <aside className="glass panel col wb-rail mk-rail">
      <ScrollArea className="grow">
        <div className="col g12">
          <NewTools m={m} />
          <ChangedTools m={m} />
          <SourceCard m={m} />
          <LimitsCard m={m} onEdit={p.onLimits} />
          <div className="card mk-rcard">
            <div className="wb-mini">{t('mk.perm')}</div>
            {m.host_scopes.map((x) => (
              <div key={x.scope} className="wb-kv">
                <span className="t2">{t(`mk.scope.${x.scope}`)}</span>
                {!on ? (
                  <span className="f12 w6 t2">{t('mk.perm.needed')}</span>
                ) : x.approved ? (
                  <span className="f12 w6 mk-ok">✓ {t('mk.perm.allowed')}</span>
                ) : (
                  <span className="f12 w6 mk-wait">{t('mk.perm.not_allowed')}</span>
                )}
              </div>
            ))}
            {m.permissions.map((x) => (
              <div key={x.key} className="wb-kv">
                <span className="t2 row g6">
                  {x.name}
                  {x.risk_level === 'high' ? (
                    <span className="cc-tag cc-tag-r">{t('mk.perm.high')}</span>
                  ) : null}
                </span>
                {x.pending ? (
                  <span className="f12 w6 mk-wait">{t('mk.perm.pending')}</span>
                ) : (
                  <span className="f12 t3">{t('mk.perm.by_role')}</span>
                )}
              </div>
            ))}
            {m.host_scopes.length || m.permissions.length ? null : (
              <div className="f13 t2">{t('mk.perm.none')}</div>
            )}
            {left && m.manage.allowed ? (
              <button
                type="button"
                className="cc-btn cc-btn-sm cc-btn-pri mk-review"
                onClick={p.onReview}
              >
                {t('mk.review', { n: left })}
              </button>
            ) : null}
            <div className="f12 t3 mk-foot">{t('mk.perm.foot')}</div>
          </div>
          <div className="card mk-rcard">
            <div className="wb-mini">{t('mk.events')}</div>
            {events.length ? (
              events.map((e, i) => (
                <div key={e.name} className="wb-tl">
                  <div className="wb-tl-rail">
                    <span className="wb-tl-bul" style={{ background: 'var(--green)' }} />
                    {i < events.length - 1 ? <i /> : null}
                  </div>
                  <div style={{ paddingBottom: i < events.length - 1 ? 10 : 0, minWidth: 0 }}>
                    <div className="f13 w6 mono ell">{e.name}</div>
                    <div className="f12 t3">{t(`mk.event.${e.name}`)}</div>
                  </div>
                </div>
              ))
            ) : (
              <div className="f13 t2">{t('mk.events_none')}</div>
            )}
          </div>
          {p.onMake ? (
            <div className="card mk-rcard">
              <div className="wb-mini">{t('mk.own.card')}</div>
              <div className="f12 t2" style={{ lineHeight: 1.6, marginBottom: 11 }}>
                {t('mk.own.card_sub')}
              </div>
              <MakeMenu
                label={t('mk.own.card_import')}
                className="cc-btn cc-btn-sm cc-btn-pri own-import"
                up
                onPick={p.onMake}
              />
            </div>
          ) : null}
        </div>
      </ScrollArea>
    </aside>
  );
}

// ---------- what is done to it ----------

type Act =
  | 'install'
  | 'review'
  | 'policy'
  | 'upgrade'
  | 'enable'
  | 'off'
  | 'settings'
  | 'delete'
  /** 改运行方式, or 换一台执行器 (move) */
  | 'runtime'
  | 'move'
  /** 调用上限 */
  | 'limits';

function ActDialog(p: {
  kind: Act;
  m: ModuleRow;
  calls: MarketCalls;
  audience: Audience | null;
  onDone: (m: ModuleRow) => void;
  /** someone else may have changed it: the list is read again */
  onFailed: () => Promise<unknown>;
  /** its makers removed it */
  onGone: () => void;
  onClose: () => void;
}) {
  const t = useT();
  const { m, calls } = p;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [how, setHow] = useState<'disable' | 'uninstall'>(
    m.state === 'disabled' ? 'uninstall' : 'disable',
  );
  const rev = m.rev === null ? {} : { rev: m.rev };
  const run = <T,>(send: () => Promise<T>, then: (r: T) => void) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    send().then(then, (e: unknown) => {
      setError(errText(e));
      setBusy(false);
      void p.onFailed();
    });
  };

  switch (p.kind) {
    case 'settings':
      return <PluginSettingsDrawer calls={calls} plugin={markOf(m)} onClose={p.onClose} />;
    case 'install':
      return (
        <InstallDrawer
          m={m}
          audience={p.audience}
          busy={busy}
          error={error}
          loadExecutors={calls.executors}
          onClose={p.onClose}
          onSubmit={(body) => run(() => calls.install(m.id, body), p.onDone)}
        />
      );
    case 'runtime':
    case 'move':
      return (
        <RuntimeDrawer
          m={m}
          move={p.kind === 'move'}
          busy={busy}
          error={error}
          loadExecutors={calls.executors}
          onClose={p.onClose}
          onSubmit={(body) => run(() => calls.setRuntime(m.id, { ...body, ...rev }), p.onDone)}
        />
      );
    case 'limits':
      return (
        <LimitsDialog
          m={m}
          busy={busy}
          error={error}
          onClose={p.onClose}
          onSubmit={(call_limits) =>
            run(() => calls.setRuntime(m.id, { call_limits, ...rev }), p.onDone)
          }
        />
      );
    case 'policy':
      return (
        <PolicyDialog
          m={m}
          audience={p.audience}
          busy={busy}
          error={error}
          onClose={p.onClose}
          onSubmit={(policy) => run(() => calls.setPolicy(m.id, { policy, ...rev }), p.onDone)}
        />
      );
    case 'review':
      return (
        <AllowDialog
          m={m}
          busy={busy}
          error={error}
          onClose={p.onClose}
          onSubmit={(scopes, keys) =>
            run(
              () =>
                calls.approve(m.id, {
                  ...(scopes.length ? { host_scopes: scopes } : {}),
                  ...(keys.length ? { keys } : {}),
                }),
              p.onDone,
            )
          }
        />
      );
    case 'upgrade':
    case 'enable':
      if (p.kind === 'upgrade' && toReview(m))
        return (
          <ReviewDrawer
            m={m}
            items={m.review ?? []}
            calls={calls}
            busy={busy}
            error={error}
            onClose={p.onClose}
            onSubmit={(env, breaks) =>
              run(
                () =>
                  calls.upgrade(m.id, {
                    // nothing listed to agree to: keys still waiting from before go on waiting
                    ...(m.review?.length || breaks ? { approve: true } : {}),
                    ...env,
                    ...rev,
                  }),
                p.onDone,
              )
            }
          />
        );
      if (p.kind === 'upgrade')
        return (
          <UpgradeDialog
            m={m}
            calls={calls}
            busy={busy}
            error={error}
            onClose={p.onClose}
            onSubmit={(breaks) =>
              run(
                () => calls.upgrade(m.id, { ...(breaks ? { approve: true } : {}), ...rev }),
                p.onDone,
              )
            }
          />
        );
      return (
        <SmallDialog
          title={t(`mk.ask.${p.kind}`, { name: m.name, v: m.version })}
          body={<div className="f13 t2 mk-dlg-body">{t(`mk.ask.${p.kind}_sub`)}</div>}
          action={t('mk.enable')}
          cancel={t('mk.cancel')}
          busy={busy}
          error={error}
          onClose={p.onClose}
          onSubmit={() => run(() => calls.setState(m.id, { state: 'enabled', ...rev }), p.onDone)}
        />
      );
    case 'off':
      return (
        <SmallDialog
          title={t(m.state === 'disabled' ? 'mk.ask.uninstall' : 'mk.ask.off', { name: m.name })}
          body={
            <div className="col g8 mk-dlg-body" role="radiogroup">
              {(m.state === 'disabled'
                ? (['uninstall'] as const)
                : (['disable', 'uninstall'] as const)
              ).map((x) => (
                <button
                  key={x}
                  type="button"
                  role="radio"
                  aria-checked={how === x}
                  className={`row g10 mk-opt${how === x ? ' is-on' : ''}`}
                  onClick={() => setHow(x)}
                >
                  <span className={`cc-radio${how === x ? ' is-checked' : ''}`} aria-hidden />
                  <span className="col grow" style={{ gap: 3 }}>
                    <span className="f13 w7">{t(`mk.${x}`)}</span>
                    <span className="f12 t2">{t(`mk.ask.${x}_sub`)}</span>
                  </span>
                </button>
              ))}
              {m.state === 'enabled' ? <Waits load={() => calls.waits(m.id)} /> : null}
            </div>
          }
          action={t(`mk.${how}`)}
          cancel={t('mk.cancel')}
          danger
          busy={busy}
          error={error}
          onClose={p.onClose}
          onSubmit={() =>
            run(
              () =>
                how === 'disable'
                  ? calls.setState(m.id, { state: 'disabled', ...rev })
                  : calls.uninstall(m.id, m.rev),
              (x) => (x ? p.onDone(x) : p.onGone()),
            )
          }
        />
      );
    case 'delete':
      return (
        <SmallDialog
          title={t('mk.own.delete_ask', { name: m.name })}
          body={<div className="f13 t2 mk-dlg-body">{t('mk.own.delete_sub')}</div>}
          action={t('mk.own.delete')}
          cancel={t('mk.cancel')}
          danger
          busy={busy}
          error={error}
          onClose={p.onClose}
          onSubmit={() => run(() => calls.own.remove(m.id), p.onGone)}
        />
      );
  }
}

/** What stops when it is turned off, said before it is (docs/10 §13.6; design PC-插件市场-停用前). */
function Waits(p: { load: () => Promise<ModuleWaits> }) {
  const t = useT();
  const [w, setW] = useState<ModuleWaits | 'failed' | null>(null);
  const { load } = p;
  const first = useRef(load);
  useEffect(() => {
    let on = true;
    first.current().then(
      (x) => on && setW(x),
      () => on && setW('failed'),
    );
    return () => {
      on = false;
    };
  }, []);
  if (w === null) return <div className="f12 t3">{t('mk.ask.waits_reading')}</div>;
  if (w === 'failed') return <div className="f12 t3">{t('mk.ask.waits_failed')}</div>;
  const used = w.used_by.length ? (
    <div className="cc-banner cc-banner-warn col g6 mk-waits">
      <span className="f12 w6">{t('mk.ask.used', { n: w.used_by.length })}</span>
      {w.used_by.map((u) => (
        <div key={`${u.module_id}/${u.need}`} className="row g8 f12">
          <span className="grow ell">{u.module_name}</span>
          <span className="t2 ell">{u.what}</span>
        </div>
      ))}
    </div>
  ) : null;
  if (!w.total)
    return (
      <>
        <div className="f12 t3">{t('mk.ask.waits_none')}</div>
        {used}
      </>
    );
  const more = w.total - Math.min(w.items.length, WAITS_SHOWN);
  return (
    <>
      <div className="cc-banner cc-banner-warn col g6 mk-waits">
        <span className="f12 w6">{t('mk.ask.waits', { n: w.total })}</span>
        {w.items.slice(0, WAITS_SHOWN).map((x) => (
          <div key={x.ticket_id} className="row g8 f12">
            <span className="mono t2">{x.no}</span>
            <span className="grow ell">{x.title}</span>
            <span className="t2 ell">
              {t(x.here ? 'mk.ask.waits_here' : 'mk.ask.waits_at', { step: x.step })}
            </span>
          </div>
        ))}
        {more > 0 ? <span className="f12 t3">{t('mk.ask.waits_more', { n: more })}</span> : null}
      </div>
      {used}
    </>
  );
}
const WAITS_SHOWN = 5;

/** the tone of each kind of change a new version brings (design PC-插件市场-新版本复核) */
const REVIEW_TONE: Record<ReviewItem['kind'], string> = {
  host_scope: 'b',
  event: 't',
  secret: 'p',
  capability: 'n',
  read_only: 'o',
  contribution: 'n',
  permission: 'n',
  told: 'g',
};

/** What the author reworded, before and after: the AI goes by these words, so they are read side by side. */
function ToldChanges({ changes }: { changes: NonNullable<ReviewItem['changes']> }) {
  const t = useT();
  const said = (field: string, text: string) =>
    field === 'undoable'
      ? t(text ? 'mk.told.can_undo' : 'mk.told.no_undo')
      : text || t('mk.told.none');
  return (
    <div className="col g8" style={{ marginTop: 5 }}>
      {changes.map((c) => (
        <div key={c.field} className="mk-told">
          <span className="f12 w7">{t(`mk.told.${c.field}`)}</span>
          <span className="f12 t3">{t('mk.rv.before')}</span>
          <span className="f12 t2 mk-told-text">{said(c.field, c.before)}</span>
          <span className="f12 t3">{t('mk.rv.after')}</span>
          <span className="f12 w6 mk-told-text">{said(c.field, c.after)}</span>
        </div>
      ))}
    </div>
  );
}

/**
 * 复核新版本 (06 §12.7 第 2 条): what the service's new manifest brings that the admin agrees to first.
 * Until then the installed version runs.
 */
/** An upgrade that waits for somebody: to agree to what it brings, or to fill in what it starts with. */
const toReview = (m: ModuleRow) => !!m.review?.length || addedEnv(m).length > 0;

/** An upgrade with nothing new to agree to, unless it disconnects something. */
function UpgradeDialog(p: {
  m: ModuleRow;
  calls: MarketCalls;
  busy: boolean;
  error: string | null;
  onClose: () => void;
  onSubmit: (breaks: boolean) => void;
}) {
  const t = useT();
  const { m } = p;
  const { breaks, error } = useBreaks(p.calls, m.id);
  return (
    <SmallDialog
      title={t('mk.ask.upgrade', { name: m.name, v: m.version })}
      body={
        <div className="col g8 mk-dlg-body">
          <span className="f13 t2">{t('mk.ask.upgrade_sub')}</span>
          {error ? null : <Breaks breaks={breaks} old={m.installed_version ?? ''} />}
        </div>
      }
      action={breaks?.length ? t('mk.rv.agree') : t('mk.upgrade', { v: m.version })}
      cancel={t(breaks?.length ? 'mk.rv.later' : 'mk.cancel')}
      busy={p.busy}
      disabled={!breaks}
      error={p.error ?? error}
      onClose={p.onClose}
      onSubmit={() => p.onSubmit(!!breaks?.length)}
    />
  );
}

function ReviewDrawer(p: {
  m: ModuleRow;
  calls: MarketCalls;
  items: ReviewItem[];
  busy: boolean;
  error: string | null;
  onClose: () => void;
  onSubmit: (env: Pick<UpgradeModuleRequest, 'deploy_env'>, breaks: boolean) => void;
}) {
  const t = useT();
  const { m } = p;
  const old = m.installed_version ?? '';
  const env = useUpgradeEnv(m);
  const { breaks, error: unread } = useBreaks(p.calls, m.id);
  const missing = env.blank.length
    ? t('mk.svc.env_missing', { names: env.blank.map((e) => e.name).join(t('ob.list_sep')) })
    : undefined;
  const fields = new Map(fieldsOf(m).map((f) => [f.key, f]));
  const line = (x: ReviewItem): [string, string] => {
    switch (x.kind) {
      case 'host_scope':
        return [t(`mk.scope.${x.name}`), t('mk.rv.sub.host_scope')];
      case 'event':
        return [t(`mk.event.${x.name}`), t('mk.rv.sub.event', { name: x.name })];
      case 'secret': {
        const f = fields.get(x.name);
        const who = t(`mk.rv.fill.${f?.scope === 'user' ? 'user' : 'workspace'}`);
        return [`${f?.title ?? x.name} · ${who}`, t('mk.rv.sub.secret', { purpose: x.title })];
      }
      case 'capability':
        return [
          `${x.title} · ${t(x.read_only ? 'mk.rv.reads' : 'mk.rv.writes')}`,
          t(x.read_only ? 'mk.rv.sub.capability_read' : 'mk.rv.sub.capability'),
        ];
      case 'told':
        return [x.title, t(x.name === m.id ? 'mk.rv.sub.told_about' : 'mk.rv.sub.told')];
      default:
        return [x.title, t(`mk.rv.sub.${x.kind}`)];
    }
  };
  return (
    <Drawer
      icon={<PluginMark item={markOf(m)} size={40} />}
      title={
        <div className="row g8">
          <span className="ell" style={{ fontSize: 17, fontWeight: 800 }}>
            {t('mk.rv.title', { name: m.name })}
          </span>
          <span className="cc-tag cc-tag-n mono">{`${old} → ${m.version}`}</span>
        </div>
      }
      sub={t(env.fields.length ? 'mk.rv.title_env' : 'mk.rv.title_sub')}
      width={560}
      gap={16}
      onClose={p.onClose}
      footer={
        <>
          <span className="f12 t3 grow">{t('mk.rv.foot')}</span>
          <button type="button" className="cc-btn cc-btn-lg cc-btn-sec" onClick={p.onClose}>
            {t('mk.rv.later')}
          </button>
          <button
            type="button"
            className="cc-btn cc-btn-lg cc-btn-pri"
            disabled={p.busy || !!missing || !breaks}
            title={missing}
            onClick={() => p.onSubmit(env.body, !!breaks?.length)}
          >
            <CheckBoldIcon width={13} height={13} />
            {t(p.items.length || breaks?.length ? 'mk.rv.agree' : 'mk.rv.go')}
          </button>
        </>
      }
    >
      {unread ? null : <Breaks breaks={breaks} old={old} />}
      {p.items.length ? (
        <div className="col">
          <div className="row" style={{ marginBottom: 4 }}>
            <span className="mk-sec grow">{t('mk.rv.needs')}</span>
            <span className="f12 t3">{t('mk.rv.count', { n: p.items.length })}</span>
          </div>
          {p.items.map((x) => {
            const [title, sub] = line(x);
            return (
              <div
                key={`${x.kind}/${x.name}`}
                className={`row g12 mk-rv${x.kind === 'read_only' ? ' is-warn' : ''}`}
              >
                <span className={`cc-tag cc-tag-${REVIEW_TONE[x.kind]} mk-rv-k`}>
                  {t(`mk.rv.kind.${x.kind}`)}
                </span>
                <span className="col grow" style={{ gap: 3, minWidth: 0 }}>
                  <span className="f13 w7">{title}</span>
                  <span className="f12 t2">{sub}</span>
                  {x.changes?.length ? <ToldChanges changes={x.changes} /> : null}
                </span>
              </div>
            );
          })}
        </div>
      ) : null}
      <UpgradeEnvFields m={m} env={env} />
      <div className="col g6">
        <div className="row">
          <span className="mk-sec grow">{t('mk.rv.rest')}</span>
          <span className="f12 t3">{t('mk.rv.rest_sub')}</span>
        </div>
        <div className="f13 t2">{t('mk.rv.rest_body')}</div>
      </div>
      <div className="cc-banner cc-banner-info">
        <HistoryIcon width={15} height={15} style={{ flex: 'none', marginTop: 2 }} />
        <span>
          {t(m.service?.run_by === 'executor' ? 'mk.rv.hold_exec' : 'mk.rv.hold', { old })}
        </span>
      </div>
      {(p.error ?? unread) ? <div className="ob-err">{p.error ?? unread}</div> : null}
    </Drawer>
  );
}

/** Reviewing after an upgrade: what is left to allow, nothing ticked. */
function AllowDialog(p: {
  m: ModuleRow;
  busy: boolean;
  error: string | null;
  onClose: () => void;
  onSubmit: (scopes: HostScope[], keys: string[]) => void;
}) {
  const t = useT();
  const { m } = p;
  const { scopes, keys: perms } = waiting(m);
  const [on, setOn] = useState<ReadonlySet<string>>(() => new Set());
  const flip = (k: string) => {
    const next = new Set(on);
    if (!next.delete(k)) next.add(k);
    setOn(next);
  };
  const tick = (k: string, label: string) => (
    <button
      type="button"
      role="checkbox"
      aria-checked={on.has(k)}
      aria-label={label}
      className={`cc-checkbox${on.has(k) ? ' is-checked' : ''}`}
      onClick={() => flip(k)}
    >
      {on.has(k) ? <CheckBoldIcon width={11} height={11} /> : null}
    </button>
  );
  return (
    <Dialog
      width={520}
      icon={<PluginMark item={markOf(m)} size={36} />}
      iconClass="mk-dlg-ic"
      title={t('mk.ask.review', { name: m.name })}
      sub={t('mk.ask.review_sub')}
      onClose={p.onClose}
      footer={
        <>
          <span className="grow" />
          <button type="button" className="cc-btn cc-btn-md cc-btn-sec" onClick={p.onClose}>
            {t('mk.cancel')}
          </button>
          <button
            type="button"
            className="cc-btn cc-btn-md cc-btn-pri"
            disabled={p.busy || !on.size}
            onClick={() =>
              p.onSubmit(
                scopes.map((x) => x.scope).filter((x) => on.has(x)),
                perms.map((x) => x.key).filter((x) => on.has(x)),
              )
            }
          >
            {t('mk.allow')}
          </button>
        </>
      }
    >
      <div className="col mk-dlg-body">
        {scopes.length ? (
          <>
            <div className="wb-mini">{t('mk.ask.scopes')}</div>
            {scopes.map((x) => (
              <div key={x.scope} className="wb-kv">
                <span>{t(`mk.scope.${x.scope}`)}</span>
                {tick(x.scope, t(`mk.scope.${x.scope}`))}
              </div>
            ))}
          </>
        ) : null}
        {perms.length ? (
          <>
            <div className="wb-mini" style={{ marginTop: scopes.length ? 12 : 0 }}>
              {t('mk.ask.keys')}
            </div>
            {perms.map((x) => (
              <div key={x.key} className="wb-kv">
                <span className="row g6">
                  {x.name}
                  {x.risk_level === 'high' ? (
                    <span className="cc-tag cc-tag-r">{t('mk.perm.high')}</span>
                  ) : null}
                </span>
                {tick(x.key, x.name)}
              </div>
            ))}
          </>
        ) : null}
        {scopes.length || perms.length ? null : <div className="f13 t2">{t('mk.perm.none')}</div>}
        {p.error ? <div className="wb-err">{p.error}</div> : null}
      </div>
    </Dialog>
  );
}

// ---------- external markets (06 §12.6 第 2 条) ----------

/** 「每天同步」 at the right of a market's group: opens it for whoever may manage markets. */
function SyncLink(p: {
  id: string;
  markets: PluginMarketList | null;
  onOpen: (x: { id: string }) => void;
}) {
  const t = useT();
  const r = p.markets?.items.find((x) => x.id === p.id);
  const label = t(r?.problems.length ? 'mk.market.has_problems' : 'mk.market.daily');
  if (!r) return <em className="mk-sync">{t('mk.market.daily')}</em>;
  return (
    <button
      type="button"
      className={`ob-lnk mk-sync${r.problems.length ? ' is-warn' : ''}`}
      onClick={() => p.onOpen({ id: r.id })}
    >
      {label}
    </button>
  );
}

/** 导入外部市场: a git repository with `cloudcraft-market.json` at its root. */
function AddMarketDialog(p: {
  calls: MarketCalls;
  onDone: (m: MarketRepo) => void;
  onClose: () => void;
}) {
  const t = useT();
  const [url, setUrl] = useState('');
  const [branch, setBranch] = useState('');
  const [token, setToken] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit = () => {
    setBusy(true);
    setError(null);
    p.calls
      .addMarket({
        url: url.trim(),
        ...(branch.trim() ? { branch: branch.trim() } : {}),
        ...(token ? { token } : {}),
      })
      .then(p.onDone, (e: unknown) => {
        setError(errText(e));
        setBusy(false);
      });
  };
  return (
    <SmallDialog
      title={t('mk.market.add')}
      action={busy ? t('mk.market.reading') : t('mk.market.import')}
      cancel={t('mk.cancel')}
      busy={busy}
      disabled={!/^https?:\/\/\S+$/.test(url.trim())}
      error={error}
      onClose={p.onClose}
      onSubmit={submit}
      body={
        <div className="col g12 mk-dlg-body">
          <div className="f13 t2" style={{ lineHeight: 1.6 }}>
            {t('mk.market.add_tip')}
          </div>
          <div className="cc-field">
            <div className="cc-field-hd">{t('mk.market.url')}</div>
            <label className="cc-input cc-input-sm">
              <input
                value={url}
                placeholder={t('mk.market.url_ph')}
                onChange={(e) => setUrl(e.target.value)}
              />
            </label>
          </div>
          <div className="cc-field">
            <div className="cc-field-hd">
              <span>{t('mk.market.branch')}</span>
              <span className="cc-field-hint">{t('mk.market.branch_hint')}</span>
            </div>
            <label className="cc-input cc-input-sm">
              <input value={branch} onChange={(e) => setBranch(e.target.value)} />
            </label>
          </div>
          <div className="cc-field">
            <div className="cc-field-hd">
              <span>{t('mk.market.token')}</span>
              <span className="cc-field-hint">{t('mk.market.token_hint')}</span>
            </div>
            <label className="cc-input cc-input-sm">
              <input
                type="password"
                autoComplete="off"
                value={token}
                onChange={(e) => setToken(e.target.value)}
              />
            </label>
          </div>
        </div>
      }
    />
  );
}

/** One market: where it is read from, when, what went wrong; read now or remove it. */
function MarketDialog(p: {
  m: MarketRepo;
  calls: MarketCalls;
  onChanged: () => void;
  onGone: () => void;
  onClose: () => void;
}) {
  const t = useT();
  const { m } = p;
  const [busy, setBusy] = useState<'sync' | 'remove' | null>(null);
  const [sure, setSure] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const when = (s: string | null) =>
    s
      ? new Date(s).toLocaleString(document.documentElement.lang || undefined, {
          dateStyle: 'medium',
          timeStyle: 'short',
        })
      : t('mk.market.never');
  const run = (kind: 'sync' | 'remove') => {
    setBusy(kind);
    setError(null);
    (kind === 'sync'
      ? p.calls.syncMarket(m.id).then(p.onChanged)
      : p.calls.removeMarket(m.id, m.rev).then(p.onGone)
    ).then(
      () => setBusy(null),
      (e: unknown) => {
        setError(errText(e));
        setBusy(null);
      },
    );
  };
  if (sure)
    return (
      <SmallDialog
        title={t('mk.market.remove_title', { name: m.name })}
        body={<div className="f13 t2 mk-dlg-body">{t('mk.market.remove_tip')}</div>}
        action={t('mk.market.remove')}
        cancel={t('mk.cancel')}
        danger
        busy={busy === 'remove'}
        error={error}
        onClose={() => setSure(false)}
        onSubmit={() => run('remove')}
      />
    );
  return (
    <SmallDialog
      title={m.name}
      action={busy === 'sync' ? t('mk.market.reading') : t('mk.market.sync')}
      cancel={t('mk.close')}
      busy={!!busy}
      error={error}
      onClose={p.onClose}
      onSubmit={() => run('sync')}
      body={
        <div className="col mk-dlg-body">
          <div className="wb-kv">
            <span className="t2">{t('mk.market.url')}</span>
            <span className="f12 mono ell mk-market-url" title={m.url}>
              {m.url}
            </span>
          </div>
          <div className="wb-kv">
            <span className="t2">{t('mk.market.branch')}</span>
            <span className="f12">{m.branch ?? t('mk.market.default_branch')}</span>
          </div>
          <div className="wb-kv">
            <span className="t2">{t('mk.market.synced_at')}</span>
            <span className="f12">{when(m.synced_at)}</span>
          </div>
          <div className="wb-kv">
            <span className="t2">{t('mk.market.next_at')}</span>
            <span className="f12">{when(m.next_sync_at)}</span>
          </div>
          <div className="wb-kv">
            <span className="t2">{t('mk.market.count')}</span>
            <span className="f12">{m.plugin_count}</span>
          </div>
          {m.problems.length ? (
            <div className="col g6 mk-market-probs">
              <div className="f12 w6 mk-wait">{t('mk.market.problems')}</div>
              {m.problems.map((x, i) => (
                <div key={i} className="f12 t2">
                  {x.id ? <span className="mono">{x.id}</span> : null}
                  {x.id ? ' · ' : null}
                  {x.message}
                </div>
              ))}
            </div>
          ) : null}
          <div className="row mk-market-ft">
            <span className="f12 t3 grow">{t('mk.market.manage_tip')}</span>
            <button type="button" className="ob-lnk f12 mk-market-rm" onClick={() => setSure(true)}>
              {t('mk.market.remove')}
            </button>
          </div>
        </div>
      }
    />
  );
}
