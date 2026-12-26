// 设置 → 项目 (P6d; design PC-设置, 01 §10): the left menu of 8 fixed items, the projects with how ready
// each is, and one project's settings as rows — current value, state, and where to change it. The rows
// read the same data as the first-run wizard: 「改」 reopens the wizard at that step; MR 审核人 and 发布配置
// open the release drawer here.
import type {
  ConnectorRow,
  EnvAccountRow,
  EnvironmentRow,
  EvidenceRetentionView,
  PluginInfo,
  ProjectNoOwnerPolicyView,
  ProjectReadiness,
  ProjectRow,
  ReleaseSettingsView,
  RepoRow,
  WorkflowTemplateView,
  LogSourceList,
} from '@cloudcraft/core-protocol';
import {
  BellIcon,
  CheckIcon,
  CloseIcon,
  InboxIcon,
  KeyIcon,
  LayersIcon,
  LinkIcon,
  RefreshIcon,
  ScrollArea,
  ServerIcon,
  SparkleOutlineIcon,
  UsersIcon,
  WarnIcon,
  useT,
  type Translate,
} from '@cloudcraft/ui-kit';
import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import {
  POLICY_DEFAULTS,
  ReleaseConfigDrawer,
  policyLabel,
  type SettingsCalls,
} from './release-config.tsx';
import { CodeSourceDrawer } from './code-source.tsx';
import { EvidenceRetentionDrawer } from './evidence-retention.tsx';
import { ProjectNoOwnerDrawer } from './project-no-owner.tsx';
import type { IntakeCalls } from './intake-parts.tsx';
import { ServerLogsDrawer } from './server-logs.tsx';
import { UndoBar, useOpLog } from './oplog.tsx';
import { Dialog } from './review-dialogs.tsx';

/** Wizard steps the rows reopen: 0 connectors, 1 repositories and build, 2 environments and accounts,
 * 3 the Bot's check. */
export type WizardStep = 0 | 1 | 2 | 3;

const NAV = [
  ['ai', SparkleOutlineIcon],
  ['executors', ServerIcon],
  ['connectors', LinkIcon],
  ['projects', LayersIcon],
  ['sources', InboxIcon],
  ['members', UsersIcon],
  ['accounts', KeyIcon],
  ['notify', BellIcon],
] as const;

interface ProjectFacts {
  repos: RepoRow[];
  envs: EnvironmentRow[];
}

