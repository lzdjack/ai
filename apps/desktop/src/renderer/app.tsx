// The workbench screen (01 §3, §10.28): the shell with 全局 AI, 项目 and the other modules. Inside a project a
// task opens on the right, beside the conversation (docs/10 §17.16 第 33～35 条). ?demo=1 shows one ticket of U1's sample data.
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
  WorkRef,
  WorkRow,
  WorkQuery,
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
  TICKET_KINDS,
  aiSessionLink,
  grants,
  isRecording,
  workLink,
} from '@cloudcraft/core-protocol';
import {
  AppShell,
  Dock,
  TopBar,
  CheckIcon,
  applySkin,
  useLocalePref,
  useT,
  useThemePref,
  type LocalePref,
  type DockKind,
  type StatusPillProps,
} from '@cloudcraft/ui-kit';
import {
  ALL,
  GlobalPage,
  ProjectPage,
  mentions,
  useWork,
  workKey,
  type AllFilter,
  type ChatWorld,
  type PlaceWorld,
  type Seek,
  type GlobalView,
  allSessions,
  TaskInfo,
  TaskTalk,
  Waiting,
  Stale,
  TicketResult,
  RecallBanner,
  WorkFoot,
  WorkInfo,
  WorkKids,
  WorkPanel,
  WorkTalk,
  RefChips,
  errorOf,
  footText,
  infoActs,
  redoText,
  workTabs,
  workTag,
  TaskPlan,
  type Changes,
  type WorkTab,
  useAlways,
  useOpened,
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
  RequestInside,
  FoundBlock,
  SameCards,
  SameToast,
  SameTop,
  useReports,
  waitingNames,
  type SameNote,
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
  TicketTriageSection,
  TopSearch,
  WorkflowEditor,
  ticketRelease,
  ticketVM,
  type CodePlace,
  type TicketDetailVM,
  type FixerWay,
  type Person,
  type RejectDraft,
  type SearchTarget,
  type SettingsSection,
  sourcePills,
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
  triageCalls,
} from './api.ts';
import { host } from './host.ts';
import { onLink } from './links.ts';
import {
  aboutEncryption,
  aboutLayouts,
  aboutModules,
  aboutNotices,
  aboutOrg,
  aboutTicket,
  aboutTickets,
  useLive,
} from './live.ts';
import { usePluginSlots } from './plugin-slots.tsx';
import { ReleasePage } from './release-page.tsx';
import { useReleaseTab } from './release-tab.tsx';
import { useReviewTabs } from './review-tab.tsx';
import { spotOf, useSpot } from './spot.ts';
import { useWorkNow, useWorkSay } from './work-now.ts';
import after from './demo/evidence-after.png';
import before from './demo/evidence-before.png';
import demo from './demo/workbench.json';

const IMAGES: Record<string, string> = {
  'evidence-before.png': before,
  'evidence-after.png': after,
};

