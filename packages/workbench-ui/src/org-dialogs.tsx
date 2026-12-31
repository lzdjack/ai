// The dialogs of 设置 → 成员与身份 (06 §2.3; design PC-组织-添加编辑成员 / 停用交接 / 部门默认设置):
// inviting with a preset role and department, a member's roles and departments, a department's
// default projects, a new department or role, and deactivating a member with a successor.
import {
  ORG_PROJECT_ACCESS,
  type ConnectorRow,
  type CreatedInvitation,
  type IdentityRow,
  type Member,
  type MemberHandover,
  type OrgUnitRow,
  type ProjectRow,
  type ResetLink,
  type RoleRow,
} from '@cloudcraft/core-protocol';
import {
  Avatar,
  CheckIcon,
  ClockIcon,
  CloseIcon,
  CopyIcon,
  LayersIcon,
  LinkIcon,
  PlusIcon,
  ShieldIcon,
  useT,
} from '@cloudcraft/ui-kit';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { dayTime } from './intake-parts.tsx';
import { errText } from './onboarding-parts.tsx';
import { day, primaryUnit, roleName, unitTree, type OrgCalls } from './org-parts.tsx';
import { Pick } from './workflow-panel.tsx';

type Access = (typeof ORG_PROJECT_ACCESS)[number];

/** The large centred dialog of the org designs (cc-dialog-lg with drawer head / body / foot). */
function OrgDialog(p: {
  size?: 'sm' | 'lg';
  head: ReactNode;
  title: string;
  sub: ReactNode;
  onClose: () => void;
  children: ReactNode;
  footer: ReactNode;
}) {
  const t = useT();
  return (
    <>
      <div className="cc-scrim" onClick={p.onClose} />
      <div
        className={`cc-dialog cc-dialog-${p.size ?? 'lg'} org-dlg`}
        role="dialog"
        aria-modal="true"
      >
        <div className="cc-drawer-hd">
          {p.head}
          <div className="col grow" style={{ minWidth: 0 }}>
            <div className="org-dlg-t">{p.title}</div>
            <div className="f12 t3 ell" style={{ marginTop: 2 }}>
              {p.sub}
            </div>
          </div>
          <button type="button" className="cc-close" aria-label={t('ob.close')} onClick={p.onClose}>
            <CloseIcon width={15} height={15} />
          </button>
        </div>
        <div className="cc-drawer-bd org-dlg-bd">{p.children}</div>
        <div className="cc-drawer-ft">{p.footer}</div>
      </div>
    </>
  );
}

const UnitIcon = () => (
  <span className="org-icbox">
    <LayersIcon width={18} height={18} strokeWidth={2.2} />
  </span>
);

/** department choices in tree order, indented */
function unitChoices(units: OrgUnitRow[], none: string) {
  return [
    { key: null, label: none },
    ...unitTree(units).map(({ unit, depth }) => ({
      key: unit.id,
      label: <span style={{ paddingLeft: depth * 12 }}>{unit.name}</span>,
    })),
  ];
}

const copy = (text: string) => void navigator.clipboard?.writeText(text).catch(() => {});

// ---------- invite ----------

