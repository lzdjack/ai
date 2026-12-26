// Installing a plugin and who it is on for (06 §12.6 第 3 条; design PC-插件市场-安装填配置): the drawer
// fills what the workspace fills once, says what each person fills later, picks 谁能用上 and lists the
// permissions it brings. The detail page shows what is filled after install and, once installed, who it
// is on for: who manages plugins changes that, a member named for 可安装 installs it for themselves.
// A remote package made elsewhere also asks whose service it uses (06 §12.6 第 4 条): the author's, of
// which the market warns, one the workspace deploys itself after the author's notes, or one of the
// workspace's executors starts after them (M3t, design PC-插件市场-安装-我的执行器).
import {
  configFields,
  executorDeployable,
  settingFilled,
  type HostScope,
  type InstallModuleRequest,
  type InstallPolicy,
  type ModuleExecutor,
  type ModuleRow,
  type PluginSettingField,
  type RunBy,
} from '@cloudcraft/core-protocol';
import {
  CheckBoldIcon,
  ChevronDownIcon,
  CloseIcon,
  PlusIcon,
  ClockIcon,
  DownloadIcon,
  KeyIcon,
  LockIcon,
  VaultIcon,
  MonitorIcon,
  ServerIcon,
  ShieldIcon,
  useT,
  WarnIcon,
} from '@cloudcraft/ui-kit';
import { useEffect, useState } from 'react';
import { Drawer } from './onboarding-drawers.tsx';
import { ago } from './intake-parts.tsx';
import { errText } from './onboarding-parts.tsx';
import { roleName } from './org-parts.tsx';
import { SealedNote, useSealed } from './sealed.tsx';
import { PluginMark } from './plugin-slots.tsx';
import { Dialog } from './review-dialogs.tsx';
import { Pick as PickMenu, SmallDialog } from './settings-parts.tsx';

/** A role or a department, as 谁能用上 names it. */
export interface Named {
  id: string;
  name: string;
}
export interface Audience {
  /** a built-in role has no name of its own: it is named by its key */
  roles: { id: string; key: string; name: string | null }[];
  departments: Named[];
}

export const EVERYBODY: InstallPolicy = { mode: 'auto', role_ids: [], department_ids: [] };
export const fieldsOf = (m: ModuleRow) => configFields(m.contributes.configuration);
const markOf = (m: ModuleRow) => ({ module_id: m.id, module_name: m.name, icon: m.icon });

/**
 * What one of its permissions lets do: 只读 when every tool behind it only reads (the phone's
 * `readsOnly`, apps/mobile/lib/core/market.dart; 02 手机端和 PC 端的一致口径).
 */
export function readsOnly(m: ModuleRow, p: ModuleRow['permissions'][number]) {
  const tools = (m.contributes.capabilities ?? []).filter(
    (c) => c.kind !== 'event' && c.required_permission && p.key.endsWith(c.required_permission),
  );
  return tools.length > 0 && tools.every((c) => c.read_only === true);
}

/** 插件要的权限: each, a red tag when it is risky, and 只读 or 会改东西 at its right. */
function PermList(p: { m: ModuleRow }) {
  const t = useT();
  const { m } = p;
  return (
    <div className="col">
      <div className="row" style={{ marginBottom: 4 }}>
        <span className="mk-sec grow">{t('mk.inst.perms')}</span>
        <span className="f12 t3">{t('mk.inst.perms_sub')}</span>
      </div>
      {m.permissions.length ? (
        <div className="mk-inst-perms">
          {m.permissions.map((x) => (
            <div key={x.key} className="wb-kv">
              <span className="row g6">
                {x.name}
                {x.risk_level === 'high' ? (
                  <span className="cc-tag cc-tag-r">{t('mk.perm.high')}</span>
                ) : null}
              </span>
              <span className="f12 t3">
                {t(readsOnly(m, x) ? 'own.mcp.read' : 'mk.caps_write')}
              </span>
            </div>
          ))}
        </div>
      ) : (
        <div className="f13 t2">{t('mk.perm.none')}</div>
      )}
    </div>
  );
}

/** 「替这些人装好：前端组、测试组」: the policy as one line. */
export function policyLine(p: InstallPolicy, a: Audience | null, t: ReturnType<typeof useT>) {
  const names = [
    ...p.role_ids.map((id) => {
      const r = a?.roles.find((x) => x.id === id);
      return r ? roleName(t, r) : undefined;
    }),
    ...p.department_ids.map((id) => a?.departments.find((d) => d.id === id)?.name),
  ].filter((x): x is string => !!x);
  if (p.mode === 'auto')
    return names.length
      ? t('mk.policy.auto_some', { names: names.join(t('ob.list_sep')) })
      : t('mk.policy.auto_all');
  return names.length
    ? t('mk.policy.self_some', { names: names.join(t('ob.list_sep')) })
    : t('mk.policy.self_all');
}

/** The audience is read once, when something needs to name roles and departments. */
export function useAudience(load: () => Promise<Audience>) {
  const [a, setA] = useState<Audience | null>(null);
  useEffect(() => {
    let on = true;
    load().then(
      (x) => on && setA(x),
      () => on && setA({ roles: [], departments: [] }),
    );
    return () => {
      on = false;
    };
  }, [load]);
  return a;
}

