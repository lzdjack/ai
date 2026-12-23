// First-run wizard (01 §11; approved designs PC-步骤器-1/2/4 and PC-首次使用步骤器). It fills the same
// data as "Settings → Connectors / Projects" (06 §10.3), so leaving it half-way loses nothing. A pure
// view: the app passes the API calls.
import {
  KERNEL_LOCAL,
  type ConnectorRow,
  type EnvAccountRow,
  type FlowStatus,
  type HealthCheckResponse,
  type ModuleRow,
  type PluginInfo,
  type ProjectReadiness,
  type ProjectRow,
  type RecommendedModule,
  type RepoRow,
  type RepoUsage,
} from '@cloudcraft/core-protocol';
import {
  AlertIcon,
  BoxIcon,
  CheckIcon,
  ChevronRightIcon,
  CloseIcon,
  DownloadIcon,
  EyeIcon,
  ForkIcon,
  KeyIcon,
  LockIcon,
  MinusIcon,
  PencilIcon,
  PlusIcon,
  ScrollArea,
  SearchIcon,
  ShieldIcon,
  SparkleOutlineIcon,
  useT,
} from '@cloudcraft/ui-kit';
import logo from '@cloudcraft/ui-kit/assets/app-logo.svg';
import { useCallback, useEffect, useRef, useState } from 'react';
import { SetupAiDrawer, type SetupAi } from './onboarding-ai.tsx';
import { ConnectorDrawer, RepoPickerDrawer, RepoTuneDrawer } from './onboarding-drawers.tsx';
import { StepEnvironments } from './onboarding-env.tsx';
import { UndoBar } from './oplog.tsx';
import { LocalFoldersCard, LocalFoldersDrawer, type LocalFoldersAccess } from './local-folders.tsx';
import {
  BackButton,
  Footer,
  AskAiChip,
  AskAiContext,
  Head,
  Mark,
  STEPS,
  errText,
  waitFlow,
  repoName,
  repoTile,
  type BuildState,
  type OnboardingCalls,
} from './onboarding-parts.tsx';

export type { BuildState, OnboardingCalls } from './onboarding-parts.tsx';