export function SettingsProjects(p: {
  calls: SettingsCalls;
  initialProject?: string;
  onOpenWizard: (step: WizardStep, projectId: string | null) => void;
  /** opens 流程模板 for the project (P8c) */
  onOpenWorkflow?: (projectId: string, projectName: string) => void;
  /** opens 设置 → 执行器 when release_runner is missing */
  onOpenExecutors?: () => void;
  /** opens a blocking ticket from the delete-project busy warning */
  onOpenTicket?: (ticketId: string) => void;
  /** opens 插件市场 (代码来源 → 去插件市场) */
  onMarket?: () => void;
  nav?: SettingsNav;
}) {
  const t = useT();
  const { calls } = p;
  const [projects, setProjects] = useState<ProjectRow[] | null>(null);
  const [repos, setRepos] = useState<RepoRow[]>([]);
  const [connectors, setConnectors] = useState<ConnectorRow[]>([]);
  const [plugins, setPlugins] = useState<PluginInfo[]>([]);
  const [members, setMembers] = useState<{ id: string; name: string }[]>([]);
  const [envs, setEnvs] = useState<Record<string, EnvironmentRow[]>>({});
  const [readiness, setReadiness] = useState<Record<string, ProjectReadiness>>({});
  const [selected, setSelected] = useState<string | null>(p.initialProject ?? null);
  const [accounts, setAccounts] = useState<EnvAccountRow[] | null>(null);
  const [release, setRelease] = useState<ReleaseSettingsView | null>(null);
  const [flow, setFlow] = useState<WorkflowTemplateView | null>(null);
  const [drawer, setDrawer] = useState(false);
  const [codeDrawer, setCodeDrawer] = useState(false);
  const [keep, setKeep] = useState<EvidenceRetentionView | null>(null);
  const [keepDrawer, setKeepDrawer] = useState(false);
  const [logs, setLogs] = useState<LogSourceList | null>(null);
  const [logsFailed, setLogsFailed] = useState(false);
  const [logsDrawer, setLogsDrawer] = useState(false);
  const [noOwner, setNoOwner] = useState<ProjectNoOwnerPolicyView | null>(null);
  const [noOwnerDrawer, setNoOwnerDrawer] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const [deleting, setDeleting] = useState<ProjectRow | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** bumped after a restore from 操作记录 */
  const [reloads, setReloads] = useState(0);
  /** a repository or project just removed: 5 seconds to undo */
  const [undo, setUndo] = useState<{
    kind: 'repo' | 'project';
    eventId: string;
    label: string;
  } | null>(null);

  useEffect(() => {
    void Promise.all([
      calls.projects(),
      calls.repos(),
      calls.connectors(),
      calls.plugins(),
      calls.members(),
    ]).then(
      async ([ps, rs, cs, pl, ms]) => {
        const e: Record<string, EnvironmentRow[]> = {};
        const rd: Record<string, ProjectReadiness> = {};
        await Promise.all(
          ps.map(async (x) => {
            const [envList, ready] = await Promise.all([
              calls.environments(x.id),
              calls.projectReadiness(x.id).catch(() => null),
            ]);
            e[x.id] = envList;
            if (ready) rd[x.id] = ready;
          }),
        );
        setRepos(rs);
        setConnectors(cs);
        setPlugins(pl);
        setMembers(ms);
        setEnvs(e);
        setReadiness(rd);
        setProjects(ps);
      },
      (e: Error) => setError(e.message),
    );
  }, [calls, reloads]);
  useEffect(() => {
    if (projects && (!selected || !projects.some((x) => x.id === selected)))
      setSelected(projects[0]?.id ?? null);
  }, [projects, selected]);
  const loadRelease = useCallback(
    (id: string) => calls.releaseSettings(id).then(setRelease),
    [calls],
  );
  useEffect(() => {
    setAccounts(null);
    setRelease(null);
    setFlow(null);
    setKeep(null);
    setNoOwner(null);
    setLogs(null);
    setLogsFailed(false);
    if (!selected) return;
    calls.envAccounts(selected).then(setAccounts, () => setAccounts([]));
    calls.workflow(selected).then(setFlow, () => setFlow(null));
    calls.evidenceRetention(selected).then(setKeep, () => setKeep(null));
    calls.noOwnerPolicy(selected).then(setNoOwner, () => setNoOwner(null));
    calls.logSources(selected).then(setLogs, () => setLogsFailed(true));
    loadRelease(selected).catch((e: Error) => setError(e.message));
  }, [calls, selected, loadRelease, reloads]);

  const factsOf = (id: string): ProjectFacts => ({
    repos: repos.filter((r) => r.project_id === id),
    envs: envs[id] ?? [],
  });
  const project = projects?.find((x) => x.id === selected);
  const opLog = useOpLog({
    calls,
    projects: projects ?? [],
    projectId: project?.id,
    onRestored: () => setReloads((n) => n + 1),
  });
  const names = useMemo(() => Object.fromEntries(members.map((m) => [m.id, m.name])), [members]);
  const connName = (id: string | null) => connectors.find((c) => c.id === id)?.name ?? '';
  const wizard = (step: WizardStep) => p.onOpenWizard(step, selected);

  const left = (
    <SettingsLeft nav={p.nav ?? { active: 'projects' }}>
      {projects?.length ? (
        <>
          <div className="set-g10h">{t('set.projects')}</div>
          <ScrollArea style={{ flex: 1, minHeight: 0 }}>
            <div className="set-snav">
              {projects.map((x) => {
                const f = factsOf(x.id);
                const r = readiness[x.id];
                const missCount = r ? r.items.filter((i) => i.required && !i.ok).length : 0;
                const [c, label] =
                  !f.repos.length && !f.envs.length && (!r || missCount > 0)
                    ? ['text-3', t('set.pj.none')]
                    : missCount
                      ? ['orange', t('set.pj.missing', { n: missCount })]
                      : ['green', t('set.pj.ready')];
                return (
                  <button
                    key={x.id}
                    type="button"
                    className={`set-sn set-pj${x.id === selected ? ' is-sel' : ''}`}
                    onClick={() => setSelected(x.id)}
                  >
                    <span className="set-pdt" style={{ background: `var(--${c})` }} />
                    <span className="ell">{x.name}</span>
                    <em style={{ color: c === 'text-3' ? 'var(--text-3)' : `var(--ink-${c})` }}>
                      {label}
                    </em>
                  </button>
                );
              })}
            </div>
          </ScrollArea>
        </>
      ) : null}
    </SettingsLeft>
  );

  if (!projects || !project)
    return (
      <>
        {left}
        <main className="glass panel col grow wb-main wb-empty">
          {error ? (
            <div className="ob-err">{error}</div>
          ) : projects ? (
            <>
              <div className="f15 w7">{t('set.empty')}</div>
              <div className="row g8" style={{ marginTop: 12 }}>
                <button
                  type="button"
                  className="cc-btn cc-btn-sm cc-btn-pri"
                  onClick={() => p.onOpenWizard(0, null)}
                >
                  {t('set.empty.go')}
                </button>
                {opLog.button}
              </div>
            </>
          ) : (
            <div className="f13 t3">{t('set.loading')}</div>
          )}
        </main>
        {opLog.drawer}
      </>
    );

  const facts = factsOf(project.id);
  const ready = readiness[project.id];
  const itemOf = (k: 'code' | 'build' | 'test_env' | 'release_runner') =>
    ready?.items.find((i) => i.key === k);
  const codeItem = itemOf('code');
  const buildItem = itemOf('build');
  const testEnvItem = itemOf('test_env');
  const runnerItem = itemOf('release_runner');
  const reqItems = ready ? ready.items.filter((i) => i.required) : [];
  const missingItems = reqItems.filter((i) => !i.ok);
  const totalReq = Math.max(1, reqItems.length);
  const okReq = reqItems.length - missingItems.length;
  const missing = missingItems.length;
  const missCode = codeItem ? codeItem.required && !codeItem.ok : false;
  const missBuild = buildItem ? buildItem.required && !buildItem.ok : false;
  const missEnv = testEnvItem ? testEnvItem.required && !testEnvItem.ok : false;
  const envOptional = testEnvItem ? !testEnvItem.required : false;
  const rw = facts.repos.filter((r) => r.access_mode === 'read_write');
  const ro = facts.repos.filter((r) => r.access_mode === 'read_only');
  const ticketSources = connectors.filter(
    (c) => c.category === 'ticket_source' && c.status === 'enabled',
  );
  const okAccounts = (accounts ?? []).filter((a) => a.login.state === 'ok').length;
  const relItems = release?.items ?? [];
  const relTodo = relItems.filter((x) => x.release_missing).length;
  // what the project's workflow releases to: merging to main alone needs no release settings
  const stages = release?.stages ?? { test: true, production: true };
  const releases = stages.test || stages.production;
  const firstRc = relItems.find((x) => x.config);
  const mrTest = relItems[0]?.policies.test_reviewers ?? POLICY_DEFAULTS.test_reviewers;
  const mrMain = relItems[0]?.policies.main_reviewers ?? POLICY_DEFAULTS.main_reviewers;
  // each repository's MRs have its own reviewers
  const mrVaried = relItems.some(
    (x) =>
      JSON.stringify([stages.test && x.policies.test_reviewers, x.policies.main_reviewers]) !==
      JSON.stringify([stages.test && mrTest, mrMain]),
  );
  const mrDefault =
    !mrVaried &&
    (!stages.test || mrTest.type === POLICY_DEFAULTS.test_reviewers.type) &&
    mrMain.type === POLICY_DEFAULTS.main_reviewers.type;
  const canManage = release?.can_manage ?? false;

  const repoList = (rs: RepoRow[]) =>
    rs.map((r, i) => (
      <span key={r.id}>
        {i ? t('ob.list_sep') : ''}
        <span className="mono">{r.path.split('/').pop()}</span>
        {r.connector_id ? t('set.repo.via', { name: connName(r.connector_id) }) : ''}
      </span>
    ));
  const done = (text: string, onEdit?: () => void) => (
    <>
      <span className="f12 t3">{text}</span>
      {onEdit && canManage ? (
        <button type="button" className="ob-lnk f12" style={{ marginLeft: 12 }} onClick={onEdit}>
          {t('set.edit')}
        </button>
      ) : null}
    </>
  );
  const todo = (text: string, onClick: () => void, primary = true) =>
    canManage ? (
      <button
        type="button"
        className={`cc-btn cc-btn-sm ${primary ? 'cc-btn-pri' : 'cc-btn-sec'}`}
        onClick={onClick}
      >
        {text}
      </button>
    ) : null;

  return (
    <>
      {left}
      <main className="glass panel col grow wb-main">
        <header className="wb-head row g10">
          <div className="col grow">
            <h1>{t('set.head', { name: project.name })}</h1>
            <div className="f12 t3" style={{ marginTop: 2 }}>
              {t(
                !release
                  ? 'set.head.sub.loading'
                  : canManage
                    ? 'set.head.sub.manage'
                    : 'set.head.sub.view',
              )}
            </div>
          </div>
          {opLog.button}
          {canManage ? (
            <span style={{ position: 'relative' }}>
              <button
                type="button"
                className="cc-btn cc-btn-sm cc-btn-sec"
                aria-label={t('project.delete.more')}
                aria-expanded={moreOpen}
                style={{ padding: '0 10px', fontWeight: 700, letterSpacing: 1 }}
                onClick={() => setMoreOpen((v) => !v)}
              >
                ···
              </button>
              {moreOpen ? (
                <>
                  <div className="ik-popscrim" onClick={() => setMoreOpen(false)} />
                  <div className="cc-menu ik-pop" style={{ right: 0, left: 'auto', minWidth: 140 }}>
                    <button
                      type="button"
                      className="cc-menu-item"
                      style={{ color: 'var(--ink-red)' }}
                      onClick={() => {
                        setMoreOpen(false);
                        setDeleting(project);
                      }}
                    >
                      {t('project.delete.menu')}
                    </button>
                  </div>
                </>
              ) : null}
            </span>
          ) : null}
        </header>
        <ScrollArea style={{ flex: 1, minHeight: 0 }}>
          <div className="col g8 set-body">
            <div className={`set-sum${missing ? '' : ' is-ok'}`}>
              <div className="set-ring">
                <svg width="58" height="58" viewBox="0 0 58 58" aria-hidden="true">
                  <circle cx="29" cy="29" r="24" fill="none" stroke="var(--fill)" strokeWidth="7" />
                  <circle
                    cx="29"
                    cy="29"
                    r="24"
                    fill="none"
                    stroke={missing ? 'var(--orange)' : 'var(--green)'}
                    strokeWidth="7"
                    strokeLinecap="round"
                    strokeDasharray={`${((150.8 * okReq) / totalReq).toFixed(1)} 150.8`}
                    transform="rotate(-90 29 29)"
                  />
                </svg>
                <b>
                  {okReq}/{totalReq}
                </b>
              </div>
              <div className="grow">
                <div className="f16 w7">
                  {missing
                    ? t('set.sum.missing', { n: missing, name: project.name })
                    : t('set.sum.ready')}
                </div>
                <div className="f13 t2" style={{ marginTop: 4 }}>
                  {missing
                    ? missingItems.map((i) => t(`project.readiness.${i.key}.missing`)).join(' · ')
                    : t('set.sum.ready.sub', { name: project.name })}
                </div>
              </div>
              {canManage ? (
                <button type="button" className="cc-btn cc-btn-sec" onClick={() => wizard(3)}>
                  <RefreshIcon width={14} height={14} />
                  {t('set.recheck')}
                </button>
              ) : null}
            </div>

            <Group title={t('set.g.code')} sub={t('set.g.code.sub')}>
              <Row
                st={missCode ? 'no' : 'ok'}
                title={t('set.repo.title')}
                who={t('set.who.pm')}
                detail={
                  missCode ? (
                    t('project.readiness.code.missing')
                  ) : (
                    <>
                      {t('set.repo.rw')}
                      {repoList(rw)}
                      {ro.length ? (
                        <>
                          {' · '}
                          {t('set.repo.ro')}
                          {repoList(ro)}
                        </>
                      ) : null}
                    </>
                  )
                }
                right={
                  missCode
                    ? todo(t('set.repo.add'), () => wizard(1))
                    : done(t('set.repo.right', { n: facts.repos.length }), () =>
                        setCodeDrawer(true),
                      )
                }
              />
              <Row
                st={missBuild ? 'no' : 'ok'}
                title={t('set.build.title')}
                who={t('set.who.ai')}
                detail={
                  missBuild && !rw.some((r) => r.settings?.build_command) ? (
                    t('project.readiness.build.missing')
                  ) : (
                    <span className="mono">
                      {[
                        ...new Set(
                          rw.map((r) => r.settings?.build_command?.trim()).filter(Boolean),
                        ),
                      ].join(' · ')}
                    </span>
                  )
                }
                right={
                  missBuild
                    ? todo(t('set.build.fill'), () => wizard(1))
                    : done(
                        rw.some((r) => r.probe.state === 'pending')
                          ? t('set.build.probing')
                          : t('set.build.right'),
                        () => wizard(1),
                      )
                }
              />
              <Row
                st="ok"
                title={t('set.mr.title')}
                who={mrDefault ? t('set.who.default') : t('set.who.pm')}
                detail={
                  mrVaried
                    ? t('set.mr.varied')
                    : t(stages.test ? 'set.mr.detail' : 'set.mr.detail_main', {
                        ...(stages.test
                          ? { test: policyLabel(t, mrTest, names, 'test_reviewers') }
                          : {}),
                        main: policyLabel(t, mrMain, names, 'main_reviewers'),
                      })
                }
                right={done(t('set.mr.right'), relItems.length ? () => setDrawer(true) : undefined)}
              />
            </Group>

            <Group title={t('set.g.verify')} sub={t('set.g.verify.sub')}>
              <Row
                st={missEnv ? 'no' : 'ok'}
                title={t('set.env.title')}
                tag={envOptional ? t('set.optional') : undefined}
                who={t('set.who.pm')}
                detail={
                  missEnv ? (
                    t('project.readiness.test_env.missing')
                  ) : !facts.envs.length && testEnvItem ? (
                    t(testEnvItem.hint_code)
                  ) : (
                    <>
                      {facts.envs.map((e, i) => (
                        <span key={e.id}>
                          {i ? ' · ' : ''}
                          {e.name} <span className="mono">{strip(e.entry_url)}</span>
                        </span>
                      ))}
                    </>
                  )
                }
                right={
                  missEnv
                    ? todo(t('set.env.add'), () => wizard(2))
                    : done(
                        facts.envs.length
                          ? t('set.env.right', { n: facts.envs.length })
                          : t('set.env.optional'),
                        () => wizard(2),
                      )
                }
              />
              <Row
                st={okAccounts ? 'ok' : 'wn'}
                title={t('set.acc.title')}
                who={t('set.who.pm')}
                detail={
                  accounts === null
                    ? ''
                    : okAccounts
                      ? t('set.acc.detail', { n: okAccounts })
                      : accounts.length
                        ? t('set.acc.unchecked', { n: accounts.length })
                        : t('set.acc.none')
                }
                right={
                  okAccounts
                    ? done(t('set.acc.right', { n: accounts!.length }), () => wizard(2))
                    : todo(t('set.acc.fill'), () => wizard(2))
                }
              />
              <Row
                st="ok"
                title={t('logs.title')}
                tag={t('set.optional')}
                who={t('set.who.pm')}
                detail={logs ? logsDetail(logs, t) : logsFailed ? t('logs.row.failed') : ''}
                right={
                  logs || logsFailed ? (
                    <>
                      <span className="f12 t3">
                        {!logs
                          ? ''
                          : logs.items.length
                            ? t('logs.row.right', { n: logsOn(logs).length })
                            : t('logs.row.right_none')}
                      </span>
                      <button
                        type="button"
                        className="ob-lnk f12"
                        style={{ marginLeft: 12 }}
                        onClick={() => setLogsDrawer(true)}
                      >
                        {t(!logs ? 'logs.again' : logs.can_manage ? 'set.edit' : 'logs.view')}
                      </button>
                    </>
                  ) : null
                }
              />
            </Group>

            <Group title={t('set.g.deliver')}>
              {runnerItem?.required ? (
                <Row
                  st={runnerItem.ok ? 'ok' : 'no'}
                  title={t('set.runner.title')}
                  who={t('set.who.admin')}
                  detail={t(runnerItem.hint_code)}
                  right={
                    runnerItem.ok
                      ? done(t('set.runner.manage'), p.onOpenExecutors)
                      : p.onOpenExecutors
                        ? todo(t('set.runner.go'), p.onOpenExecutors)
                        : null
                  }
                />
              ) : null}
              <Row
                st={ticketSources.length ? 'ok' : 'wn'}
                title={t('set.src.title')}
                who={t('set.who.admin')}
                detail={
                  ticketSources.length
                    ? ticketSources.map((c) => c.name).join(' · ')
                    : t('set.src.none')
                }
                right={
                  ticketSources.length
                    ? done(t('set.src.right', { n: ticketSources.length }), () => wizard(0))
                    : todo(t('set.repo.add'), () => wizard(0), false)
                }
              />
              <Row
                st="ok"
                title={t('set.flow.title')}
                who={t('set.who.pm')}
                detail={
                  flow ? t('set.flow.detail', { name: flow.name, n: flow.graph.nodes.length }) : ''
                }
                right={
                  flow ? (
                    <>
                      <span className="f12 t3">
                        {t('set.flow.right', { n: flow.current.version_no })}
                      </span>
                      {p.onOpenWorkflow && project ? (
                        <button
                          type="button"
                          className="ob-lnk f12"
                          style={{ marginLeft: 12 }}
                          onClick={() => p.onOpenWorkflow!(project.id, project.name)}
                        >
                          {t(flow.can_edit ? 'set.edit' : 'set.flow.view')}
                        </button>
                      ) : null}
                    </>
                  ) : null
                }
              />
              <Row
                st={release && relItems.length && !relTodo ? 'ok' : 'wn'}
                title={t('set.rel.title')}
                tag={t('set.only_release')}
                who={t('set.who.pm')}
                detail={
                  !release
                    ? ''
                    : !releases
                      ? t('set.rel.merge_only')
                      : relItems.length && !relTodo && firstRc?.config
                        ? t(stages.test ? 'set.rel.detail' : 'set.rel.detail_prod', {
                            target: connName(firstRc.config.provider_connector_id),
                            ...(stages.test ? { branch: firstRc.test_branch ?? '—' } : {}),
                          })
                        : relTodo && relTodo < relItems.length
                          ? t('set.rel.partial', { n: relTodo })
                          : t('set.rel.none')
                }
                right={
                  !relItems.length
                    ? null
                    : relTodo
                      ? todo(t('set.rel.go'), () => setDrawer(true), false)
                      : done(t(releases ? 'set.rel.right' : 'set.rel.right_none'), () =>
                          setDrawer(true),
                        )
                }
              />
              <Row
                st="ok"
                title={t('set.keep.title')}
                tag={t('set.optional')}
                who={t('set.who.pm')}
                detail={
                  !keep
                    ? ''
                    : keep.purge
                      ? t(`set.keep.on.${keep.keep_from}`, { n: keep.keep_days })
                      : t('set.keep.off')
                }
                right={
                  keep
                    ? done(
                        keep.purge
                          ? t('set.keep.right.on', { n: keep.keep_days })
                          : t('set.keep.right.off'),
                        () => setKeepDrawer(true),
                      )
                    : null
                }
              />
              <Row
                st="ok"
                title={t('set.no_owner.title')}
                tag={t('set.optional')}
                who={t('set.who.pm')}
                detail={
                  !noOwner
                    ? ''
                    : noOwner.policy === 'fallback' && noOwner.fallback_owner_name
                      ? t('set.no_owner.detail_fallback', { name: noOwner.fallback_owner_name })
                      : t(`set.no_owner.detail_${noOwner.policy === 'auto' ? 'auto' : 'wait'}`)
                }
                right={
                  noOwner
                    ? done(
                        noOwner.policy === 'fallback' && noOwner.fallback_owner_name
                          ? t('set.no_owner.right_fallback', { name: noOwner.fallback_owner_name })
                          : t(`set.no_owner.right_${noOwner.policy === 'auto' ? 'auto' : 'wait'}`),
                        () => setNoOwnerDrawer(true),
                      )
                    : null
                }
              />
            </Group>
          </div>
        </ScrollArea>
        {undo ? (
          <UndoBar
            key={undo.eventId}
            calls={calls}
            eventId={undo.eventId}
            pre={t(undo.kind === 'project' ? 'ol.undo.pre_project' : 'ol.undo.pre_repo')}
            what={undo.kind === 'repo' ? <span className="mono">{undo.label}</span> : undo.label}
            onDone={(undone) => {
              setUndo(null);
              if (undone) setReloads((n) => n + 1);
            }}
          />
        ) : null}
      </main>
      {opLog.drawer}
      {deleting ? (
        <DeleteProjectDialog
          project={deleting}
          onClose={() => setDeleting(null)}
          onOpenTicket={(id) => {
            setDeleting(null);
            p.onOpenTicket?.(id);
          }}
          onConfirm={async () => {
            const res = await calls.deleteProject(deleting.id, deleting.rev);
            const name = deleting.name;
            setDeleting(null);
            setUndo({ kind: 'project', eventId: res.event_id, label: name });
            setReloads((n) => n + 1);
          }}
        />
      ) : null}
      {codeDrawer && facts.repos.length ? (
        <CodeSourceDrawer
          calls={calls}
          projectName={project.name}
          repos={facts.repos}
          connectors={connectors}
          onClose={() => setCodeDrawer(false)}
          onSaved={() => {
            setCodeDrawer(false);
            setReloads((n) => n + 1);
          }}
          onRemoved={(r, eventId) => {
            setCodeDrawer(false);
            setUndo({ kind: 'repo', eventId, label: r.path });
            setReloads((n) => n + 1);
          }}
          onMarket={p.onMarket}
        />
      ) : null}
      {keepDrawer && keep ? (
        <EvidenceRetentionDrawer
          calls={calls}
          projectId={project.id}
          projectName={project.name}
          settings={keep}
          onClose={() => setKeepDrawer(false)}
          onSaved={(v) => {
            setKeep(v);
            setKeepDrawer(false);
          }}
        />
      ) : null}
      {logsDrawer ? (
        <ServerLogsDrawer
          calls={calls}
          projectId={project.id}
          projectName={project.name}
          environments={facts.envs}
          data={logs}
          onData={setLogs}
          onClose={() => setLogsDrawer(false)}
          onMarket={p.onMarket}
        />
      ) : null}
      {noOwnerDrawer && noOwner ? (
        <ProjectNoOwnerDrawer
          calls={calls}
          projectId={project.id}
          projectName={project.name}
          value={noOwner}
          members={members}
          onClose={() => setNoOwnerDrawer(false)}
          onSaved={(v) => {
            setNoOwner(v);
            setNoOwnerDrawer(false);
          }}
        />
      ) : null}
      {drawer && release ? (
        <ReleaseConfigDrawer
          calls={calls}
          projectId={project.id}
          projectName={project.name}
          settings={release}
          environments={facts.envs}
          plugins={plugins}
          connectors={connectors}
          members={members}
          onClose={() => setDrawer(false)}
          onSaved={() => {
            setDrawer(false);
            void loadRelease(project.id);
          }}
          onConnectorAdded={(c) => setConnectors((cs) => [...cs, c])}
          onManageEnvs={() => {
            setDrawer(false);
            wizard(2);
          }}
        />
      ) : null}
    </>
  );
}