/** 谁能用上: closed, the policy in one line; open, the two ways and the roles and departments. */
export function PolicyPicker(p: {
  value: InstallPolicy;
  audience: Audience | null;
  onChange: (v: InstallPolicy) => void;
}) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const v = p.value;
  const flip = (k: 'role_ids' | 'department_ids', id: string) =>
    p.onChange({
      ...v,
      [k]: v[k].includes(id) ? v[k].filter((x) => x !== id) : [...v[k], id],
    });
  const chips = (k: 'role_ids' | 'department_ids', xs: Named[]) =>
    xs.map((x) => (
      <button
        key={x.id}
        type="button"
        aria-pressed={v[k].includes(x.id)}
        className={`cc-chip${v[k].includes(x.id) ? ' is-selected' : ''}`}
        onClick={() => flip(k, x.id)}
      >
        {x.name}
      </button>
    ));
  return (
    <div className="col g8">
      <button
        type="button"
        className="cc-select cc-select-lg mk-pol-sel"
        aria-expanded={open}
        aria-label={t('mk.policy.title')}
        onClick={() => setOpen(!open)}
      >
        <span className="cc-sel-val ell">{policyLine(v, p.audience, t)}</span>
        <span className="cc-sel-caret">
          <ChevronDownIcon width={14} height={14} />
        </span>
      </button>
      {open ? (
        <div className="col g8 mk-pol" role="radiogroup" aria-label={t('mk.policy.title')}>
          {(['auto', 'self'] as const).map((x) => (
            <button
              key={x}
              type="button"
              role="radio"
              aria-checked={v.mode === x}
              className={`row g10 mk-opt${v.mode === x ? ' is-on' : ''}`}
              onClick={() => p.onChange({ ...v, mode: x })}
            >
              <span className={`cc-radio${v.mode === x ? ' is-checked' : ''}`} aria-hidden />
              <span className="col grow" style={{ gap: 3 }}>
                <span className="f13 w7">{t(`mk.policy.${x}`)}</span>
                <span className="f12 t2">{t(`mk.policy.${x}_sub`)}</span>
              </span>
            </button>
          ))}
          <div className="row g6 wrap">
            {p.audience ? (
              <>
                {chips('department_ids', p.audience.departments)}
                {chips(
                  'role_ids',
                  p.audience.roles.map((r) => ({ id: r.id, name: roleName(t, r) })),
                )}
              </>
            ) : (
              <span className="f12 t3">{t('set.loading')}</span>
            )}
          </div>
          <div className="f12 t3">{t('mk.policy.none_all')}</div>
        </div>
      ) : null}
    </div>
  );
}

/** One field the workspace fills: a red * when it must be. */
function FieldInput(p: {
  f: PluginSettingField;
  value: unknown;
  onChange: (v: string | boolean) => void;
}) {
  const t = useT();
  const { f, value: v } = p;
  if (f.type === 'boolean')
    return (
      <button
        type="button"
        role="switch"
        aria-checked={v === true}
        aria-label={f.title}
        className={`cc-switch${v === true ? ' on' : ''}`}
        onClick={() => p.onChange(v !== true)}
      />
    );
  if (f.enum)
    return (
      <PickMenu
        value={typeof v === 'string' ? v : ''}
        options={[['', t('pl.settings.unset')] as const, ...f.enum.map((o) => [o, o] as const)]}
        className="cc-select-lg"
        label={f.title}
        style={{ display: 'block' }}
        onChange={(o) => p.onChange(o)}
      />
    );
  return (
    <>
      <label className="ob-dinp">
        {f.secret ? <LockIcon width={15} height={15} /> : null}
        <input
          className={f.secret || f.type === 'number' ? 'mono' : undefined}
          type={f.secret ? 'password' : f.type === 'number' ? 'number' : 'text'}
          autoComplete="off"
          aria-label={f.title}
          value={typeof v === 'string' ? v : ''}
          onChange={(e) => p.onChange(e.target.value)}
        />
      </label>
      {f.secret ? <SealedNote /> : null}
    </>
  );
}

type Service = NonNullable<ModuleRow['service']>;

/**
 * The ways of running it there are: the author's when they host it, one's own after their notes, and
 * on one of the workspace's executors when the notes give the port it listens on (M3t).
 */
export const waysOf = (s: Service): RunBy[] => [
  ...(s.hosted ? (['author'] as const) : []),
  ...(s.deploy ? (['self'] as const) : []),
  ...(executorDeployable(s.deploy) ? (['executor'] as const) : []),
];

/**
 * 数据加密 on and the plugin is handed secrets (secret settings, or connections of a type it serves):
 * only the workspace's executors can open them, so it runs there or not at all (encryption.plugin_paused).
 */
export function useExecutorOnly(m: ModuleRow) {
  const sealed = useSealed();
  return (
    sealed &&
    (fieldsOf(m).some((f) => f.secret) ||
      (m.contributes.connectors ?? []).some((c) => c.id !== undefined))
  );
}

/** 用谁的服务 as a drawer has it so far. */
export interface ServiceChoice {
  runBy: RunBy;
  url: string;
  runner: string;
  env: Record<string, string>;
  /** run_by executor: the addresses the installer adds to the author's hosts */
  hosts: string[];
}

/** What a drawer starts from: what is in use once installed, else the author's when on offer. */
export function firstChoice(s: Service, executorOnly = false): ServiceChoice {
  const ways = waysOf(s);
  return {
    runBy:
      executorOnly && ways.includes('executor')
        ? 'executor'
        : (s.run_by ?? (ways.includes('author') ? 'author' : (ways[0] ?? 'self'))),
    url: s.service_url ?? '',
    runner: s.executor?.id ?? '',
    env: {},
    hosts: s.deploy_hosts,
  };
}

/** The executor already runs it with values kept: blank values keep them. */
const keepsEnv = (s: Service, c: ServiceChoice) =>
  s.run_by === 'executor' && s.executor?.id === c.runner;

/** Why the choice cannot be sent yet, or null. */
export function choiceProblem(
  s: Service,
  c: ServiceChoice,
  t: ReturnType<typeof useT>,
  executorOnly = false,
) {
  if (executorOnly && c.runBy !== 'executor') return t('e2e.svc_note');
  if (c.runBy === 'self' && !c.url.trim()) return t('mk.svc.url_missing');
  if (c.runBy !== 'executor') return null;
  if (!c.runner) return t('mk.svc.exec_missing');
  const env = s.deploy?.env ?? [];
  const blank = env.filter((e) => !c.env[e.name]?.trim());
  // kept values are replaced all together or not at all
  if (keepsEnv(s, c) && blank.length === env.length) return null;
  return blank.length
    ? t('mk.svc.env_missing', { names: blank.map((e) => e.name).join(t('ob.list_sep')) })
    : null;
}