/** initialStep: reopened from 设置 → 项目 at the step its row changes (0–3). */
export function OnboardingScreen(p: {
  calls: OnboardingCalls;
  onDone: () => void;
  /** 「去插件市场看全部」: leaves the wizard for the market */
  onMarket?: () => void;
  initialStep?: number;
  /** 本机代码目录 (M3k): a personal space in a desktop client that runs this computer's executors */
  local?: LocalFoldersAccess;
  /** 「向导 AI 帮手」问的是这个人的 AI 同事 */
  ai: SetupAi;
}) {
  const t = useT();
  const { calls } = p;
  const [askAi, setAskAi] = useState(false);
  const openAskAi = useCallback(() => setAskAi(true), []);
  const [step, setStep] = useState(p.initialStep ?? 0);
  const [allPlugins, setPlugins] = useState<PluginInfo[]>([]);
  const [modules, setModules] = useState<ModuleRow[]>([]);
  const [recs, setRecs] = useState<RecommendedModule[]>([]);
  // a connector type of a plugin is offered once the plugin is installed; the core's own always are
  // (06 §12.6 第 3 条: nothing comes installed)
  const plugins = allPlugins.filter((x) => {
    const m = modules.find((y) => y.id === x.id);
    return !m || m.state === 'enabled';
  });
  const [connectors, setConnectors] = useState<ConnectorRow[]>([]);
  const [repos, setRepos] = useState<RepoRow[]>([]);
  const [projects, setProjects] = useState<ProjectRow[]>([]);
  const [envCount, setEnvCount] = useState(0);
  const [accountCount, setAccountCount] = useState(0);
  const onEnvCount = useCallback((e: number, a: number) => {
    setEnvCount(e);
    setAccountCount(a);
  }, []);
  const [builds, setBuilds] = useState<Record<string, BuildState>>({});
  const [connectorDrawer, setConnectorDrawer] = useState<{
    category: string;
    pluginId?: string;
    /** edit mode */
    connectorId?: string;
  } | null>(null);
  const editing = connectors.find((c) => c.id === connectorDrawer?.connectorId);
  const [picker, setPicker] = useState<string | null>(null);
  const [folders, setFolders] = useState(false);
  const [tune, setTune] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  const reload = useCallback(async () => {
    try {
      const [pl, ms, cs, rs, ps] = await Promise.all([
        calls.plugins(),
        calls.modules(),
        calls.connectors(),
        calls.repos(),
        calls.projects(),
      ]);
      setPlugins(pl);
      setModules(ms);
      setConnectors(cs);
      setRepos(rs);
      setProjects(ps);
      setLoadError(null);
    } catch (e) {
      setLoadError(errText(e));
    }
  }, [calls]);
  useEffect(() => {
    void reload();
  }, [reload]);
  // what is suggested follows what the team filled in: the code sources' addresses
  const connectorKey = connectors.map((c) => `${c.id}:${c.rev}`).join(',');
  useEffect(() => {
    calls.recommendations().then(setRecs, () => setRecs([]));
  }, [calls, connectorKey]);
  const refreshModules = useCallback(async () => {
    const [ms, rs] = await Promise.all([calls.modules(), calls.recommendations()]);
    setModules(ms);
    setRecs(rs);
  }, [calls]);

  const startBuild = useCallback(
    async (projectId: string) => {
      const { flow_id } = await calls.trialBuild(projectId);
      setBuilds((b) => ({
        ...b,
        [projectId]: { flowId: flow_id, status: 'running', startedAt: Date.now() },
      }));
    },
    [calls],
  );
  // poll running trial builds every 2 s until they end
  const buildsRef = useRef(builds);
  buildsRef.current = builds;
  const anyRunning = Object.values(builds).some((b) => b.status === 'running');
  useEffect(() => {
    if (!anyRunning) return;
    const id = setInterval(async () => {
      for (const [pid, b] of Object.entries(buildsRef.current)) {
        if (b.status !== 'running') continue;
        try {
          const f = await calls.flow(b.flowId);
          if (f.status === 'running') continue;
          const node = f.nodes[f.nodes.length - 1];
          const out = node?.output as { builds?: { ms: number }[] } | null;
          setBuilds((x) => ({
            ...x,
            [pid]: {
              ...b,
              status: f.status === 'done' ? 'done' : 'failed',
              ms: out?.builds?.reduce((s, y) => s + y.ms, 0) ?? Date.now() - b.startedAt,
              error: node?.error ?? undefined,
            },
          }));
        } catch {
          // try again on the next tick
        }
      }
    }, 2000);
    return () => clearInterval(id);
  }, [anyRunning, calls]);

  const codeConnectors = connectors.filter((c) => c.category === 'code_source');
  const rw = repos.filter((r) => r.access_mode === 'read_write');
  const ro = repos.filter((r) => r.access_mode === 'read_only');
  const done = [codeConnectors.length > 0, repos.length > 0, envCount > 0, false];
  const summary = [
    codeConnectors.map((c) => c.name).join(' · '),
    t('ob.s2.summary', { rw: rw.length, ro: ro.length }),
    t('ob.s3.summary', { n: envCount, a: accountCount }),
    '',
  ];

  const tuneRepo = repos.find((r) => r.id === tune);
  const replaceRepo = (r: RepoRow) => setRepos((xs) => xs.map((x) => (x.id === r.id ? r : x)));

  return (
    <AskAiContext.Provider value={openAskAi}>
      <div className="ob-root">
        <div className="ob-top">
          <img src={logo} width={40} height={40} alt="" style={{ margin: -4 }} />
          <span className="ob-tt">
            <b>{t('app.name')}</b>
            <em>{t('app.name_latin')}</em>
          </span>
          <span className="grow" />
          <button type="button" className="ob-later" onClick={p.onDone}>
            {t('ob.later')}
          </button>
        </div>
        <div className="ob-wz glass">
          <aside className="ob-sl">
            <div className="f12 t3">{t('ob.first_use')}</div>
            <div style={{ fontSize: 21, fontWeight: 800, marginTop: 4 }}>{t('ob.title')}</div>
            <div
              className="f12 t2"
              style={{ marginTop: 6, lineHeight: 1.55, whiteSpace: 'pre-line' }}
            >
              {t('ob.subtitle')}
            </div>
            <div style={{ marginTop: 22 }}>
              {STEPS.map((s, i) => {
                const state = i === step ? 'is-cur' : i < step ? 'is-done' : 'is-todo';
                return (
                  <div key={s} className={`ob-st ${state}`}>
                    <span className="ob-sc">
                      {state === 'is-done' ? <CheckIcon width={13} height={13} /> : i + 1}
                    </span>
                    <div>
                      <b>{t(`ob.${s}.name`)}</b>
                      <em>{state === 'is-done' && summary[i] ? summary[i] : t(`ob.${s}.desc`)}</em>
                    </div>
                  </div>
                );
              })}
            </div>
            <div className="grow" />
            <div className="ob-why">
              <div className="ob-wh">
                {step === 0 ? (
                  <KeyIcon style={{ color: 'var(--purple)' }} />
                ) : step === 2 ? (
                  <ShieldIcon style={{ color: 'var(--purple)' }} />
                ) : (
                  <SparkleOutlineIcon style={{ color: 'var(--purple)' }} />
                )}
                {t(`ob.${STEPS[step]}.why.title`)}
              </div>
              {t(`ob.${STEPS[step]}.why.body`)}
            </div>
            <div className="row f12 t3" style={{ marginBottom: 8 }}>
              <span className="grow">{t('ob.progress', { n: step + 1 })}</span>
              <span>
                {t('ob.progress_done', { n: done.slice(0, step).filter(Boolean).length })}
              </span>
            </div>
            <div className="ob-pbar">
              <i style={{ width: `${(step + 1) * 25}%` }} />
            </div>
          </aside>
          <section className="ob-fm">
            {loadError ? (
              <div className="ob-fb">
                <div className="ob-err">{loadError}</div>
              </div>
            ) : step === 0 ? (
              <StepConnectors
                plugins={plugins}
                code={codeConnectors}
                repos={repos}
                recs={recs}
                local={p.local}
                onFolders={() => setFolders(true)}
                installed={
                  modules.filter((m) => m.state !== 'not_installed' && m.state !== 'uninstalled')
                    .length
                }
                calls={calls}
                onModules={refreshModules}
                onMarket={p.onMarket}
                onAdd={(category, pluginId) => setConnectorDrawer({ category, pluginId })}
                onEdit={(id) => setConnectorDrawer({ category: '', connectorId: id })}
                onNext={() => setStep(1)}
              />
            ) : step === 1 ? (
              <StepRepos
                connectors={codeConnectors}
                plugins={plugins}
                repos={repos}
                projects={projects}
                calls={calls}
                onChanged={(r) => {
                  replaceRepo(r);
                  void calls.projects().then(setProjects);
                }}
                onRemoved={(id) => setRepos((xs) => xs.filter((x) => x.id !== id))}
                onRestored={() => void reload()}
                onPick={(id) => setPicker(id)}
                onTune={(id) => setTune(id)}
                onBack={() => setStep(0)}
                onNext={() => setStep(2)}
              />
            ) : step === 2 ? (
              <StepEnvironments
                calls={calls}
                projects={projects.filter((x) => rw.some((r) => r.project_id === x.id))}
                onCount={onEnvCount}
                onBack={() => setStep(1)}
                onNext={() => setStep(3)}
              />
            ) : (
              <StepHealth
                calls={calls}
                connectors={connectors}
                repos={repos}
                projects={projects}
                onBack={() => setStep(2)}
                onDone={p.onDone}
              />
            )}
          </section>
        </div>
        {connectorDrawer ? (
          <ConnectorDrawer
            calls={calls}
            plugins={
              editing ? plugins : plugins.filter((x) => x.category === connectorDrawer.category)
            }
            initialPlugin={connectorDrawer.pluginId}
            connector={editing}
            onClose={() => setConnectorDrawer(null)}
            onTouched={() => void calls.connectors().then(setConnectors, () => {})}
            onSaved={(c) => {
              setConnectorDrawer(null);
              setConnectors((xs) =>
                xs.some((x) => x.id === c.id) ? xs.map((x) => (x.id === c.id ? c : x)) : [...xs, c],
              );
            }}
            onDeleted={(id) => {
              setConnectorDrawer(null);
              setConnectors((xs) => xs.filter((x) => x.id !== id));
            }}
          />
        ) : null}
        {folders && p.local ? (
          <LocalFoldersDrawer
            local={p.local}
            calls={calls}
            connector={codeConnectors.find((c) => c.plugin_id === KERNEL_LOCAL)}
            onClose={() => setFolders(false)}
            onSaved={(c) => {
              setFolders(false);
              setConnectors((xs) =>
                xs.some((x) => x.id === c.id) ? xs.map((x) => (x.id === c.id ? c : x)) : [...xs, c],
              );
            }}
          />
        ) : null}
        {picker !== null ? (
          <RepoPickerDrawer
            calls={calls}
            plugins={plugins}
            connectors={codeConnectors}
            repos={repos}
            initialConnector={picker || codeConnectors[0]?.id}
            onNewConnector={async (c) => setConnectors((xs) => [...xs, c])}
            onClose={() => setPicker(null)}
            onAttached={(rows) => {
              setPicker(null);
              setRepos((xs) => [...xs.filter((x) => !rows.some((r) => r.id === x.id)), ...rows]);
            }}
          />
        ) : null}
        {tuneRepo ? (
          <RepoTuneDrawer
            calls={calls}
            repo={tuneRepo}
            connector={connectors.find((c) => c.id === tuneRepo.connector_id)}
            projects={projects.filter((x) => repos.some((r) => r.project_id === x.id))}
            build={tuneRepo.project_id ? builds[tuneRepo.project_id] : undefined}
            startBuild={startBuild}
            onSaved={replaceRepo}
            onClose={() => setTune(null)}
          />
        ) : null}
        {askAi ? (
          <SetupAiDrawer
            ai={p.ai}
            step={step}
            context={step === 0 ? connectors.map((c) => c.name).join(' · ') : (summary[step] ?? '')}
            onClose={() => setAskAi(false)}
          />
        ) : null}
      </div>
    </AskAiContext.Provider>
  );
}

