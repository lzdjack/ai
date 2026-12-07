// Installing a plugin and who it is on for (06 §12.6 第 3 条; design PC-插件市场-安装填配置): the drawer
// fills what the workspace fills once, says what each person fills later, picks 谁能用上 and lists the
// permissions it brings. The detail page shows what is filled after install and, once installed, who it
// is on for: who manages plugins changes that, a member named for 可安装 installs it for themselves.
// A remote package made elsewhere also asks whose service it uses (06 §12.6 第 4 条): the author's, of
// which the market warns, or one the workspace deploys itself after the author's notes.
import {
  configFields,
  settingFilled,
  type HostScope,
  type InstallModuleRequest,
  type InstallPolicy,
  type ModuleRow,
  type PluginSettingField,
  type RunBy,
} from '@cloudcraft/core-protocol';
import {
  CheckBoldIcon,
  ChevronDownIcon,
  DownloadIcon,
  KeyIcon,
  LockIcon,
  ServerIcon,
  ShieldIcon,
  useT,
  WarnIcon,
} from '@cloudcraft/ui-kit';
import { useEffect, useState } from 'react';
import { Drawer } from './onboarding-drawers.tsx';
import { errText } from './onboarding-parts.tsx';
import { roleName } from './org-parts.tsx';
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
  );
}

type Service = NonNullable<ModuleRow['service']>;

/** The ways of running it there are: the author's when they host it, one's own after their notes. */
// 我的执行器 (M3t) waits for its design
const waysOf = (s: Service): ('author' | 'self')[] => [
  ...(s.hosted ? (['author'] as const) : []),
  ...(s.deploy ? (['self'] as const) : []),
];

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

/** 用谁的服务: the author's, or the address of the workspace's own. */
function ServicePicker(p: {
  s: Service;
  value: RunBy;
  url: string;
  onChange: (v: RunBy) => void;
  onUrl: (url: string) => void;
}) {
  const t = useT();
  const icons = { author: ServerIcon, self: ShieldIcon } as const;
  return (
    <div className="col g8" role="radiogroup" aria-label={t('mk.svc.title')}>
      {waysOf(p.s).map((x) => {
        const Icon = icons[x];
        const on = p.value === x;
        return (
          <div
            key={x}
            role="radio"
            tabIndex={0}
            aria-checked={on}
            className={`row g10 mk-opt mk-svc${on ? ' is-on' : ''}`}
            onClick={() => p.onChange(x)}
            onKeyDown={(e) => {
              if (e.key === ' ' || e.key === 'Enter') p.onChange(x);
            }}
          >
            <span className={`cc-radio${on ? ' is-checked' : ''}`} aria-hidden />
            <span className="mk-svc-ic" aria-hidden>
              <Icon width={15} height={15} />
            </span>
            <span className="col grow" style={{ gap: 3, minWidth: 0 }}>
              <span className="f13 w7">{t(`mk.svc.${x}`)}</span>
              <span className="f12 t2">{t(`mk.svc.${x}_sub`)}</span>
              {x === 'self' ? (
                <label className="ob-dinp mk-svc-url">
                  <input
                    value={p.url}
                    placeholder={t('mk.svc.url')}
                    aria-label={t('mk.svc.url')}
                    onFocus={() => p.onChange('self')}
                    onChange={(e) => p.onUrl(e.target.value)}
                  />
                </label>
              ) : null}
            </span>
          </div>
        );
      })}
    </div>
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
  const [runBy, setRunBy] = useState<RunBy>(service && !service.hosted ? 'self' : 'author');
  const [url, setUrl] = useState('');
  const noUrl = !!service && runBy === 'self' && !url.trim();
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
      ...(service
        ? { run_by: runBy, ...(runBy === 'self' ? { service_url: url.trim() } : {}) }
        : {}),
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
            {t(secrets.length ? 'mk.inst.foot_secrets' : 'mk.inst.foot')}
          </span>
          <button type="button" className="cc-btn cc-btn-lg cc-btn-sec" onClick={p.onClose}>
            {t('mk.cancel')}
          </button>
          <button
            type="button"
            className="cc-btn cc-btn-lg cc-btn-pri"
            disabled={p.busy || missing.length > 0 || noUrl}
            title={
              noUrl
                ? t('mk.svc.url_missing')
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
      {service && waysOf(service).length ? (
        <div className="col g10">
          <span className="mk-sec">{t('mk.svc.title')}</span>
          <ServicePicker s={service} value={runBy} url={url} onChange={setRunBy} onUrl={setUrl} />
        </div>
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
