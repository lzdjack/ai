// 设置 → 项目 → 发布配置 (P6d; design PC-设置-项目-发布配置, docs/06 §2.4, §7.1): per modifiable
// repository, who does each delivery step and — when the project's workflow releases — which release
// connector, where on that platform (the fields the release plugin declares in its targetSchema,
// defaults folded away) and which branch goes to which provider environment. Only what the workflow
// goes through is shown: one that only merges to main asks for the reviewers alone. A new release platform can be connected from here (the wizard's
// connector drawer, release category).
import { KERNEL_COMMAND } from '@cloudcraft/core-protocol';
import type {
  CheckLogSourceRequest,
  CodeService,
  CodeSourceCheck,
  CreateLogSourceRequest,
  DeleteResult,
  LogCheck,
  LogLookupList,
  LogSourceList,
  RepoRow,
  SaveLogSettingsRequest,
  SetCodeSourceRequest,
  ActorPolicyView,
  ConnectorRow,
  EnvironmentRow,
  EvidenceRetentionPreview,
  EvidenceRetentionPreviewQuery,
  EvidenceRetentionView,
  PluginInfo,
  ProjectNoOwnerPolicyView,
  ProjectSkillList,
  ReleaseConfigRequest,
  ReleasePolicyField,
  ReleaseSettingsView,
  RemoteBranch,
  SaveEvidenceRetentionRequest,
  SaveProjectNoOwnerPolicyRequest,
  UpdateLogSourceRequest,
  WorkflowGraph,
  WorkflowPreset,
  WorkflowTemplateView,
  WorkflowVersionDetail,
  WorkflowVersionList,
} from '@cloudcraft/core-protocol';
import {
  ArrowRightIcon,
  CheckIcon,
  ChevronDownIcon,
  GearIcon,
  LockIcon,
  RocketIcon,
  useT,
} from '@cloudcraft/ui-kit';
import { useEffect, useMemo, useState } from 'react';
import { ConnectorDrawer, Drawer } from './onboarding-drawers.tsx';
import { errText, waitFlow, type OnboardingCalls } from './onboarding-parts.tsx';

export interface SettingsCalls extends OnboardingCalls {
  releaseSettings(projectId: string): Promise<ReleaseSettingsView>;
  saveReleaseConfig(projectId: string, body: ReleaseConfigRequest): Promise<unknown>;
  /** 截图和录像保留 (06 §2.10) */
  evidenceRetention(projectId: string): Promise<EvidenceRetentionView>;
  previewEvidenceRetention(
    projectId: string,
    q: EvidenceRetentionPreviewQuery,
  ): Promise<EvidenceRetentionPreview>;
  saveEvidenceRetention(
    projectId: string,
    body: SaveEvidenceRetentionRequest,
  ): Promise<EvidenceRetentionView>;
  /** 服务器日志 (06 §16.23.1) */
  logSources(projectId: string): Promise<LogSourceList>;
  checkLogSource(projectId: string, body: CheckLogSourceRequest): Promise<LogCheck>;
  addLogSource(projectId: string, body: CreateLogSourceRequest): Promise<LogSourceList>;
  updateLogSource(
    projectId: string,
    id: string,
    body: UpdateLogSourceRequest,
  ): Promise<LogSourceList>;
  deleteLogSource(projectId: string, id: string, rev: number): Promise<DeleteResult>;
  saveLogSettings(projectId: string, body: SaveLogSettingsRequest): Promise<LogSourceList>;
  logLookups(projectId: string, cursor?: string): Promise<LogLookupList>;
  /** people of the workspace, for "指定的人"; empty when the caller may not list members */
  members(): Promise<{ id: string; name: string }[]>;
  /** 设置 → 项目 → 流程模板 (P8c, 06 §5.1a) */
  workflow(projectId: string): Promise<WorkflowTemplateView>;
  saveWorkflowDraft(
    projectId: string,
    graph: WorkflowGraph,
    rev: number,
  ): Promise<WorkflowTemplateView>;
  useWorkflowPreset(
    projectId: string,
    preset: WorkflowPreset,
    rev: number,
  ): Promise<WorkflowTemplateView>;
  publishWorkflow(projectId: string, rev: number, note?: string): Promise<WorkflowTemplateView>;
  workflowVersions(projectId: string): Promise<WorkflowVersionList>;
  workflowVersion(projectId: string, versionId: string): Promise<WorkflowVersionDetail>;
  activateWorkflowVersion(
    projectId: string,
    versionId: string,
    rev: number,
  ): Promise<WorkflowTemplateView>;
  /** the Skills a step of this project may mount (P8d, 06 §5.9) */
  projectSkills(projectId: string): Promise<ProjectSkillList>;
  /** 代码来源 (M2u-1/2, 06 §12.5): the services a repository can be bound to */
  codeServices(): Promise<CodeService[]>;
  setCodeSource(repoId: string, body: SetCodeSourceRequest): Promise<RepoRow>;
  checkCodeSource(repoId: string): Promise<CodeSourceCheck>;
  /** 没负责人的单（AC9d，06 §16.18.3、§16.18.9） */
  noOwnerPolicy(projectId: string): Promise<ProjectNoOwnerPolicyView>;
  saveNoOwnerPolicy(
    projectId: string,
    body: SaveProjectNoOwnerPolicyRequest,
  ): Promise<ProjectNoOwnerPolicyView>;
}

