// Installing a plugin and who it is on for (06 §12.6 第 3 条; design PC-插件市场-安装填配置): the drawer
// fills what the workspace fills once, says what each person fills later, picks 谁能用上 and lists the
// permissions it brings. The detail page shows what is filled after install and, once installed, who it
// is on for: who manages plugins changes that, a member named for 可安装 installs it for themselves.
import {
  configFields,
  settingFilled,
  type HostScope,
  type InstallModuleRequest,
  type InstallPolicy,
  type ModuleRow,
  type PluginSettingField,
} from '@cloudcraft/core-protocol';
import {
  CheckBoldIcon,
  ChevronDownIcon,
  DownloadIcon,
  KeyIcon,
  LockIcon,
  useT,
} from '@cloudcraft/ui-kit';
import { useEffect, useState } from 'react';
import { Drawer } from './onboarding-drawers.tsx';
import { errText } from './onboarding-parts.tsx';
import { roleName } from './org-parts.tsx';
import { PluginMark } from './plugin-slots.tsx';
import { Dialog } from './review-dialogs.tsx';
import { Pick as PickMenu } from './settings-parts.tsx';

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
  const ours = fields.filter((f) => f.scope === 'workspace');
  const theirs = fields.filter((f) => f.scope === 'user');
  const [values, setValues] = useState<Record<string, unknown>>({});
  const [policy, setPolicy] = useState<InstallPolicy>(m.install_policy ?? EVERYBODY);
  const [scopes, setScopes] = useState<ReadonlySet<HostScope>>(
    () => new Set(m.host_scopes.map((x) => x.scope)),
  );
  const missing = ours.filter((f) => f.required && !settingFilled(valueOf(f, values[f.key])));
  const flip = (k: HostScope) => {
    const next = new Set(scopes);
    if (!next.delete(k)) next.add(k);
    setScopes(next);
  };
  const submit = () => {
    const filled = Object.fromEntries(
      ours
        .map((f) => [f.key, valueOf(f, values[f.key])] as const)
        .filter(([, v]) => settingFilled(v)),
    );
    p.onSubmit({
      host_scopes: m.host_scopes.map((x) => x.scope).filter((x) => scopes.has(x)),
      policy,
      ...(Object.keys(filled).length ? { settings: filled } : {}),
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
          <span className="f12 t3 grow">{t('mk.inst.foot')}</span>
          <button type="button" className="cc-btn cc-btn-lg cc-btn-sec" onClick={p.onClose}>
            {t('mk.cancel')}
          </button>
          <button
            type="button"
            className="cc-btn cc-btn-lg cc-btn-pri"
            disabled={p.busy || missing.length > 0}
            title={
              missing.length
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
              </div>
            ))}
          </div>
        ) : (
          <div className="f13 t2">{t('mk.perm.none')}</div>
        )}
      </div>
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
  if (m.state !== 'enabled' || !m.install_policy || m.projected) return null;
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
        {p.error ? <div className="wb-err">{p.error}</div> : null}
      </div>
    </Dialog>
  );
}
