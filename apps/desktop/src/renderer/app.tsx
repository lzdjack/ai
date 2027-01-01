// The workbench screen (01 §3): shell + ticket list + conversation + info rail, on the ticket API
// (P5b): the list groups by what waits on whom, the conversation shows each round's delivery card
// with the before / after screenshots, and the assignee approves or sends back from the review row.
// ?demo=1 keeps U1's sample data of the approved design for side-by-side checks.
import type {
  ItemFilterAt,
  ConnectorRow,
  EnvironmentRow,
  IdentityIssueRow,
  CollectStatus,
  IdentityRow,
  LogLookup,
  LogSettings,
  Me,
  Notification as Notice,
  NotificationItem,
  PluginInfo,
  PluginTheme,
  ProjectRow,
  RequestView,
  AiOpen,
  OpenAt,
  ReleaseList,
  TicketDetail,
  TicketSummary,
  TicketTriageView,
  WorkbenchPage,
  ItemFieldGiven,
  WorkspaceKey,
} from '@cloudcraft/core-protocol';
import {
  type AiRef,
  type TriageFieldKey,
  DEFAULT_ITEM_PAGE,
  isMyTab,
  KEPT_TABS,
  placedEntries,
  SEND_TO_PC,
  aiSessionLink,
  grants,
  fieldFilterText,
  isRecording,
  kindOfPage,
  requestLink,
  ticketLink,
} from '@cloudcraft/core-protocol';
import {
  AppShell,
  Dock,
  TopBar,
  applySkin,
  useLocalePref,
  useT,
  useThemePref,
  type LocalePref,
  type DockKind,
  type StatusPillProps,
} from '@cloudcraft/ui-kit';
import {
  AiColleaguePage,
  FEED,
  REMEMBERED,
  useAlways,
  useOpened,
  useAboutTopic,
  type CodeLocation,
  FixerDialog,
  IntakeMembers,
  IntakeSources,
  NewRequestDialog,
  NotifyBell,
  NotifySettings,
  noticeSource,
  type NotifyDevice,
  ApproveDialog,
  afterApproveText,
  RejectDialog,
  RequestPane,
  FoundBlock,
  SameCards,
  SameToast,
  SameTop,
  useReports,
  waitingNames,
  type SameNote,
  type RequestWorld,
  ReopenDialog,
  checksOf,
  SettingsAccounts,
  SettingsAi,
  SettingsConnectors,
  SettingsExecutors,
  SettingsProjects,
  PluginMarket,
  SkillsPage,
  platformOf,
  type PasswordCalls,
  isFiltered,
  ItemFieldsCard,
  NO_FILTER,
  withKindFields,
  TicketFilter,
  useItemKinds,
  TicketList,
  fieldParams,
  type TicketFilterValue,
  LayoutBoard,
  LayoutSlot,
  LayoutHistory,
  LayoutEditor,
  type LayoutPage,
  ItemPageEditor,
  OwnTab,
  ownTabEdit,
  SeeNote,
  SeeOnly,
  useItemPage,
  useLayouts,
  useLayoutView,
  BoardRow,
  TicketRail,
  TicketTriageSection,
  TicketView,
  TopSearch,
  WorkflowEditor,
  groupTickets,
  ticketRelease,
  ticketVM,
  type CodePlace,
  type TicketDetailVM,
  type TicketGroupVM,
  type FixerWay,
  type Person,
  type RejectDraft,
  type SearchTarget,
  type SettingsSection,
  sourcePills,
  type SourceNames,
  type TicketTab,
  type WizardStep,
  LogRawContext,
  SealedContext,
  SmallDialog,
  type TakeoverCalls,
  type ThisComputer,
  FileViewer,
  type OpenFile,
  OpenSaid,
  isOwnTab,
} from '@cloudcraft/workbench-ui';
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ComponentProps,
  type ReactNode,
} from 'react';
import {
  ApiError,
  aiCalls,
  layoutCalls,
  api,
  call,
  deliveryCalls,
  intakeCalls,
  notifyCalls,
  onboardingCalls,
  orgCalls,
  platformCalls,
  requestCalls,
  searchCall,
  pluginCalls,
  marketCalls,
  skillCalls,
  settingsCalls,
  ticketCalls,
  itemKindCalls,
  triageCalls,
} from './api.ts';
import { host } from './host.ts';
import { onLink } from './links.ts';
import {
  aboutEncryption,
  aboutKinds,
  aboutLayouts,
  aboutModules,
  aboutNotices,
  aboutOrg,
  aboutRequests,
  aboutTicket,
  aboutTickets,
  useLive,
} from './live.ts';
import { usePluginSlots } from './plugin-slots.tsx';
import { ReleasePage } from './release-page.tsx';
import { useReleaseTab } from './release-tab.tsx';
import { useReviewTabs } from './review-tab.tsx';
import after from './demo/evidence-after.png';
import before from './demo/evidence-before.png';
import demo from './demo/workbench.json';

const IMAGES: Record<string, string> = {
  'evidence-before.png': before,
  'evidence-after.png': after,
};

function demoTicket(): TicketDetailVM {
  const t = structuredClone(demo.ticket) as unknown as TicketDetailVM;
  t.composer = { running: false };
  for (const f of t.flow)
    if (f.kind === 'bot' && f.delivery)
      for (const shot of [f.delivery.before, f.delivery.after])
        if (shot) shot.image = IMAGES[shot.image] ?? '';
  return t;
}

/** This computer, or this browser, and whether it may show system notifications. */
function thisDevice(t: ReturnType<typeof useT>): NotifyDevice {
  if (host.host === 'desktop') return { name: t('nt.set.device.desktop'), allowed: true };
  const perm = typeof Notification === 'undefined' ? 'denied' : Notification.permission;
  return {
    name: t('nt.set.device.browser'),
    allowed: perm === 'granted' ? true : perm === 'denied' ? false : null,
  };
}

function Shell(p: {
  me: Me;
  status: StatusPillProps[];
  chatBadge?: number;
  releaseBadge?: number;
  /** null: a plugin's Dock page is open */
  active: DockKind | null;
  onDock: (k: DockKind) => void;
  /** plugins' Dock entries and top-bar capsules (not in the demo) */
  plugins?: ReactNode;
  pluginPages?: ReactNode;
  widgets?: ReactNode;
  /** the search box (not in the demo) */
  search?: ReactNode;
  /** the notification bell (not in the demo) */
  bell?: ReactNode;
  /** the avatar's account menu (not in the demo) */
  account?: ReactNode;
  /** 数据加密 is on: the forms seal what is typed (not in the demo) */
  sealed?: boolean;
  /** 看原文 of the AI's looks into the server logs (not in the demo) */
  logRaw?: ComponentProps<typeof LogRawContext.Provider>['value'];
  /** 操作记录「去看这句话」（演示里没有） */
  openSaid?: ComponentProps<typeof OpenSaid.Provider>['value'];
  /** AI 刚打开了一个页面（演示里没有） */
  opened?: ReactNode;
  children: ReactNode;
}) {
  const t = useT();
  return (
    <SealedContext.Provider value={!!p.sealed}>
      <AppShell
        topBar={
          <TopBar
            status={p.status}
            user={{ name: p.me.display_name, initial: p.me.display_name.slice(0, 1) }}
            bell={p.bell}
            account={p.account}
            widgets={p.widgets}
            search={p.search}
          />
        }
        dock={
          <Dock
            active={p.active}
            onSelect={p.onDock}
            plugins={p.plugins}
            pluginPages={p.pluginPages}
            top={[{ kind: 'ai', label: t('shell.dock.ai') }]}
            modules={[
              { kind: 'chat', label: t('shell.dock.chat'), badge: p.chatBadge },
              { kind: 'release', label: t('shell.dock.release'), badge: p.releaseBadge },
              { kind: 'skills', label: t('shell.dock.skills') },
            ]}
            bottom={[
              { kind: 'market', label: t('shell.dock.market') },
              { kind: 'settings', label: t('shell.dock.settings') },
            ]}
          />
        }
      >
        <LogRawContext.Provider value={p.logRaw ?? null}>
          <OpenSaid.Provider value={p.openSaid ?? null}>{p.children}</OpenSaid.Provider>
        </LogRawContext.Provider>
        {p.opened}
      </AppShell>
    </SealedContext.Provider>
  );
}

/** 照配置或 AI 说的那样筛 */
const filterFrom = (f: ItemFilterAt): TicketFilterValue => ({
  kind: f.kind ?? '',
  phase: f.phase ?? '',
  label: f.label ?? '',
  fields: f.fields,
  item_fields: f.item_fields ?? [],
});

function DemoApp({ me }: { me: Me }) {
  const t = useT();
  const [scope, setScope] = useState<'mine' | 'all'>('mine');
  const [selected, setSelected] = useState('TK-20871');
  const [tab, setTab] = useState<TicketTab>('chat');
  const [ticket] = useState(demoTicket);
  const [dock, setDock] = useState<DockKind>('chat');
  return (
    <Shell
      me={me}
      active={dock}
      onDock={setDock}
      status={[
        { id: 'bots', text: t('shell.status.bots_online', { count: demo.bots_online }), bot: true },
        ...demo.sources,
      ]}
      chatBadge={demo.badges.chat}
      releaseBadge={demo.badges.release}
    >
      <TicketList
        pageOf={() => DEFAULT_ITEM_PAGE}
        groups={demo.groups as TicketGroupVM[]}
        total={demo.total}
        scope={scope}
        onScope={setScope}
        selected={selected}
        onSelect={setSelected}
        onNew={() => {}}
      />
      <TicketView ticket={ticket} page={DEFAULT_ITEM_PAGE} tab={tab} onTab={setTab} />
      <TicketRail page={DEFAULT_ITEM_PAGE} rail={ticket.rail} />
    </Shell>
  );
}