/** The request's part for whose service it uses. */
export function choiceBody(s: Service, c: ServiceChoice) {
  if (c.runBy === 'self') return { run_by: c.runBy, service_url: c.url.trim() };
  if (c.runBy !== 'executor') return { run_by: c.runBy };
  const env = s.deploy?.env ?? [];
  const kept = keepsEnv(s, c) && env.every((e) => !c.env[e.name]?.trim());
  return {
    run_by: c.runBy,
    runner_id: c.runner,
    deploy_hosts: c.hosts,
    ...(kept
      ? {}
      : { deploy_env: Object.fromEntries(env.map((e) => [e.name, c.env[e.name] ?? ''])) }),
  };
}

/** The executors a plugin's service may run on, loaded once the way is on offer. */
export function useExecutors(s: Service | null, load: () => Promise<ModuleExecutor[]>) {
  const [list, setList] = useState<ModuleExecutor[] | null>(null);
  const wanted = !!s && waysOf(s).includes('executor');
  useEffect(() => {
    if (!wanted) return;
    let live = true;
    load()
      .then((l) => live && setList(l))
      .catch(() => live && setList([]));
    return () => {
      live = false;
    };
  }, [wanted]);
  return list;
}

/** 部署说明: what to run, on which port, with what environment. */
export function DeployDialog(p: { m: ModuleRow; onClose: () => void }) {
  const t = useT();
  const d = p.m.service?.deploy;
  if (!d) return null;
  return (
    <SmallDialog
      title={t('mk.dep.title', { name: p.m.name })}
      body={
        <div className="col g10 mk-dlg-body">
          <div className="wb-kv">
            <span className="t2">{t('mk.dep.run')}</span>
            <span className="mono ell">{d.run}</span>
          </div>
          {d.port ? (
            <div className="wb-kv">
              <span className="t2">{t('mk.dep.port')}</span>
              <span className="mono">{d.port}</span>
            </div>
          ) : null}
          <div className="col g6">
            <span className="f13 w7">{t('mk.dep.env')}</span>
            {d.env.length ? (
              <div className="mk-inst-perms">
                {d.env.map((e) => (
                  <div key={e.name} className="wb-kv">
                    <span className="row g6">
                      <span className="mono">{e.name}</span>
                      {e.secret ? (
                        <span className="cc-tag cc-tag-n">
                          <LockIcon width={11} height={11} />
                          {t('mk.cfg.secret')}
                        </span>
                      ) : null}
                    </span>
                    <span className="f12 t3">{e.description}</span>
                  </div>
                ))}
              </div>
            ) : (
              <span className="f12 t3">{t('mk.dep.no_env')}</span>
            )}
          </div>
          {d.notes ? <div className="f13 t2 mk-dep-notes">{d.notes}</div> : null}
          <div className="f12 t3">{t('mk.dep.after')}</div>
        </div>
      }
      action={t('mk.dep.close')}
      cancel={t('mk.cancel')}
      onClose={p.onClose}
    />
  );
}

/**
 * 使用时数据会经过开发者的服务器: on a plugin whose author's service is on offer, until the workspace runs
 * its own.
 */
export function ServiceBanner(p: { m: ModuleRow }) {
  const t = useT();
  const [notes, setNotes] = useState(false);
  const s = p.m.service;
  // data goes through the author's servers only when their service is used
  if (!s?.hosted || s.run_by === 'self' || s.run_by === 'executor') return null;
  return (
    <div className="cc-banner cc-banner-warn mk-svc-warn">
      <WarnIcon width={15} height={15} style={{ flex: 'none', marginTop: 1 }} />
      <div className="col" style={{ gap: 3 }}>
        <b>{t('mk.svc.warn')}</b>
        <span className="f12" style={{ lineHeight: 1.6 }}>
          {t(s.deploy ? 'mk.svc.warn_sub' : 'mk.svc.warn_sub_only')}
          {s.deploy ? (
            <button type="button" className="mk-svc-link" onClick={() => setNotes(true)}>
              {t('mk.svc.notes')}
            </button>
          ) : null}
        </span>
      </div>
      {notes ? <DeployDialog m={p.m} onClose={() => setNotes(false)} /> : null}
    </div>
  );
}

/** An executor in the picker: green when connected. */
function ExecutorFace(p: { r: ModuleExecutor }) {
  const t = useT();
  return (
    <span className="row g8" style={{ minWidth: 0 }}>
      <span
        className="cc-dot"
        style={{ background: p.r.online ? 'var(--green)' : 'var(--text-3)' }}
        aria-hidden
      />
      <span className="w6 ell">{p.r.name}</span>
      <span className="f12 t3">{t(p.r.online ? 'mk.svc.exec_on' : 'mk.svc.exec_off')}</span>
    </span>
  );
}

/**
 * How the service an executor runs is doing (design PC-插件市场-执行器上的服务状态): starting, failed with
 * what the executor reported, or the executor not connected. Nothing while it runs.
 */