type Item = ReleaseSettingsView['items'][number];
/** the order of the design's 2-column grid: left column the test side, right column main / prod */
const WHO: ReleasePolicyField[] = [
  'test_reviewers',
  'test_deployers',
  'retest_policy',
  'main_reviewers',
  'prod_deployers',
];
/** what a repository starts with when the workspace sets nothing (06 §2.4) */
export const POLICY_DEFAULTS: Record<ReleasePolicyField, ActorPolicyView> = {
  test_reviewers: { type: 'assignee' },
  main_reviewers: { type: 'assignee' },
  test_deployers: { type: 'assignee' },
  prod_deployers: { type: 'anyone' },
  retest_policy: { type: 'reporter' },
};

interface FieldSchema {
  title?: string;
  default?: unknown;
}
const propsOf = (schema: unknown) =>
  Object.entries((schema as { properties?: Record<string, FieldSchema> } | null)?.properties ?? {});

const policyKey = (p: ActorPolicyView) =>
  p.type === 'users' ? `users:${(p.users ?? []).join(',')}` : p.type;
const policyOf = (key: string): ActorPolicyView =>
  key.startsWith('users:')
    ? { type: 'users', users: key.slice(6).split(',').filter(Boolean) }
    : { type: key as ActorPolicyView['type'] };

/** A policy in words: 工单的修复人 / 提单人 / 有发布权限的人 / 指定的人 · 林某. */
export function policyLabel(
  t: ReturnType<typeof useT>,
  p: ActorPolicyView,
  names: Record<string, string>,
  field?: ReleasePolicyField,
) {
  const s =
    p.type === 'users'
      ? t('rc.p.users', {
          names: (p.users ?? []).map((id) => names[id] ?? '?').join(t('ob.list_sep')),
        })
      : t(`rc.p.${p.type}`);
  return field && policyKey(POLICY_DEFAULTS[field]) === policyKey(p)
    ? t('rc.p.default', { p: s })
    : s;
}