/** Where the app opens: back in 设置 → 项目 after the wizard was opened from there. */
export interface AppEntry {
  dock: DockKind;
  projectId?: string | null;
  /** the settings page to open on (改用团队服务器: 执行器) */
  section?: SettingsSection;
}

/**
 * 「我的账号」 language and skin (06 §9.1, §12.2 themes), kept on the account so every device
 * follows (Root applies the account's language on signing in): the skin comes from an enabled
 * plugin, and one no longer installed falls back to the default look.
 */
function useLook(me: Me, ws: string, follow: (read: () => Promise<unknown>) => () => void) {
  const locale = useLocalePref();
  const [themeId, setThemeId] = useState(me.theme_id);
  const [themes, setThemes] = useState<PluginTheme[]>([]);
  const views = useMemo(() => pluginCalls(ws), [ws]);
  const { setPref } = locale;
  useEffect(() => {
    const read = () =>
      views.views().then(
        (r) => setThemes(r.themes),
        () => setThemes([]),
      );
    return follow(read);
  }, [views, follow]);
  const skin = themes.find((x) => `${x.module_id}/${x.id}` === themeId) ?? null;
  useEffect(() => applySkin(skin?.tokens ?? null), [skin]);
  return {
    locale: locale.pref,
    themes,
    themeId: skin ? themeId : null,
    setLocale: (l: LocalePref) => {
      setPref(l);
      void api.setPreferences({ locale: l });
    },
    setTheme: (id: string | null) => {
      setThemeId(id);
      void api.setPreferences({ theme_id: id });
    },
  };
}

export interface AppProps {
  me: Me;
  /** the account changed */
  onMe: (me: Me) => void;
  /** the workspace on screen (switched in the avatar menu) */
  workspaceId: string;
  entry?: AppEntry;
  onOpenWizard: (step: WizardStep, projectId: string | null) => void;
  /** the avatar's account menu */
  account: ReactNode;
  /** 设置 → 我的账号 → 改密码 */
  password: PasswordCalls;
}

export function App(p: AppProps) {
  if (new URLSearchParams(location.search).get('demo') === '1') return <DemoApp me={p.me} />;
  return <LiveApp {...p} />;
}

/** 每个页面在主菜单的哪一项、设置里的哪一页 */
const PLACE: Record<WorkbenchPage, [DockKind, SettingsSection?]> = {
  tickets: ['chat'],
  releases: ['release'],
  skills: ['skills'],
  plugins: ['market'],
  colleague: ['ai'],
  projects: ['settings', 'projects'],
  ai: ['settings', 'ai'],
  runners: ['settings', 'executors'],
  connectors: ['settings', 'connectors'],
  sources: ['settings', 'sources'],
  members: ['settings', 'members'],
  account: ['settings', 'accounts'],
  notify: ['settings', 'notify'],
};