// ---------- step 1: connectors ----------

function StepConnectors(p: {
  plugins: PluginInfo[];
  code: ConnectorRow[];
  repos: RepoRow[];
  recs: RecommendedModule[];
  /** plugins installed in the workspace */
  installed: number;
  calls: OnboardingCalls;
  local?: LocalFoldersAccess;
  onFolders: () => void;
  onModules: () => Promise<void>;
  onMarket?: () => void;
  onAdd: (category: string, pluginId?: string) => void;
  onEdit: (connectorId: string) => void;
  onNext: () => void;
}) {
  const t = useT();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const codePlugins = p.plugins.filter((x) => x.category === 'code_source');
  // the local folders have their own card, shown only where they can be picked
  const localConn = p.code.find((c) => c.plugin_id === KERNEL_LOCAL);
  const remote = p.code.filter((c) => c !== localConn);
  const showLocal = !!p.local;
  // the add card fills the grid's row
  const showAdd = showLocal ? (remote.length + 1) % 2 === 1 : remote.length % 2 === 0;
  const toggle = async (m: ModuleRow) => {
    setBusy(m.id);
    setError(null);
    try {
      if (m.state === 'enabled' || m.state === 'disabled')
        await p.calls.uninstallModule(m.id, m.rev);
      // one click: the Host API scopes it asks for come approved; its keys go to no role (06 §12.2)
      else
        await p.calls.installModule(
          m.id,
          m.host_scopes.map((x) => x.scope),
        );
      await p.onModules();
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy(null);
    }
  };
  const card = (c: ConnectorRow) => {
    const plugin = p.plugins.find((x) => x.id === c.plugin_id);
    const url =
      typeof c.config.base_url === 'string'
        ? c.config.base_url
        : typeof c.config.url === 'string'
          ? c.config.url
          : '';
    const ok = c.status === 'enabled';
    const picked = p.repos.filter((r) => r.connector_id === c.id).length;
    return (
      <div key={c.id} className="ob-ccard">
        <div className="row g10">
          <Mark plugin={plugin} name={c.name} size={34} />
          <div className="grow" style={{ minWidth: 0 }}>
            <div className="row g6">
              <b className="f14">{c.name}</b>
              {plugin ? (
                <span className="cc-tag cc-tag-n" style={{ height: 18, fontSize: 10.5 }}>
                  {plugin.name}
                </span>
              ) : null}
            </div>
            <div className="mono f12 t3 ell" style={{ marginTop: 2 }}>
              {url}
            </div>
          </div>
          {ok ? (
            <span className="ob-okpill">
              <CheckIcon width={14} height={14} />
              {t('ob.s1.verified')}
            </span>
          ) : (
            <span className="ob-badpill">{t('ob.s1.disabled')}</span>
          )}
        </div>
        <div className="ob-cmeta">
          <ShieldIcon style={{ color: 'var(--ink-green)' }} />
          <span className="ell">{t('ob.s1.credential', { hint: c.credential_hint })}</span>
        </div>
        <div className="ob-cfoot">
          <span>{t('ob.s1.picked', { n: picked })}</span>
          <button type="button" className="ob-act" onClick={() => p.onEdit(c.id)}>
            {t('ob.s1.edit')}
          </button>
        </div>
      </div>
    );
  };
  const rec = ({ module: m, reason }: RecommendedModule) => {
    const on = m.state === 'enabled' || m.state === 'disabled';
    const locked = !m.manage.allowed;
    return (
      <div key={m.id} className={`ob-rcard${on ? ' is-on' : ''}`}>
        <div className="row g10">
          <Mark icon={m.icon} name={m.name} size={34} />
          <div className="col grow" style={{ minWidth: 0, gap: 2 }}>
            <b className="f14 ell">{m.name}</b>
            <span className="row g6">
              {m.official ? (
                <span className="cc-tag cc-tag-b" style={{ height: 18, fontSize: 10.5 }}>
                  <ShieldIcon width={10} height={10} />
                  {t('ob.s1.rec.official')}
                </span>
              ) : null}
              <span className="f12 t3 ell">{t('ob.s1.rec.dev', { name: t('app.name') })}</span>
            </span>
          </div>
        </div>
        <div className="ob-rwhy">{reason}</div>
        <button
          type="button"
          className={`ob-rbtn${on ? ' is-ok' : ''}`}
          disabled={locked || busy !== null}
          title={!m.manage.allowed ? t('ob.s1.rec.need_manage') : undefined}
          onClick={() => void toggle(m)}
        >
          {on ? <CheckIcon width={13} height={13} /> : <DownloadIcon width={13} height={13} />}
          {busy === m.id
            ? t('ob.s1.rec.working')
            : on
              ? t('ob.s1.rec.undo')
              : t('ob.s1.rec.install')}
        </button>
      </div>
    );
  };
  return (
    <>
      <div className="ob-fb">
        <Head step={0} ask={t('ob.s1.ask')} />
        <div className="ob-sech">
          <b>{t('ob.s1.code')}</b>
          <span className="cc-tag cc-tag-b" style={{ height: 19, fontSize: 10.5 }}>
            {t('ob.s1.code.min')}
          </span>
          <span className="ob-sub">{t('ob.s1.code.sub')}</span>
        </div>
        <div className="ob-cgrid">
          {remote.map((c) => card(c))}
          {showAdd ? (
            <AddCard
              title={t('ob.s1.code.add')}
              body={t('ob.s1.code.add_body')}
              onClick={() => p.onAdd('code_source')}
            />
          ) : null}
          {p.local ? (
            <LocalFoldersCard local={p.local} connector={localConn} onOpen={p.onFolders} />
          ) : null}
        </div>
        {remote.length && codePlugins.length ? (
          <div className="ob-qadd">
            <span className="f12 t3" style={{ whiteSpace: 'nowrap' }}>
              {t('ob.s1.more')}
            </span>
            {codePlugins.map((pl) => (
              <button
                key={pl.id}
                type="button"
                className="ob-qbtn"
                onClick={() => p.onAdd('code_source', pl.id)}
              >
                <Mark plugin={pl} name={pl.name} size={17} />+ {pl.name}
              </button>
            ))}
          </div>
        ) : null}
        <div className="ob-sech" style={{ marginTop: 18 }}>
          <b>{t('ob.s1.rec')}</b>
          <span className="cc-tag cc-tag-n" style={{ height: 19, fontSize: 10.5 }}>
            {t('ob.s1.rec.optional')}
          </span>
          <span className="ob-sub">{t('ob.s1.rec.sub')}</span>
          <span className="grow" />
          {p.onMarket ? (
            <button
              type="button"
              className="ob-lnk f12"
              style={{ fontWeight: 600 }}
              onClick={p.onMarket}
            >
              {t('ob.s1.rec.market')}
            </button>
          ) : null}
        </div>
        {p.recs.length ? (
          <div className="ob-rgrid">{p.recs.map(rec)}</div>
        ) : (
          <div className="f12 t3">{t('ob.s1.rec.none')}</div>
        )}
        {error ? (
          <div className="ob-err" style={{ marginTop: 10 }}>
            {error}
          </div>
        ) : null}
        <div className="ob-note" style={{ marginTop: 'auto', marginBottom: 14 }}>
          <BoxIcon width={15} height={15} />
          <span>
            <b>{t('ob.s1.note.title')}</b>
            {t('ob.s1.note.body')}
          </span>
        </div>
      </div>
      <Footer>
        <span className="ob-stat is-g">
          <CheckIcon width={12} height={12} />
          {t('ob.s1.stat.code', { n: p.code.filter((c) => c.status === 'enabled').length })}
        </span>
        <span className="ob-stat is-b">
          <BoxIcon width={12} height={12} />
          {t('ob.s1.stat.plugins', { n: p.installed })}
        </span>
        <span className="f12 t3">{t('ob.s1.next_hint')}</span>
        <span className="grow" />
        <button
          type="button"
          className="ob-bigb ob-pri"
          disabled={!p.code.length}
          onClick={p.onNext}
        >
          {t('ob.s1.next')}
          <ChevronRightIcon />
        </button>
      </Footer>
    </>
  );
}