/** The settings pages, one per item of the fixed left menu (01 §10). */
export type SettingsSection = (typeof NAV)[number][0];

export interface SettingsNav {
  active: SettingsSection;
  onNav?: (k: SettingsSection) => void;
  /** how many executors, connectors and projects there are; a number the caller may not see is left out */
  counts?: () => Promise<Partial<Record<SettingsSection, number>>>;
  /** for the badges of 来源采集 (a source in trouble) and 成员与身份 (reports lacking a fixer) */
  intake?: IntakeCalls;
  /** changes when a page resolved something, so the badges are read again */
  version?: number;
}

/** The fixed left menu of the settings pages; children go under it (the projects list). */
export function SettingsLeft(p: { nav: SettingsNav; children?: ReactNode }) {
  const t = useT();
  const { intake, version, counts } = p.nav;
  const [numbers, setNumbers] = useState<Partial<Record<SettingsSection, number>>>({});
  useEffect(() => {
    let live = true;
    counts?.().then(
      (n) => live && setNumbers(n),
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [counts, version]);
  const [alert, setAlert] = useState(false);
  const [issues, setIssues] = useState(0);
  useEffect(() => {
    if (!intake) return;
    intake.sources().then(
      (xs) => setAlert(xs.some((x) => x.stale || x.auth_failed || x.last_run?.ok === false)),
      () => setAlert(false),
    );
    intake.issues().then(
      (xs) => setIssues(xs.filter((x) => x.status === 'open').length),
      () => setIssues(0),
    );
  }, [intake, version]);
  const badge = (k: SettingsSection): ReactNode =>
    k === 'sources' && alert ? (
      <em style={p.nav.active === k ? undefined : { color: 'var(--ink-orange)' }}>
        {t('set.badge.alert')}
      </em>
    ) : (
      <em>{k === 'members' ? issues || '' : numbers[k] || ''}</em>
    );
  return (
    <section className="glass panel set-left">
      <div className="row set-left-h">
        <span className="f18 w7">{t('set.title')}</span>
      </div>
      {NAV.map(([k, Icon]) => {
        const open = k === p.nav.active || !!p.nav.onNav;
        return (
          <button
            key={k}
            type="button"
            className={`set-sn set-nb${k === p.nav.active ? ' is-on' : ''}`}
            disabled={!open}
            aria-current={k === p.nav.active ? 'page' : undefined}
            onClick={() => k !== p.nav.active && p.nav.onNav?.(k)}
          >
            <span className={`set-si is-${k}`}>
              <Icon width={14} height={14} strokeWidth={2} />
            </span>
            {t(`set.nav.${k}`)}
            {badge(k)}
          </button>
        );
      })}
      {p.children}
    </section>
  );
}

const strip = (url: string) => url.replace(/^https?:\/\//, '').replace(/\/$/, '');

function Group(p: { title: string; sub?: string; children: ReactNode }) {
  return (
    <div className="set-card">
      <div className="row g8 set-card-h">
        <span className="wb-sec" style={{ fontSize: 14 }}>
          {p.title}
        </span>
        {p.sub ? <span className="f12 t3">{p.sub}</span> : null}
      </div>
      {p.children}
    </div>
  );
}

const logsOn = (d: LogSourceList) => d.items.filter((r) => r.enabled);
/** 打开了 2 份，正式环境的没打开 */
function logsDetail(d: LogSourceList, t: Translate) {
  if (!d.items.length) return t('logs.row.none');
  const n = logsOn(d).length;
  if (!n) return t('logs.row.all_off', { n: d.items.length });
  const prod = d.items.filter((r) => r.env_tier === 'production');
  return t(prod.length && !prod.some((r) => r.enabled) ? 'logs.row.on_no_prod' : 'logs.row.on', {
    n,
  });
}

function Row(p: {
  st: 'ok' | 'no' | 'wn';
  title: string;
  tag?: string;
  who: string;
  detail: ReactNode;
  right: ReactNode;
}) {
  return (
    <div className="set-pq">
      <span className={`set-ck is-${p.st}`}>
        {p.st === 'ok' ? (
          <CheckIcon width={12} height={12} strokeWidth={3.2} />
        ) : p.st === 'no' ? (
          <CloseIcon width={12} height={12} strokeWidth={3.2} />
        ) : (
          '!'
        )}
      </span>
      <div className="grow" style={{ minWidth: 0 }}>
        <div className="row g6">
          <span className="f14 w6">{p.title}</span>
          {p.tag ? (
            <span className="cc-tag cc-tag-n" style={{ marginLeft: 6 }}>
              {p.tag}
            </span>
          ) : null}
          <span className="f12 t3" style={{ marginLeft: 4 }}>
            {p.who}
          </span>
        </div>
        <div className="f12 t2 ell" style={{ marginTop: 3 }}>
          {p.detail}
        </div>
      </div>
      <div className="set-pqr">{p.right}</div>
    </div>
  );
}

/** 删除项目确认弹窗（01 §10.18，定稿图 PC-真实走查修复-各种状态 第 6 格） */
function DeleteProjectDialog(p: {
  project: ProjectRow;
  onClose: () => void;
  onOpenTicket?: (id: string) => void;
  onConfirm: () => Promise<void>;
}) {
  const t = useT();
  const [busy, setBusy] = useState(false);
  const [blocking, setBlocking] = useState<{ id: string; key: string }[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      await p.onConfirm();
    } catch (e) {
      const err = e as {
        code?: string;
        message?: string;
        data?: { tickets?: { id: string; key: string }[] };
      };
      if (err.code === 'project.busy' && err.data?.tickets?.length) {
        setBlocking(err.data.tickets);
      } else {
        setError(err.message ?? String(e));
      }
      setBusy(false);
    }
  };
  return (
    <Dialog
      width={500}
      icon={<WarnIcon width={17} height={17} />}
      iconClass="is-red"
      title={t('project.delete.title', { name: p.project.name })}
      sub={t('project.delete.sub')}
      onClose={p.onClose}
      footer={
        <>
          <span className="grow" />
          <button type="button" className="cc-btn cc-btn-md cc-btn-sec" onClick={p.onClose}>
            {t('ob.cancel')}
          </button>
          <button
            type="button"
            className="cc-btn cc-btn-md cc-btn-danger-solid"
            style={{ padding: '0 18px' }}
            disabled={busy || !!blocking?.length}
            onClick={() => void submit()}
          >
            {busy ? t('project.delete.deleting') : t('project.delete.confirm')}
          </button>
        </>
      }
    >
      <ul
        className="col g6 f13 t2"
        style={{ margin: '14px 0 0', paddingLeft: 18, lineHeight: 1.6 }}
      >
        <li>{t('project.delete.c1')}</li>
        <li>{t('project.delete.c2')}</li>
        <li>{t('project.delete.c3')}</li>
      </ul>
      {blocking?.length ? (
        <div
          className="cc-banner cc-banner-warn row g8"
          style={{ marginTop: 14, alignItems: 'center' }}
        >
          <WarnIcon width={15} height={15} style={{ flex: 'none', color: 'var(--ink-orange)' }} />
          <span className="f12 grow">
            {t('project.delete.busy', {
              n: blocking.length,
              list: blocking.map((x) => x.key).join(t('ob.list_sep')),
            })}
          </span>
          {p.onOpenTicket ? (
            <button
              type="button"
              className="wb-link f12 w6 rv-plain"
              style={{ flex: 'none' }}
              onClick={() => p.onOpenTicket!(blocking[0]!.id)}
            >
              {t('project.delete.open_ticket')}
            </button>
          ) : null}
        </div>
      ) : null}
      {error ? <div className="wb-err">{error}</div> : null}
    </Dialog>
  );
}