function demoTicket(): TicketDetailVM {
  const t = structuredClone(demo.ticket) as unknown as TicketDetailVM;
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
  /** 等你处理的几件 */
  workBadge?: number;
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
            top={[{ kind: 'ai', label: t('gl.name') }]}
            modules={[
              { kind: 'project', label: t('pj.name'), badge: p.workBadge },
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
const filterFrom = (f: ItemFilterAt): AllFilter => ({
  ...ALL,
  scope: f.scope === 'mine' ? 'me' : 'all',
  kind: f.kind ?? '',
  phase: f.phase ?? '',
  label: f.label ?? '',
  fields: f.fields,
});

function DemoApp({ me }: { me: Me }) {
  const t = useT();
  const [tab, setTab] = useState('chat');
  const [big, setBig] = useState(false);
  const [ticket] = useState(demoTicket);
  const [dock, setDock] = useState<DockKind>('project');
  const demoTabs = workTabs(DEFAULT_ITEM_PAGE, ticket, t);
  return (
    <Shell
      me={me}
      active={dock}
      onDock={setDock}
      status={[
        { id: 'bots', text: t('shell.status.bots_online', { count: demo.bots_online }), bot: true },
        ...demo.sources,
      ]}
      workBadge={demo.badges.project}
      releaseBadge={demo.badges.release}
    >
      <WorkPanel
        title={ticket.title}
        sub={ticket.sub}
        tag={{ tone: 'b', text: t('work.group.needs_you') }}
        onBack={() => setTab('chat')}
        tabs={{
          first: demoTabs.first,
          menu: demoTabs.menu.filter((x) => x.key === 'info'),
          opened: tab === 'info' ? demoTabs.menu.filter((x) => x.key === 'info') : [],
          on: tab,
          onTab: setTab,
          onClose: () => setTab('chat'),
        }}
        big={big}
        onBig={setBig}
      >
        {tab === 'info' ? (
          <WorkInfo page={DEFAULT_ITEM_PAGE} ticket={ticket} />
        ) : (
          <TicketResult ticket={ticket} changes={{}} onChange={() => {}} />
        )}
      </WorkPanel>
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
  home: ['ai'],
  project: ['project'],
  work: ['ai'],
  releases: ['release'],
  skills: ['skills'],
  plugins: ['market'],
  project_settings: ['settings', 'projects'],
  ai: ['settings', 'ai'],
  runners: ['settings', 'executors'],
  connectors: ['settings', 'connectors'],
  sources: ['settings', 'sources'],
  members: ['settings', 'members'],
  account: ['settings', 'accounts'],
  notify: ['settings', 'notify'],
};

const MINE: WorkQuery = { scope: 'me' };

/** 等它出现就把焦点放过去；这中间在写东西的不抢 */
function focusWhen(selector: string) {
  const until = Date.now() + 3000;
  let timer: ReturnType<typeof setTimeout>;
  const look = () => {
    const at = document.activeElement;
    if (at?.matches('input, textarea, [contenteditable]')) return;
    const el = document.querySelector<HTMLElement>(selector);
    if (el) {
      if (!el.matches('button')) el.tabIndex = -1;
      el.focus({ preventScroll: !el.matches('button') });
    } else if (Date.now() < until) timer = setTimeout(look, 50);
  };
  timer = setTimeout(look, 0);
  return () => clearTimeout(timer);
}

function LiveApp({ me, onMe, workspaceId: ws, entry, onOpenWizard, account, password }: AppProps) {
  const t = useT();
  const calls = useMemo(() => ticketCalls(ws), [ws]);
  const triageApi = useMemo(() => triageCalls(ws), [ws]);
  const aiApi = useMemo(() => aiCalls(ws), [ws]);
  const setup = useMemo(() => onboardingCalls(ws), [ws]);
  const [items, setItems] = useState<TicketSummary[]>([]);
  /** 「全部任务」按什么筛 */
  const [filter, setFilter] = useState(ALL);
  const [availableLabels, setAvailableLabels] = useState<string[]>([]);
  // said or collected, and nobody knows yet whose code it is (06 §16.20.1)
  const requests = useMemo(() => requestCalls(ws), [ws]);
  const [detail, setDetail] = useState<TicketDetail | null>(null);
  /** the open ticket, when it could not be read */
  const [lost, setLost] = useState<{ id: string; gone: boolean } | null>(null);
  /** the AI's looks into the server logs for the open ticket, and who may read what it found */
  const [lookups, setLookups] = useState<LogLookup[]>([]);
  const [rawViewers, setRawViewers] = useState<LogSettings['raw_viewers']>();
  const [triageView, setTriageView] = useState<TicketTriageView | null>(null);
  const [allProjects, setAllProjects] = useState<ProjectRow[] | null>(null);
  const [projectsLost, setProjectsLost] = useState(false);
  const [allMembers, setAllMembers] = useState<{ id: string; name: string }[]>([]);
  const [images, setImages] = useState<Record<string, string>>({});
  const [projects, setProjects] = useState<CodePlace[]>([]);
  const [envs, setEnvs] = useState<Record<string, EnvironmentRow | null>>({});
  const [tab, setTab] = useState('chat');
  const [dialog, setDialog] = useState<'approve' | 'reject' | 'reopen' | 'new' | null>(null);
  // what the send-back dialog opens with
  const [draft, setDraft] = useState<RejectDraft | null>(null);
  const [busy, setBusy] = useState(false);
  const asking = useRef<(go: () => void) => void>((go) => go());
  /** 回到来过的地方：对话停在离开时的位置 */
  const [resume, setResume] = useState(false);
  /** 项目或全局 AI 的对话停在哪一句 */
  const [seek, setSeek] = useState<Seek | null>(null);
  const [spot, go] = useSpot(
    ws,
    entry?.dock ?? 'ai',
    (next) => asking.current(next),
    () => {
      openLayout(null);
      setWorkflowOf(null);
      slots.closePage();
      setNews(false);
      setSeek(null);
      setResume(true);
      wantSeek.current = false;
    },
  );
  const { dock, work } = spot;
  const workAt = work && workKey(work);
  /** 打开过、没关掉的标签，按任务记；只对这次打开云匠有效 */
  const [openTabs, setOpenTabs] = useState<Record<string, string[]>>({});
  /** 放大看 */
  const [big, setBig] = useState(false);
  useEffect(() => setBig(false), [workAt]);
  useEffect(() => {
    if (!workAt || tab === 'chat') return;
    setOpenTabs((all) => {
      const had = all[workAt] ?? [];
      return had.includes(tab) ? all : { ...all, [workAt]: [...had, tab] };
    });
  }, [workAt, tab]);
  /** 从别处打开的：项目的对话要停在说它的那句 */
  const wantSeek = useRef(true);
  /** 关掉以后焦点回到列表里的哪一行 */
  const focusRow = useRef<string | null>(null);
  const setDock = (d: DockKind) => go({ dock: d });
  const selected = work?.type === 'ticket' ? work.id : null;
  /** 全局 AI 的「动态」开着 */
  const [news, setNews] = useState(false);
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
  const itemPage = pageEdit.page;
  // 「全部任务」打开时怎么筛：第一次读到团队的那份时用上，已经换过筛选的不动
  const { ready: pageReady } = pageEdit;
  useEffect(() => {
    if (!pageReady) return;
    const { filter: f } = itemPage.list;
    // 谁的不跟着：这里总是先看全部
    setFilter((x) => (x === ALL ? { ...filterFrom(f), scope: 'all' } : x));
    // 只在第一次读到时
  }, [pageReady]);
  const projectSession = useCallback((id: string) => api.projectSession(ws, id), [ws]);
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

  const sessionRef = useRef<(id: string, entry?: number) => void>(() => {});
  const openSaid = useCallback((id: string, at: number) => sessionRef.current(id, at), []);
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
  // a ticket opened from the search: a result about a delivery opens its own round of the release tab
  const [searched, setSearched] = useState<SearchTarget | null>(null);
  /** the release tab goes back to the delivery under way */
  const leaveRound = () => setSearched((x) => x && { ticketId: x.ticketId });
  useEffect(() => {
    if (dock !== 'project') leaveRound();
  }, [dock]);
  useEffect(
    () =>
      onLink('work', ({ workspace_id, ...to }) => {
        if (workspace_id === ws) openRef.current({ page: 'work', ...to });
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
        sessionRef.current(to.session_id);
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
          ? workLink(
              ws,
              { type: 'ticket', id: n.ref_id },
              n.event_type === SEND_TO_PC ? 'code' : undefined,
            )
          : n.ref_type === 'ai_session' && n.ref_id
            ? aiSessionLink(ws, n.ref_id)
            : n.ref_type === 'request' && n.ref_id
              ? workLink(ws, { type: 'request', id: n.ref_id })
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
  const loadList = useCallback(() => calls.list({}).then(setItems), [calls]);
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
            go({ work: { type: 'ticket', id: to.ticket_id } });
            return;
          }
          if (id === openId.current)
            setLost({ id, gone: e instanceof ApiError && e.status === 404 });
          throw e;
        }),
    [calls, triageApi],
  );
  const workNow = useWorkNow(ws, live, dock === 'project' ? work : null);
  const found = workNow.now;
  // 这张单变了（点了哪个按钮、填了什么）：底部的按钮和状态跟着重读，不等推送
  const { reload: reloadWork } = workNow;
  const openDetail = useRef(detail);
  useEffect(() => {
    const was = openDetail.current;
    openDetail.current = detail;
    if (was && detail && was !== detail && was.id === detail.id) void reloadWork();
  }, [detail, reloadWork]);
  // 打开一件：先问它在哪个项目；没放进项目的问题和任务在全局 AI 里打开
  const placed = useRef<string | null>(null);
  useEffect(() => {
    if (!work || !workAt || dock !== 'project') {
      placed.current = null;
      return;
    }
    const d = found?.d;
    if (!d || placed.current === workAt) return;
    placed.current = workAt;
    const { type, id } = work;
    if (!d.row.project) {
      const gl: GlobalView | null =
        type === 'request'
          ? { at: 'request', id }
          : d.session_id
            ? { at: 'session', id: d.session_id }
            : null;
      if (gl) go({ dock: 'ai', gl, work: null });
      return;
    }
    go({ project: d.row.project.id });
    if (!wantSeek.current) return;
    void (async () => {
      const from =
        type === 'ticket'
          ? (await requests.reportsOf(id).catch(() => [])).map((x) => x.id)
          : type === 'request'
            ? [id]
            : [];
      if (placed.current !== workAt) return;
      wantSeek.current = false;
      setSeek({
        of: mentions({
          ref: work,
          session: d.session_id,
          said: d.said.map((x) => x.id),
          requests: from,
        }),
      });
    })();
  }, [found, workAt, dock]);
  // 打开一件，焦点进到标题；关掉回到那一行
  useEffect(() => {
    if (dock !== 'project') return;
    const row = focusRow.current;
    focusRow.current = null;
    if (!workAt && !row) return;
    return focusWhen(workAt ? '.wp h1' : `[data-work="${row}"]`);
  }, [workAt, dock]);
  // the list and the open ticket follow the server (the change stream, 06 §3.7)
  useEffect(() => live.follow(loadList, aboutTickets), [live, loadList]);
  /** what became of a report that was sent or answered: its ticket, or its own row */
  const openRequest = (r: RequestView) => {
    void loadList();
    openWork(r.ticket ? { type: 'ticket', id: r.ticket.id } : { type: 'request', id: r.id });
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
  const readProjects = useCallback(() => {
    setProjectsLost(false);
    loadProjects().catch(() => setProjectsLost(true));
  }, [loadProjects]);
  useEffect(readProjects, [readProjects]);
  // 和我有关的任务（docs/10 §17.16 第 20 条）：全局 AI 右边列的就是它，菜单上的角标是它的「等你处理」
  const readWork = useCallback((q: WorkQuery) => api.workList(ws, q), [ws]);
  const mine = useWork(readWork, live, MINE);
  // 项目那一栏的角标和谁看得到跟着它重读
  useEffect(() => {
    if (mine.at) setup.projects().then(setAllProjects, () => {});
  }, [setup, mine.at]);
  const world: PlaceWorld = {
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
      void mine.reload();
    },
    onOpenTicket: (id) => openTicket(id, 'chat'),
    sourceName: (id) => connectors.find((c) => c.id === id)?.name ?? '',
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
            openRequest(next);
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
            go({ work: { type: 'ticket', id: next.id } });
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
    return live.follow(() => loadDetail(selected), aboutTicket(selected));
  }, [live, selected, loadDetail]);
  const say = useWorkSay({
    ws,
    live,
    calls: aiApi,
    work: dock === 'project' ? work : null,
    d: found?.d ?? null,
    round: detail && detail.id === selected ? detail.current_round : null,
    tab,
    onOpen: (at) => {
      // 已经去别处了就不再拉回来
      if (dock === 'project' && work) openForMe(at, () => openWork(work));
    },
    onSaid: () => void workNow.reload(),
  });
  const [aiEdits, setAiEdits] = useState(0);
  useEffect(() => {
    setAiEdits(0);
    return live.onChange((c) => {
      if (c.by_ai && c.entity === 'ticket' && c.entity_id === selected) setAiEdits((n) => n + 1);
    });
  }, [live, selected]);
  // the AI looked into a log while the caller talked with it: the rail counts that one too
  const lastLook = say.model.detail?.items.findLast((x) => x.log_lookup)?.log_lookup?.id;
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
  /** 点了先问一句的：我来接手、发布到正式环境 */
  const [asked, setAsked] = useState<{
    title: string;
    body: string;
    action: string;
    run: () => Promise<unknown>;
    busy: boolean;
    error: string | null;
  } | null>(null);
  useEffect(() => setAsked(null), [selected]);
  const ask = (title: string, body: string, action: string, run: () => Promise<unknown>) =>
    setAsked({ title, body, action, run, busy: false, error: null });
  const goOn = async () => {
    if (!asked) return;
    setAsked({ ...asked, busy: true, error: null });
    try {
      await asked.run();
      setAsked(null);
    } catch (e) {
      setAsked({ ...asked, busy: false, error: e instanceof Error ? e.message : String(e) });
    }
  };
  // 我来接手 (06 §3.1): asked first, then the card in the conversation
  const askTakeover = () =>
    ask(t('wb.takeover.btn'), t('wb.takeover.confirm'), t('wb.takeover.btn'), async () => {
      if (!detail) return;
      setDetail(await calls.takeOver(detail.id));
      setTab('chat');
      void loadList();
    });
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
    if (dock !== 'project' && dock !== 'ai') return;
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
  // 停下了: the task that asked, or that waits for a nod on its plan, still listens; else the round starts again
  const listening =
    detail?.is_assignee && (detail.round_task?.asked || detail.round_task?.plan)
      ? detail.round_task.session_id
      : null;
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
  /** 换到哪个项目；空的是没在换 */
  const [moving, setMoving] = useState<string | null>(null);
  /** 「我替你定的」里改了哪几处，还没交出去；换了一轮、换了一件就作废 */
  const changesKey = `${detail?.id}:${current?.round_no}`;
  const [changesOf, setChangesOf] = useState<{ key: string; of: Changes }>({ key: '', of: {} });
  const changes = changesOf.key === changesKey ? changesOf.of : {};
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
          topic: say.model,
          workItemId: selected,
          me: me.display_name,
          ask: say.send,
          onDecided: () => {
            void loadDetail(selected);
            void loadList();
          },
        }
      : undefined,
  });

  const sourceConnector = detail?.source
    ? connectors.find((c) => c.id === detail.source!.connector_id)
    : undefined;
  const sourcePlugin = plugins.find((x) => x.id === sourceConnector?.plugin_id);
  const vm = detail
    ? ticketVM(detail, {
        projectName: projects.find((p) => p.id === detail.project_id)?.name ?? '',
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
        myName: me.display_name,
        by: found?.d?.row.by ?? null,
        release: releases ? ticketRelease(releases, detail.id, t) : null,
        rolledBack: !!items.find((x) => x.id === detail.id)?.prod_rolled_back,
        triage: triageView,
        reports: said,
        me: me.id,
        lookups: lookups.filter((x) => x.ticket_id === detail.id),
      })
    : null;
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
    active: tab === 'release' && dock === 'project',
    foot: found?.d?.foot.action ?? null,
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
  const waitsOnRelease = (id: string) =>
    !!releases?.items.some((x) => x.ticket_id === id && x.group === 'waiting');
  const releaseWaiting = releases?.items.filter((x) => x.group === 'waiting').length ?? 0;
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
      openWork({ type: 'request', id: n.ref_id });
    } else if (n.ref_type === 'ai_feed') {
      openDock('ai');
      setNews(true);
    } else if (n.event_type === 'ai_later') {
      // 别人拿钥匙要做的事：在「被拦记录」里点「做」才放行
      slots.closePage();
      setSettingsSection('ai');
      setDock('settings');
    } else if (n.ref_type === 'ai_session' && n.ref_id) {
      openSession(n.ref_id);
    } else if (n.ref_type === 'ai_routine' && n.ref_id) {
      toGlobal({ at: 'routine', id: n.ref_id });
    } else if (slots.openNotice(n)) {
      return;
    } else if (n.ref_type === 'shared_lesson') {
      toGlobal({ at: 'remembered' });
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
  const openTicket = (id: string, at: string) => openWork({ type: 'ticket', id }, { at });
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
        result_id: string;
        key: string;
        value: string | string[];
      }) => {
        const next = await triageApi.change(x.ticket_id, x.result_id, x.key as TriageFieldKey, {
          value: x.value,
        });
        setTriageView((now) => (now ? next : now));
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
    goAi: (_, text) => {
      setAiRefs(undefined);
      setAiText(text);
      setAiKey((k) => k + 1);
      go({ dock: 'ai', gl: { at: 'chat' } });
    },
    goTicket: (id) => openTicket(id, 'chat'),
    goFill: fillHere,
    goLink: (href) => {
      if (href.startsWith('/tickets')) go({ dock: 'ai', gl: { at: 'all' } });
      else if (href.startsWith('/releases')) setDock('release');
      else if (href.startsWith('/settings')) setDock('settings');
    },
  });
  asking.current = layoutHost.leave;
  // 改这个页面要对着真的一件看：没打开着的就用第一件
  const sample = pageEdit.editing && !selected ? items[0]?.id : undefined;
  useEffect(() => {
    if (sample) go({ dock: 'project', work: { type: 'ticket', id: sample } });
  }, [sample]);
  // Esc 一层层关：开着的菜单、弹窗自己管；先缩回来，再回「结果」，再关掉这一件
  const esc = useRef(() => {});
  esc.current = () => (big ? setBig(false) : tab === 'chat' ? closeWork() : setTab('chat'));
  useEffect(() => {
    if (!workAt || dock !== 'project' || page) return;
    const on = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented || e.isComposing) return;
      if (document.querySelector('[role="dialog"], [role="menu"], .ik-popscrim')) return;
      if ((e.target as HTMLElement | null)?.closest?.('input, textarea, [contenteditable]')) return;
      esc.current();
    };
    window.addEventListener('keydown', on);
    return () => window.removeEventListener('keydown', on);
  }, [workAt, dock, page]);
  const board = useLayoutView(lyCalls, 'board', {}, page?.page === 'board');
  // 正在看的标签被团队去掉了：回到「对话」。早就去掉的自带标签，从「看日志」这类地方点进来的留着
  const barTabs = placedEntries(
    itemPage.tabs,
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
      id={tab}
      ticket={detail.no}
      draft={pageEdit.draft?.now.built[tab]}
    />
  );
  /** 换到别处：正在改的没存会先问，别处打开着的收起来 */
  const move = (next: () => void) =>
    layoutHost.leave(() => {
      layoutHost.open(null);
      setAiText(undefined);
      setAiRefs(undefined);
      setWorkflowOf(null);
      setNews(false);
      setSeek(null);
      setResume(false);
      slots.closePage();
      next();
    });
  const openDock = (d: DockKind, section?: SettingsSection) =>
    move(() => {
      if (section) setSettingsSection(section);
      go({
        dock: d,
        ...(d === 'ai' ? { gl: { at: 'chat' } } : d === 'project' ? { work: null } : {}),
      });
    });
  const toGlobal = (gl: GlobalView) => move(() => go({ dock: 'ai', gl }));
  const toProject = (project: string) => move(() => go({ dock: 'project', project, work: null }));
  /** 打开一件任务，在它自己的项目里。`row`：列表里的那一行，项目已经知道了 */
  const openWork = (ref: WorkRef, { at, row }: { at?: string; row?: WorkRow } = {}) =>
    // 项目对话里有一张卡在等：就去那段对话
    ref.type === 'talk'
      ? openSession(ref.id)
      : move(() => {
          const project = row?.project?.id ?? null;
          const inside =
            dock === 'project' && !!project && (project === spot.project || !spot.project);
          wantSeek.current = !inside;
          // 换了一件，上一件在对话里的框收掉
          if (inside) setSeek(null);
          // 下一步在「发布」里等着我的，直接打开那个标签
          const release =
            ref.type === 'ticket' &&
            waitsOnRelease(ref.id) &&
            items.some((x) => x.id === ref.id && x.status === 'approved');
          setTab(at ?? (release ? 'release' : 'chat'));
          go(spotOf(ref, row));
        });
  /** 打开一段对话，停在 `entry` 那一句：任务的在它的项目里打开，项目的就是那个项目 */
  const openSession = (id: string, entry?: number) => {
    const at = entry ? { id: entry } : null;
    void allSessions(aiApi)
      .then((all) => {
        const s = all.find((x) => x.id === id);
        if (s?.kind === 'task' && s.task && !at) return openWork({ type: 'task', id: s.task.id });
        if (s?.kind === 'project' && s.project) toProject(s.project.id);
        else toGlobal(s?.kind === 'main' ? { at: 'chat' } : { at: 'session', id });
        setSeek(at);
      })
      // 读不到就停在全局 AI
      .catch(() => openDock('ai'));
  };
  sessionRef.current = openSession;
  /** 关掉打开着的那一件，回到这个项目的对话，焦点回到列表里的那一行 */
  const closeWork = () =>
    layoutHost.leave(() => {
      layoutHost.open(null);
      focusRow.current = work && workKey(work);
      setResume(true);
      go({ work: null });
    });
  const openAt = (at: OpenAt) => {
    if (at.work?.type === 'talk') return openSession(at.work.id);
    if (at.work) return openWork(at.work, at.tab ? { at: at.tab } : {});
    const { filter: only, project_id: project } = at;
    if (project && at.page === 'project') return toProject(project);
    if (project) return layoutHost.leave(() => openProject(project));
    if (only) setFilter(filterFrom(only));
    if (at.page === 'work') return toGlobal({ at: 'all' });
    openDock(...PLACE[at.page]);
  };
  openRef.current = openAt;
  const opened = useOpened();
  const openForMe = (at: AiOpen, back: () => void) => {
    openAt(at);
    opened.show(at.name, back);
  };
  const search = useMemo(() => searchCall(ws), [ws]);
  const openFound = (to: SearchTarget) => {
    openTicket(to.ticketId, to.release ? 'release' : 'chat');
    setSearched(to);
  };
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
    workBadge: mine.counts?.needs_you || undefined,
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
            onRemembered={() => toGlobal({ at: 'remembered' })}
            onOpenTicket={(id) => openTicket(id, 'chat')}
          />
        ) : settingsSection === 'executors' ? (
          <SettingsExecutors
            platform={platform}
            nav={nav}
            serverUrl={window.location.origin}
            fingerprints={fingerprints}
            onOpenTicket={(id) => openTicket(id, 'chat')}
            onShowTickets={() => toGlobal({ at: 'all' })}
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

  const editingTab =
    pageEdit.editing && page?.tab ? ownTabEdit(pageEdit, layoutHost, page.tab) : null;
  if (page?.page === 'edit' && (!pageEdit.editing || editingTab))
    return (
      <Shell {...shell}>
        <LayoutEditor
          key={page.slot + (page.tab ?? '')}
          host={layoutHost}
          {...page}
          {...(editingTab ? { own: editingTab, ticket: detail?.no } : {})}
        />
      </Shell>
    );
  if (page?.page === 'history')
    return (
      <Shell {...shell}>
        <LayoutHistory host={layoutHost} {...page} plugins={slots.placed} />
      </Shell>
    );
  const newDialog =
    dialog === 'new' ? (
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
          openRequest(made);
        }}
      />
    ) : null;
  const chat: ChatWorld = {
    calls: aiApi,
    live,
    myId: me.id,
    tickets: items,
    requests: world,
    forms,
    onUpload: requests.upload,
    onFill: fillHere,
    onChanged: () => {
      void loadList();
      void loadReleases();
      void mine.reload();
    },
    onOpen: (at, from) => {
      if (!from) return openAt(at);
      // 就是正看着的这一页
      if (at.page === 'home' && dock === 'ai') return;
      if (at.page === 'project' && !at.work && dock === 'project' && at.project_id === spot.project)
        return;
      openForMe(at, () => openSession(from));
    },
    onDraft: (slot, draft) => layoutHost.open({ page: 'edit', slot, draft }),
    onTickets: () => toGlobal({ at: 'all' }),
    onReleases: () => openDock('release'),
    onOpenSettings: (section) => toSettings(section),
    onBlocked: () => toSettings('ai', true),
    onRemembered: () => toGlobal({ at: 'remembered' }),
    onProject: (project, ref) => (ref ? openWork(ref) : toProject(project)),
    onSession: (id) => openSession(id),
    onTicket: (id, at) => openTicket(id, at ?? 'chat'),
  };
  if (dock === 'ai' && !page)
    return (
      <Shell {...shell}>
        <GlobalPage
          key={ws + aiKey}
          w={chat}
          view={spot.gl}
          onView={(gl) => toGlobal(gl)}
          book={mine}
          place={world}
          onWork={(row) => openWork(row.ref, { row })}
          projects={allProjects}
          all={{
            read: readWork,
            filter,
            onFilter: setFilter,
            sources: connectors.filter((c) => c.category === 'ticket_source'),
            people: allMembers,
            kinds: TICKET_KINDS,
            labels: availableLabels,
            loadFields: calls.fieldFilters,
            onAsk: (rows) => {
              const names = rows.flatMap((x) => x.no ?? []);
              move(() => {
                setAiRefs([
                  { kind: 'page', items: names, title: t('ai.ref.picked', { n: names.length }) },
                ]);
                setAiKey((k) => k + 1);
                go({ gl: { at: 'chat' } });
              });
            },
            onNew: () => setDialog('new'),
          }}
          news={news}
          onNews={setNews}
          initialText={aiText}
          initialRefs={aiRefs}
          seek={seek}
          resume={resume}
          thisComputer={thisComputer}
          onOpenSkill={(id) => {
            setSkillOpen(id);
            openDock('skills');
          }}
          onRequest={openRequest}
          onSettings={() => openDock('settings', 'projects')}
          team={<LayoutSlot host={layoutHost} slot="ai_side" />}
        />
        {newDialog}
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
            onOpenTopic: openSession,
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
            openTicket(id, at ?? 'release');
          }}
        />
        {always.toast}
      </Shell>
    );

  // ---------- 打开着的那一件 ----------
  const wd = found?.d ?? null;
  const row = wd?.row ?? null;
  const pluginTabs = slots.ticket?.tabs;
  const tabsOf = workTabs(itemPage, vm, t, pluginTabs);
  const tabHead = (key: string): WorkTab[] => {
    const listed = tabsOf.menu.find((x) => x.key === key);
    if (listed) return [listed];
    const label = tabsOf.name(key);
    return label ? [{ key, label, from: 'own' }] : [];
  };
  const keptTabs = (workAt && openTabs[workAt]) || [];
  const shownTabs = tab === 'chat' || keptTabs.includes(tab) ? keptTabs : [...keptTabs, tab];
  const pickTab = (key: string) => {
    leaveRound();
    setTab(key);
  };
  const closeTab = (key: string) => {
    if (workAt) setOpenTabs((all) => ({ ...all, [workAt]: shownTabs.filter((x) => x !== key) }));
    if (tab === key) setTab('chat');
  };
  const wide = big || pageEdit.editing;
  const panelTabs = {
    first: tabsOf.first,
    menu: tabsOf.menu,
    opened: shownTabs.flatMap(tabHead),
    on: tab,
    onTab: pickTab,
    onClose: closeTab,
  };
  /** 做完一下：单子、列表、这一件都重读；没成的把原因写在按钮旁边 */
  const doFoot = async (what: () => Promise<unknown>) => {
    setBusy(true);
    setReviewError(null);
    try {
      await what();
      void loadList();
    } catch (e) {
      setReviewError(e instanceof Error && e.message ? e.message : String(e));
    } finally {
      setBusy(false);
      void workNow.reload();
    }
  };
  const changed = vm?.result ? redoText(vm.result, changes, t) : null;
  const press = () => {
    if (!wd?.foot.action) return;
    const { action, args } = wd.foot;
    const label = t(`work.do.${action}`);
    switch (action) {
      case 'task.agree_plan':
        return void doFoot(() => aiApi.agreePlan(wd.session_id!, Number(args.version)));
      case 'task.stop':
        return void doFoot(() =>
          aiApi.command({
            type: 'stop',
            client_msg_id: crypto.randomUUID(),
            session_id: String(args.session_id),
            turn_id: Number(args.turn_id),
          }),
        );
      case 'item.approve':
        return void approve();
      case 'item.stop':
        return void doFoot(stopRound);
      case 'item.platform_done':
        return void doFoot(() => platformConfirm(String(args.report)));
      case 'item.change':
        return void doFoot(claim);
      case 'item.hand_in':
        // 根因、改了什么、怎么验的要人写：到那张卡上填
        setTab('chat');
        return void focusWhen('.wb-takeover textarea, .wb-takeover input');
      case 'release.to_production':
        return ask(
          t('pj.sure.title', { title: row?.title ?? '' }),
          t('pj.sure.body'),
          t('pj.sure.go'),
          async () => {
            pickTab('release');
            release.press(action, args, label);
          },
        );
      default:
        pickTab('release');
        release.press(action, args, label);
    }
  };
  const claim = async () => {
    const latest = triageView?.latest;
    // 还没分诊过的没有「负责人」可改：补上修复人那个窗口能指定
    if (!detail || !latest)
      return fixerIssue ? openFixer('temp') : Promise.reject(new Error(t('pj.not_ready')));
    setTriageView(
      await triageApi.change(detail.id, latest.id, 'assignee', {
        value: String(wd?.foot.args.value),
      }),
    );
    await loadDetail(detail.id);
  };
  const mainName = (action: string) =>
    action === 'item.approve' && vm?.result?.delivery.diagnosis
      ? t('wb.diagnosis.close')
      : action === 'item.approve' && vm?.result?.toMain
        ? t('wb.result.approve_main')
        : t(`work.do.${action}`);
  const words = wd && footText(wd, t);
  const attached = tab === 'code' ? reviewTabs.attached : null;
  const attachedRef: AiRef[] =
    attached && detail
      ? [
          {
            kind: 'code',
            work_item_id: detail.id,
            round_no: detail.current_round,
            location: {
              repo: attached.repo,
              path: attached.path,
              ...(attached.line ? { line: attached.line } : {}),
              ...(attached.end_line ? { end_line: attached.end_line } : {}),
              ...(attached.text ? { text: attached.text } : {}),
            },
          },
        ]
      : [];
  const saying: ComponentProps<typeof WorkFoot>['say'] =
    wd?.say && words?.hint
      ? {
          no: wd.row.no,
          hint: tab === 'code' ? t('pj.say_code') : words.hint,
          refs: attached ? (
            <div className="row g8 wrap">
              <RefChips refs={attachedRef} onDrop={() => reviewTabs.setAttached(null)} />
              {mayReview ? (
                <button
                  type="button"
                  className="cc-btn cc-btn-xs cc-btn-ghost"
                  onClick={() => openReject()}
                >
                  {t('pj.back_lines')}
                </button>
              ) : null}
            </div>
          ) : undefined,
          onSend: async (text) => {
            const { to } = wd.say!;
            if (to.kind === 'request') {
              const now = await requests.get(to.id);
              openRequest(await requests.answer(now, { text }));
              return;
            }
            // 停下了在等他补一样的，这句就是补的
            if (listening && say.id !== listening) await answerHalted(text, attachedRef);
            else await say.send(text, attachedRef);
            reviewTabs.setAttached(null);
            setTab('chat');
          },
        }
      : null;
  const foot = wd ? (
    <WorkFoot
      key={workAt}
      note={changed ? t('wb.result.after_redo') : words!.note}
      main={
        changed && vm?.result?.canAct
          ? { label: t('wb.result.redo'), run: () => void redo(changed) }
          : wd.foot.action
            ? {
                label: mainName(wd.foot.action),
                icon:
                  wd.foot.action === 'item.approve' ? (
                    <CheckIcon width={14} height={14} strokeWidth={2.6} />
                  ) : null,
                quiet: wd.foot.action.endsWith('.stop'),
                run: press,
              }
            : null
      }
      busy={busy || release.busy}
      error={reviewError}
      say={saying}
      sendError={(e) => (e instanceof ApiError ? e.message : errorOf(e, t))}
      edits={aiEdits}
      changing={!!changed}
    />
  ) : undefined;
  const panel = (body: ReactNode, more: Partial<ComponentProps<typeof WorkPanel>> = {}) => (
    <WorkPanel
      key={workAt}
      title={row?.title ?? items.find((x) => x.id === work?.id)?.title ?? t('pj.task')}
      sub={
        row && row.ref.type !== 'ticket'
          ? row.by && row.by !== me.display_name
            ? t('pj.said_by', { name: row.by })
            : t('pj.said_me')
          : null
      }
      tag={row && workTag(row, t)}
      onBack={closeWork}
      big={wide}
      onBig={setBig}
      foot={foot}
      {...more}
    >
      {workNow.failed && wd ? <Stale at={found!.at} onRetry={() => void workNow.reload()} /> : null}
      {body}
    </WorkPanel>
  );
  const nothing = (text: string) =>
    panel(
      <div className="col g14 wp-none">
        <div className="f14 t2">{text}</div>
        <button type="button" className="cc-btn cc-btn-md cc-btn-sec" onClick={closeWork}>
          {t('pj.back_list')}
        </button>
      </div>,
      { title: t('pj.task'), sub: null, tag: null, foot: undefined },
    );
  const talk = work && wd && say.id && (
    <WorkTalk
      work={work}
      said={wd.said}
      model={say.model}
      whole={say.whole}
      image={world.image}
      follow={say.said}
      onDecided={() => {
        void workNow.reload();
        if (selected) void loadDetail(selected).catch(() => {});
        void loadList();
      }}
    />
  );
  const kids = wd?.children.length ? (
    <WorkKids kids={wd.children} calls={aiApi} live={live} onSaid={() => void workNow.reload()} />
  ) : null;
  const ticketPanel = () => {
    if (!vm || !detail) return null;
    const inTab =
      ownTab || (slots.ticket?.panel ?? (tab === 'release' ? release.panel : reviewTabs.panel));
    const triage = triageView ? (
      <TicketTriageSection
        ticketId={detail.id}
        ticketNo={detail.source?.external_key ?? detail.no}
        ticketStatus={detail.status}
        sourceUrl={detail.source?.url ?? null}
        round1QueueReason={
          detail.rounds[0]?.status === 'queued' ? (detail.rounds[0].queue_reason ?? null) : null
        }
        view={triageView}
        calls={triageApi}
        projects={allProjects ?? []}
        members={allMembers}
        onUpdated={(next) => {
          setTriageView(next);
          void loadDetail(detail.id);
          void loadList();
        }}
        onOpenTicketRef={(ref) => {
          const key = ref.startsWith('ticket:') ? ref.slice('ticket:'.length) : ref;
          const hit = items.find(
            (x) => x.no === key || x.source?.external_key === key || x.id === key,
          );
          if (hit) openTicket(hit.id, 'chat');
        }}
      />
    ) : null;
    // 还没开始修、或者在问我：差哪几样、猜的是谁直接写在结果里；别的时候在「任务信息」里
    const early =
      (detail.rounds.length < 2 && detail.rounds[0]?.status === 'queued') ||
      !!triageView?.info_requests.some(
        (x) =>
          (x.status === 'sent' && x.can_answer) ||
          (triageView.can_assign && (x.status === 'pending_confirm' || x.status === 'failed')),
      );
    const acts = infoActs(
      detail,
      {
        takeOver: askTakeover,
        giveBack: () =>
          ask(t('wb.takeover.give_back'), t('pj.sure.give_back'), t('wb.takeover.give_back'), () =>
            takeoverCalls!.giveBack(),
          ),
        again: () => openReject(),
        move: () => setMoving(''),
        triaged: !!triageView?.latest,
        drop: vm.recall
          ? () =>
              ask(t('pj.act.drop'), t('pj.sure.drop'), t('pj.act.drop'), () =>
                sourceRecall('cancel'),
              )
          : fixerIssue
            ? () => void openFixer('cancel')
            : undefined,
        edit:
          pageEdit.canEdit && !pageEdit.editing
            ? () => layoutHost.open({ slot: 'item_page', page: 'edit' })
            : undefined,
      },
      t,
    );
    return panel(
      tab === 'info' ? (
        <WorkInfo
          page={itemPage}
          ticket={vm}
          cards={slots.ticket?.rail}
          tools={slots.ticket?.tools}
          triage={triage}
          team={
            <LayoutSlot key={detail.id} slot="ticket_side" ticket={detail.no} host={layoutHost} />
          }
          same={
            same ? (
              <SameCards
                detail={detail}
                reports={said}
                world={world}
                sourceName={world.sourceName}
                onOpen={setOpenFile}
                busy={same.busy}
                onSplit={same.onSplit}
              />
            ) : undefined
          }
          acts={acts}
          waiting={waitingNext}
          onRelease={() => pickTab('release')}
          onComplete={complete}
          onPlatformConfirm={platformConfirm}
          onTakeover={askTakeover}
          onStop={stopRound}
          onRestart={restartRound}
          onReopen={() => setDialog('reopen')}
        />
      ) : inTab ? (
        inTab
      ) : tab !== 'chat' ? (
        <Waiting rows={3} />
      ) : (
        <>
          <TicketResult
            ticket={vm}
            changes={changes}
            onChange={(i, to) =>
              setChangesOf((was) => {
                const next = { ...(was.key === changesKey ? was.of : {}) };
                if (to === null) delete next[i];
                else next[i] = to;
                return { key: changesKey, of: next };
              })
            }
            onLater={doLater}
            onAnswer={answerHalted}
            onAddAccount={() => openProject(detail.project_id)}
            onFixer={fixerIssue ? (w) => void openFixer(w) : undefined}
            onOpenRound={reviewTabs.openRound}
            onOpenFile={setOpenFile}
            onPlatformConfirm={platformConfirm}
            onSendBack={openReject}
            takeover={takeoverCalls}
            second={secondCalls}
            found={
              origin?.ticket?.id === detail.id ? (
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
            triage={early ? triage : undefined}
            above={
              <>
                {wd?.session_id && wd.foot.action === 'task.agree_plan' ? (
                  <TaskPlan calls={aiApi} id={wd.session_id} stamp={String(found!.at)} />
                ) : null}
                {kids}
              </>
            }
            timeline={slots.ticket?.timeline}
          />
          {talk}
        </>
      ),
      {
        title: vm.title,
        sub: vm.sub,
        badges: slots.ticket?.badges,
        tabs: panelTabs,
        flat: tab !== 'chat' && tab !== 'info' && !!inTab,
        banner: (
          <>
            {pageEdit.editing ? <SeeNote /> : slots.ticket?.banner}
            {vm.recall ? <RecallBanner r={vm.recall} onRecall={sourceRecall} /> : null}
            {same ? (
              <SameTop detail={detail} reports={said} me={me.id} note={sameNote} {...same} />
            ) : null}
          </>
        ),
      },
    );
  };
  const workNode = !work
    ? undefined
    : found && !wd
      ? nothing(t('work.gone'))
      : !found && workNow.failed
        ? panel(<Stale at={null} onRetry={() => void workNow.reload()} />)
        : !found
          ? panel(<Waiting rows={4} />)
          : work.type === 'request'
            ? panel(
                <RequestInside
                  key={work.id}
                  id={work.id}
                  world={world}
                  sourceName={world.sourceName}
                  onTicket={openRequest}
                  onDrop={async (r) => {
                    await requests.drop(r);
                    closeWork();
                    world.onChanged();
                  }}
                />,
              )
            : work.type !== 'ticket'
              ? wd!.session_id
                ? panel(
                    tab === 'info' ? (
                      <div className="wp-info">
                        <TaskInfo w={chat} id={wd!.session_id} model={say.model} />
                      </div>
                    ) : (
                      <>
                        <TaskTalk
                          w={chat}
                          id={wd!.session_id}
                          model={say.model}
                          kids={kids}
                          stamp={String(found.at)}
                        />
                      </>
                    ),
                    { tabs: panelTabs },
                  )
                : nothing(t('pj.not_mine'))
              : lost?.id === work.id && detail?.id !== work.id
                ? lost.gone
                  ? nothing(t('work.gone'))
                  : panel(
                      <Stale at={null} onRetry={() => void loadDetail(work.id).catch(() => {})} />,
                    )
                : vm && detail?.id === work.id
                  ? ticketPanel()
                  : panel(<Waiting rows={4} />);

  return (
    <Shell {...shell}>
      {pageEdit.editing ? (
        <ItemPageEditor
          host={layoutHost}
          edit={pageEdit}
          plugins={slots.placed}
          tab={tab}
          onTab={setTab}
        />
      ) : null}
      {page ? (
        <SeeOnly on={pageEdit.editing}>
          {page.page === 'board' ? <LayoutBoard host={layoutHost} state={board} /> : workNode}
        </SeeOnly>
      ) : (
        <ProjectPage
          w={chat}
          me={me.display_name}
          projects={allProjects}
          failed={projectsLost}
          onRetry={readProjects}
          id={spot.project}
          onPick={toProject}
          session={projectSession}
          read={readWork}
          repos={setup.repos}
          place={world}
          onWork={(row) => openWork(row.ref, { row })}
          work={
            workNode
              ? { node: workNode, look: big ? 'big' : tab === 'chat' ? 'result' : 'tab' }
              : undefined
          }
          seek={seek}
          resume={resume}
          onSettings={(id) => (id ? openProject(id) : openDock('settings', 'projects'))}
        />
      )}
      {asked ? (
        <SmallDialog
          title={asked.title}
          body={
            <div className="f13 t2" style={{ marginTop: 8, lineHeight: 1.7 }}>
              {asked.body}
            </div>
          }
          action={asked.action}
          cancel={t('ob.cancel')}
          busy={asked.busy}
          error={asked.error}
          onClose={() => setAsked(null)}
          onSubmit={() => void goOn()}
        />
      ) : null}
      {moving !== null && detail ? (
        <SmallDialog
          title={t('pj.act.move')}
          body={
            <div className="col g10" style={{ marginTop: 8 }}>
              <div className="f13 t2">{t('pj.move.sub')}</div>
              <select
                className="cc-select"
                aria-label={t('pj.act.move')}
                value={moving}
                onChange={(e) => setMoving(e.target.value)}
              >
                <option value="" disabled>
                  {t('pj.move.pick')}
                </option>
                {projects
                  .filter((x) => x.ready && x.id !== detail.project_id)
                  .map((x) => (
                    <option key={x.id} value={x.id}>
                      {x.name}
                    </option>
                  ))}
              </select>
            </div>
          }
          action={t('pj.move.go')}
          cancel={t('ob.cancel')}
          disabled={!moving}
          busy={busy}
          error={reviewError}
          onClose={() => setMoving(null)}
          onSubmit={() =>
            void doFoot(async () => {
              const to = await aiApi.moveTicket(detail.id, { project_id: moving });
              setMoving(null);
              // 已经开始修的会在那边另开一件
              if (to.ticket_id !== detail.id) return openWork({ type: 'ticket', id: to.ticket_id });
              go({ project: to.project_id });
              await loadDetail(detail.id);
            })
          }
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
      {newDialog}
    </Shell>
  );
}