export function ExecutorBanner(p: { m: ModuleRow; onEnv?: () => void; onMove?: () => void }) {
  const t = useT();
  const s = p.m.service;
  const x = s?.run_by === 'executor' ? s.executor : null;
  if (!x || x.state === 'running' || !(p.m.state === 'enabled' || p.m.state === 'disabled'))
    return null;
  const seen = x.last_seen_at ? ago(t, x.last_seen_at) : null;
  const tone = { failed: 'err', starting: 'info', offline: 'warn' }[x.state];
  const Icon = x.state === 'starting' ? ClockIcon : WarnIcon;
  return (
    <div className={`cc-banner cc-banner-${tone} mk-svc-warn`}>
      <Icon width={15} height={15} style={{ flex: 'none', marginTop: 1 }} />
      <div className="col grow" style={{ gap: 5, minWidth: 0 }}>
        <b>{t(`mk.exec.${x.state}`)}</b>
        <span className="f12 t2" style={{ lineHeight: 1.6 }}>
          {t(`mk.exec.${x.state}_sub`, { name: x.name })}
        </span>
        {x.state === 'failed' && x.error ? (
          <div className="mono f12 mk-exec-err">{x.error}</div>
        ) : null}
        {x.state === 'starting' ? null : (
          <div className="row g8" style={{ marginTop: 2, flexWrap: 'wrap' }}>
            {x.state === 'failed' && p.onEnv && s?.deploy?.env.length ? (
              <button type="button" className="cc-btn cc-btn-sm cc-btn-sec" onClick={p.onEnv}>
                {t('mk.exec.env')}
              </button>
            ) : null}
            {p.onMove ? (
              <button type="button" className="cc-btn cc-btn-sm cc-btn-sec" onClick={p.onMove}>
                {t('mk.exec.move')}
              </button>
            ) : null}
            {seen ? (
              <span className="f12 t3">
                {t(x.state === 'failed' ? 'mk.exec.reported' : 'mk.exec.seen', { ago: seen })}
              </span>
            ) : null}
          </div>
        )}
      </div>
    </div>
  );
}

/**
 * 改运行方式: whose service an installed plugin uses. `move` starts on another executor, for 换一台执行器;
 * otherwise the current choice, values kept unless typed again.
 */
export function RuntimeDrawer(p: {
  m: ModuleRow;
  move?: boolean;
  busy: boolean;
  error: string | null;
  loadExecutors: () => Promise<ModuleExecutor[]>;
  onClose: () => void;
  onSubmit: (body: ReturnType<typeof choiceBody>) => void;
}) {
  const t = useT();
  const s = p.m.service;
  const executorOnly = useExecutorOnly(p.m);
  const [choice, setChoice] = useState<ServiceChoice | null>(() =>
    s ? firstChoice(s, executorOnly) : null,
  );
  const executors = useExecutors(s, p.loadExecutors);
  // 换一台执行器: another one, connected first, once the list is in
  useEffect(() => {
    if (!p.move || !executors || !choice || choice.runner !== s?.executor?.id) return;
    const other = executors.filter((r) => r.id !== s.executor?.id);
    const next = other.find((r) => r.online) ?? other[0];
    if (next) setChoice({ ...choice, runBy: 'executor', runner: next.id });
  }, [executors]);
  if (!s || !choice) return null;
  const problem = choiceProblem(s, choice, t, executorOnly);
  return (
    <Drawer
      icon={<PluginMark item={markOf(p.m)} size={40} />}
      title={
        <span className="ell" style={{ fontSize: 17, fontWeight: 800 }}>
          {t('mk.runtime.title', { name: p.m.name })}
        </span>
      }
      sub={t('mk.runtime.sub')}
      width={560}
      gap={16}
      onClose={p.onClose}
      footer={
        <>
          <span className="f12 t3 grow">
            {choice.runBy === 'executor' ? t('mk.runtime.foot_exec') : null}
          </span>
          <button type="button" className="cc-btn cc-btn-lg cc-btn-sec" onClick={p.onClose}>
            {t('mk.cancel')}
          </button>
          <button
            type="button"
            className="cc-btn cc-btn-lg cc-btn-pri"
            disabled={p.busy || !!problem}
            title={problem ?? undefined}
            onClick={() => p.onSubmit(choiceBody(s, choice))}
          >
            {t('mk.runtime.save')}
          </button>
        </>
      }
    >
      <ServiceSection
        s={s}
        value={choice}
        executors={executors}
        executorOnly={executorOnly}
        onChange={setChoice}
      />
      {p.error ? <div className="ob-err">{p.error}</div> : null}
    </Drawer>
  );
}

/** 用谁的服务: the author's, the address of the workspace's own, or one of its executors. */
function ServicePicker(p: {
  s: Service;
  value: ServiceChoice;
  executors: ModuleExecutor[] | null;
  executorOnly?: boolean;
  onChange: (v: ServiceChoice) => void;
}) {
  const t = useT();
  const icons = { author: ServerIcon, self: ShieldIcon, executor: MonitorIcon } as const;
  const c = p.value;
  const off = (x: RunBy) => !!p.executorOnly && x !== 'executor';
  const pick = (runBy: RunBy) => {
    if (runBy === c.runBy || off(runBy)) return;
    const first = p.executors?.find((r) => r.online) ?? p.executors?.[0];
    p.onChange({ ...c, runBy, runner: c.runner || (first?.id ?? '') });
  };
  return (
    <div className="col g8" role="radiogroup" aria-label={t('mk.svc.title')}>
      {waysOf(p.s).map((x) => {
        const Icon = icons[x];
        // one that can't be picked never shows as picked, even when it is the only way
        const on = c.runBy === x && !off(x);
        return (
          <div
            key={x}
            role="radio"
            tabIndex={off(x) ? -1 : 0}
            aria-checked={on}
            aria-disabled={off(x) || undefined}
            className={`row g10 mk-opt mk-svc${on ? ' is-on' : ''}${off(x) ? ' is-off' : ''}`}
            onClick={() => pick(x)}
            onKeyDown={(e) => {
              if (e.target === e.currentTarget && (e.key === ' ' || e.key === 'Enter')) pick(x);
            }}
          >
            <span className={`cc-radio${on ? ' is-checked' : ''}`} aria-hidden />
            <span className="mk-svc-ic" aria-hidden>
              <Icon width={15} height={15} />
            </span>
            <span className="col grow" style={{ gap: 3, minWidth: 0 }}>
              <span className="f13 w7">{t(`mk.svc.${x}`)}</span>
              <span className="f12 t2">
                {off(x)
                  ? t('e2e.svc_off')
                  : p.executorOnly
                    ? t('e2e.svc_exec_sub')
                    : t(`mk.svc.${x}_sub`)}
              </span>
              {x === 'self' && !off(x) ? (
                <label className="ob-dinp mk-svc-url">
                  <input
                    value={c.url}
                    placeholder={t('mk.svc.url')}
                    aria-label={t('mk.svc.url')}
                    onFocus={() => pick('self')}
                    onChange={(e) => p.onChange({ ...c, runBy: 'self', url: e.target.value })}
                  />
                </label>
              ) : null}
              {x === 'executor' && on ? (
                <div className="mk-svc-url">
                  {p.executors === null ? (
                    <span className="f12 t3">{t('mk.svc.exec_loading')}</span>
                  ) : p.executors.length ? (
                    <PickMenu
                      value={c.runner}
                      options={p.executors.map(
                        (r) => [r.id, <ExecutorFace key={r.id} r={r} />] as const,
                      )}
                      className="cc-select-lg"
                      label={t('mk.svc.exec_pick')}
                      style={{ display: 'block' }}
                      onChange={(runner) => p.onChange({ ...c, runner })}
                    />
                  ) : (
                    <span className="f12 t3">{t('mk.svc.exec_none')}</span>
                  )}
                </div>
              ) : null}
            </span>
          </div>
        );
      })}
      {p.executorOnly ? (
        <div className="row g8 wb-sealed-note is-warn">
          <VaultIcon width={14} height={14} />
          <span>{t('e2e.svc_note')}</span>
        </div>
      ) : null}
    </div>
  );
}