function AddCard(p: {
  title: string;
  body: string;
  onClick?: () => void;
  tags?: { id: string; name: string }[];
  onTag?: (id: string) => void;
}) {
  return (
    <div
      className="ob-ccard is-add"
      role={p.onClick ? 'button' : undefined}
      onClick={p.onClick}
      style={p.onClick ? { cursor: 'pointer' } : undefined}
    >
      <div className="row g8" style={{ color: 'var(--text)' }}>
        <PlusIcon width={16} height={16} />
        <b className="f14">{p.title}</b>
      </div>
      <div className="f12 t3" style={{ lineHeight: 1.55 }}>
        {p.body}
      </div>
      {p.tags?.length ? (
        <div className="row g6" style={{ marginTop: 2 }}>
          {p.tags.map((x) => (
            <span
              key={x.id}
              className="cc-tag cc-tag-b"
              style={{ height: 20, fontSize: 11, cursor: 'pointer' }}
              onClick={(e) => {
                e.stopPropagation();
                p.onTag?.(x.id);
              }}
            >
              + {x.name}
            </span>
          ))}
        </div>
      ) : null}
    </div>
  );
}

// ---------- step 2: repositories ----------

function StepRepos(p: {
  connectors: ConnectorRow[];
  plugins: PluginInfo[];
  repos: RepoRow[];
  projects: ProjectRow[];
  calls: OnboardingCalls;
  onChanged: (r: RepoRow) => void;
  onRemoved: (repoId: string) => void;
  /** 撤销 brought a removed repository back */
  onRestored: () => void;
  onPick: (connectorId: string) => void;
  onTune: (repoId: string) => void;
  onBack: () => void;
  onNext: () => void;
}) {
  const t = useT();
  const [q, setQ] = useState('');
  const [filter, setFilter] = useState<'all' | 'read_write' | 'read_only'>('all');
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<{ id: string; text: string } | null>(null);
  /** 409 repo.in_use: the tickets still changing it, shown in its row */
  const [inUse, setInUse] = useState<{ id: string; tickets: number[] } | null>(null);
  const [undo, setUndo] = useState<{ eventId: string; path: string } | null>(null);
  const rw = p.repos.filter((r) => r.access_mode === 'read_write').length;
  const ro = p.repos.length - rw;
  const kw = q.trim().toLowerCase();
  const visible = (r: RepoRow, c: ConnectorRow) => {
    if (filter !== 'all' && r.access_mode !== filter) return false;
    if (!kw) return true;
    const project = p.projects.find((x) => x.id === r.project_id)?.name ?? '';
    return [r.path, project, c.name].some((s) => s.toLowerCase().includes(kw));
  };
  const setMode = async (r: RepoRow, mode: RepoRow['access_mode']) => {
    if (r.access_mode === mode) return;
    setBusy(r.id);
    setError(null);
    try {
      p.onChanged(await p.calls.updateRepo(r.id, { access_mode: mode, rev: r.rev }));
    } catch (e) {
      setError({ id: r.id, text: errText(e) });
    } finally {
      setBusy(null);
    }
  };
  const remove = async (r: RepoRow) => {
    setBusy(r.id);
    setError(null);
    setInUse(null);
    try {
      const res = await p.calls.deleteRepo(r.id);
      p.onRemoved(r.id);
      setUndo({ eventId: res.event_id, path: r.path });
    } catch (e) {
      const tickets = (e as { code?: string; data?: RepoUsage }).data?.tickets;
      if ((e as { code?: string }).code === 'repo.in_use' && tickets)
        setInUse({ id: r.id, tickets });
      else setError({ id: r.id, text: errText(e) });
    } finally {
      setBusy(null);
    }
  };
  return (
    <>
      <div className="ob-fb">
        <Head step={1} ask={t('ob.s2.ask')} />
        <div className="ob-ptbar">
          <button type="button" className="ob-pickbtn" onClick={() => p.onPick('')}>
            <PlusIcon width={14} height={14} />
            {t('ob.s2.pick')}
          </button>
          <label className="ob-srch">
            <SearchIcon width={14} height={14} />
            <input
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder={t('ob.s2.search', { n: p.repos.length })}
            />
          </label>
          {(
            [
              ['all', t('ob.s2.f.all'), p.repos.length],
              ['read_write', t('ob.s2.f.rw'), rw],
              ['read_only', t('ob.s2.f.ro'), ro],
            ] as const
          ).map(([k, label, n]) => (
            <button
              key={k}
              type="button"
              className={`ob-fchip${filter === k ? ' is-on' : ''}`}
              onClick={() => setFilter(k)}
            >
              {label}
              <em>{n}</em>
            </button>
          ))}
        </div>
        <ScrollArea style={{ flex: 1, minHeight: 0, marginTop: 11, marginRight: -12 }}>
          <div className="ob-plist" style={{ paddingRight: 12, paddingBottom: 10 }}>
            {!p.repos.length ? <div className="ob-empty">{t('ob.s2.empty')}</div> : null}
            {p.connectors.map((c) => {
              const mine = p.repos.filter((r) => r.connector_id === c.id);
              const shown = mine.filter((r) => visible(r, c));
              if (!mine.length || (!shown.length && (kw || filter !== 'all'))) return null;
              const url = typeof c.config.base_url === 'string' ? c.config.base_url : '';
              return (
                <div key={c.id} className="ob-sgrp">
                  <div className="ob-sgh">
                    <Mark
                      plugin={p.plugins.find((x) => x.id === c.plugin_id)}
                      name={c.name}
                      size={18}
                    />
                    <b>{c.name}</b>
                    <span className="mono ob-surl">{url}</span>
                    <span className="ob-scnt">{t('ob.s2.group_count', { n: mine.length })}</span>
                    <button type="button" className="ob-sadd" onClick={() => p.onPick(c.id)}>
                      {t('ob.s2.pick_here')}
                    </button>
                  </div>
                  {shown.map((r) => (
                    <RepoLine
                      key={r.id}
                      repo={r}
                      busy={busy === r.id}
                      error={error?.id === r.id ? error.text : null}
                      inUse={inUse?.id === r.id ? inUse.tickets : null}
                      onMode={(m) => setMode(r, m)}
                      onTune={() => p.onTune(r.id)}
                      onRemove={() => remove(r)}
                    />
                  ))}
                </div>
              );
            })}
          </div>
        </ScrollArea>
        {undo ? (
          <UndoBar
            key={undo.eventId}
            calls={p.calls}
            eventId={undo.eventId}
            pre={t('ol.undo.pre_repo')}
            what={<span className="mono">{undo.path}</span>}
            onDone={(undone) => {
              setUndo(null);
              if (undone) p.onRestored();
            }}
          />
        ) : null}
        <div className="ob-note" style={{ marginBottom: 10, padding: '8px 13px' }}>
          <ShieldIcon width={15} height={15} />
          <span>
            <b>{t('ob.s2.note.title')}</b>
            {t('ob.s2.note.body', { n: p.repos.length })}
          </span>
        </div>
      </div>
      <Footer>
        <BackButton onClick={p.onBack} />
        <span className="ob-stat is-g">
          <PencilIcon />
          {t('ob.s2.stat.rw', { n: rw })}
        </span>
        <span className="ob-stat is-b">
          <EyeIcon width={12} height={12} />
          {t('ob.s2.stat.ro', { n: ro })}
        </span>
        <span className="grow" />
        <button
          type="button"
          className="ob-bigb ob-pri"
          disabled={!p.repos.length}
          onClick={p.onNext}
        >
          {t('ob.s2.next')}
          <ChevronRightIcon />
        </button>
      </Footer>
    </>
  );
}