export function InviteDialog(p: {
  calls: OrgCalls;
  roles: RoleRow[];
  units: OrgUnitRow[];
  /** the department selected in the tree, preset */
  unitId: string | null;
  /** to preset the role most members hold */
  members: Member[];
  /** what the AI filled in (docs/10 §6.6) */
  start?: { key: string; email?: string; role_key?: string };
  onClose: () => void;
  /** closed after the link was shown */
  onDone?: () => void;
}) {
  const t = useT();
  const choices = p.roles.filter((r) => !r.is_owner);
  const [email, setEmail] = useState(p.start?.email ?? '');
  const [role, setRole] = useState<string>(() => {
    if (p.start?.role_key) return p.start.role_key;
    const held = (k: string) =>
      p.members.filter((m) => m.status === 'active' && m.roles.includes(k)).length;
    return [...choices].sort((a, b) => held(b.key) - held(a.key))[0]?.key ?? '';
  });
  const [unit, setUnit] = useState<string | null>(p.unitId);
  const [made, setMade] = useState<CreatedInvitation | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const close = made && p.onDone ? p.onDone : p.onClose;
  const create = async () => {
    setBusy(true);
    setError(null);
    try {
      setMade(
        await p.calls.invite(
          {
            role_key: role,
            ...(email.trim() ? { email: email.trim() } : {}),
            ...(unit ? { org_unit_id: unit } : {}),
          },
          p.start?.key,
        ),
      );
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <OrgDialog
      head={
        <span className="org-icbox">
          <PlusIcon width={18} height={18} strokeWidth={2.4} />
        </span>
      }
      title={t('org.inv.title')}
      sub={t('org.inv.sub')}
      onClose={close}
      footer={
        made ? (
          <>
            <span className="f11 t3 grow">
              {t('org.inv.until', { at: dayTime(made.expires_at) })}
            </span>
            <button type="button" className="cc-btn cc-btn-sm cc-btn-pri" onClick={close}>
              {t('org.done')}
            </button>
          </>
        ) : (
          <>
            <span className="f11 t3 grow">{t('org.inv.note')}</span>
            <button type="button" className="cc-btn cc-btn-sm cc-btn-glass" onClick={p.onClose}>
              {t('org.cancel')}
            </button>
            <button
              type="button"
              className="cc-btn cc-btn-sm cc-btn-pri"
              disabled={busy || !role}
              onClick={() => void create()}
            >
              <LinkIcon width={13} height={13} />
              {t('org.inv.create')}
            </button>
          </>
        )
      }
    >
      {made ? (
        <>
          <div className="cc-field">
            <div className="cc-field-hd">{t('org.inv.link')}</div>
            <div className="cc-input cc-input-sm">
              <span className="mono f12 grow ell">{made.link}</span>
              <button type="button" className="ob-lnk f12" onClick={() => copy(made.link)}>
                {t('org.inv.copy')}
              </button>
            </div>
          </div>
          <div className="cc-field">
            <div className="cc-field-hd">{t('org.inv.code')}</div>
            <div className="cc-input cc-input-sm">
              <span className="mono f12 grow">{made.short_code}</span>
              <button type="button" className="ob-lnk f12" onClick={() => copy(made.short_code)}>
                {t('org.inv.copy')}
              </button>
            </div>
          </div>
          <div className="f11 t3">{t('org.inv.once')}</div>
        </>
      ) : (
        <>
          <div className="cc-field">
            <div className="cc-field-hd">
              <span>{t('org.inv.email')}</span>
              <span className="cc-field-hint">{t('org.inv.email_hint')}</span>
            </div>
            <label className="cc-input cc-input-sm">
              <input
                value={email}
                placeholder={t('org.inv.email_ph')}
                onChange={(e) => setEmail(e.target.value)}
              />
            </label>
          </div>
          <div className="org-grid2">
            <div className="cc-field">
              <div className="cc-field-hd">{t('org.inv.role')}</div>
              <Pick
                value={role}
                choices={choices.map((r) => ({ key: r.key, label: roleName(t, r) }))}
                onChange={(k) => k && setRole(k)}
                menuMax={240}
              />
            </div>
            <div className="cc-field">
              <div className="cc-field-hd">{t('org.inv.unit')}</div>
              <Pick
                value={unit}
                choices={unitChoices(p.units, t('org.unit.none'))}
                onChange={setUnit}
                menuMax={240}
              />
            </div>
          </div>
        </>
      )}
      {error ? <div className="ob-err">{error}</div> : null}
    </OrgDialog>
  );
}

// ---------- a member's roles and departments ----------

interface Second {
  org_unit_id: string;
  expires: string;
}

export function MemberDialog(p: {
  calls: OrgCalls;
  member: Member;
  roles: RoleRow[];
  units: OrgUnitRow[];
  /** ticket-source connectors and the member's identities in them (read only here) */
  sources: ConnectorRow[];
  identities: IdentityRow[];
  canManage: boolean;
  /** offered for an active member who is not the caller */
  onDeactivate?: () => void;
  /** 生成重置链接: self-hosted without mail, for an active member who is not the caller */
  onResetLink?: (() => void) | undefined;
  onClose: () => void;
  onSaved: () => void;
}) {
  const t = useT();
  const m = p.member;
  const startRoles = p.roles.filter((r) => m.roles.includes(r.key)).map((r) => r.id);
  const [roleIds, setRoleIds] = useState<string[]>(startRoles);
  const [primary, setPrimary] = useState<string | null>(primaryUnit(m) ?? null);
  const [seconds, setSeconds] = useState<Second[]>(
    m.org_units
      .filter((o) => !o.is_primary)
      .map((o) => ({ org_unit_id: o.org_unit_id, expires: day(o.expires_at) })),
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const unitName = (id: string) => p.units.find((u) => u.id === id)?.name ?? '';
  const ro = !p.canManage || m.status !== 'active';

  // the chosen roles see only the projects granted to them: say so (design's orange note)
  const chosen = p.roles.filter((r) => roleIds.includes(r.id));
  const narrow =
    chosen.length > 0 &&
    !chosen.some(
      (r) =>
        r.permissions.includes('core:*') ||
        r.permissions.includes('core:members:view') ||
        r.permissions.includes('core:projects:view_all'),
    );

  const toggleRole = (id: string) =>
    setRoleIds((xs) =>
      xs.includes(id) ? (xs.length > 1 ? xs.filter((x) => x !== id) : xs) : [...xs, id],
    );
  const taken = new Set([primary, ...seconds.map((s) => s.org_unit_id)]);

  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      const sameRoles =
        roleIds.length === startRoles.length && roleIds.every((x) => startRoles.includes(x));
      if (!sameRoles)
        await p.calls.setMemberRoles(m.user_id, { role_ids: roleIds, was: startRoles });
      await p.calls.setMemberOrgUnits(m.user_id, {
        primary_org_unit_id: primary,
        secondments: seconds.map((s) => ({
          org_unit_id: s.org_unit_id,
          expires_at: s.expires ? new Date(`${s.expires}T23:59:59`).toISOString() : null,
        })),
        was: m.org_units,
      });
      p.onSaved();
    } catch (e) {
      setError(errText(e));
      setBusy(false);
    }
  };

  return (
    <OrgDialog
      head={
        <Avatar name={m.display_name} label={m.display_name.slice(0, 2)} size={36} fontSize={13} />
      }
      title={t('org.mem.edit', { name: m.display_name })}
      sub={
        <>
          <span className="mono">{m.email}</span>
          {primary ? ` · ${unitName(primary)}` : ''} · {t('org.mem.edit_sub')}
        </>
      }
      onClose={p.onClose}
      footer={
        <>
          {p.onDeactivate && p.canManage ? (
            <button
              type="button"
              className="cc-btn cc-btn-sm cc-btn-red"
              style={p.onResetLink ? undefined : { marginRight: 'auto' }}
              onClick={p.onDeactivate}
            >
              {t('org.mem.deactivate')}
            </button>
          ) : null}
          {p.onResetLink ? (
            <button
              type="button"
              className="cc-btn cc-btn-sm cc-btn-glass"
              style={{ marginRight: 'auto' }}
              onClick={p.onResetLink}
            >
              {t('org.mem.reset_link')}
            </button>
          ) : null}
          {!(p.onDeactivate && p.canManage) && !p.onResetLink ? <span className="grow" /> : null}
          <button type="button" className="cc-btn cc-btn-sm cc-btn-glass" onClick={p.onClose}>
            {ro ? t('org.close') : t('org.cancel')}
          </button>
          {ro ? null : (
            <button
              type="button"
              className="cc-btn cc-btn-sm cc-btn-pri"
              disabled={busy}
              onClick={() => void save()}
            >
              <CheckIcon width={13} height={13} strokeWidth={2.6} />
              {t('org.mem.save')}
            </button>
          )}
        </>
      }
    >
      <div className="org-grid2 is-wide">
        <div className="cc-field">
          <div className="cc-field-hd">{t('org.mem.roles')}</div>
          <div className="row g6" style={{ flexWrap: 'wrap' }}>
            {p.roles.map((r) => {
              const on = roleIds.includes(r.id);
              return (
                <button
                  key={r.id}
                  type="button"
                  className={`cc-btn cc-btn-xs ${on ? 'cc-btn-pri' : 'cc-btn-glass'}`}
                  aria-pressed={on}
                  disabled={ro}
                  onClick={() => toggleRole(r.id)}
                >
                  {on ? <CheckIcon width={11} height={11} strokeWidth={2.6} /> : null}
                  {roleName(t, r)}
                </button>
              );
            })}
          </div>
        </div>
        <div className="cc-field">
          <div className="cc-field-hd">{t('org.mem.primary')}</div>
          <Pick
            value={primary}
            disabled={ro}
            choices={unitChoices(
              p.units.filter((u) => !seconds.some((s) => s.org_unit_id === u.id)),
              t('org.unit.none'),
            )}
            onChange={setPrimary}
            menuMax={220}
          />
        </div>
      </div>

      {narrow ? (
        <div className="row g8 org-note is-warn">
          <ShieldIcon width={15} height={15} strokeWidth={2.1} className="org-note-ic" />
          <div className="f11 t2" style={{ lineHeight: 1.5 }}>
            <b>{t('org.mem.narrow_b')}</b>
            {t('org.mem.narrow')}
          </div>
        </div>
      ) : null}

      <div className="cc-field">
        <div className="cc-field-hd">
          <span>{t('org.mem.seconds')}</span>
          <span className="cc-field-hint">{t('org.mem.seconds_hint')}</span>
        </div>
        {seconds.map((s, i) => (
          <div key={s.org_unit_id} className="row g8">
            <span className="cc-tag cc-tag-b org-chip">{unitName(s.org_unit_id)}</span>
            <label className="cc-input cc-input-sm grow">
              <ClockIcon width={13} height={13} className="t3" />
              <input
                type="date"
                className="mono"
                value={s.expires}
                disabled={ro}
                aria-label={t('org.mem.until')}
                onChange={(e) =>
                  setSeconds((xs) =>
                    xs.map((x, j) => (j === i ? { ...x, expires: e.target.value } : x)),
                  )
                }
              />
              <span className="f11 t3">
                {s.expires ? t('org.mem.until_auto') : t('org.mem.no_end')}
              </span>
            </label>
            {ro ? null : (
              <button
                type="button"
                className="cc-close"
                aria-label={t('org.mem.remove_second')}
                onClick={() => setSeconds((xs) => xs.filter((_, j) => j !== i))}
              >
                <CloseIcon width={12} height={12} />
              </button>
            )}
          </div>
        ))}
        {ro ? (
          seconds.length ? null : (
            <span className="f12 t3">{t('org.mem.no_seconds')}</span>
          )
        ) : (
          <Pick
            value={null}
            choices={[
              { key: null, label: <span className="t3">{t('org.mem.add_second')}</span> },
              ...unitTree(p.units)
                .filter(({ unit }) => !taken.has(unit.id))
                .map(({ unit, depth }) => ({
                  key: unit.id,
                  label: <span style={{ paddingLeft: depth * 12 }}>{unit.name}</span>,
                })),
            ]}
            onChange={(k) => k && setSeconds((xs) => [...xs, { org_unit_id: k, expires: '' }])}
            menuMax={220}
          />
        )}
      </div>

      {p.sources.length ? (
        <div className="cc-field">
          <div className="cc-field-hd">
            <span>{t('org.mem.ids')}</span>
            <span className="cc-field-hint">{t('org.mem.ids_hint')}</span>
          </div>
          <div className="org-grid2">
            {p.sources.map((c) => {
              const id = p.identities.find(
                (x) => x.user_id === m.user_id && x.connector_id === c.id,
              );
              return (
                <div key={c.id} className="cc-input cc-input-sm">
                  <span className="cc-tag cc-tag-n org-chip">{c.name}</span>
                  {id ? (
                    <>
                      <span className="mono f12 grow ell">
                        {id.external_display || id.external_id}
                      </span>
                      <span className="f11" style={{ color: 'var(--ink-green)' }}>
                        {t('org.mem.linked')}
                      </span>
                    </>
                  ) : (
                    <span className="f12 grow" style={{ color: 'var(--ink-orange)' }}>
                      {t('org.mem.unlinked')}
                    </span>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      ) : null}
      {error ? <div className="ob-err">{error}</div> : null}
    </OrgDialog>
  );
}

// ---------- deactivate with a successor ----------

export function DeactivateDialog(p: {
  calls: OrgCalls;
  member: Member;
  members: Member[];
  units: OrgUnitRow[];
  projects: ProjectRow[];
  onClose: () => void;
  onDone: () => void;
}) {
  const t = useT();
  const m = p.member;
  const [h, setH] = useState<MemberHandover | null>(null);
  const [to, setTo] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ text: string; projects: string[] } | null>(null);
  useEffect(() => {
    p.calls.handover(m.user_id).then(setH, (e) => setError({ text: errText(e), projects: [] }));
  }, [p.calls, m.user_id]);

  const unitName = (id: string | undefined) => p.units.find((u) => u.id === id)?.name ?? '';
  const projectName = (id: string) => p.projects.find((x) => x.id === id)?.name ?? '';
  const others = p.members.filter((x) => x.status === 'active' && x.user_id !== m.user_id);
  const successor = others.find((x) => x.user_id === to);
  const waiting = h ? h.retests.length + h.approvals.length : 0;
  const settings = h ? h.repo_policies.length + h.org_units.length : 0;
  const items = h ? h.tickets.length + waiting + settings : 0;

  const go = async () => {
    if (!to) return;
    setBusy(true);
    setError(null);
    try {
      await p.calls.deactivate(m.user_id, to);
      p.onDone();
    } catch (e) {
      const ids = ((e as { data?: { project_ids?: string[] } }).data?.project_ids ?? []).map(
        projectName,
      );
      setError({ text: errText(e), projects: ids.filter(Boolean) });
      setBusy(false);
    }
  };

  const stat = (label: string, n: number, unit: string, tone: string | null, sub: string) => (
    <div className="org-stat">
      <div className="f11 t3">{label}</div>
      <div
        className="f15 w7"
        style={{ marginTop: 2, color: n && tone ? `var(--ink-${tone})` : undefined }}
      >
        {t(unit, { n })}
      </div>
      <div className="f11 t3 ell">{sub || '—'}</div>
    </div>
  );
  const name = successor?.display_name ?? '';

  return (
    <OrgDialog
      head={
        <Avatar name={m.display_name} label={m.display_name.slice(0, 2)} size={36} fontSize={13} />
      }
      title={t('org.off.title', { name: m.display_name })}
      sub={
        <>
          <span className="mono">{m.email}</span>
          {primaryUnit(m) ? ` · ${unitName(primaryUnit(m))}` : ''} · {t('org.off.sub')}
        </>
      }
      onClose={p.onClose}
      footer={
        <>
          <span className="f11 t3 grow">{t('org.off.foot')}</span>
          <button type="button" className="cc-btn cc-btn-sm cc-btn-glass" onClick={p.onClose}>
            {t('org.cancel')}
          </button>
          <button
            type="button"
            className="cc-btn cc-btn-sm cc-btn-red"
            disabled={!h || !to || busy}
            onClick={() => void go()}
          >
            <ShieldIcon width={13} height={13} strokeWidth={2.2} />
            {to ? t('org.off.go', { name }) : t('org.off.go_pick')}
          </button>
        </>
      }
    >
      {!h ? (
        error ? null : (
          <div className="f12 t3">{t('set.loading')}</div>
        )
      ) : (
        <>
          <div className={`col g8 org-note ${items ? 'is-warn' : 'is-ok'}`}>
            <div className="row g8">
              {items ? (
                <span className="ik-warn">!</span>
              ) : (
                <CheckIcon
                  width={14}
                  height={14}
                  strokeWidth={2.6}
                  style={{ color: 'var(--ink-green)', flex: 'none' }}
                />
              )}
              <span className="f13 w7">
                {items ? t('org.off.found', { n: items }) : t('org.off.nothing')}
              </span>
            </div>
            <div className="org-grid3">
              {stat(
                t('org.off.s.tickets'),
                h.tickets.length,
                'org.off.u.ticket',
                'orange',
                h.tickets[0]?.title ?? '',
              )}
              {stat(
                t('org.off.s.waiting'),
                waiting,
                'org.off.u.item',
                'orange',
                (h.retests[0] ?? h.approvals[0])?.title ?? '',
              )}
              {stat(
                t('org.off.s.runners'),
                h.runners.length,
                'org.off.u.runner',
                'red',
                h.runners.map((r) => r.name).join(t('org.sep')),
              )}
            </div>
            {settings ? (
              <div className="f11 t2">
                {t('org.off.settings', {
                  units: h.org_units.length,
                  configs: h.repo_policies.length,
                })}
              </div>
            ) : null}
          </div>

          <div className="cc-field">
            <div className="cc-field-hd">
              <span>{t('org.off.to')}</span>
              <span className="cc-field-req">*</span>
              <span className="cc-field-hint">{t('org.off.to_hint')}</span>
            </div>
            <Pick
              value={to}
              choices={[
                { key: null, label: <span className="t3">{t('org.off.to_ph')}</span> },
                ...others.map((x) => ({
                  key: x.user_id,
                  label: (
                    <>
                      <Avatar
                        name={x.display_name}
                        label={x.display_name.slice(0, 1)}
                        size={20}
                        fontSize={9}
                      />
                      <span>{x.display_name}</span>
                      <span className="cc-sel-sub">{unitName(primaryUnit(x)) || x.email}</span>
                    </>
                  ),
                })),
              ]}
              onChange={(k) => {
                setTo(k);
                setError(null);
              }}
              menuMax={220}
            />
          </div>

          <div className="col g8">
            <div className="f12 w7 t2">{t('org.off.steps')}</div>
            <Step
              title={t('org.off.step1', { n: items, name: name || t('org.off.them') })}
              sub={t('org.off.step1_sub')}
            />
            <Step
              title={t('org.off.step2', { name: m.display_name })}
              sub={
                h.runners.length
                  ? t('org.off.step2_sub', {
                      runners: h.runners.map((r) => r.name).join(t('org.sep')),
                    })
                  : t('org.off.step2_none')
              }
            />
            <Step
              title={t('org.off.step3', { name: m.display_name })}
              sub={t('org.off.step3_sub')}
            />
          </div>

          {h.templates.length || h.reported.length ? (
            <div className="col g4 org-note is-info">
              <div className="f12 w7">{t('org.off.left')}</div>
              {h.templates.map((x) => (
                <div key={x.project_id} className="f11 t2">
                  {t('org.off.left_tpl', {
                    project: projectName(x.project_id),
                    steps: x.steps.join(t('org.sep')),
                  })}
                </div>
              ))}
              {h.reported.length ? (
                <div className="f11 t2">{t('org.off.left_rep', { n: h.reported.length })}</div>
              ) : null}
            </div>
          ) : null}
        </>
      )}
      {error ? (
        <div className="ob-err">
          {error.text}
          {error.projects.length
            ? t('org.off.unseen', { projects: error.projects.join(t('org.sep')) })
            : ''}
        </div>
      ) : null}
    </OrgDialog>
  );
}

function Step(p: { title: string; sub: string }) {
  return (
    <div className="row g10 org-step">
      <span className="cc-checkbox is-checked is-disabled" aria-hidden="true">
        <CheckIcon width={10} height={10} strokeWidth={3} />
      </span>
      <div className="col grow" style={{ minWidth: 0 }}>
        <span className="f12 w6">{p.title}</span>
        <span className="f11 t3">{p.sub}</span>
      </div>
    </div>
  );
}

// ---------- a department's defaults ----------

export function UnitDialog(p: {
  calls: OrgCalls;
  unit: OrgUnitRow;
  projects: ProjectRow[];
  onClose: () => void;
  onSaved: () => void;
}) {
  const t = useT();
  const start = useMemo(
    () => new Map(p.unit.default_package.projects.map((x) => [x.project_id, x.access])),
    [p.unit],
  );
  const [access, setAccess] = useState<Map<string, Access>>(start);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      await p.calls.updateOrgUnit(p.unit.id, {
        rev: p.unit.rev,
        default_package: {
          projects: [...access]
            .filter(([, a]) => a !== 'none')
            .map(([project_id, a]) => ({ project_id, access: a })),
        },
      });
      p.onSaved();
    } catch (e) {
      setError(errText(e));
      setBusy(false);
    }
  };

  return (
    <OrgDialog
      head={<UnitIcon />}
      title={t('org.unit.defaults', { name: p.unit.name })}
      sub={t('org.unit.defaults_sub')}
      onClose={p.onClose}
      footer={
        <>
          <span className="f11 t3 grow">{t('org.unit.defaults_foot')}</span>
          <button type="button" className="cc-btn cc-btn-sm cc-btn-glass" onClick={p.onClose}>
            {t('org.cancel')}
          </button>
          <button
            type="button"
            className="cc-btn cc-btn-sm cc-btn-pri"
            disabled={busy}
            onClick={() => void save()}
          >
            <CheckIcon width={13} height={13} strokeWidth={2.6} />
            {t('org.unit.defaults_save')}
          </button>
        </>
      }
    >
      <div className="col g6">
        <div className="row">
          <span className="f12 w7 t2">{t('org.unit.projects')}</span>
          <span className="cc-tag cc-tag-b org-chip" style={{ marginLeft: 'auto' }}>
            {t('org.unit.union')}
          </span>
        </div>
        {p.projects.length ? (
          p.projects.map((x) => {
            const a = access.get(x.id) ?? 'none';
            return (
              <div key={x.id} className="row g10 org-prow">
                <span className="org-icbox is-sm">
                  <LayersIcon width={12} height={12} />
                </span>
                <span className="f13 w6 grow ell">{x.name}</span>
                <Pick
                  className={`org-acc${a === 'write' ? ' is-green' : a === 'read' ? ' is-blue' : ''}`}
                  value={a}
                  choices={ORG_PROJECT_ACCESS.map((k) => ({
                    key: k,
                    label: t(`org.access.${k}`),
                  }))}
                  onChange={(k) => setAccess((m) => new Map(m).set(x.id, (k ?? 'none') as Access))}
                />
              </div>
            );
          })
        ) : (
          <div className="f12 t3">{t('org.unit.no_projects')}</div>
        )}
      </div>
      <div className="col g6 org-note is-red">
        <div className="row g6">
          <ShieldIcon width={14} height={14} strokeWidth={2.2} className="org-note-ic" />
          <span className="f12 w7 org-note-t">{t('org.unit.redline')}</span>
        </div>
        <div className="f11 t2" style={{ lineHeight: 1.5 }}>
          <b>{t('org.unit.redline_b')}</b>
          {t('org.unit.redline_t')}
        </div>
      </div>
      {error ? <div className="ob-err">{error}</div> : null}
    </OrgDialog>
  );
}

// ---------- small: a new department, a role cloned from a template ----------

export function NewUnitDialog(p: {
  calls: OrgCalls;
  units: OrgUnitRow[];
  parentId: string | null;
  onClose: () => void;
  onSaved: (u: OrgUnitRow) => void;
}) {
  const t = useT();
  const [name, setName] = useState('');
  const [parent, setParent] = useState<string | null>(p.parentId);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      p.onSaved(await p.calls.createOrgUnit({ name: name.trim(), parent_id: parent }));
    } catch (e) {
      setError(errText(e));
      setBusy(false);
    }
  };
  return (
    <OrgDialog
      size="sm"
      head={<UnitIcon />}
      title={t('org.unit.new')}
      sub={t('org.unit.new_sub')}
      onClose={p.onClose}
      footer={
        <>
          <span className="grow" />
          <button type="button" className="cc-btn cc-btn-sm cc-btn-glass" onClick={p.onClose}>
            {t('org.cancel')}
          </button>
          <button
            type="button"
            className="cc-btn cc-btn-sm cc-btn-pri"
            disabled={busy || !name.trim()}
            onClick={() => void save()}
          >
            {t('org.unit.create')}
          </button>
        </>
      }
    >
      <div className="cc-field">
        <div className="cc-field-hd">{t('org.unit.name')}</div>
        <label className="cc-input cc-input-sm">
          <input value={name} maxLength={40} onChange={(e) => setName(e.target.value)} />
        </label>
      </div>
      <div className="cc-field">
        <div className="cc-field-hd">{t('org.unit.parent')}</div>
        <Pick
          value={parent}
          choices={unitChoices(p.units, t('org.unit.top'))}
          onChange={setParent}
          menuMax={200}
        />
      </div>
      {error ? <div className="ob-err">{error}</div> : null}
    </OrgDialog>
  );
}

export function CloneRoleDialog(p: {
  calls: OrgCalls;
  roles: RoleRow[];
  fromId: string | null;
  onClose: () => void;
  onSaved: (r: RoleRow) => void;
}) {
  const t = useT();
  const templates = p.roles.filter((r) => !r.is_owner);
  const [from, setFrom] = useState<string | null>(
    templates.find((r) => r.id === p.fromId)?.id ?? templates[0]?.id ?? null,
  );
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const save = async () => {
    if (!from) return;
    setBusy(true);
    setError(null);
    try {
      p.onSaved(await p.calls.createRole({ name: name.trim(), from_role_id: from }));
    } catch (e) {
      setError(errText(e));
      setBusy(false);
    }
  };
  return (
    <OrgDialog
      size="sm"
      head={
        <span className="org-icbox">
          <CopyIcon width={17} height={17} />
        </span>
      }
      title={t('org.role.clone')}
      sub={t('org.role.clone_sub')}
      onClose={p.onClose}
      footer={
        <>
          <span className="grow" />
          <button type="button" className="cc-btn cc-btn-sm cc-btn-glass" onClick={p.onClose}>
            {t('org.cancel')}
          </button>
          <button
            type="button"
            className="cc-btn cc-btn-sm cc-btn-pri"
            disabled={busy || !name.trim() || !from}
            onClick={() => void save()}
          >
            {t('org.role.clone_go')}
          </button>
        </>
      }
    >
      <div className="cc-field">
        <div className="cc-field-hd">{t('org.role.template')}</div>
        <Pick
          value={from}
          choices={templates.map((r) => ({ key: r.id, label: roleName(t, r) }))}
          onChange={setFrom}
          menuMax={220}
        />
      </div>
      <div className="cc-field">
        <div className="cc-field-hd">{t('org.role.name')}</div>
        <label className="cc-input cc-input-sm">
          <input value={name} maxLength={30} onChange={(e) => setName(e.target.value)} />
        </label>
      </div>
      {error ? <div className="ob-err">{error}</div> : null}
    </OrgDialog>
  );
}

// ---------- reset link (design PC-私有部署-账号状态 4) ----------

/** A one-time reset link for a member, made on opening: shown only here, 30 minutes, works once. */
export function ResetLinkDialog(p: {
  member: Pick<Member, 'user_id' | 'display_name' | 'email'>;
  make: (userId: string) => Promise<ResetLink>;
  onClose: () => void;
  /** closed after the link was shown */
  onDone?: () => void;
}) {
  const t = useT();
  const m = p.member;
  const [link, setLink] = useState<ResetLink | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const { make } = p;
  const close = link && p.onDone ? p.onDone : p.onClose;
  useEffect(() => {
    let alive = true;
    make(m.user_id).then(
      (l) => alive && setLink(l),
      (e) => alive && setError(errText(e)),
    );
    return () => {
      alive = false;
    };
  }, [make, m.user_id]);
  return (
    <>
      <div className="cc-scrim" onClick={close} />
      <div className="cc-dialog cc-dialog-sm org-dlg org-reset" role="dialog" aria-modal="true">
        <div className="row g12">
          <Avatar
            name={m.display_name}
            label={m.display_name.slice(0, 1)}
            size={36}
            fontSize={14}
          />
          <div className="col grow" style={{ minWidth: 0 }}>
            <div className="org-dlg-t ell">{t('org.reset.title', { name: m.display_name })}</div>
            <div className="mono f12 t3 ell" style={{ marginTop: 2 }}>
              {m.email}
            </div>
          </div>
          <span className="cc-tag cc-tag-o">{t('org.reset.ttl')}</span>
        </div>
        {error ? (
          <div className="f12" style={{ color: 'var(--ink-red)', marginTop: 14 }}>
            {error}
          </div>
        ) : (
          <div className="row g8" style={{ marginTop: 16 }}>
            <div className="cc-input grow" style={{ minWidth: 0 }}>
              <span className="mono f13 grow ell">{link?.url ?? ''}</span>
            </div>
            <button
              type="button"
              className="cc-btn cc-btn-pri"
              disabled={!link}
              onClick={() => {
                if (!link) return;
                copy(link.url);
                setCopied(true);
              }}
            >
              {copied ? t('org.reset.copied') : t('org.inv.copy')}
            </button>
          </div>
        )}
        <div className="f12 t2" style={{ marginTop: 12, lineHeight: 1.6 }}>
          {t('org.reset.note')}
        </div>
      </div>
    </>
  );
}