/**
 * 服务启动要填的: the values the author's notes list, handed sealed to the executor only. Values kept
 * on the executor running it are not shown again: blank keeps them.
 */
function EnvFields(p: {
  s: Service;
  value: ServiceChoice;
  executors: ModuleExecutor[] | null;
  onChange: (v: ServiceChoice) => void;
}) {
  const t = useT();
  const env = p.s.deploy?.env ?? [];
  const c = p.value;
  if (c.runBy !== 'executor' || !env.length) return null;
  const keep = keepsEnv(p.s, c);
  const name = p.executors?.find((r) => r.id === c.runner)?.name ?? '';
  return (
    <div className="col g12">
      <div className="row">
        <span className="mk-sec grow">{t('mk.svc.env_title')}</span>
        <span className="f12 t3">{t(keep ? 'mk.svc.env_keep_sub' : 'mk.svc.env_sub')}</span>
      </div>
      {env.map((e) => (
        <EnvInput
          key={e.name}
          e={e}
          keep={keep}
          value={c.env[e.name] ?? ''}
          onChange={(v) => p.onChange({ ...c, env: { ...c.env, [e.name]: v } })}
        />
      ))}
      <EnvSealed env={env} name={name} />
    </div>
  );
}

/** One variable: what it is for, its name, and the box; keep: blank leaves the value there is. */
function EnvInput(p: {
  e: { name: string; description: string; secret?: boolean };
  keep?: boolean;
  value: string;
  onChange: (v: string) => void;
}) {
  const t = useT();
  const { e } = p;
  return (
    <div>
      <div className="ob-flab">
        {e.description || e.name}
        {p.keep ? null : <i className="cc-field-req">*</i>}
        <span className="mono">{e.name}</span>
        {e.secret ? (
          <span className="cc-tag cc-tag-n">
            <LockIcon width={11} height={11} />
            {t('mk.cfg.secret')}
          </span>
        ) : null}
      </div>
      <label className="ob-dinp">
        <input
          className="mono"
          type={e.secret ? 'password' : 'text'}
          autoComplete="off"
          aria-label={e.description || e.name}
          placeholder={p.keep ? t('mk.svc.env_keep') : undefined}
          value={p.value}
          onChange={(ev) => p.onChange(ev.target.value)}
        />
      </label>
    </div>
  );
}

function EnvSealed(p: { env: { secret?: boolean }[]; name: string }) {
  const t = useT();
  if (!p.env.some((e) => e.secret)) return null;
  return (
    <div className="row g6 f12 t3" style={{ alignItems: 'flex-start', lineHeight: 1.55 }}>
      <LockIcon width={12} height={12} style={{ flex: 'none', marginTop: 3 }} />
      <span>{t('mk.svc.env_sealed', { name: p.name || t('mk.svc.exec_this') })}</span>
    </div>
  );
}

/** How many variables the version on offer adds, for the executor here to start it with. */
export const addedEnv = (m: ModuleRow) => m.service?.upgrade_env?.filter((e) => e.added) ?? [];

/**
 * What has to be filled in to upgrade: the variables the new version adds. With 数据加密 on the values
 * kept cannot be opened to add to them, so every one is asked for again.
 */
export function useUpgradeEnv(m: ModuleRow) {
  const sealed = useSealed();
  const [values, setValues] = useState<Record<string, string>>({});
  const fields = sealed ? (m.service?.upgrade_env ?? []) : addedEnv(m);
  const blank = fields.filter((e) => !values[e.name]?.trim());
  return {
    fields,
    sealed,
    values,
    setValues,
    blank,
    body: fields.length
      ? { deploy_env: Object.fromEntries(fields.map((e) => [e.name, values[e.name] ?? ''])) }
      : {},
  };
}

/** 新版本启动要填的 (定稿图 `PC-插件市场-新版本要填启动变量`). */
export function UpgradeEnvFields(p: { m: ModuleRow; env: ReturnType<typeof useUpgradeEnv> }) {
  const t = useT();
  const { fields, sealed, values, setValues } = p.env;
  if (!fields.length) return null;
  return (
    <div className="col g12">
      <div className="row g10">
        <span className="mk-sec grow">{t('mk.rv.env')}</span>
        <span className="f12 t3">{t(sealed ? 'mk.rv.env_all' : 'mk.rv.env_sub')}</span>
      </div>
      {fields.map((e) => (
        <EnvInput
          key={e.name}
          e={e}
          value={values[e.name] ?? ''}
          onChange={(v) => setValues({ ...values, [e.name]: v })}
        />
      ))}
      <EnvSealed env={fields} name={p.m.service?.executor?.name ?? ''} />
    </div>
  );
}