const strip = (url: string) => url.replace(/^https?:\/\//, '').replace(/\/$/, '');
const sends = (e: EnvironmentRow) => e.env_tier === 'test_gate' || e.env_tier === 'production';

interface Form {
  connector: string;
  target: Record<string, string>;
  envMap: Record<string, string>;
  testBranch: string;
  who: Record<ReleasePolicyField, ActorPolicyView>;
  /** command release (06 §12.5): each environment's deploy command, the timeout, the build */
  deploy: Record<string, string>;
  timeout: number;
  build: string;
}

/** 命令发布 before its connector exists: made when saving */
const NEW_COMMAND = '+command';
/** 不发布，只合代码: the repository keeps no release settings */
const NO_RELEASE = 'none';
const TIMEOUTS = [10, 30, 60, 120];

function formOf(item: Item, envs: EnvironmentRow[], connectors: ConnectorRow[]): Form {
  const c = item.config;
  const ref = (c?.target_ref ?? {}) as Record<string, unknown>;
  const map = (ref.env_map ?? {}) as Record<string, string>;
  const deploy = (ref.deploy ?? {}) as Record<string, string>;
  return {
    deploy: Object.fromEntries(
      envs.filter(sends).map((e) => [e.env_code, deploy[e.env_code] ?? '']),
    ),
    timeout: typeof ref.timeout_minutes === 'number' ? ref.timeout_minutes : 30,
    build: item.build_command ?? '',
    connector:
      c?.provider_connector_id ??
      // one other repositories build on is released with them
      (!item.release_missing
        ? NO_RELEASE
        : connectors.length === 1 && connectors[0]!.status === 'enabled'
          ? connectors[0]!.id
          : ''),
    target: Object.fromEntries(
      Object.entries(ref)
        .filter(
          ([k, v]) =>
            k !== 'env_map' &&
            k !== 'deploy' &&
            k !== 'timeout_minutes' &&
            (typeof v === 'string' || typeof v === 'number'),
        )
        .map(([k, v]) => [k, String(v)]),
    ),
    envMap: Object.fromEntries(
      envs.filter(sends).map((e) => [e.env_code, map[e.env_code] ?? e.env_code.toUpperCase()]),
    ),
    testBranch: item.test_branch ?? '',
    who: item.policies,
  };
}

export function ReleaseConfigDrawer(p: {
  calls: SettingsCalls;
  projectId: string;
  projectName: string;
  settings: ReleaseSettingsView;
  environments: EnvironmentRow[];
  plugins: PluginInfo[];
  connectors: ConnectorRow[];
  members: { id: string; name: string }[];
  initialRepo?: string;
  onClose: () => void;
  /** saved (or a connector added): read the settings again */
  onSaved: () => void;
  onConnectorAdded: (c: ConnectorRow) => void;
  onManageEnvs: () => void;
}) {
  const t = useT();
  const { settings, environments: envs } = p;
  const [repoId, setRepoId] = useState(
    p.initialRepo ??
      settings.items.find((x) => x.release_missing)?.repo_id ??
      settings.items[0]?.repo_id ??
      '',
  );
  const item = settings.items.find((x) => x.repo_id === repoId);
  const relPlugins = useMemo(() => p.plugins.filter((x) => x.category === 'release'), [p.plugins]);
  const relConnectors = useMemo(
    () => p.connectors.filter((c) => c.category === 'release'),
    [p.connectors],
  );
  const [form, setForm] = useState<Form | null>(() =>
    item ? formOf(item, envs, relConnectors) : null,
  );
  const [branches, setBranches] = useState<RemoteBranch[] | null>(null);
  const [more, setMore] = useState(false);
  const [adding, setAdding] = useState(false);
  const [busy, setBusy] = useState(false);
  /** 试跑构建 started here: running, passed or not, and when it ended */
  const [trial, setTrial] = useState<{ state: 'running' | 'ok' | 'failed'; at: Date } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [badFields, setBadFields] = useState<string[]>([]);
  const names = useMemo(
    () => Object.fromEntries(p.members.map((m) => [m.id, m.name])),
    [p.members],
  );

  // another repository: its own form and branches
  useEffect(() => {
    const it = settings.items.find((x) => x.repo_id === repoId);
    setForm(it ? formOf(it, envs, relConnectors) : null);
    setError(null);
    setBadFields([]);
    setBranches(null);
    if (!repoId) return;
    let live = true;
    p.calls.branches(repoId).then(
      (b) => live && setBranches(b),
      () => live && setBranches([]),
    );
    return () => {
      live = false;
    };
    // the form is rebuilt only when the repository changes, not on every list refresh
  }, [repoId]);

  const cmdConn = relConnectors.find((c) => c.plugin_id === KERNEL_COMMAND);
  const isCmd =
    form?.connector === NEW_COMMAND ||
    relConnectors.find((c) => c.id === form?.connector)?.plugin_id === KERNEL_COMMAND;
  const conn =
    form?.connector === NEW_COMMAND
      ? ({
          id: NEW_COMMAND,
          status: 'enabled',
          name: '',
          plugin_id: KERNEL_COMMAND,
        } as ConnectorRow)
      : relConnectors.find((c) => c.id === form?.connector);
  const plugin = relPlugins.find((x) => x.id === conn?.plugin_id);
  // a command release has its own section, not the provider's fields
  const fields = isCmd ? [] : propsOf(plugin?.target_schema);
  const shown = fields.filter(([, f]) => f.default === undefined);
  const folded = fields.filter(([, f]) => f.default !== undefined);
  const label = (key: string, f: FieldSchema) => {
    const k = `plugin.${plugin?.id}.${key}`;
    const v = t(k);
    return v === k ? (f.title ?? key) : v;
  };
  // what the workflow goes through decides what is asked for (06 §7.1)
  const { stages } = settings;
  const releases = stages.test || stages.production;
  const noRelease = !releases || form?.connector === NO_RELEASE;
  const envRows = envs.filter((e) =>
    e.env_tier === 'test_gate' ? stages.test : e.env_tier !== 'production' || stages.production,
  );
  const who = WHO.filter((f) =>
    f === 'main_reviewers'
      ? true
      : f === 'test_reviewers'
        ? stages.test
        : !noRelease && (f === 'prod_deployers' ? stages.production : stages.test),
  );
  const whoSub = !releases
    ? 'merge'
    : noRelease
      ? stages.test
        ? 'merge_test'
        : 'merge'
      : !stages.test
        ? 'prod'
        : stages.production
          ? 'all'
          : 'test';
  const lockedShown = who.filter((f) => settings.locked.includes(f)).length;
  const testEnv = envRows.find((e) => e.env_tier === 'test_gate');
  const readOnly = !settings.can_manage;
  const needBranch = !noRelease && !!conn && !!testEnv && !form?.testBranch.trim();
  const ready = !!form && (noRelease || (!!conn && conn.status === 'enabled' && !needBranch));

  const set = (patch: Partial<Form>) => {
    setForm((f) => (f ? { ...f, ...patch } : f));
    setError(null);
  };
  const save = async () => {
    if (!form || !item || !ready) return;
    setBusy(true);
    setError(null);
    setBadFields([]);
    // 打开时看到的：别人在这之后改过同一处，先问再改（docs/10 §13.4）
    const was = {
      provider_connector_id: item.config?.provider_connector_id ?? null,
      target_ref: item.config?.target_ref ?? null,
      test_branch: item.test_branch,
      ...item.policies,
    };
    try {
      if (noRelease) {
        await p.calls.saveReleaseConfig(p.projectId, {
          repo_id: item.repo_id,
          // a workflow that never releases leaves the release settings as they are
          ...(releases ? { provider_connector_id: null } : {}),
          ...form.who,
          was,
        } as ReleaseConfigRequest);
        return p.onSaved();
      }
      const target = Object.fromEntries(
        Object.entries(form.target)
          .map(([k, v]) => [k, v.trim()] as const)
          .filter(([k, v]) => v !== '' && fields.some(([n]) => n === k)),
      );
      let connectorId = conn!.id;
      if (connectorId === NEW_COMMAND) {
        const made = await p.calls.createConnector({
          plugin_id: KERNEL_COMMAND,
          name: t('rc.cmd.name'),
          config: {},
          credential: {},
        });
        p.onConnectorAdded(made);
        connectorId = made.id;
      }
      if (isCmd && form.build.trim() !== (item.build_command ?? ''))
        await p.calls.updateRepo(item.repo_id, {
          settings: { build_command: form.build.trim() || null },
          was: { build_command: item.build_command },
        });
      const deploy = Object.fromEntries(
        Object.entries(form.deploy)
          .map(([k, v]) => [k, v.trim()] as const)
          .filter(([, v]) => v !== ''),
      );
      await p.calls.saveReleaseConfig(p.projectId, {
        repo_id: item.repo_id,
        provider_connector_id: connectorId,
        target_ref: isCmd
          ? { deploy, timeout_minutes: form.timeout }
          : { ...target, env_map: form.envMap },
        test_branch: form.testBranch.trim() || null,
        ...form.who,
        was,
      } as ReleaseConfigRequest);
      p.onSaved();
    } catch (e) {
      const data = (e as { data?: { fields?: string[] } }).data;
      if (data?.fields) {
        setBadFields(data.fields);
        if (data.fields.some((f) => folded.some(([k]) => k === f))) setMore(true);
      }
      setError(errText(e));
    } finally {
      setBusy(false);
    }
  };

  const select = (
    value: string,
    onChange: (v: string) => void,
    options: { value: string; label: string }[],
    extra?: { mono?: boolean; width?: number; disabled?: boolean },
  ) => (
    <label
      className="ob-dinp is-md ob-dsel"
      style={extra?.width ? { width: extra.width, flex: 'none' } : { flex: 1 }}
    >
      <select
        className={extra?.mono ? 'cc-select mono' : 'cc-select'}
        value={value}
        disabled={readOnly || extra?.disabled}
        onChange={(e) => onChange(e.target.value)}
      >
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
      <ChevronDownIcon />
    </label>
  );
  const fld = (key: string, f: FieldSchema) => (
    <div key={key} className="row g8" style={{ minWidth: 0 }}>
      <span className="f12 t2 w6 set-flab">{label(key, f)}</span>
      <label
        className={`ob-dinp is-md${badFields.includes(key) ? ' set-bad' : ''}`}
        style={{ flex: 1 }}
      >
        <input
          className="mono"
          value={form?.target[key] ?? ''}
          placeholder={f.default !== undefined ? String(f.default) : undefined}
          disabled={readOnly}
          onChange={(e) => {
            set({ target: { ...form!.target, [key]: e.target.value } });
            setBadFields((b) => b.filter((x) => x !== key));
          }}
        />
      </label>
    </div>
  );
  const whoOptions = (field: ReleasePolicyField, cur: ActorPolicyView) => {
    const base: ActorPolicyView[] = [
      { type: 'assignee' },
      { type: 'reporter' },
      ...(field === 'retest_policy' ? [] : [{ type: 'anyone' } as ActorPolicyView]),
      ...p.members.map((m) => ({ type: 'users', users: [m.id] }) as ActorPolicyView),
    ];
    const list = base.some((x) => policyKey(x) === policyKey(cur)) ? base : [cur, ...base];
    return list.map((x) => ({ value: policyKey(x), label: policyLabel(t, x, names, field) }));
  };

  return (
    <>
      <Drawer
        width={640}
        gap={10}
        icon={
          <span className="set-dic">
            <RocketIcon width={17} height={17} />
          </span>
        }
        title={
          <div className="row g8">
            <span style={{ fontSize: 17, fontWeight: 800 }}>{t('rc.title')}</span>
            <span className="cc-tag cc-tag-n">{t('set.only_release')}</span>
          </div>
        }
        sub={<span className="ell">{t('rc.sub', { name: p.projectName })}</span>}
        onClose={p.onClose}
        footer={
          <>
            <span className="row g6 f12 t3 grow" style={{ minWidth: 0 }}>
              <LockIcon width={13} height={13} style={{ flex: 'none' }} />
              <span className="ell">
                {readOnly
                  ? t('rc.view_only')
                  : needBranch
                    ? t('rc.need_branch')
                    : noRelease
                      ? t('rc.foot.merge')
                      : isCmd
                        ? t('rc.cmd.foot')
                        : t('rc.foot')}
              </span>
            </span>
            <button type="button" className="cc-btn cc-btn-lg cc-btn-sec" onClick={p.onClose}>
              {t('ob.cancel')}
            </button>
            <button
              type="button"
              className="cc-btn cc-btn-lg cc-btn-pri"
              disabled={readOnly || !ready || busy}
              onClick={save}
            >
              <CheckIcon width={14} height={14} strokeWidth={2.6} />
              {busy ? t('rc.saving') : t('rc.save')}
            </button>
          </>
        }
      >
        <div className="row g8">
          <span className="f12 t3">{t('rc.repo')}</span>
          <label className="ob-dinp is-md ob-dsel" style={{ flex: 1 }}>
            <select
              className="cc-select"
              value={repoId}
              onChange={(e) => setRepoId(e.target.value)}
            >
              {settings.items.map((x) => (
                <option key={x.repo_id} value={x.repo_id}>
                  {x.connector_name
                    ? t('rc.repo.opt', { path: x.repo_path, connector: x.connector_name })
                    : x.repo_path}
                </option>
              ))}
            </select>
            <ChevronDownIcon />
          </label>
          {item?.release_missing ? (
            <span className="cc-tag cc-tag-o" style={{ height: 22 }}>
              {t('rc.repo.todo')}
            </span>
          ) : null}
        </div>

        {form && item ? (
          <>
            {releases ? (
              <div className="ob-tsec">
                <div className="ob-tsec-h">
                  <span>{isCmd ? t('rc.cmd.how') : t('rc.where')}</span>
                  <em className="set-em">{isCmd ? t('rc.cmd.how.sub') : t('rc.where.sub')}</em>
                </div>
                {relPlugins.length || isCmd ? (
                  <div className="row g10">
                    <div className="row g8 grow" style={{ minWidth: 0 }}>
                      <span className="f12 t2 w6 set-flab">
                        {isCmd ? t('rc.cmd.way') : t('rc.connector')}
                      </span>
                      {select(
                        form.connector,
                        (v) => {
                          if (v === '+') return setAdding(true);
                          set({ connector: v, target: {} });
                          setBadFields([]);
                        },
                        [
                          ...(form.connector ? [] : [{ value: '', label: t('rc.connector.pick') }]),
                          // the core's own command release first, made on saving when there is none
                          cmdConn
                            ? { value: cmdConn.id, label: t('rc.cmd.opt') }
                            : { value: NEW_COMMAND, label: t('rc.cmd.opt') },
                          ...relConnectors
                            .filter((c) => c.plugin_id !== KERNEL_COMMAND)
                            .map((c) => ({
                              value: c.id,
                              label: t('rc.connector.opt', { name: c.name }),
                            })),
                          { value: NO_RELEASE, label: t('rc.connector.no_release') },
                          { value: '+', label: t('rc.connector.add') },
                        ],
                      )}
                    </div>
                    <div className="row g6 f12 set-cstate">
                      {isCmd ? (
                        trial ? (
                          <span
                            className="row g6"
                            style={{
                              color:
                                trial.state === 'failed' ? 'var(--ink-red)' : 'var(--ink-green)',
                            }}
                          >
                            <span
                              className="set-dot"
                              style={{
                                background:
                                  trial.state === 'failed' ? 'var(--red)' : 'var(--green)',
                              }}
                            />
                            {t(`rc.cmd.trial.${trial.state}`, {
                              at: trial.at.toTimeString().slice(0, 5),
                            })}
                          </span>
                        ) : null
                      ) : conn ? (
                        conn.status === 'enabled' ? (
                          <span className="row g6" style={{ color: 'var(--ink-green)' }}>
                            <span className="set-dot" style={{ background: 'var(--green)' }} />
                            {isCmd ? t('rc.cmd.ok') : t('rc.connector.ok')}
                          </span>
                        ) : (
                          <span className="row g6" style={{ color: 'var(--ink-orange)' }}>
                            <span className="set-dot" style={{ background: 'var(--orange)' }} />
                            {t('rc.connector.off')}
                          </span>
                        )
                      ) : null}
                    </div>
                  </div>
                ) : (
                  <div className="f12 t3">{t('rc.connector.none')}</div>
                )}
                {noRelease ? <div className="f12 t3">{t('rc.no_release_note')}</div> : null}
                {isCmd ? (
                  <>
                    <div className="row g8" style={{ minWidth: 0 }}>
                      <span className="f12 t2 w6 set-flab">{t('rc.cmd.build')}</span>
                      <label className="ob-dinp is-md" style={{ flex: 1 }}>
                        <input
                          className="mono"
                          value={form.build}
                          placeholder={t('rc.cmd.build.ph')}
                          disabled={readOnly}
                          onChange={(e) => set({ build: e.target.value })}
                        />
                      </label>
                    </div>
                    <div className="set-grid2">
                      <div className="row g8" style={{ minWidth: 0 }}>
                        <span className="f12 t2 w6 set-flab">{t('rc.cmd.runner')}</span>
                        {select('project', () => undefined, [
                          { value: 'project', label: t('rc.cmd.runner.project') },
                        ])}
                      </div>
                      <div className="row g8" style={{ minWidth: 0 }}>
                        <span className="f12 t2 w6 set-flab">{t('rc.cmd.timeout')}</span>
                        {select(
                          String(form.timeout),
                          (v) => set({ timeout: Number(v) }),
                          [...new Set([...TIMEOUTS, form.timeout])].map((m) => ({
                            value: String(m),
                            label:
                              m === 30
                                ? t('rc.cmd.minutes.default', { n: m })
                                : t('rc.cmd.minutes', { n: m }),
                          })),
                        )}
                      </div>
                    </div>
                    <div className="row g6 f12 t3">
                      <span className="mono" style={{ flex: 'none' }}>
                        {'>_'}
                      </span>
                      <span className="grow ell">{t('rc.cmd.note')}</span>
                      {readOnly ? null : (
                        <button
                          type="button"
                          className="ob-lnk"
                          disabled={trial?.state === 'running'}
                          onClick={async () => {
                            setTrial({ state: 'running', at: new Date() });
                            try {
                              const f = await waitFlow(
                                p.calls,
                                (await p.calls.trialBuild(p.projectId)).flow_id,
                              );
                              setTrial({
                                state: f?.status === 'done' ? 'ok' : 'failed',
                                at: new Date(),
                              });
                            } catch (e) {
                              setTrial({ state: 'failed', at: new Date() });
                              setError(errText(e));
                            }
                          }}
                        >
                          {t('rc.cmd.try')}
                        </button>
                      )}
                    </div>
                  </>
                ) : null}
                {shown.length || (more && folded.length) ? (
                  <div className="set-grid2">
                    {shown.map(([k, f]) => fld(k, f))}
                    {more ? folded.map(([k, f]) => fld(k, f)) : null}
                  </div>
                ) : null}
                {folded.length && plugin ? (
                  <div className="row g6 f12 t3">
                    <GearIcon width={13} height={13} style={{ flex: 'none' }} />
                    <span className="grow ell">
                      {more
                        ? null
                        : t('rc.defaults', {
                            fields: folded
                              .map(
                                ([k, f]) => `${label(k, f)} ${form.target[k] || String(f.default)}`,
                              )
                              .join(' · '),
                            plugin: conn?.name ?? plugin.name,
                          })}
                    </span>
                    <button type="button" className="ob-lnk" onClick={() => setMore(!more)}>
                      {more ? t('rc.less') : t('rc.more')}
                    </button>
                  </div>
                ) : null}
              </div>
            ) : (
              <div className="ob-tsec">
                <div className="f12 t2">{t('rc.merge_only')}</div>
              </div>
            )}

            {noRelease ? null : (
              <div className="ob-tsec">
                <div className="ob-tsec-h">
                  <span>{t('rc.envs')}</span>
                  <em className="set-em">{isCmd ? t('rc.cmd.envs.sub') : t('rc.envs.sub')}</em>
                  <span className="grow" />
                  <button
                    type="button"
                    className="ob-lnk f12"
                    style={{ fontWeight: 600 }}
                    onClick={p.onManageEnvs}
                  >
                    {t('rc.envs.manage')}
                  </button>
                </div>
                {envRows.length ? (
                  envRows.map((e) => (
                    <div key={e.id} className={`row g8 set-env${isCmd ? ' is-cmd' : ''}`}>
                      <span className="f13 w6 set-env-n ell">{e.name}</span>
                      <span className="mono f12 t3 grow ell">{strip(e.entry_url)}</span>
                      {e.env_tier === 'test_gate'
                        ? select(
                            form.testBranch,
                            (v) => set({ testBranch: v }),
                            [
                              ...(form.testBranch
                                ? []
                                : [{ value: '', label: t('rc.branch.pick') }]),
                              ...(branches === null
                                ? form.testBranch
                                  ? [{ value: form.testBranch, label: form.testBranch }]
                                  : [{ value: '', label: t('rc.branch.loading') }]
                                : [
                                    ...(form.testBranch &&
                                    !branches.some((b) => b.name === form.testBranch)
                                      ? [{ value: form.testBranch, label: form.testBranch }]
                                      : []),
                                    ...branches
                                      .filter((b) => b.name !== item.main_branch)
                                      .map((b) => ({ value: b.name, label: b.name })),
                                  ]),
                            ],
                            { mono: true, width: 150 },
                          )
                        : null}
                      {e.env_tier === 'production' ? (
                        <div className="ob-dinp is-md set-env-b">
                          <span className="mono grow ell">{item.main_branch}</span>
                          <span className="f11 t3">{t('rc.branch.main')}</span>
                        </div>
                      ) : null}
                      {sends(e) ? null : <span className="f12 t3 set-env-b set-env-none">—</span>}
                      <ArrowRightIcon
                        width={13}
                        height={13}
                        style={{ color: 'var(--text-3)', flex: 'none' }}
                      />
                      {sends(e) && isCmd ? (
                        <label className="ob-dinp is-md set-env-t">
                          <input
                            className="mono"
                            value={form.deploy[e.env_code] ?? ''}
                            placeholder={t('rc.cmd.deploy.ph')}
                            disabled={readOnly}
                            onChange={(x) =>
                              set({ deploy: { ...form.deploy, [e.env_code]: x.target.value } })
                            }
                          />
                        </label>
                      ) : sends(e) ? (
                        <label className="ob-dinp is-md set-env-t">
                          <input
                            className="mono"
                            value={form.envMap[e.env_code] ?? ''}
                            disabled={readOnly}
                            onChange={(x) =>
                              set({ envMap: { ...form.envMap, [e.env_code]: x.target.value } })
                            }
                          />
                        </label>
                      ) : isCmd ? (
                        <label className="ob-dinp is-md ob-dsel set-env-t">
                          <select
                            className="cc-select"
                            value="none"
                            disabled={readOnly}
                            onChange={() => undefined}
                          >
                            <option value="none">{t('rc.no_release')}</option>
                          </select>
                          <ChevronDownIcon />
                        </label>
                      ) : (
                        <span className="f13 t3 set-env-t" style={{ paddingLeft: 12 }}>
                          {t('rc.no_release')}
                        </span>
                      )}
                    </div>
                  ))
                ) : (
                  <div className="f12 t3">{t('rc.envs.none')}</div>
                )}
              </div>
            )}

            <div className="ob-tsec">
              <div className="ob-tsec-h">
                <span>{t('rc.who')}</span>
                <em className="set-em ell">{t(`rc.who.sub.${whoSub}`)}</em>
              </div>
              <div className="set-grid2">
                {who.map((f) => (
                  <div key={f} className="row g8" style={{ minWidth: 0 }}>
                    <span className="f12 t2 w6 set-flab">{t(`rc.who.${f}`)}</span>
                    {settings.locked.includes(f) ? (
                      <div className="ob-dinp is-md" style={{ flex: 1 }} title={t('rc.locked')}>
                        <span className="grow ell t2">{policyLabel(t, form.who[f], names)}</span>
                        <LockIcon
                          width={12}
                          height={12}
                          strokeWidth={2.2}
                          style={{ color: 'var(--text-3)', flex: 'none' }}
                        />
                      </div>
                    ) : (
                      select(
                        policyKey(form.who[f]),
                        (v) => set({ who: { ...form.who, [f]: policyOf(v) } }),
                        whoOptions(f, form.who[f]),
                      )
                    )}
                  </div>
                ))}
              </div>
              {lockedShown ? (
                <div className="row g6 f12 t3">
                  <LockIcon width={12} height={12} strokeWidth={2.2} style={{ flex: 'none' }} />
                  <span>{t('rc.locked_note', { n: lockedShown })}</span>
                </div>
              ) : null}
            </div>
            {error ? <div className="ob-err">{error}</div> : null}
          </>
        ) : null}
      </Drawer>
      {adding ? (
        <ConnectorDrawer
          z={60}
          calls={p.calls}
          plugins={relPlugins}
          onClose={() => setAdding(false)}
          onSaved={(c) => {
            setAdding(false);
            p.onConnectorAdded(c);
            set({ connector: c.id, target: {} });
          }}
        />
      ) : null}
    </>
  );
}