function RepoLine(p: {
  repo: RepoRow;
  busy: boolean;
  error: string | null;
  /** tickets not done yet still changing it: it cannot be removed now */
  inUse: number[] | null;
  onMode: (m: RepoRow['access_mode']) => void;
  onTune: () => void;
  onRemove: () => void;
}) {
  const t = useT();
  const r = p.repo;
  const writable = r.access_mode === 'read_write';
  const tile = repoTile(r.path);
  const s = r.settings;
  const incomplete = writable && r.probe.state === 'done' && !s?.build_command;
  return (
    <div className={`ob-prow ${writable ? 'is-rw' : 'is-ro'}${p.inUse ? ' is-busy' : ''}`}>
      <span className={`ob-pic ${tile.tone}`}>{tile.label}</span>
      <div className="ob-pinfo">
        <div className="ob-ptop">
          <b>{repoName(r)}</b>
          <span className="ob-src-pill">
            <span className="mono">{r.path}</span>
          </span>
          {writable ? (
            r.probe.state === 'done' && !incomplete ? (
              <span className="ob-okchip">
                <CheckIcon width={12} height={12} />
                {t('ob.s2.probed')}
              </span>
            ) : r.probe.state === 'pending' ? (
              <span className="ob-okchip" style={{ color: 'var(--ink-teal)' }}>
                {t('ob.s2.probing')}
              </span>
            ) : (
              <span className="ob-warnchip">
                <AlertIcon />
                {t('ob.s2.needs_tune')}
              </span>
            )
          ) : null}
        </div>
        <div className="ob-pmeta">
          {writable ? (
            <>
              <span className="ob-ai-bdg">
                <SparkleOutlineIcon width={11} height={11} />
                {t('ob.s2.ai_guess')}
              </span>
              <span className="ell">
                {s ? (
                  <>
                    <span className="mono">{s.default_branch}</span>
                    {s.build_command ? (
                      <>
                        {' · '}
                        <span className="mono">{s.build_command}</span>
                      </>
                    ) : null}
                    {' · '}
                    {t(`ob.verify.${s.verify_strategy}`)}
                  </>
                ) : r.probe.notes[0] ? (
                  t(r.probe.notes[0].code, r.probe.notes[0].params)
                ) : (
                  ''
                )}
              </span>
              <button type="button" className="ob-tune" onClick={p.onTune}>
                {t('ob.s2.tune')}
              </button>
            </>
          ) : (
            <>
              <span className="ob-ro-bdg">
                <LockIcon width={11} height={11} />
                {t('ob.s2.ro_badge')}
              </span>
              <span className="ell">{p.error ?? t('ob.s2.ro_desc')}</span>
            </>
          )}
        </div>
        {writable && p.error ? <div className="ob-err">{p.error}</div> : null}
        {p.inUse ? (
          <div className="ob-pwarn">
            <AlertIcon width={13} height={13} />
            {t('error.repo.in_use', {
              n: p.inUse.length,
              list: p.inUse.map((x) => `#${x}`).join(t('ob.list_sep')),
            })}
          </div>
        ) : null}
      </div>
      <div className="ob-pseg" role="radiogroup">
        <button
          type="button"
          role="radio"
          aria-checked={!writable}
          className={writable ? undefined : 'is-ro'}
          disabled={p.busy}
          onClick={() => p.onMode('read_only')}
        >
          <EyeIcon width={12} height={12} />
          {t('ob.s2.ro')}
        </button>
        <button
          type="button"
          role="radio"
          aria-checked={writable}
          className={writable ? 'is-rw' : undefined}
          disabled={p.busy}
          onClick={() => p.onMode('read_write')}
        >
          <PencilIcon />
          {p.busy ? t('ob.s2.switching') : t('ob.s2.rw')}
        </button>
      </div>
      <button
        type="button"
        className="ob-rmb"
        title={t('ob.s2.remove')}
        aria-label={t('ob.s2.remove')}
        disabled={p.busy}
        onClick={p.onRemove}
      >
        <CloseIcon width={14} height={14} />
      </button>
    </div>
  );
}