/** host or host:port, as the executor's egress takes them (EgressHost) */
const HOST_RE = /^[a-z0-9]([a-z0-9.-]*[a-z0-9])?(:[0-9]{1,5})?$/;

/**
 * 服务要连外面的 (AC4d-3c): the author's hosts, locked, and the ones the installer adds — a service of
 * their own the author could not name. Nothing else gets out of the executor for it.
 */
function HostsField(p: { s: Service; value: ServiceChoice; onChange: (v: ServiceChoice) => void }) {
  const t = useT();
  const c = p.value;
  if (c.runBy !== 'executor') return null;
  return (
    <div className="col g10">
      <div className="row">
        <span className="mk-sec grow">{t('mk.svc.hosts_title')}</span>
        <span className="f12 t3">{t('mk.svc.hosts_sub')}</span>
      </div>
      <HostChips
        locked={p.s.deploy?.hosts ?? []}
        mine={t('mk.svc.hosts_mine')}
        value={c.hosts}
        onChange={(hosts) => p.onChange({ ...c, hosts })}
      />
      <div className="row g6 f12 t3" style={{ alignItems: 'flex-start', lineHeight: 1.55 }}>
        <ShieldIcon width={12} height={12} style={{ flex: 'none', marginTop: 3 }} />
        <span>{t('mk.svc.hosts_note')}</span>
      </div>
    </div>
  );
}