function LiveApp({ me, onMe, workspaceId: ws, entry, onOpenWizard, account, password }: AppProps) {
  const t = useT();
  const calls = useMemo(() => ticketCalls(ws), [ws]);
  const triageApi = useMemo(() => triageCalls(ws), [ws]);
  const aiApi = useMemo(() => aiCalls(ws), [ws]);
  const setup = useMemo(() => onboardingCalls(ws), [ws]);
  const [items, setItems] = useState<TicketSummary[]>([]);
  const [scope, setScope] = useState(DEFAULT_ITEM_PAGE.list.filter.scope);
  const [filter, setFilter] = useState(() => filterFrom(DEFAULT_ITEM_PAGE.list.filter));
  const [availableLabels, setAvailableLabels] = useState<string[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  // said or collected, and nobody knows yet whose code it is (06 §16.20.1)
  const requests = useMemo(() => requestCalls(ws), [ws]);
  const [reports, setReports] = useState<RequestView[]>([]);
  const [requestId, setRequestId] = useState<string | null>(null);
  const [detail, setDetail] = useState<TicketDetail | null>(null);
  /** the open ticket, when it could not be read */
  const [lost, setLost] = useState<string | null>(null);
  /** the AI's looks into the server logs for the open ticket, and who may read what it found */
  const [lookups, setLookups] = useState<LogLookup[]>([]);
  const [rawViewers, setRawViewers] = useState<LogSettings['raw_viewers']>();
  const [triageView, setTriageView] = useState<TicketTriageView | null>(null);
  const [allProjects, setAllProjects] = useState<ProjectRow[]>([]);
  const [allMembers, setAllMembers] = useState<{ id: string; name: string }[]>([]);
  const [images, setImages] = useState<Record<string, string>>({});
  const [projects, setProjects] = useState<CodePlace[]>([]);
  const [envs, setEnvs] = useState<Record<string, EnvironmentRow | null>>({});
  const [tab, setTab] = useState<TicketTab>('chat');
  const [dialog, setDialog] = useState<'approve' | 'reject' | 'reopen' | 'new' | null>(null);
  // what the send-back dialog opens with
  const [draft, setDraft] = useState<RejectDraft | null>(null);
  const [busy, setBusy] = useState(false);
  const [dock, setDock] = useState<DockKind>(entry?.dock ?? 'ai');
  const [settingsProject, setSettingsProject] = useState<string | null>(entry?.projectId ?? null);
  // 设置 → 项目 → 流程模板 open for this project
  const [workflowOf, setWorkflowOf] = useState<{ id: string; name: string } | null>(null);
  const [releases, setReleases] = useState<ReleaseList | null>(null);
  const delivery = useMemo(() => deliveryCalls(ws), [ws]);
  const settings = useMemo(() => settingsCalls(ws), [ws]);
  // 数据加密 (M3r): this computer's executors' fingerprints, shown in 设置 → 执行器
  const fingerprints = useMemo(() => {
    const lr = host.localRunner;
    return lr.available ? () => lr.fingerprints(ws) : undefined;
  }, [ws]);
  // 登记本机 (AC5-4b): this computer bound to the open space; registered ones reconnect when the space opens
  const thisComputer = useMemo<ThisComputer | undefined>(() => {
    const lc = host.localComputer;
    if (!lc.available) return undefined;
    return {
      platform: host.windowChrome.available ? host.windowChrome.platform : 'mac',
      status: () => lc.status(ws),
      onStatus: (fn) => lc.onStatus((w, s) => w === ws && fn(s)),
      check: () => lc.check(),
      register: (mode, code) => lc.register(ws, mode, code),
      setMode: (mode) => lc.setMode(ws, mode),
      forget: () => lc.forget(ws),
      installTool: (tool) => lc.installTool(tool),
    };
  }, [ws]);
  useEffect(() => {
    const lc = host.localComputer;
    if (lc.available) void lc.resume(ws).catch(() => {});
  }, [ws]);
  const intake = useMemo(() => intakeCalls(ws), [ws]);
  const org = useMemo(() => orgCalls(ws), [ws]);
  const notices = useMemo(() => notifyCalls(ws), [ws]);
  const platform = useMemo(() => platformCalls(ws), [ws]);
  const pluginSettings = useMemo(() => pluginCalls(ws), [ws]);
  const forms = useMemo(
    () => ({
      calls: setup,
      platform,
      org,
      password,
      plugins: pluginSettings,
      email: me.email,
      browserUrl: window.location.origin,
      ...(thisComputer ? { computer: { tc: thisComputer, calls: aiApi } } : {}),
    }),
    [setup, platform, org, password, pluginSettings, me.email, thisComputer, aiApi],
  );
  const skills = useMemo(() => skillCalls(ws), [ws]);
  const market = useMemo(() => marketCalls(ws), [ws]);
  const theme = useThemePref();
  const [settingsSection, setSettingsSection] = useState<SettingsSection>(
    entry?.section ?? 'projects',
  );
  // 全局 AI 打开就显示被拦记录（AI 同事话题右栏「看被拦记录 ›」），关掉抽屉就清掉
  const [aiBlocked, setAiBlocked] = useState(false);
  const live = useLive(ws);
  // 事项的页面长什么样（docs/10 §8.1）：团队搭的那份，编辑的时候是草稿
  const lyCalls = useMemo(() => layoutCalls(ws), [ws]);
  const [page, openLayout] = useState<LayoutPage | null>(null);
  const followLayouts = useCallback(
    (read: () => Promise<unknown>) => live.follow(read, aboutLayouts),
    [live],
  );
  const pageEdit = useItemPage({ calls: lyCalls, follow: followLayouts, at: page });
  // 打开时怎么筛：第一次读到团队的那份时用上，已经换过筛选的不动
  const { ready: pageReady } = pageEdit;
  useEffect(() => {
    if (!pageReady) return;
    const own = DEFAULT_ITEM_PAGE.list.filter;
    const { filter: f } = pageEdit.shared.list;
    setScope((x) => (x === own.scope ? f.scope : x));
    setFilter((x) => (JSON.stringify(x) === JSON.stringify(filterFrom(own)) ? filterFrom(f) : x));
    // 只在第一次读到时
  }, [pageReady]);
  // bumped when a settings page resolved something: the menu badges are read again
  const [navVersion, setNavVersion] = useState(0);
  // the numbers of the settings menu; executors only show to who may see them
  const navCounts = useCallback(async () => {
    const [r, c, p] = await Promise.all([
      platform.runners().catch(() => null),
      settings.connectors().catch(() => null),
      settings.projects().catch(() => null),
    ]);
    return {
      ...(r ? { executors: r.filter((x) => x.status !== 'revoked').length } : {}),
      ...(c ? { connectors: c.length } : {}),
      ...(p ? { projects: p.length } : {}),
    };
  }, [platform, settings]);
  // connectors and plugins: the source pills of the list and the platform of a collected ticket
  const [connectors, setConnectors] = useState<ConnectorRow[]>([]);
  const [plugins, setPlugins] = useState<PluginInfo[]>([]);
  // the top bar's pill per ticket source, read again every minute
  const [sources, setSources] = useState<CollectStatus[]>([]);
  // 缺修复人 of the open ticket, and the people / identities its dialog picks from
  const [fixerIssue, setFixerIssue] = useState<IdentityIssueRow | null>(null);
  const [fixer, setFixer] = useState<{
    way: FixerWay;
    people: Person[];
    identities: IdentityRow[];
  } | null>(null);
  // a project whose modifiable repositories still lack release parameters (Dock 发布's empty state)
  const [releaseTodo, setReleaseTodo] = useState<string | null>(null);

  // this ticket's AI: the caller's work-item topic about it (06 §16.9)
  const topic = useAboutTopic(
    aiApi,
    live,
    selected ? { work_item_id: selected } : null,
    // 已经去别处了就不再拉回来
    (at) => {
      if (dock === 'chat' && selected) openForMe(at, () => openTicket(selected, 'chat'));
    },
  );
  // 「Skills」里「在 AI 同事里看」打开的话题；at：停在这一句上（操作记录「去看这句话」）
  const [aiOpen, setAi] = useState<{ id: string | null; at?: number }>({ id: null });
  const setAiOpen = (id: string | null) => setAi({ id });
  const openSaid = useCallback((id: string, at: number) => {
    setAi({ id, at });
    setDock('ai');
  }, []);
  /** 从别处来，要在这张单上写打回的意见 */
  const [sendBackOn, setSendBackOn] = useState<string | null>(null);
  const [skillOpen, setSkillOpen] = useState<string | null>(null);
  // 设置 → 成员与身份 reads again on a member, role or department change
  const followOrg = useCallback(
    (read: () => Promise<unknown>) => live.follow(read, aboutOrg),
    [live],
  );
  // the bell's list reads again when one of the caller's notices is written or read on any device
  const followModules = useCallback(
    (read: () => Promise<unknown>) => live.follow(read, aboutModules),
    [live],
  );
  const look = useLook(me, ws, followModules);
  // 数据加密: whether the forms seal accounts and tokens before sending them
  const [sealed, setSealed] = useState(false);
  useEffect(
    () =>
      live.follow(
        () =>
          call<WorkspaceKey>('GET', `/v1/workspaces/${ws}/encryption/key`)
            .then((k) => setSealed(k.mode === 'e2e'))
            .catch(() => setSealed(false)),
        aboutEncryption,
      ),
    [live, ws],
  );
  const followNotices = useCallback(
    (read: () => Promise<unknown>) => live.follow(read, aboutNotices),
    [live],
  );
  // a ticket asked for by a cloudcraft:// link or a clicked notice, opened once the list has it
  const [wanted, setWanted] = useState<string | null>(null);
  // a ticket opened from the search: it stays open also when the list, which is filtered and has the
  // latest 200 only, does not have it. A result about a delivery opens its own round of the release tab
  const [searched, setSearched] = useState<SearchTarget | null>(null);
  /** the release tab goes back to the delivery under way */
  const leaveRound = () => setSearched((x) => x && { ticketId: x.ticketId });
  useEffect(() => {
    if (dock !== 'chat') leaveRound();
  }, [dock]);
  useEffect(
    () =>
      onLink('ticket', (to) => {
        if (to.workspace_id !== ws) return;
        setDock('chat');
        setWanted(to.ticket_id);
        setTab(to.tab ?? 'chat');
      }),
    [ws],
  );
  // 别的程序里给出的地址：打开对应的页面
  const openRef = useRef<(at: OpenAt) => void>(() => {});
  useEffect(
    () =>
      onLink('page', (to) => {
        if (to.workspace_id === ws) openRef.current(to.at);
      }),
    [ws],
  );
  // an AI colleague topic: a card the phone sent here (「在电脑上提醒我」)
  useEffect(
    () =>
      onLink('ai_session', (to) => {
        if (to.workspace_id !== ws) return;
        setAiOpen(to.session_id);
        setDock('ai');
      }),
    [ws],
  );
  // something said that the AI asks about, or that was handed over to the caller
  useEffect(
    () =>
      onLink('request', (to) => {
        if (to.workspace_id !== ws) return;
        setDock('chat');
        setRequestId(to.request_id);
      }),
    [ws],
  );
  // the caller's new notices become system notifications; a ticket's one opens the ticket
  useEffect(() => {
    const notices = host.notifications_deepLink;
    if (!notices.available) return;
    return live.onChange((c) => {
      if (c.entity !== 'notification' || c.op !== 'upsert' || c.rev !== 0 || !c.row) return;
      const n = c.row as unknown as Notice;
      // decided when written: switched off, quiet hours, or the rest of a burst stay in the drawer
      if (!n.push) return;
      const link =
        n.ref_type === 'ticket' && n.ref_id
          ? ticketLink(ws, n.ref_id, n.event_type === SEND_TO_PC ? 'code' : undefined)
          : n.ref_type === 'ai_session' && n.ref_id
            ? aiSessionLink(ws, n.ref_id)
            : n.ref_type === 'request' && n.ref_id
              ? requestLink(ws, n.ref_id)
              : n.link;
      // refused by the system (not allowed, no notification centre): the notice stays in the list
      void notices.show({ title: n.title, body: n.body, link }).catch(() => {});
    });
  }, [live, ws]);
  // several people said the same problem (06 §16.22): the ticket to open next with a line that says why
  const follow = useRef<{ id: string; note: SameNote } | null>(null);
  const [sameNote, setSameNote] = useState<SameNote | null>(null);
  const [sameBusy, setSameBusy] = useState(false);
  const [sameError, setSameError] = useState<string | null>(null);
  const noSameError = useCallback(() => setSameError(null), []);
  // an answer for a ticket that is no longer open is dropped
  const openId = useRef(selected);
  openId.current = selected;
  const loadList = useCallback(
    () =>
      calls
        .list({
          ...(filter.kind ? { kind: filter.kind } : {}),
          ...(filter.phase ? { phase: filter.phase } : {}),
          ...(filter.label ? { label: filter.label } : {}),
          ...(filter.fields.length ? { field: fieldParams(filter.fields) } : {}),
          ...(filter.item_fields.length
            ? { item_field: filter.item_fields.map(fieldFilterText) }
            : {}),
        })
        .then(setItems),
    [calls, filter],
  );
  const loadDetail = useCallback(
    (id: string) =>
      Promise.all([
        calls.detail(id),
        triageApi.get(id).catch(() => null),
        calls.logLookups(id).catch(() => null),
      ])
        .then(([d, tv, looks]) => {
          if (d.id !== openId.current) return;
          setLost(null);
          setDetail(d);
          setTriageView(tv);
          // not read this time: what was read of the same ticket stays
          setLookups((was) => looks ?? was.filter((x) => x.ticket_id === d.id));
        })
        .catch((e: unknown) => {
          // put with another ticket since: that one opens, and says why (06 §16.22)
          if (e instanceof ApiError && e.code === 'ticket.merged' && id === openId.current) {
            const to = e.data as { ticket_id: string; no: string; was: string };
            follow.current = { id: to.ticket_id, note: { kind: 'moved', was: to.was, no: to.no } };
            setSearched({ ticketId: to.ticket_id });
            setSelected(to.ticket_id);
            return;
          }
          if (id === openId.current) setLost(id);
          // gone, or no longer theirs to see: the list decides again what is open
          if (e instanceof ApiError && e.status === 404) setSearched(null);
          throw e;
        }),
    [calls, triageApi],
  );
  // the list and the open ticket follow the server (the change stream, 06 §3.7)
  // 一行里有团队自己加的字段：种类、页面改了也要再读
  useEffect(
    () => live.follow(loadList, (c) => aboutTickets(c) || aboutKinds(c) || aboutLayouts(c)),
    [live, loadList],
  );
  const loadWaiting = useCallback(() => requests.open().then(setReports), [requests]);
  useEffect(() => live.follow(loadWaiting, aboutRequests), [live, loadWaiting]);
  // a ticket opened from anywhere takes the place of the report on screen
  useEffect(() => setRequestId(null), [selected]);
  /** what became of a report that was sent or answered: its ticket, or its own row */
  const openRequest = async (r: RequestView) => {
    await Promise.all([loadList(), loadWaiting()]);
    setRequestId(r.ticket ? null : r.id);
    if (r.ticket) setSelected(r.ticket.id);
  };
  const nameOf = useCallback(
    (id: string) =>
      id === me.id ? me.display_name : (allMembers.find((x) => x.id === id)?.name ?? ''),
    [me, allMembers],
  );
  const [setsModel, setSetsModel] = useState(false);
  useEffect(() => {
    void org.workspace().then(
      (d) => setSetsModel(grants(new Set(d.permissions), 'core:workspace:manage')),
      () => {},
    );
  }, [org]);
  // projects (for the new-ticket dialog and the meta line) and their environments
  const loadProjects = useCallback(async () => {
    const [ps, rs] = await Promise.all([setup.projects(), setup.repos()]);
    const all: Record<string, EnvironmentRow[]> = {};
    const e: Record<string, EnvironmentRow | null> = {};
    await Promise.all(
      ps.map(async (x) => {
        all[x.id] = await setup.environments(x.id);
        e[x.id] = all[x.id]!.find((v) => v.env_tier === 'test_gate') ?? null;
      }),
    );
    setEnvs(e);
    setAllProjects(ps);
    setProjects(
      ps.map((x) => ({
        id: x.id,
        name: x.name,
        ready: rs.some((r) => r.project_id === x.id && r.access_mode === 'read_write'),
        envs: all[x.id]!.map((v) => ({
          code: v.env_code,
          name: v.name,
          url: v.entry_url,
          tier: v.env_tier,
        })),
        seesPictures: () => setup.projectReadiness(x.id).then((r) => r.sees_pictures),
      })),
    );
  }, [setup]);
  useEffect(() => void loadProjects(), [loadProjects]);
  const world: RequestWorld = {
    calls: requests,
    live,
    places: projects.filter((x) => x.ready),
    placeName: (id) => projects.find((x) => x.id === id)?.name ?? '',
    onNewPlace: loadProjects,
    image: calls.image,
    me: me.id,
    nameOf,
    onChanged: () => {
      void loadList();
      void loadWaiting();
    },
    onOpenTicket: (id) => openTicket(id, 'chat'),
    ...(setsModel ? { onModelSettings: () => toSettings('ai') } : {}),
  };
  const [said, readSaid] = useReports(world, detail?.id ?? null);
  const origin = said.find((r) => !r.joined) ?? null;
  // what a click just did to the ticket on screen, until another one is opened
  useEffect(() => {
    setSameNote(follow.current?.id === selected ? follow.current!.note : null);
    follow.current = null;
  }, [selected]);
  const sameRun = async (what: () => Promise<unknown>) => {
    setSameBusy(true);
    try {
      await what();
    } catch (e) {
      // someone was first, or it is too late: said, and what is on screen is read again
      setSameError((e as Error).message);
      if (selected) void loadDetail(selected).catch(() => {});
      void readSaid().catch(() => {});
    } finally {
      setSameBusy(false);
    }
  };
  const same = detail
    ? {
        busy: sameBusy,
        onSplit: (r: RequestView) =>
          void sameRun(async () => {
            const next = await requests.split(r);
            if (next.ticket)
              follow.current = {
                id: next.ticket.id,
                note: {
                  kind: 'split',
                  no: next.ticket.no,
                  from: detail.source?.external_key ?? detail.no,
                },
              };
            await openRequest(next);
          }),
        onMerge: (into: { ticket_id: string; no: string }) =>
          void sameRun(async () => {
            const was = detail.source?.external_key ?? detail.no;
            const next = await calls.merge(detail.id, into.ticket_id, detail.rev);
            follow.current = {
              id: next.id,
              note: { kind: 'moved', was, no: next.source?.external_key ?? next.no },
            };
            await loadList();
            setSelected(next.id);
          }),
        onNotSame: (other: { ticket_id: string }) =>
          void sameRun(async () =>
            setDetail(await calls.notSame(detail.id, other.ticket_id, detail.rev)),
          ),
      }
    : null;
  // the Dock's release list, read all along: its badge counts what waits on the caller
  const loadReleases = useCallback(() => delivery.releases().then(setReleases), [delivery]);
  useEffect(() => live.follow(loadReleases, aboutTickets), [live, loadReleases]);
  useEffect(() => {
    if (!selected) {
      setDetail(null);
      setTriageView(null);
      setLookups([]);
      return;
    }
    // 种类改了，这张单有哪些字段、谁能改都可能变
    const about = aboutTicket(selected);
    return live.follow(
      () => loadDetail(selected),
      (c) => about(c) || aboutKinds(c),
    );
  }, [live, selected, loadDetail]);
  const [aiEdits, setAiEdits] = useState(0);
  useEffect(() => {
    setAiEdits(0);
    return live.onChange((c) => {
      if (c.by_ai && c.entity === 'ticket' && c.entity_id === selected) setAiEdits((n) => n + 1);
    });
  }, [live, selected]);
  // the AI looked into a log while the caller talked with it: the rail counts that one too
  const lastLook = topic.model.detail?.items.findLast((x) => x.log_lookup)?.log_lookup?.id;
  useEffect(() => {
    if (!selected || !lastLook) return;
    calls.logLookups(selected).then(
      (xs) => selected === openId.current && setLookups(xs),
      () => undefined,
    );
  }, [calls, selected, lastLook]);
  // who else may read what was found: said under the raw lines, for who sees them
  const rawIn = detail && lookups.some((x) => x.can_see_raw) ? detail.project_id : null;
  useEffect(() => {
    setRawViewers(undefined);
    if (!rawIn) return;
    let live = true;
    settings.logSources(rawIn).then(
      (d) => live && setRawViewers(d.settings.raw_viewers),
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [settings, rawIn]);
  const logRaw = useMemo(
    () => ({ entries: calls.logEntries, viewers: rawViewers }),
    [calls, rawViewers],
  );
  const complete = async (confirmed: boolean) => {
    if (!detail) return;
    setDetail(await calls.complete(detail.id, confirmed ? { confirm_unfinished: true } : {}));
    void loadList();
  };
  const platformConfirm = async (externalId: string) => {
    if (!detail) return;
    setDetail(await calls.platformConfirm(detail.id, externalId));
    void loadList();
  };
  const sourceRecall = async (decision: 'keep' | 'cancel') => {
    if (!detail) return;
    setDetail(await calls.sourceRecall(detail.id, { decision }));
    void loadList();
  };
  const secondCalls = useMemo(
    () =>
      detail
        ? {
            onMark: async (no: number, finding: string, mark: 'dismissed' | 'attached' | null) =>
              setDetail(await calls.markFinding(detail.id, no, finding, { mark })),
            onRetry: async (no: number) => setDetail(await calls.retrySecondReview(detail.id, no)),
          }
        : undefined,
    [calls, detail],
  );
  // 送回 opens with the doubts of 独立复核 the reviewer chose to take along
  const openReject = (text?: string) => {
    const attached = (current?.second_review?.findings ?? []).filter(
      (f) => f.mark?.kind === 'attached',
    );
    const doubts = attached.length
      ? `${t('wb.second.reject_note')}\n${attached.map((f, i) => `${i + 1}. ${f.doubt}`).join('\n')}`
      : '';
    if (text) setDraft({ comment: [text, doubts].filter(Boolean).join('\n\n') });
    else if (doubts && !draft) setDraft({ comment: doubts });
    setDialog('reject');
  };
  const retry = async (note: string, done?: boolean) => {
    if (!detail) return;
    setDetail(
      await calls.retry(detail.id, {
        ...(note ? { note } : {}),
        ...(done ? { already_done: true } : {}),
      }),
    );
    void loadList();
  };
  // 我来接手 (06 §3.1): asked first, then the card in the conversation
  const [taking, setTaking] = useState<{ busy: boolean; error: string | null } | null>(null);
  const takeOver = async () => {
    if (!detail) return;
    setTaking({ busy: true, error: null });
    try {
      setDetail(await calls.takeOver(detail.id));
      setTaking(null);
      setTab('chat');
      void loadList();
    } catch (e) {
      setTaking({ busy: false, error: e instanceof Error ? e.message : String(e) });
    }
  };
  useEffect(() => setTaking(null), [selected]);
  const askTakeover = () => setTaking({ busy: false, error: null });
  // 停止本轮 / 重新开始 (06 §3.1)
  const stopRound = async () => {
    if (!detail) return;
    setDetail(await calls.stopRound(detail.id));
    void loadList();
  };
  const restartRound = async () => {
    if (!detail) return;
    setDetail(await calls.restartRound(detail.id));
    void loadList();
  };
  const toSettings = (section: SettingsSection, blocked = false) => {
    setAiBlocked(blocked);
    setSettingsSection(section);
    setDock('settings');
  };
  const takeoverCalls: TakeoverCalls | undefined = detail
    ? {
        info: () => calls.takeover(detail.id),
        submit: async (body) => {
          setDetail(await calls.selfDeliver(detail.id, body));
          void loadList();
        },
        giveBack: async () => {
          setDetail(await calls.cancelTakeover(detail.id));
          void loadList();
        },
      }
    : undefined;
  useEffect(() => {
    if (dock !== 'chat' && dock !== 'ai') return;
    setup.connectors().then(setConnectors, () => {});
    setup.plugins().then(setPlugins, () => {});
    platform.teamAgent().then(
      (v) => setAvailableLabels(v.settings.labels),
      () => {},
    );
    delivery.members().then(setAllMembers, () => {});
  }, [setup, platform, delivery, dock]);
  useEffect(() => {
    const read = () => intake.sources().then(setSources, () => {});
    read();
    const id = setInterval(read, 60_000);
    return () => clearInterval(id);
  }, [intake, navVersion]);
  const sourceNames = useMemo(() => {
    const out: SourceNames = {};
    connectors
      .filter((c) => c.category === 'ticket_source')
      .forEach((c, i) => (out[c.id] = { name: c.name, outline: i % 2 === 0 }));
    return out;
  }, [connectors]);
  const listGroups = pageEdit.shared.list.groups;
  const { groups, total } = useMemo(
    () =>
      groupTickets(
        items,
        scope,
        t,
        sourceNames,
        {
          // the filters are about tickets
          items: isFiltered(filter) ? [] : reports,
          me: me.id,
          nameOf,
        },
        listGroups,
      ),
    [items, scope, t, sourceNames, reports, filter, me.id, nameOf, listGroups],
  );
  // the open 缺修复人 issue of the ticket on screen
  const missingFixer = detail?.missing_fixer ? detail.id : null;
  useEffect(() => {
    setFixerIssue(null);
    if (!missingFixer) return;
    intake.issues().then(
      (xs) =>
        setFixerIssue(xs.find((x) => x.ticket_id === missingFixer && x.status === 'open') ?? null),
      () => {},
    );
  }, [intake, missingFixer, detail?.rev]);
  const openFixer = async (way: FixerWay) => {
    const [people, identities] = await Promise.all([
      intake.people().catch(() => []),
      intake.identities().catch(() => []),
    ]);
    setFixer({ way, people, identities });
  };
  // open the first ticket of the list
  useEffect(() => {
    if (wanted) {
      // not in the list: an old one, or put with another ticket since; reading it tells
      if (!items.some((x) => x.id === wanted)) setSearched({ ticketId: wanted });
      setSelected(wanted);
      setWanted(null);
      return;
    }
    const first = groups.flatMap((g) => g.items).find((r) => items.some((x) => x.id === r.id));
    if (selected && selected === searched?.ticketId) return;
    if (!selected || !items.some((x) => x.id === selected)) setSelected(first?.id ?? null);
  }, [groups, items, selected, wanted, searched]);
  // on the release dock: the first ready project whose release parameters are not all filled
  useEffect(() => {
    if (dock !== 'release') return;
    let live = true;
    void (async () => {
      for (const x of projects.filter((v) => v.ready)) {
        const r = await settings.releaseSettings(x.id).catch(() => null);
        if (r?.items.some((i) => i.release_missing)) return live && setReleaseTodo(x.id);
      }
      if (live) setReleaseTodo(null);
    })();
    return () => {
      live = false;
    };
  }, [dock, projects, settings]);
  const [openFile, setOpenFile] = useState<OpenFile | null>(null);
  const closeFile = useCallback(() => setOpenFile(null), []);
  // evidence images of the open ticket, fetched once each
  useEffect(() => {
    const ids = (detail?.rounds ?? [])
      .flatMap((r) => r.delivery?.screenshots ?? [])
      .map((s) => s.evidence_id)
      .concat((detail?.rounds ?? []).flatMap((r) => r.review?.attachments.map((a) => a.id) ?? []))
      .concat(
        (detail && !detail.source ? detail.attachments : [])
          .filter((a) => !isRecording(a.content_type))
          .map((a) => a.id),
      )
      .filter((x): x is string => !!x && !images[x]);
    for (const id of ids)
      calls.image(id).then(
        (url) => setImages((m) => ({ ...m, [id]: url })),
        () => {},
      );
  }, [detail, images, calls]);

  const current = detail?.rounds[detail.rounds.length - 1];
  const [reviewError, setReviewError] = useState<string | null>(null);
  useEffect(() => setReviewError(null), [selected, current?.round_no]);
  const formatReviewError = (e: unknown) => {
    if (e instanceof ApiError) {
      const key = `error.${e.code}`;
      const translated = t(key);
      if (translated !== key) return t('ticket.action.review_failed', { msg: translated });
      if (e.message) return t('ticket.action.review_failed', { msg: e.message });
    }
    const msg = e instanceof Error && e.message ? e.message : String(e);
    return t('ticket.action.review_failed', { msg });
  };
  // 打回这一轮的编号：没收到回应再点一次还是它，不会打回两遍
  const rejectKey = useMemo(
    () => crypto.randomUUID(),
    [detail?.id, current?.round_no, current?.review_rev],
  );
  const review = async (body: {
    decision: 'approve' | 'reject';
    accept_failed_checks?: boolean;
    comment?: string;
    reject_category?: string;
    restart_from?: string;
    location?: Omit<CodeLocation, 'status'>;
  }) => {
    if (!detail || !current?.delivery) return;
    setReviewError(null);
    let d: Awaited<ReturnType<typeof calls.review>>;
    try {
      d = await calls.review(
        detail.id,
        {
          ...body,
          round_no: current.round_no,
          delivery_digest: current.delivery.delivery_digest,
          review_rev: current.review_rev,
          // passing it means the acceptance check was read too (06 §16.20.1 U8)
          ...(body.decision === 'approve' && current.acceptance
            ? { acceptance_version: current.acceptance.version }
            : {}),
        } as Parameters<typeof calls.review>[1],
        rejectKey,
      );
    } catch (e) {
      // 409: what the page shows is stale (someone else confirmed, reviewed or the bot delivered again)
      if (e instanceof ApiError && e.status === 409) void loadDetail(detail.id);
      throw e;
    }
    setDetail(d);
    void loadList();
  };
  const approve = async () => {
    // a check did not hold and the template only reminds: the reviewer ticks that they know (06 §5.7)
    if (current?.delivery?.failed_checks?.length) return setDialog('approve');
    setBusy(true);
    setReviewError(null);
    try {
      await review({ decision: 'approve' });
    } catch (e) {
      setReviewError(formatReviewError(e));
    } finally {
      setBusy(false);
    }
  };
  // 按改的再做一遍: everything changed of 替你定的 goes back as one opinion, one new round
  const redo = async (comment: string) => {
    setBusy(true);
    setReviewError(null);
    try {
      await review({ decision: 'reject', comment });
    } catch (e) {
      setReviewError(formatReviewError(e));
    } finally {
      setBusy(false);
    }
  };
  const doLater = async (id: string, strongAuth: boolean) => {
    try {
      await platform.releaseAiBlocked(id, strongAuth);
    } finally {
      if (selected) await loadDetail(selected);
    }
  };
  // 停下了: the task that asked still listens, or the round starts again with what was said
  const listening =
    detail?.is_assignee && detail.round_task?.asked ? detail.round_task.session_id : null;
  const answerHalted = async (text: string, refs?: AiRef[]) => {
    if (!listening) return retry(text);
    await aiApi.command({
      type: 'send',
      client_msg_id: crypto.randomUUID(),
      session_id: listening,
      mode: 'auto',
      text,
      ...(refs?.length ? { refs } : {}),
    });
    if (selected) await loadDetail(selected);
    void loadList();
  };
  const unheld = current?.delivery ? checksOf(current.delivery, t) : null;
  // 服务端执行前也问同一处（操作清单里「打回」的检查）
  const mayReview =
    !!current?.delivery && !!detail?.actions.some((a) => a.id === 'item.send_back' && a.can);
  useEffect(() => {
    if (!sendBackOn || detail?.id !== sendBackOn) return;
    setSendBackOn(null);
    if (mayReview) openReject();
  }, [detail, sendBackOn]);
  const reviewTabs = useReviewTabs({
    calls,
    detail,
    tab,
    onTab: setTab,
    canReview: mayReview,
    busy,
    reviewError,
    onApprove: () => void approve(),
    onReject: openReject,
    second: secondCalls,
    onRetry:
      detail?.is_assignee &&
      detail.status === 'needs_help' &&
      current?.status === 'needs_help' &&
      current.flow_id &&
      current.executor === 'bot'
        ? retry
        : undefined,
    onTakeover: askTakeover,
    ai: selected
      ? {
          topic: topic.model,
          workItemId: selected,
          me: me.display_name,
          ask: topic.ask,
          onDecided: () => {
            void loadDetail(selected);
            void loadList();
          },
        }
      : undefined,
  });

  const kindApi = useMemo(() => itemKindCalls(ws), [ws]);
  const fieldCalls = useMemo(
    () => ({ people: calls.itemFieldPeople, set: calls.setItemField }),
    [calls],
  );
  const followKinds = useCallback(
    (read: () => Promise<unknown>) => live.follow(read, aboutKinds),
    [live],
  );
  const kinds = useItemKinds({
    calls: kindApi,
    follow: followKinds,
    onSee: (kind) => {
      setScope('all');
      setFilter({ ...NO_FILTER, kind });
    },
    onAskAi: (text) => {
      setAiRefs(undefined);
      setAiText(text);
      setAiKey((k) => k + 1);
      setAi({ id: null });
      setDock('ai');
    },
  });
  const sourceConnector = detail?.source
    ? connectors.find((c) => c.id === detail.source!.connector_id)
    : undefined;
  const sourcePlugin = plugins.find((x) => x.id === sourceConnector?.plugin_id);
  const vm = detail
    ? ticketVM(detail, {
        projectName: projects.find((p) => p.id === detail.project_id)?.name ?? '',
        kindName: kinds.name(detail.kind),
        env: envs[detail.project_id] ?? null,
        images,
        t,
        seen: reviewTabs.seen,
        ...(sourceConnector
          ? {
              source: {
                name: sourceConnector.name,
                platform: platformOf(sourceConnector, plugins),
                ...(sourcePlugin?.icon ? { icon: sourcePlugin.icon } : {}),
              },
            }
          : {}),
        issue: fixerIssue,
        ai: topic.model,
        release: releases ? ticketRelease(releases, detail.id, t) : null,
        rolledBack: !!items.find((x) => x.id === detail.id)?.prod_rolled_back,
        triage: triageView,
        reports: said,
        me: me.id,
        lookups: lookups.filter((x) => x.ticket_id === detail.id),
      })
    : null;
  const waiting = items.filter(
    (x) =>
      (x.is_assignee && (x.status === 'in_review' || x.status === 'needs_help')) ||
      !!x.waiting_on_me,
  ).length;
  const slots = usePluginSlots({
    ws,
    me,
    live,
    detail,
    tab,
    setTab,
    projects,
    onAccounts: () => {
      slots.closePage();
      setSettingsSection('accounts');
      setDock('settings');
    },
    onRunners: () => {
      slots.closePage();
      setSettingsSection('executors');
      setDock('settings');
    },
  });
  const openExecutors = () => {
    slots.closePage();
    setSettingsSection('executors');
    setDock('settings');
  };
  const openProject = (projectId: string) => {
    slots.closePage();
    setSettingsSection('projects');
    setSettingsProject(projectId);
    setDock('settings');
  };
  const always = useAlways(aiApi.teach);
  const place = searched && searched.ticketId === detail?.id ? searched.release : undefined;
  const release = useReleaseTab({
    ws,
    me,
    live,
    detail,
    active: tab === 'release' && dock === 'chat',
    ...(tab === 'release' ? place : {}),
    connectors,
    onRollback: slots.openRollback,
    onOpenTicket: () => setTab('chat'),
    onOpenChange: () => setTab('code'),
    onComplete: complete,
    onOpenExecutors: openExecutors,
    onOpenProject: openProject,
    place: world.placeName(detail?.project_id ?? ''),
    onAlways: always.remember,
    onReopen: () => setDialog('reopen'),
    onChanged: () => {
      leaveRound();
      void loadList();
      void loadReleases();
      if (selected) void loadDetail(selected);
    },
  });
  const onRelease = tab === 'release' && !!release.panel;
  const waitsOnRelease = (id: string) =>
    !!releases?.items.some((x) => x.ticket_id === id && x.group === 'waiting');
  const releaseWaiting = releases?.items.filter((x) => x.group === 'waiting').length ?? 0;
  const openReport = (id: string) => {
    slots.closePage();
    layoutHost.open(null);
    setDock('chat');
    setRequestId(id);
  };
  // a notice clicked in the drawer: its ticket (the release tab for a release step), or the page
  // where a broken connector is fixed
  const openNotice = (n: NotificationItem) => {
    setWorkflowOf(null);
    if (n.ref_type === 'ticket' && n.ref_id) {
      slots.closePage();
      openTicket(
        n.ref_id,
        noticeSource(n) === 'release' ? 'release' : n.event_type === SEND_TO_PC ? 'code' : 'chat',
      );
    } else if (n.ref_type === 'request' && n.ref_id) {
      openReport(n.ref_id);
    } else if (n.ref_type === 'ai_feed') {
      slots.closePage();
      setAiOpen(FEED);
      setDock('ai');
    } else if (n.event_type === 'ai_later') {
      // 别人拿钥匙要做的事：在「被拦记录」里点「做」才放行
      slots.closePage();
      setSettingsSection('ai');
      setDock('settings');
    } else if ((n.ref_type === 'ai_session' || n.ref_type === 'ai_routine') && n.ref_id) {
      slots.closePage();
      setAiOpen(n.ref_id);
      setDock('ai');
    } else if (slots.openNotice(n)) {
      return;
    } else if (n.ref_type === 'shared_lesson') {
      slots.closePage();
      setAiOpen(REMEMBERED);
      setDock('ai');
    } else if (n.ref_type === 'team_agent' || n.ref_type === 'model') {
      slots.closePage();
      setSettingsSection('ai');
      setDock('settings');
    } else if (n.ref_type === 'connector') {
      slots.closePage();
      setSettingsSection('connectors');
      setDock('settings');
    }
  };
  const openTicket = (id: string, at: TicketTab) => {
    if (!groups.some((g) => g.items.some((x) => x.id === id))) setScope('all');
    setWanted(id);
    setTab(at);
    setDock('chat');
  };
  const fillHere = (id: string, action: string) => {
    if (action === 'item.send_back') setSendBackOn(id);
    openTicket(id, action.startsWith('release.') ? 'release' : 'chat');
  };
  // the other results that wait for the caller, beside the one that is open
  const waitingMine = items.filter(
    (x) => x.is_assignee && x.status === 'in_review' && x.id !== selected,
  );
  const waitingNext = waitingMine[0]
    ? {
        count: waitingMine.length,
        title: waitingMine[0].title,
        onNext: () => openTicket(waitingMine[0]!.id, 'chat'),
      }
    : undefined;
  const [aiText, setAiText] = useState<string>();
  const [aiRefs, setAiRefs] = useState<AiRef[]>();
  const layoutItem = useMemo(
    () => ({
      save: async (x: {
        ticket_id: string;
        result_id: string | null;
        key: string;
        value: ItemFieldGiven;
        was?: ItemFieldGiven;
      }) => {
        if (x.was !== undefined)
          await calls.setItemField(x.ticket_id, x.key, { value: x.value, was: x.was });
        else if (x.result_id && x.value !== null && typeof x.value !== 'number') {
          const next = await triageApi.change(x.ticket_id, x.result_id, x.key as TriageFieldKey, {
            value: x.value,
          });
          setTriageView((now) => (now ? next : now));
        }
        // 标题那一行和列表也跟着换，不等通知
        loadDetail(x.ticket_id).catch(() => {});
        loadList().catch(() => {});
      },
      image: calls.image,
      open: (x: { id: string; name: string }) => setOpenFile({ ...x, video: false }),
    }),
    [triageApi, calls, loadDetail, loadList],
  );
  const [aiKey, setAiKey] = useState(0);
  const { host: layoutHost } = useLayouts({
    page,
    open: openLayout,
    me: me.id,
    calls: lyCalls,
    item: layoutItem,
    ai: aiApi,
    tickets: items,
    goAi: (id, text) => {
      setAiRefs(undefined);
      setAiText(text);
      setAiKey((k) => k + 1);
      setAiOpen(id);
      setDock('ai');
    },
    goTicket: (id) => openTicket(id, 'chat'),
    goFill: fillHere,
    goLink: (href) => {
      if (href.startsWith('/tickets')) setDock('chat');
      else if (href.startsWith('/releases')) setDock('release');
      else if (href.startsWith('/settings')) setDock('settings');
    },
  });
  const board = useLayoutView(
    lyCalls,
    'board',
    {},
    (dock === 'chat' || page?.page === 'board') && (!page || page.page === 'board'),
  );
  // 开着的这张单照它那一种的页面画；编辑的时候是草稿
  const openPage = pageEdit.pageOf(detail?.kind);
  // 正在看的标签被团队去掉了：回到「对话」。早就去掉的自带标签，从「看日志」这类地方点进来的留着
  const barTabs = placedEntries(
    openPage.tabs,
    KEPT_TABS,
    slots.placed.tabs.map((x) => x.id),
  ).map((e) => e.id);
  const hadTabs = useRef<string[]>([]);
  useEffect(() => {
    if (!pageReady) return;
    const had = hadTabs.current;
    hadTabs.current = barTabs;
    if (!barTabs.includes(tab) && (had.includes(tab) || !isOwnTab(tab))) setTab('chat');
  }, [pageReady, barTabs.join(' '), tab]);
  const ownTab = detail && isMyTab(tab) && (
    <OwnTab
      key={`${detail.id}:${tab}`}
      host={layoutHost}
      slot={pageEdit.slot ?? pageEdit.slotOf(detail.kind)}
      id={tab}
      ticket={detail.no}
      draft={pageEdit.draft?.now.built[tab]}
    />
  );
  const openDock = (d: DockKind, section?: SettingsSection) =>
    layoutHost.leave(() => {
      layoutHost.open(null);
      setAiText(undefined);
      setAiRefs(undefined);
      setWorkflowOf(null);
      slots.closePage();
      if (section) setSettingsSection(section);
      setDock(d);
    });
  const openAt = (at: OpenAt) => {
    if (at.ticket_id) {
      const id = at.ticket_id;
      return layoutHost.leave(() => {
        layoutHost.open(null);
        setWorkflowOf(null);
        slots.closePage();
        setRequestId(null);
        openTicket(id, at.tab ?? 'chat');
      });
    }
    const { filter: only, project_id: project } = at;
    if (project) return layoutHost.leave(() => openProject(project));
    if (only) {
      setScope(only.scope);
      setFilter(filterFrom(only));
    }
    openDock(...PLACE[at.page]);
  };
  openRef.current = openAt;
  const opened = useOpened();
  const openForMe = (at: AiOpen, back: () => void) => {
    openAt(at);
    opened.show(at.name, back);
  };
  const search = useMemo(() => searchCall(ws), [ws]);
  const openFound = (to: SearchTarget) =>
    layoutHost.leave(() => {
      layoutHost.open(null);
      setWorkflowOf(null);
      slots.closePage();
      if (!groups.some((g) => g.items.some((x) => x.id === to.ticketId))) setScope('all');
      setSearched(to);
      setWanted(null);
      setSelected(to.ticketId);
      setRequestId(null);
      setTab(to.release ? 'release' : 'chat');
      setDock('chat');
    });
  const shell = {
    me,
    sealed,
    logRaw,
    openSaid,
    opened: opened.toast,
    search: <TopSearch search={search} onOpen={openFound} />,
    bell: (
      <NotifyBell
        calls={notices}
        follow={followNotices}
        onOpen={openNotice}
        onDecide={slots.bell.onDecide}
        pluginMark={slots.bell.pluginMark}
      />
    ),
    plugins: slots.dockItems,
    pluginPages: slots.dockPages,
    widgets: slots.widgets,
    account,
    status: sourcePills(t, sources, () => openDock('settings', 'sources')),
    chatBadge: waiting || undefined,
    releaseBadge: releaseWaiting || undefined,
    active: slots.page ? null : dock,
    onDock: (d: DockKind) => openDock(d),
  };

  if (slots.page)
    return (
      <Shell {...shell}>
        {slots.page}
        {slots.drawer}
      </Shell>
    );

  if (dock === 'settings' && workflowOf)
    return (
      <Shell {...shell}>
        <WorkflowEditor
          key={workflowOf.id}
          calls={settings}
          projectId={workflowOf.id}
          projectName={workflowOf.name}
          onBack={() => {
            setSettingsProject(workflowOf.id);
            setWorkflowOf(null);
          }}
        />
      </Shell>
    );

  if (dock === 'settings') {
    const nav = {
      active: settingsSection,
      onNav: setSettingsSection,
      intake,
      counts: navCounts,
      version: navVersion,
    };
    const changed = () => setNavVersion((v) => v + 1);
    return (
      <Shell {...shell}>
        {settingsSection === 'sources' ? (
          <IntakeSources
            calls={settings}
            intake={intake}
            nav={nav}
            onAddSource={() => onOpenWizard(0, null)}
            onMarket={() => setDock('market')}
            onChanged={changed}
          />
        ) : settingsSection === 'ai' ? (
          <SettingsAi
            platform={platform}
            nav={nav}
            onChanged={changed}
            blocked={aiBlocked}
            onBlockedClosed={() => setAiBlocked(false)}
            onOpenSkills={() => setDock('skills')}
            onRemembered={() => {
              setAiOpen(REMEMBERED);
              setDock('ai');
            }}
            onOpenTicket={(id) => openTicket(id, 'chat')}
          />
        ) : settingsSection === 'executors' ? (
          <SettingsExecutors
            platform={platform}
            nav={nav}
            serverUrl={window.location.origin}
            fingerprints={fingerprints}
            onOpenTicket={(id) => {
              if (!groups.some((g) => g.items.some((x) => x.id === id))) setScope('all');
              setWanted(id);
              setTab('chat');
              setDock('chat');
            }}
            onShowTickets={() => {
              setScope('all');
              setDock('chat');
            }}
            onChanged={changed}
          />
        ) : settingsSection === 'connectors' ? (
          <SettingsConnectors
            calls={settings}
            platform={platform}
            intake={intake}
            nav={nav}
            onOpenWizard={() => onOpenWizard(0, null)}
            onMarket={() => setDock('market')}
            onChanged={changed}
          />
        ) : settingsSection === 'accounts' ? (
          <SettingsAccounts
            platform={platform}
            plugins={settings.plugins}
            password={password}
            market={market}
            follow={followModules}
            me={me}
            workspaceId={ws}
            nav={nav}
            theme={theme}
            look={look}
            onChanged={changed}
            onInstructions={(text) => api.setPreferences({ ai_instructions: text }).then(onMe)}
          />
        ) : settingsSection === 'notify' ? (
          <NotifySettings calls={notices} nav={nav} device={thisDevice(t)} follow={followModules} />
        ) : settingsSection === 'members' ? (
          <IntakeMembers
            calls={settings}
            intake={intake}
            org={org}
            nav={nav}
            meId={me.id}
            follow={followOrg}
            modules={market.installed}
            onMarket={() => setDock('market')}
            onChanged={changed}
          />
        ) : (
          <SettingsProjects
            key={settingsProject ?? ''}
            calls={settings}
            initialProject={settingsProject ?? undefined}
            onOpenWizard={onOpenWizard}
            onOpenWorkflow={(id, name) => setWorkflowOf({ id, name })}
            onOpenExecutors={() => setSettingsSection('executors')}
            onOpenTicket={(id) => openTicket(id, 'chat')}
            onMarket={() => setDock('market')}
            nav={nav}
          />
        )}
      </Shell>
    );
  }

  /** 改「列表」时把真的列表也显示出来 */
  const inList = pageEdit.editing && ['fields', 'groups'].includes(pageEdit.part);
  const editingTab =
    pageEdit.editing && page?.tab ? ownTabEdit(pageEdit, layoutHost, page.tab) : null;
  if (page?.page === 'edit' && (!pageEdit.editing || editingTab))
    return (
      <Shell {...shell}>
        <LayoutEditor
          key={page.slot + (page.tab ?? '')}
          host={layoutHost}
          {...page}
          kindName={kinds.name}
          {...(editingTab ? { own: editingTab, ticket: detail?.no } : {})}
        />
      </Shell>
    );
  if (page?.page === 'history')
    return (
      <Shell {...shell}>
        <LayoutHistory
          host={layoutHost}
          {...page}
          kindName={kinds.name}
          plugins={withKindFields(
            slots.placed,
            kinds.list?.items.find((k) => k.kind === kindOfPage(page.slot)),
          )}
        />
      </Shell>
    );
  if (dock === 'ai' && !page)
    return (
      <Shell {...shell}>
        <AiColleaguePage
          key={ws + aiKey}
          initialText={aiText}
          initialRefs={aiRefs}
          onDraft={(slot, draft) => layoutHost.open({ page: 'edit', slot, draft })}
          team={<LayoutSlot host={layoutHost} slot="ai_side" />}
          calls={aiApi}
          thisComputer={thisComputer}
          live={live}
          me={me.display_name}
          myId={me.id}
          tickets={items}
          releases={releases}
          sources={Object.values(sourceNames).map((x) => x.name)}
          open={aiOpen.id}
          openAt={aiOpen.at ?? null}
          onFill={fillHere}
          onOpenTicket={(id, at) => openTicket(id, at ?? 'chat')}
          onChanged={() => {
            void loadList();
            void loadReleases();
          }}
          onBlocked={() => toSettings('ai', true)}
          onTickets={() => setDock('chat')}
          onOpenSkill={(id) => {
            setSkillOpen(id);
            setDock('skills');
          }}
          onReleases={() => setDock('release')}
          onOpen={(at, from) => {
            if (!from) return openAt(at);
            if (at.page !== 'colleague')
              openForMe(at, () => {
                setAiOpen(from);
                openDock('ai');
              });
          }}
          onOpenSettings={(section) => toSettings(section)}
          requests={world}
          forms={forms}
          onUpload={requests.upload}
          reports={reports.filter(
            (x) =>
              x.can.answer &&
              (x.handed_to ? x.handed_to.user_id === me.id : x.created_by === me.id),
          )}
          onOpenReport={openReport}
        />
      </Shell>
    );

  if (dock === 'skills')
    return (
      <Shell {...shell}>
        <SkillsPage
          key={ws}
          calls={skills}
          open={skillOpen}
          ai={{
            calls: aiApi,
            live,
            onOpenTopic: (id) => {
              setAiOpen(id);
              setDock('ai');
            },
          }}
        />
      </Shell>
    );

  if (dock === 'market')
    return (
      <Shell {...shell}>
        <PluginMarket
          key={ws}
          calls={market}
          follow={followModules}
          onConnectors={() => {
            setSettingsSection('connectors');
            setDock('settings');
          }}
        />
      </Shell>
    );

  if (dock === 'release')
    return (
      <Shell {...shell}>
        <ReleasePage
          ws={ws}
          me={me}
          live={live}
          list={releases}
          connectors={connectors}
          onOpenExecutors={openExecutors}
          onOpenProject={openProject}
          placeName={world.placeName}
          onAlways={always.remember}
          onRollback={slots.openRollback}
          onConfigure={
            releaseTodo
              ? () => {
                  setSettingsProject(releaseTodo);
                  setDock('settings');
                }
              : undefined
          }
          onChanged={() => {
            void loadReleases();
            void loadList();
          }}
          onOpenTicket={(id, at) => {
            if (!groups.some((g) => g.items.some((x) => x.id === id))) setScope('all');
            setSelected(id);
            setTab(at ?? 'release');
            setDock('chat');
          }}
        />
        {always.toast}
      </Shell>
    );

  return (
    <Shell {...shell}>
      {pageEdit.editing ? (
        <ItemPageEditor
          host={layoutHost}
          edit={pageEdit}
          plugins={slots.placed}
          kinds={kinds}
          tab={tab}
          onTab={setTab}
        />
      ) : null}
      <SeeOnly on={pageEdit.editing}>
        {pageEdit.editing && !inList ? null : (
          <TicketList
            pageOf={pageEdit.rowsOf}
            groups={groups}
            total={total}
            scope={scope}
            onScope={setScope}
            selected={page ? '' : (requestId ?? selected ?? '')}
            board={
              <BoardRow
                host={layoutHost}
                active={!!page}
                state={board}
                help={items.filter((x) => x.status === 'needs_help').length}
              />
            }
            onSelect={(id) => {
              layoutHost.open(null);
              setDock('chat');
              const report = reports.some((x) => x.id === id);
              setRequestId(report ? id : null);
              if (report) return;
              setSelected(id);
              // its next step waits for the caller on the release tab: open it there, and only it
              if (items.some((x) => x.id === id && x.status === 'approved') && waitsOnRelease(id))
                setTab('release');
              else if (tab === 'release' && id !== selected) setTab('chat');
            }}
            onNew={() => setDialog('new')}
            mayPick={(id) => items.some((x) => x.id === id)}
            onAsk={(ids) => {
              const names = items
                .filter((x) => ids.includes(x.id))
                .map((x) => x.source?.external_key ?? x.no);
              setAiText(undefined);
              setAiRefs([
                { kind: 'page', items: names, title: t('ai.ref.picked', { n: names.length }) },
              ]);
              setAiKey((k) => k + 1);
              setAi({ id: null });
              setDock('ai');
            }}
            filter={
              <TicketFilter
                value={filter}
                onChange={setFilter}
                labels={availableLabels}
                kinds={kinds}
                loadFields={calls.fieldFilters}
                loadItemFields={kindApi.filters}
              />
            }
          />
        )}
        {page?.page === 'board' ? (
          <LayoutBoard host={layoutHost} state={board} />
        ) : requestId ? (
          <RequestPane
            key={requestId}
            id={requestId}
            world={world}
            sourceName={(id) => sourceNames[id]?.name ?? ''}
            onTicket={(r) => void openRequest(r)}
            onDrop={async (r) => {
              await requests.drop(r);
              setRequestId(null);
              await loadWaiting();
            }}
          />
        ) : selected && lost === selected && detail?.id !== selected ? (
          // never the ticket opened before it under its name
          <main className="glass panel col grow wb-main wb-empty">
            <div className="f15 w7">{t('wb.lost.title')}</div>
            <div className="f13 t3" style={{ margin: '6px 0 14px' }}>
              {t('wb.lost.sub')}
            </div>
            <button
              type="button"
              className="cc-btn cc-btn-md cc-btn-sec"
              onClick={() => void loadDetail(selected).catch(() => {})}
            >
              {t('wb.lost.retry')}
            </button>
          </main>
        ) : vm ? (
          <>
            <TicketView
              ticket={vm}
              aiEdits={aiEdits}
              page={openPage}
              tab={tab}
              onTab={(x) => {
                leaveRound();
                setTab(x);
              }}
              busy={busy}
              reviewError={reviewError}
              onApprove={() => void approve()}
              onReject={() => openReject()}
              onSendBack={openReject}
              onFixer={fixerIssue ? (w) => void openFixer(w) : undefined}
              onOpenRound={reviewTabs.openRound}
              onRedo={(text) => void redo(text)}
              onLater={doLater}
              onAnswer={answerHalted}
              onAddAccount={detail ? () => openProject(detail.project_id) : undefined}
              onAsk={listening ? answerHalted : topic.ask}
              onOpenFile={setOpenFile}
              onDecide={async (id, decision) => {
                try {
                  return await topic.model.decide(id, decision);
                } finally {
                  if (selected) void loadDetail(selected);
                  void loadList();
                }
              }}
              onWithdraw={topic.model.withdraw}
              onPlatformConfirm={platformConfirm}
              onTakeover={askTakeover}
              takeover={takeoverCalls}
              second={secondCalls}
              onRecall={sourceRecall}
              onEditPage={
                pageEdit.canEdit && !pageEdit.editing
                  ? () =>
                      layoutHost.open({ slot: pageEdit.slotOf(detail?.kind ?? ''), page: 'edit' })
                  : undefined
              }
              panel={
                ownTab ||
                (slots.ticket?.panel ?? (tab === 'release' ? release.panel : reviewTabs.panel))
              }
              banner={pageEdit.editing ? <SeeNote /> : slots.ticket?.banner}
              badges={slots.ticket?.badges}
              pluginTabs={slots.ticket?.tabs}
              tools={slots.ticket?.tools}
              same={
                detail && same ? (
                  <SameTop detail={detail} reports={said} me={me.id} note={sameNote} {...same} />
                ) : undefined
              }
              found={
                detail && origin?.ticket?.id === detail.id ? (
                  <FoundBlock
                    r={origin}
                    world={world}
                    onNext={(r) => {
                      void readSaid().catch(() => {});
                      if (r.ticket?.id !== detail.id) void openRequest(r);
                      else void loadDetail(detail.id);
                    }}
                  />
                ) : undefined
              }
              triage={
                detail && triageView ? (
                  <TicketTriageSection
                    ticketId={detail.id}
                    ticketNo={detail.source?.external_key ?? detail.no}
                    ticketStatus={detail.status}
                    sourceUrl={detail.source?.url ?? null}
                    round1QueueReason={
                      detail.rounds[0]?.status === 'queued'
                        ? (detail.rounds[0].queue_reason ?? null)
                        : null
                    }
                    view={triageView}
                    calls={triageApi}
                    projects={allProjects}
                    members={allMembers}
                    kinds={kinds}
                    onUpdated={(next) => {
                      setTriageView(next);
                      void loadDetail(detail.id);
                      void loadList();
                    }}
                    onOpenTicketRef={(ref) => {
                      const key = ref.startsWith('ticket:') ? ref.slice('ticket:'.length) : ref;
                      const found = items.find(
                        (x) => x.no === key || x.source?.external_key === key || x.id === key,
                      );
                      if (found) openTicket(found.id, 'chat');
                    }}
                  />
                ) : null
              }
              timeline={slots.ticket?.timeline}
            />
            {inList ? null : onRelease ? (
              release.rail
            ) : reviewTabs.panel || ownTab ? null : (
              <TicketRail
                page={openPage}
                rail={vm.rail}
                fields={
                  detail?.item_fields.length ? (
                    <ItemFieldsCard
                      key={detail.id}
                      ticket={detail.id}
                      items={detail.item_fields}
                      why={detail.item_fields_why}
                      defs={
                        kinds.list?.items.find((k) => k.kind === detail.kind)?.item_fields ?? []
                      }
                      calls={fieldCalls}
                      onChanged={() => {
                        void loadDetail(detail.id);
                        void loadList();
                      }}
                    />
                  ) : null
                }
                cards={slots.ticket?.rail}
                team={
                  detail && (
                    <LayoutSlot
                      key={detail.id}
                      slot="ticket_side"
                      ticket={detail.no}
                      host={layoutHost}
                    />
                  )
                }
                same={
                  detail && same ? (
                    <SameCards
                      detail={detail}
                      reports={said}
                      world={world}
                      sourceName={(id) => connectors.find((c) => c.id === id)?.name ?? ''}
                      onOpen={setOpenFile}
                      busy={same.busy}
                      onSplit={same.onSplit}
                    />
                  ) : undefined
                }
                waiting={waitingNext}
                onRelease={() => setTab('release')}
                onComplete={complete}
                onPlatformConfirm={platformConfirm}
                onTakeover={askTakeover}
                onStop={stopRound}
                onRestart={restartRound}
                onReopen={() => setDialog('reopen')}
              />
            )}
          </>
        ) : (
          <main className="glass panel col grow wb-main wb-empty">
            <div className="f15 w7">{t(items.length ? 'wb.empty.pick' : 'wb.empty.none')}</div>
            <div className="f13 t3" style={{ marginTop: 6 }}>
              {t('wb.empty.hint')}
            </div>
          </main>
        )}
      </SeeOnly>
      {taking ? (
        <SmallDialog
          title={t('wb.takeover.btn')}
          body={
            <div className="f13 t2" style={{ marginTop: 8, lineHeight: 1.7 }}>
              {t('wb.takeover.confirm')}
            </div>
          }
          action={t('wb.takeover.btn')}
          cancel={t('ob.cancel')}
          busy={taking.busy}
          error={taking.error}
          onClose={() => setTaking(null)}
          onSubmit={() => void takeOver()}
        />
      ) : null}
      {dialog === 'approve' && detail && current?.delivery && unheld?.failed ? (
        <ApproveDialog
          ticketNo={detail.no}
          round={current.round_no}
          sha={current.delivery.repos[0]?.head_sha.slice(0, 7) ?? ''}
          files={current.delivery.repos.reduce((n, r) => n + r.files.length, 0)}
          passed={unheld.checks.map((c) => c.label)}
          failed={unheld.failed}
          next={afterApproveText(detail, t)}
          toMain={detail.after_approve?.goes === 'main'}
          onLog={() => {
            setDialog(null);
            reviewTabs.openRound(current.round_no, 'log');
          }}
          onSendBack={() =>
            openReject(
              [
                t('wb.approve.send_back_note'),
                ...unheld.failed!.map(
                  (c) => `- ${[c.label, c.repo, c.line].filter(Boolean).join(' · ')}`,
                ),
              ].join('\n'),
            )
          }
          onClose={() => setDialog(null)}
          onSubmit={async () => {
            await review({ decision: 'approve', accept_failed_checks: true });
            setDialog(null);
          }}
        />
      ) : null}
      {dialog === 'reject' && detail && current?.delivery ? (
        <RejectDialog
          ticketNo={detail.no}
          round={current.round_no}
          sha={
            current.delivery.diagnosis
              ? null
              : (current.delivery.repos[0]?.head_sha.slice(0, 7) ?? '')
          }
          restart={detail.restart}
          place={world.placeName(detail.project_id)}
          draft={draft}
          location={reviewTabs.attached}
          onLocationRemove={() => reviewTabs.setAttached(null)}
          onLocationChange={(d) => {
            setDraft(d);
            setDialog(null);
            setTab('code');
          }}
          onClose={() => {
            setDraft(null);
            setDialog(null);
          }}
          onSubmit={async (v) => {
            const at = reviewTabs.attached;
            await review({
              decision: 'reject',
              comment: v.comment,
              ...(v.category ? { reject_category: v.category } : {}),
              ...(v.restart_from ? { restart_from: v.restart_from } : {}),
              ...(at
                ? {
                    location: {
                      repo: at.repo,
                      path: at.path,
                      ...(at.line ? { line: at.line } : {}),
                      ...(at.text ? { text: at.text } : {}),
                    },
                  }
                : {}),
            });
            if (v.always)
              always.remember({
                text: v.comment,
                projectId: detail.project_id,
                ticketId: detail.id,
              });
            reviewTabs.setAttached(null);
            setDraft(null);
            setDialog(null);
          }}
        />
      ) : null}
      {dialog === 'reopen' && detail?.reopen ? (
        <ReopenDialog
          ticketNo={detail.no}
          round={detail.current_round}
          reopen={detail.reopen}
          onClose={() => setDialog(null)}
          onSubmit={async (v) => {
            setDetail(
              await calls.reopenRound(detail.id, {
                round_no: detail.current_round,
                mode: v.mode,
                ...(v.mode === 'redo'
                  ? {
                      comment: v.comment,
                      ...(v.category ? { reject_category: v.category } : {}),
                      ...(v.restart_from ? { restart_from: v.restart_from } : {}),
                    }
                  : {}),
              }),
            );
            setDialog(null);
            setTab('chat');
            void loadList();
            void loadReleases();
          }}
        />
      ) : null}
      {release.dialogs}
      {reviewTabs.dialog}
      {always.toast}
      {kinds.dialogs}
      {sameError ? <SameToast text={sameError} onGone={noSameError} /> : null}
      {slots.drawer}
      {fixer && fixerIssue ? (
        <FixerDialog
          issue={fixerIssue}
          platform={platformOf(sourceConnector, plugins)}
          people={fixer.people}
          identities={fixer.identities}
          me={fixer.people.find((x) => x.id === me.id)}
          initial={fixer.way}
          waiting={waitingNames(said, me.id, t)}
          onClose={() => setFixer(null)}
          onResolve={async (body) => {
            await intake.resolveIssue(fixerIssue.id, body);
            setFixer(null);
            void loadList();
            if (selected) void loadDetail(selected);
          }}
        />
      ) : null}
      {openFile ? <FileViewer file={openFile} image={calls.image} onClose={closeFile} /> : null}
      {dialog === 'new' ? (
        <NewRequestDialog
          places={projects}
          me={me.display_name}
          meId={me.id}
          loadFixers={calls.fixers}
          onUpload={requests.upload}
          onClose={() => setDialog(null)}
          onSubmit={async (body) => {
            const made = await requests.create(body);
            setDialog(null);
            await openRequest(made);
          }}
        />
      ) : null}
    </Shell>
  );
}