// ---------- step 4: health check ----------

/** the page answered for at least one account: the environment opens */
const OPENED = new Set(['ok', 'expired', 'no_login']);

const secs = (ms: number) => {
  const s = Math.round(ms / 1000);
  return s >= 60 ? { m: Math.floor(s / 60), s: s % 60 } : { m: 0, s };
};

function StepHealth(p: {
  calls: OnboardingCalls;
  connectors: ConnectorRow[];
  repos: RepoRow[];
  projects: ProjectRow[];
  onBack: () => void;
  onDone: () => void;
}) {
  const t = useT();
  const { calls } = p;
  const [res, setRes] = useState<HealthCheckResponse | null>(null);
  const [flows, setFlows] = useState<Record<string, FlowStatus>>({});
  const [accounts, setAccounts] = useState<EnvAccountRow[] | null>(null);
  const [readiness, setReadiness] = useState<ProjectReadiness[]>([]);
  const [startError, setStartError] = useState<string | null>(null);
  const [elapsed, setElapsed] = useState(0);
  const started = useRef(false);
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    const c = new AbortController();
    const t0 = Date.now();
    void (async () => {
      try {
        const [r, rds] = await Promise.all([
          calls.healthCheck(),
          Promise.all(p.projects.map((x) => calls.projectReadiness(x.id).catch(() => null))),
        ]);
        setRes(r);
        setReadiness(rds.filter((x): x is ProjectReadiness => !!x));
        await Promise.all(
          r.flows.map(async (f) => {
            const done = await waitFlow(calls, f.flow_id, c.signal);
            if (done) setFlows((x) => ({ ...x, [f.flow_id]: done }));
          }),
        );
        setElapsed(Date.now() - t0);
        // sign-in results were written onto the accounts
        const lists = await Promise.all(
          r.flows.map((f) => calls.envAccounts(f.project_id).catch(() => [])),
        );
        setAccounts(lists.flat());
        // the check flows may have re-probed the repos: read readiness again for what they found
        const rdsAfter = await Promise.all(
          p.projects.map((x) => calls.projectReadiness(x.id).catch(() => null)),
        );
        setReadiness(rdsAfter.filter((x): x is ProjectReadiness => !!x));
      } catch (e) {
        setStartError(errText(e));
      }
    })();
  }, [calls, p.projects]);
  const facts = res?.facts;
  const running = !startError && (!res || res.flows.some((f) => !flows[f.flow_id]));
  const nodeOf = (key: string) =>
    Object.values(flows).flatMap((f) => f.nodes.filter((n) => n.key === key));
  const builds = nodeOf('trial_build');
  const buildFailed = builds.find((n) => n.status === 'failed');
  const loginFailed = nodeOf('env_login').find((n) => n.status === 'failed');
  const flowFailed = Object.values(flows).find((f) => f.status === 'failed');
  // the repo whose build broke and the end of its output (a failed install has no builds)
  const brokenBuild = (
    buildFailed?.output as { builds?: { repo: string; ok: boolean; output_tail: string }[] } | null
  )?.builds?.find((b) => !b.ok);
  const failure =
    startError ??
    (brokenBuild ? t('ob.s4.build_failed', { repo: brokenBuild.repo }) : null) ??
    buildFailed?.error ??
    loginFailed?.error ??
    (flowFailed ? (flowFailed.nodes.find((n) => n.error)?.error ?? t('ob.s4.big.bad')) : null);
  const total = builds.reduce(
    (s, n) =>
      s +
      ((n.output as { builds?: { ms: number }[] } | null)?.builds ?? []).reduce(
        (x, y) => x + y.ms,
        0,
      ),
    0,
  );
  const rwCount =
    facts?.repos.read_write ?? p.repos.filter((r) => r.access_mode === 'read_write').length;
  const roCount =
    facts?.repos.read_only ?? p.repos.filter((r) => r.access_mode === 'read_only').length;
  const conns =
    facts?.connectors ??
    p.connectors.map((c) => ({ name: c.name, enabled: c.status === 'enabled' }));
  const connOk = conns.length > 0 && conns.every((c) => c.enabled);
  const readinessMissing = [
    ...new Set(
      readiness.flatMap((r) => r.items.filter((i) => i.required && !i.ok).map((i) => i.key)),
    ),
  ];
  const envRequired = readiness.some((r) =>
    r.items.some((i) => i.key === 'test_env' && i.required),
  );
  const runnerRequired = readiness.some((r) =>
    r.items.some((i) => i.key === 'release_runner' && i.required),
  );
  const runnerMissing = readinessMissing.includes('release_runner');
  // nothing to run is not a pass: say what step 1 or 2 still needs, aligned with projectReadiness
  const missing = running
    ? null
    : !conns.length
      ? t('ob.s4.missing.connectors')
      : readinessMissing.length
        ? readinessMissing.map((k) => t(`project.readiness.${k}.missing`)).join(' · ')
        : !rwCount
          ? t('project.readiness.code.missing')
          : null;
  const problem = failure ?? missing;
  const state = problem ? 'bad' : running ? 'run' : 'ok';
  const notProbed = facts?.repos.not_probed ?? [];
  const envs = facts?.environments ?? [];
  const accountTotal = envs.reduce((s, e) => s + e.accounts, 0);
  const envName = (id: string) => envs.find((e) => e.id === id)?.name ?? '';
  const loggedIn = (accounts ?? []).filter(
    (a) => a.login.state === 'ok' || a.login.state === 'no_login',
  );
  const opened = envs.filter((e) =>
    (accounts ?? []).some((a) => a.environment_id === e.id && OPENED.has(a.login.state)),
  ).length;
  const troubles = (accounts ?? []).filter(
    (a) => a.login.state === 'failed' || a.login.state === 'expired',
  );
  type Row = { mark: 'ok' | 'warn' | 'off' | 'run'; text: string; side: string; key?: string };
  const rows: Row[] = [
    {
      mark: connOk ? 'ok' : 'warn',
      text: t('ob.s4.c.connectors', { names: conns.map((c) => c.name).join(t('ob.list_sep')) }),
      side: connOk
        ? t('ob.s4.c.connectors.ok')
        : conns.length
          ? t('ob.s4.c.connectors.bad')
          : t('ob.s4.c.connectors.none'),
    },
    {
      mark: !rwCount ? 'off' : buildFailed ? 'warn' : running ? 'run' : 'ok',
      text: t('ob.s4.c.rw', { n: rwCount }),
      side: !rwCount
        ? t('ob.s4.c.rw.none')
        : buildFailed
          ? t('ob.s4.c.rw.failed')
          : running
            ? t('ob.s4.c.rw.running')
            : t('ob.time', secs(total)),
    },
    {
      mark: roCount ? 'ok' : 'off',
      text: t('ob.s4.c.ro', { n: roCount }),
      side: t('ob.s4.c.ro.side'),
    },
    {
      mark: notProbed.length ? 'warn' : 'ok',
      text: t('ob.s4.c.probe'),
      side: notProbed.length
        ? t('ob.s4.c.probe.bad', { n: notProbed.length })
        : t('ob.s4.c.probe.ok'),
    },
    !envs.length
      ? {
          mark: envRequired ? 'warn' : 'ok',
          text: envRequired
            ? t('project.readiness.test_env.missing')
            : t('project.readiness.test_env.optional'),
          side: envRequired ? t('ob.s4.c.envs.none') : t('set.env.optional'),
        }
      : !accountTotal
        ? {
            mark: 'off',
            text: t('ob.s4.c.envs.no_accounts', { n: envs.length }),
            side: t('ob.s4.c.envs.none'),
          }
        : running || !accounts
          ? {
              mark: 'run',
              text: t('ob.s4.c.envs.trying', { e: envs.length, a: accountTotal }),
              side: t('ob.s4.c.rw.running'),
            }
          : {
              mark: loginFailed ? 'warn' : loggedIn.length ? 'ok' : 'warn',
              text: t('ob.s4.c.envs.done', { e: opened, a: loggedIn.length }),
              side: [...new Set(envs.map((e) => t(`ob.tier.${e.tier}`)))].join(' / '),
            },
    ...(runnerRequired
      ? [
          {
            key: 'release_runner',
            mark: runnerMissing ? ('warn' as const) : ('ok' as const),
            text: t(
              runnerMissing
                ? 'project.readiness.release_runner.missing'
                : 'project.readiness.release_runner.ok',
            ),
            side: t(runnerMissing ? 'set.runner.go' : 'ob.s4.c.connectors.ok'),
          },
        ]
      : []),
    ...troubles.map((a): Row => ({
      key: a.id,
      mark: 'warn',
      text: t(`ob.s4.c.account.${a.login.state}`, {
        env: envName(a.environment_id),
        role: a.role_name,
        type: a.credential_type === 'cookie' ? t('ob.cred.cookie') : t('ob.cred.password'),
      }),
      side: t('ob.s4.c.account.side'),
    })),
    { mark: 'off', text: t('ob.s4.c.plugins'), side: t('ob.s4.c.plugins.side') },
  ];
  const targets = res?.flows.map((f) => f.project_id) ?? [];
  return (
    <>
      <div className="ob-fb">
        <div className="row g10">
          <div className="grow">
            <div className="ob-eyebrow">{t('ob.s4.eyebrow')}</div>
            <div className="ob-h1">{t(`ob.s4.h1.${state}`)}</div>
            <div className="f13 t2" style={{ marginTop: 5 }}>
              {t('ob.s4.lead')}
            </div>
          </div>
          <AskAiChip label={t('ob.s4.ask')} />
        </div>
        <div className={`ob-big${state === 'ok' ? '' : ` is-${state}`}`} style={{ marginTop: 18 }}>
          <span
            className={`ob-ck ${state === 'ok' ? 'is-ok' : state === 'bad' ? 'is-warn' : 'is-run'}`}
            style={{ width: 44, height: 44 }}
          >
            {state === 'ok' ? (
              <CheckIcon width={22} height={22} />
            ) : state === 'bad' ? (
              <AlertIcon width={22} height={22} />
            ) : (
              <span className="cc-spinner" />
            )}
          </span>
          <div className="grow" style={{ minWidth: 0 }}>
            <div className="f16 w7">{t(`ob.s4.big.${state}`)}</div>
            <div
              className="f13 t2"
              style={{ marginTop: 3, whiteSpace: 'pre-wrap', wordBreak: 'break-all' }}
            >
              {problem ??
                (state === 'ok'
                  ? t('ob.s4.big.ok.sub', secs(elapsed))
                  : t('ob.s4.big.run.sub', { n: targets.length || p.projects.length }))}
            </div>
            {brokenBuild?.output_tail ? (
              <details className="f12 t2" style={{ marginTop: 8 }}>
                <summary style={{ cursor: 'pointer' }}>{t('ob.s4.build_log')}</summary>
                <pre
                  className="cc-code-block"
                  style={{
                    display: 'block',
                    marginTop: 6,
                    whiteSpace: 'pre-wrap',
                    wordBreak: 'break-all',
                  }}
                >
                  {brokenBuild.output_tail.trim().split('\n').slice(-12).join('\n')}
                </pre>
              </details>
            ) : null}
          </div>
        </div>
        <div className="row g12" style={{ marginTop: 14, alignItems: 'flex-start' }}>
          <div className="ob-obx grow" style={{ padding: '6px 16px' }}>
            {rows.map((r) => (
              <div key={r.key ?? r.text} className="ob-chk">
                <span className={`ob-ck is-${r.mark}`}>
                  {r.mark === 'ok' ? (
                    <CheckIcon width={12} height={12} />
                  ) : r.mark === 'warn' ? (
                    <AlertIcon />
                  ) : r.mark === 'run' ? (
                    <span className="cc-spinner cc-spinner-sm" />
                  ) : (
                    <MinusIcon />
                  )}
                </span>
                <span className="grow">{r.text}</span>
                <span
                  className="f12"
                  style={{ color: r.mark === 'warn' ? 'var(--ink-orange)' : 'var(--text-3)' }}
                >
                  {r.side}
                </span>
              </div>
            ))}
          </div>
          <div className="ob-obx" style={{ width: 276, flex: 'none' }}>
            <div className="f13 w7">{t('ob.s4.after.title')}</div>
            <div className="f12 t2" style={{ marginTop: 6, lineHeight: 1.6 }}>
              {t('ob.s4.after.body')}
            </div>
            <div className="col g6" style={{ marginTop: 10 }}>
              {p.projects
                .filter((x) => targets.includes(x.id))
                .map((x) => (
                  <div key={x.id} className="ob-tk">
                    <ForkIcon />
                    <span className="grow ell">{x.name}</span>
                  </div>
                ))}
            </div>
            <div
              className="f12 t3"
              style={{
                marginTop: 12,
                paddingTop: 10,
                borderTop: '1px solid var(--hair)',
                lineHeight: 1.55,
              }}
            >
              {t('ob.s4.after.more')}
            </div>
          </div>
        </div>
      </div>
      <Footer>
        <BackButton onClick={p.onBack} />
        <span className="grow" />
        <span className="f13 t3" style={{ marginRight: 6 }}>
          {t('ob.s4.hint')}
        </span>
        <button type="button" className="ob-bigb ob-pri" onClick={p.onDone}>
          {t('ob.s4.start')}
          <ChevronRightIcon />
        </button>
      </Footer>
    </>
  );
}