/** Addresses a service may connect to: the locked ones of somebody else, and one's own. */
export function HostChips(p: {
  locked?: string[];
  /** said on one's own, beside locked ones */
  mine?: string;
  value: string[];
  onChange: (hosts: string[]) => void;
}) {
  const t = useT();
  const [adding, setAdding] = useState<string | null>(null);
  const locked = p.locked ?? [];
  const add = () => {
    const h = (adding ?? '')
      .trim()
      .toLowerCase()
      .replace(/^https?:\/\//, '')
      .replace(/\/.*$/, '');
    if (h && HOST_RE.test(h) && !locked.includes(h) && !p.value.includes(h))
      p.onChange([...p.value, h]);
    setAdding(null);
  };
  return (
    <div className="row g6" style={{ flexWrap: 'wrap' }}>
      {locked.map((h) => (
        <span key={h} className="cc-chip mono">
          <LockIcon width={11} height={11} />
          {h}
        </span>
      ))}
      {p.value.map((h) => (
        <span key={h} className={`cc-chip mono${p.mine ? ' is-selected' : ''}`}>
          {h}
          {p.mine ? <span className="f11 mk-host-mine">{p.mine}</span> : null}
          <button
            type="button"
            className="mk-host-x"
            aria-label={t('mk.svc.hosts_remove', { host: h })}
            onClick={() => p.onChange(p.value.filter((x) => x !== h))}
          >
            <CloseIcon width={11} height={11} />
          </button>
        </span>
      ))}
      {adding === null ? (
        <button type="button" className="cc-chip" onClick={() => setAdding('')}>
          <PlusIcon width={12} height={12} />
          {t('mk.svc.hosts_add')}
        </button>
      ) : (
        <label className="ob-dinp mk-host-in">
          <input
            autoFocus
            className="mono"
            value={adding}
            placeholder={t('mk.svc.hosts_ph')}
            aria-label={t('mk.svc.hosts_add')}
            onChange={(e) => setAdding(e.target.value)}
            onBlur={add}
            onKeyDown={(e) => {
              if (e.key === 'Enter') add();
              if (e.key === 'Escape') setAdding(null);
            }}
          />
        </label>
      )}
    </div>
  );
}

/** 用谁的服务 and, on an executor, what its service starts with. */
export function ServiceSection(p: {
  s: Service;
  value: ServiceChoice;
  executors: ModuleExecutor[] | null;
  executorOnly?: boolean;
  onChange: (v: ServiceChoice) => void;
}) {
  const t = useT();
  if (!waysOf(p.s).length) return null;
  return (
    <>
      <div className="col g10">
        <span className="mk-sec">{t('mk.svc.title')}</span>
        <ServicePicker {...p} />
      </div>
      <HostsField {...p} />
      <EnvFields {...p} />
    </>
  );
}

const valueOf = (f: PluginSettingField, v: unknown) =>
  f.type === 'number' && typeof v === 'string' && v.trim() !== '' ? Number(v) : v;

/** 安装「X」: what the workspace fills, who fills the rest, 谁能用上, what it may reach and bring. */
export function InstallDrawer(p: {
  m: ModuleRow;
  audience: Audience | null;
  busy: boolean;
  error: string | null;
  onClose: () => void;
  loadExecutors: () => Promise<ModuleExecutor[]>;
  onSubmit: (body: InstallModuleRequest) => void;
}) {
  const t = useT();
  const { m } = p;
  const fields = fieldsOf(m);
  // a secret with its purpose is sent to the service only once agreed to, item by item (06 §12.7 第 8 条)
  const secrets = fields.filter((f) => f.secret && f.purpose);
  const rest = fields.filter((f) => !secrets.includes(f));
  const ours = rest.filter((f) => f.scope === 'workspace');
  const theirs = rest.filter((f) => f.scope === 'user');
  const [values, setValues] = useState<Record<string, unknown>>({});
  const [agreed, setAgreed] = useState<ReadonlySet<string>>(
    () => new Set(secrets.map((f) => f.key)),
  );
  const [policy, setPolicy] = useState<InstallPolicy>(m.install_policy ?? EVERYBODY);
  const [scopes, setScopes] = useState<ReadonlySet<HostScope>>(
    () => new Set(m.host_scopes.map((x) => x.scope)),
  );
  const service = m.service;
  const executorOnly = useExecutorOnly(m);
  const [choice, setChoice] = useState<ServiceChoice>(() =>
    service
      ? firstChoice(service, executorOnly)
      : { runBy: 'author', url: '', runner: '', env: {}, hosts: [] },
  );
  const executors = useExecutors(service, p.loadExecutors);
  const noService = service ? choiceProblem(service, choice, t, executorOnly) : null;
  const missing = [
    ...ours,
    ...secrets.filter((f) => f.scope === 'workspace' && agreed.has(f.key)),
  ].filter((f) => f.required && !settingFilled(valueOf(f, values[f.key])));
  const flip = (k: HostScope) => {
    const next = new Set(scopes);
    if (!next.delete(k)) next.add(k);
    setScopes(next);
  };
  const submit = () => {
    const filled = Object.fromEntries(
      [...ours, ...secrets.filter((f) => f.scope === 'workspace' && agreed.has(f.key))]
        .map((f) => [f.key, valueOf(f, values[f.key])] as const)
        .filter(([, v]) => settingFilled(v)),
    );
    p.onSubmit({
      host_scopes: m.host_scopes.map((x) => x.scope).filter((x) => scopes.has(x)),
      policy,
      ...(Object.keys(filled).length ? { settings: filled } : {}),
      ...(secrets.length
        ? { secrets: secrets.map((f) => f.key).filter((k) => agreed.has(k)) }
        : {}),
      ...(service ? choiceBody(service, choice) : {}),
    });
  };
  return (
    <Drawer
      icon={<PluginMark item={markOf(m)} size={40} />}
      title={
        <div className="row g8">
          <span className="ell" style={{ fontSize: 17, fontWeight: 800 }}>
            {t('mk.ask.install', { name: m.name })}
          </span>
          {m.official ? <span className="cc-tag cc-tag-n">{t('mk.badge.official')}</span> : null}
        </div>
      }
      sub={t('mk.ask.install_sub')}
      width={560}
      gap={16}
      onClose={p.onClose}
      footer={
        <>
          <span className="f12 t3 grow">
            {t(
              service && choice.runBy === 'executor'
                ? 'mk.inst.foot_exec'
                : secrets.length
                  ? 'mk.inst.foot_secrets'
                  : 'mk.inst.foot',
            )}
          </span>
          <button type="button" className="cc-btn cc-btn-lg cc-btn-sec" onClick={p.onClose}>
            {t('mk.cancel')}
          </button>
          <button
            type="button"
            className="cc-btn cc-btn-lg cc-btn-pri"
            disabled={p.busy || missing.length > 0 || !!noService}
            title={
              noService
                ? noService
                : missing.length
                  ? t('mk.inst.missing', {
                      names: missing.map((f) => f.title).join(t('ob.list_sep')),
                    })
                  : undefined
            }
            onClick={submit}
          >
            <DownloadIcon width={14} height={14} />
            {t(m.state === 'uninstalled' ? 'mk.reinstall' : 'mk.install')}
          </button>
        </>
      }
    >
      {service ? (
        <ServiceSection
          s={service}
          value={choice}
          executors={executors}
          executorOnly={executorOnly}
          onChange={setChoice}
        />
      ) : null}
      {secrets.length ? (
        <div className="col">
          <div className="row" style={{ marginBottom: 2 }}>
            <span className="mk-sec grow">{t('mk.sk.title')}</span>
            <span className="f12 t3">{t('mk.sk.title_sub')}</span>
          </div>
          {secrets.map((f) => {
            const on = agreed.has(f.key);
            return (
              <div key={f.key} className="row g10 mk-sk">
                <button
                  type="button"
                  role="checkbox"
                  aria-checked={on}
                  aria-label={f.title}
                  className={`cc-checkbox${on ? ' is-checked' : ''}`}
                  onClick={() => {
                    const next = new Set(agreed);
                    if (!next.delete(f.key)) next.add(f.key);
                    setAgreed(next);
                  }}
                >
                  {on ? <CheckBoldIcon width={11} height={11} /> : null}
                </button>
                <span className="col grow" style={{ gap: 4, minWidth: 0 }}>
                  <span className="row g6">
                    <span className="f13 w7">{f.title}</span>
                    <span className="cc-tag cc-tag-n">
                      <LockIcon width={11} height={11} />
                      {t('mk.cfg.secret')}
                    </span>
                    <span className={`cc-tag cc-tag-${f.scope === 'user' ? 'p' : 'b'}`}>
                      {t(`mk.rv.fill.${f.scope === 'user' ? 'user' : 'workspace'}`)}
                    </span>
                  </span>
                  <span className="f12 t2">{t('mk.sk.purpose', { purpose: f.purpose })}</span>
                  {!on ? (
                    <span className="f12 t3">{t('mk.sk.off')}</span>
                  ) : f.scope === 'user' ? (
                    <span className="f12 t3">{t('mk.sk.later')}</span>
                  ) : (
                    <div className="mk-sk-in">
                      <FieldInput
                        f={f}
                        value={values[f.key]}
                        onChange={(v) => setValues({ ...values, [f.key]: v })}
                      />
                    </div>
                  )}
                </span>
              </div>
            );
          })}
          <div className="cc-banner cc-banner-info" style={{ marginTop: 8 }}>
            <KeyIcon width={15} height={15} style={{ flex: 'none', marginTop: 2 }} />
            <span>{t('mk.sk.bound')}</span>
          </div>
        </div>
      ) : null}
      {ours.length ? (
        <div className="col g12">
          <div className="row">
            <span className="mk-sec grow">{t('mk.inst.ours')}</span>
            <span className="f12 t3">{t('mk.cfg.ours_sub')}</span>
          </div>
          {ours.map((f) => (
            <div key={f.key}>
              <div className="ob-flab">
                {f.title}
                {f.required ? <i className="cc-field-req">*</i> : null}
                {f.description ? <span>{f.description}</span> : null}
              </div>
              <FieldInput
                f={f}
                value={values[f.key]}
                onChange={(v) => setValues({ ...values, [f.key]: v })}
              />
            </div>
          ))}
        </div>
      ) : null}
      {theirs.length ? (
        <div className="cc-banner cc-banner-info">
          <KeyIcon width={15} height={15} style={{ flex: 'none', marginTop: 2 }} />
          <span>
            <b>
              {t('mk.inst.theirs', { names: theirs.map((f) => f.title).join(t('ob.list_sep')) })}
            </b>
            {t('mk.inst.theirs_sub')}
          </span>
        </div>
      ) : null}
      <div className="col g10">
        <span className="mk-sec">{t('mk.policy.title')}</span>
        <PolicyPicker value={policy} audience={p.audience} onChange={setPolicy} />
      </div>
      {m.host_scopes.length ? (
        <div className="col">
          <div className="row" style={{ marginBottom: 4 }}>
            <span className="mk-sec grow">{t('mk.ask.scopes')}</span>
          </div>
          {m.host_scopes.map((x) => (
            <div key={x.scope} className="wb-kv">
              <span>{t(`mk.scope.${x.scope}`)}</span>
              <button
                type="button"
                role="checkbox"
                aria-checked={scopes.has(x.scope)}
                aria-label={t(`mk.scope.${x.scope}`)}
                className={`cc-checkbox${scopes.has(x.scope) ? ' is-checked' : ''}`}
                onClick={() => flip(x.scope)}
              >
                {scopes.has(x.scope) ? <CheckBoldIcon width={11} height={11} /> : null}
              </button>
            </div>
          ))}
        </div>
      ) : null}
      <PermList m={m} />
      {m.state === 'uninstalled' && m.snapshot_expires_at ? (
        <div className="f12 t3">{t('mk.ask.reinstall_sub')}</div>
      ) : null}
      {p.error ? <div className="ob-err">{p.error}</div> : null}
    </Drawer>
  );
}

/** 装好后要填的配置: each field, who fills it, sealed or not. */
export function ConfigCard(p: { m: ModuleRow }) {
  const t = useT();
  const fields = fieldsOf(p.m);
  if (!fields.length) return null;
  return (
    <div className="card mk-card">
      <div className="row" style={{ marginBottom: 4 }}>
        <span className="mk-sec">{t('mk.cfg.title')}</span>
      </div>
      {fields.map((f) => (
        <div key={f.key} className="mk-cfg">
          <div className="row g6">
            <span className="f13 w7">{f.title}</span>
            {f.secret ? (
              <span className="cc-tag cc-tag-n">
                <LockIcon width={11} height={11} />
                {t('mk.cfg.secret')}
              </span>
            ) : null}
          </div>
          <div className="f12 t3">
            {t(
              `mk.cfg.${f.scope === 'user' ? 'theirs' : f.scope === 'project' ? 'project' : 'ours'}_sub`,
            )}
          </div>
        </div>
      ))}
    </div>
  );
}

/**
 * 谁能用上, once installed: the policy for all, a way to change it for who manages plugins, and for a
 * member named for 可安装 a way to install it for themselves or take it off.
 */
export function ForMeCard(p: {
  m: ModuleRow;
  audience: Audience | null;
  onEdit: () => void;
  onMine: (on: boolean) => Promise<unknown>;
}) {
  const t = useT();
  const { m } = p;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (m.state !== 'enabled' || !m.install_policy) return null;
  const mine = (on: boolean) => {
    setBusy(true);
    setError(null);
    p.onMine(on)
      .catch((e: unknown) => setError(errText(e)))
      .finally(() => setBusy(false));
  };
  const self = m.install_policy.mode === 'self';
  return (
    <div className="card mk-card">
      <div className="row g8">
        <span className="mk-sec">{t('mk.policy.title')}</span>
        <span className="grow" />
        {m.manage.allowed ? (
          <button type="button" className="cc-btn cc-btn-sm cc-btn-sec" onClick={p.onEdit}>
            {t('mk.policy.edit')}
          </button>
        ) : null}
      </div>
      <div className="f13 t2" style={{ marginTop: 6 }}>
        {policyLine(m.install_policy, p.audience, t)}
      </div>
      <div className="row g8" style={{ marginTop: 8 }}>
        <span className={`f12 w6 ${m.for_me === 'on' ? 'mk-ok' : 't3'}`}>
          {t(`mk.policy.for_me.${m.for_me ?? 'off'}`)}
        </span>
        <span className="grow" />
        {self && m.for_me === 'available' ? (
          <button
            type="button"
            className="cc-btn cc-btn-sm cc-btn-pri"
            disabled={busy}
            onClick={() => mine(true)}
          >
            {t('mk.policy.mine_on')}
          </button>
        ) : self && m.for_me === 'on' ? (
          <button
            type="button"
            className="cc-btn cc-btn-sm cc-btn-sec"
            disabled={busy}
            onClick={() => mine(false)}
          >
            {t('mk.policy.mine_off')}
          </button>
        ) : null}
      </div>
      {error ? <div className="wb-err">{error}</div> : null}
    </div>
  );
}

/** Changing 谁能用上 of an installed plugin. */
export function PolicyDialog(p: {
  m: ModuleRow;
  audience: Audience | null;
  busy: boolean;
  error: string | null;
  onClose: () => void;
  onSubmit: (v: InstallPolicy) => void;
}) {
  const t = useT();
  const [v, setV] = useState<InstallPolicy>(p.m.install_policy ?? EVERYBODY);
  return (
    <Dialog
      width={520}
      icon={<PluginMark item={markOf(p.m)} size={36} />}
      iconClass="mk-dlg-ic"
      title={t('mk.policy.ask', { name: p.m.name })}
      sub={t('mk.policy.ask_sub')}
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
            disabled={p.busy}
            onClick={() => p.onSubmit(v)}
          >
            {t('mk.policy.save')}
          </button>
        </>
      }
    >
      <div className="col mk-dlg-body">
        <PolicyPicker value={v} audience={p.audience} onChange={setV} />
        <PermList m={p.m} />
        {p.error ? <div className="wb-err">{p.error}</div> : null}
      </div>
    </Dialog>
  );
}
