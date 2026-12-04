// /admin 角色策略 (design PC-企业管理后台-允许与拒绝规则 / -新建规则; docs/06 §2.3): single-key allow
// and deny rules on one person, workspace-wide or in one project, beside their roles. The order of
// checks on top, the rules on the left, and on the right what a person may do in a project and why.
import {
  permKey,
  type Member,
  type PolicyCheck,
  type PolicyPermission,
  type PolicyProject,
  type PolicyRule,
  type PolicyRuleRequest,
  type RoleRow,
  type UpdatePolicyRuleRequest,
} from '@cloudcraft/core-protocol';
import {
  Avatar,
  CheckIcon,
  ChevronRightIcon,
  ClockIcon,
  CloseIcon,
  Pick,
  PlusIcon,
  ScrollArea,
  ShieldIcon,
  useT,
} from '@cloudcraft/ui-kit';
import { useEffect, useMemo, useState, type ReactNode } from 'react';

export interface PolicyCalls {
  create(r: PolicyRuleRequest): Promise<unknown>;
  update(id: string, r: UpdatePolicyRuleRequest): Promise<unknown>;
  remove(id: string, rev: number): Promise<unknown>;
  check(userId: string, projectId: string | null): Promise<PolicyCheck[]>;
}

type Translate = ReturnType<typeof useT>;
type Filter = 'all' | 'deny' | 'allow' | 'off';

/** MM/DD of a time, in the viewer's own day */
const md = (iso: string) => {
  const d = new Date(iso);
  return `${String(d.getMonth() + 1).padStart(2, '0')}/${String(d.getDate()).padStart(2, '0')}`;
};
/** yyyy-mm-dd of a time for the date field, and back: the rule runs to the end of that day */
const ymd = (iso: string | null) => {
  if (!iso) return '';
  const d = new Date(iso);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
const endOfDay = (day: string) => (day ? new Date(`${day}T23:59:59`).toISOString() : null);

const roleName = (t: Translate, r: { key: string; name: string | null }) =>
  r.name ?? t(`ik.role.${r.key}`);

/** a key's name and one-line description: core keys by the client, plugin keys by their plugin */
function permText(t: Translate, perms: Map<string, PolicyPermission>, key: string) {
  const plugin = perms.get(key)?.plugin;
  if (plugin) return { name: `${plugin.name} · ${plugin.key_name}`, sub: '' };
  return { name: t(permKey(key)), sub: t(`${permKey(key)}.sub`) };
}

const Person = (p: { m: Member | undefined; size?: number }) => {
  const name = p.m?.display_name ?? '?';
  const size = p.size ?? 28;
  return (
    <Avatar
      name={name}
      label={name.slice(0, 1)}
      size={size}
      fontSize={Math.round(size * 0.42)}
      className="adm-av"
    />
  );
};

export function AdminPoliciesPage(p: {
  rules: PolicyRule[];
  permissions: PolicyPermission[];
  projects: PolicyProject[];
  members: Member[];
  roles: RoleRow[];
  /** the signed-in admin: no rule on oneself */
  selfId: string;
  calls: PolicyCalls;
  /** after a save or delete, read everything again */
  onChanged: () => void;
}) {
  const t = useT();
  const [filter, setFilter] = useState<Filter>('all');
  const [editing, setEditing] = useState<PolicyRule | 'new' | null>(null);
  const perms = useMemo(() => new Map(p.permissions.map((x) => [x.key, x])), [p.permissions]);
  const member = useMemo(() => new Map(p.members.map((m) => [m.user_id, m])), [p.members]);
  const project = useMemo(() => new Map(p.projects.map((x) => [x.id, x.name])), [p.projects]);

  const counts = {
    all: p.rules.length,
    deny: p.rules.filter((r) => r.effect === 'deny').length,
    allow: p.rules.filter((r) => r.effect === 'allow').length,
    off: p.rules.filter((r) => r.suspended).length,
  };
  const shown = p.rules.filter((r) =>
    filter === 'all' ? true : filter === 'off' ? r.suspended : r.effect === filter,
  );
  const scope = (r: PolicyRule) =>
    r.project_id
      ? t('adm.pol.in_project', { name: project.get(r.project_id) ?? '' })
      : t('adm.pol.workspace');

  const steps: [string, string][] = [
    ['1', 'var(--btn-purple-bg)'],
    ['2', 'var(--btn-danger-bg)'],
    ['3', 'var(--btn-warn-bg)'],
    ['4', 'var(--btn-pri-bg)'],
  ];

  return (
    <>
      <div className="row g10">
        <div className="col grow">
          <span className="f20 w7">{t('adm.nav.policies')}</span>
          <div className="f12 t3" style={{ marginTop: 2 }}>
            {t('adm.pol.sub')}
          </div>
        </div>
        <button
          type="button"
          className="cc-btn cc-btn-sm cc-btn-pri"
          onClick={() => setEditing('new')}
        >
          <PlusIcon width={13} height={13} strokeWidth={2.4} />
          {t('adm.pol.new')}
        </button>
      </div>
      <div className="row g8">
        {steps.map(([no, color], i) => (
          <div key={no} className="row g8" style={{ flex: 1, minWidth: 0 }}>
            {i > 0 ? (
              <span className="t3" style={{ flex: 'none', display: 'flex' }}>
                <ChevronRightIcon width={13} height={13} />
              </span>
            ) : null}
            <div className="row g8 adm-step">
              <span className="adm-step-no" style={{ background: color }}>
                {no}
              </span>
              <div className="col" style={{ minWidth: 0 }}>
                <span className="f12 w7 ell">{t(`adm.pol.step${no}`)}</span>
                <span className="f11 t3 ell">{t(`adm.pol.step${no}.sub`)}</span>
              </div>
            </div>
          </div>
        ))}
      </div>
      <div className="adm-grid adm-pol-grid">
        <div className="adm-card is-wide">
          <div className="row g10">
            <span className="f16 w7 grow">{t('adm.pol.rules')}</span>
            <div className="cc-seg cc-seg-xs" role="tablist">
              {(['all', 'deny', 'allow', 'off'] as const).map((f) => (
                <span
                  key={f}
                  role="tab"
                  aria-selected={filter === f}
                  className={filter === f ? 'on' : undefined}
                  onClick={() => setFilter(f)}
                >
                  {t(`adm.pol.f.${f}`, { n: counts[f] })}
                </span>
              ))}
            </div>
          </div>
          <div className="col" style={{ flex: 1, minHeight: 0 }}>
            <div className="adm-pol-tr is-head f11 t3 w6">
              <span>{t('adm.pol.col.member')}</span>
              <span>{t('adm.pol.col.rule')}</span>
              <span>{t('adm.pol.col.scope')}</span>
              <span>{t('adm.pol.col.until')}</span>
              <span />
            </div>
            <ScrollArea style={{ flex: 1, minHeight: 0 }}>
              {shown.map((r) => {
                const m = member.get(r.user_id);
                const txt = permText(t, perms, r.permission_key);
                const dim = r.suspended ? ' is-off' : '';
                return (
                  <div key={r.id} className="adm-pol-tr is-row">
                    <div className={`row g8${dim}`} style={{ minWidth: 0 }}>
                      <Person m={m} />
                      <span className="f13 w6 ell">{m?.display_name ?? ''}</span>
                    </div>
                    <div className={`row g8${dim}`} style={{ minWidth: 0 }}>
                      <span
                        className={`cc-tag cc-tag-${r.effect === 'deny' ? 'r' : 'g'} adm-tag`}
                        style={{ flex: 'none' }}
                      >
                        {t(`adm.pol.${r.effect}`)}
                      </span>
                      <div className="col" style={{ minWidth: 0 }}>
                        <span className="f13 w6 ell">{txt.name}</span>
                        {r.suspended ? (
                          <span className="f11 adm-ink-orange">{t('adm.pol.suspended')}</span>
                        ) : (
                          <span className="f11 t3 ell">{txt.sub}</span>
                        )}
                      </div>
                    </div>
                    <span className={`f12 t2 ell${dim}`}>{scope(r)}</span>
                    <span className={`f11 t3 mono${dim}`}>
                      {r.expires_at ? md(r.expires_at) : t('adm.pol.forever')}
                    </span>
                    <button
                      type="button"
                      className="lnk f12 w6 adm-lnk"
                      onClick={() => setEditing(r)}
                    >
                      {t('adm.pol.edit')}
                    </button>
                  </div>
                );
              })}
              {shown.length === 0 ? (
                <div className="f12 t3" style={{ padding: '18px 6px' }}>
                  {t(p.rules.length ? 'adm.pol.empty_f' : 'adm.pol.empty')}
                </div>
              ) : null}
            </ScrollArea>
          </div>
          <div className="f11 t3" style={{ lineHeight: 1.6 }}>
            {t('adm.pol.foot')}
          </div>
        </div>
        <Simulator
          {...p}
          perms={perms}
          project={project}
          member={member}
          defaultUser={p.rules[0]?.user_id}
        />
      </div>
      {editing ? (
        <RuleDialog
          rule={editing === 'new' ? null : editing}
          members={p.members.filter((m) => m.status === 'active' && m.user_id !== p.selfId)}
          roles={p.roles}
          permissions={p.permissions}
          perms={perms}
          projects={p.projects}
          calls={p.calls}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            p.onChanged();
          }}
        />
      ) : null}
    </>
  );
}

const RESULT_TONE: Record<PolicyCheck['result'], string> = {
  allow: 'g',
  deny: 'r',
  none: 'n',
  unavailable: 'n',
};

/** 权限模拟: what the person picked may do in the project picked, and what decides it. */
function Simulator(p: {
  rules: PolicyRule[];
  members: Member[];
  roles: RoleRow[];
  projects: PolicyProject[];
  selfId: string;
  calls: PolicyCalls;
  perms: Map<string, PolicyPermission>;
  project: Map<string, string>;
  member: Map<string, Member>;
  defaultUser: string | undefined;
}) {
  const t = useT();
  const people = p.members.filter((m) => m.status === 'active' && m.user_id !== p.selfId);
  const [userId, setUserId] = useState<string>('');
  const [projectId, setProjectId] = useState<string>('');
  const who = people.find((m) => m.user_id === userId) ?? p.member.get(p.defaultUser ?? '');
  const uid = who?.user_id ?? people[0]?.user_id ?? '';
  const pid = projectId || (p.projects[0]?.id ?? '');
  const [rows, setRows] = useState<PolicyCheck[] | null>(null);
  useEffect(() => {
    if (!uid) return;
    let gone = false;
    p.calls.check(uid, pid || null).then(
      (r) => !gone && setRows(r),
      () => !gone && setRows(null),
    );
    return () => {
      gone = true;
    };
  }, [uid, pid, p.rules, p.roles, p.members]);

  const roleOf = (m: Member | undefined) => {
    const r = p.roles.find((x) => m?.roles.includes(x.key));
    return r ? roleName(t, r) : '';
  };
  const why = (c: PolicyCheck) => {
    if (c.result === 'unavailable') return t('adm.pol.why.off');
    if (c.result === 'none') return t('adm.pol.why.none');
    const rule = c.rule_id ? p.rules.find((r) => r.id === c.rule_id) : undefined;
    if (rule) {
      const effect = t(`adm.pol.${rule.effect}`);
      const at = rule.project_id
        ? t('adm.pol.why.rule_project', { project: p.project.get(rule.project_id) ?? '', effect })
        : t('adm.pol.why.rule_ws', { effect });
      return rule.expires_at ? at + t('adm.pol.why.until', { date: md(rule.expires_at) }) : at;
    }
    const role = p.roles.find((r) => r.id === c.role_id);
    return role ? t('adm.pol.why.role', { role: roleName(t, role) }) : '';
  };
  const curMember = p.member.get(uid);

  return (
    <div className="adm-card is-wide">
      <div className="col">
        <span className="f16 w7">{t('adm.pol.sim')}</span>
        <span className="f11 t3" style={{ marginTop: 3 }}>
          {t('adm.pol.sim.sub')}
        </span>
      </div>
      {people.length ? (
        <div className="row g8">
          <Pick
            value={uid}
            label={t('adm.pol.dlg.member')}
            style={{ flex: 1, minWidth: 0 }}
            options={people.map((m) => [m.user_id, m.display_name] as const)}
            face={
              <>
                <span className="cc-sel-val">{curMember?.display_name}</span>
                <span className="cc-sel-sub">{roleOf(curMember)}</span>
              </>
            }
            onChange={setUserId}
          />
          <Pick
            value={pid}
            label={t('adm.pol.sim.project')}
            style={{ flex: 1, minWidth: 0 }}
            options={[
              ...p.projects.map((x) => [x.id, x.name] as const),
              ['', t('adm.pol.workspace')] as const,
            ]}
            face={
              <>
                <span className="cc-sel-val">
                  {pid ? p.project.get(pid) : t('adm.pol.workspace')}
                </span>
                {pid ? <span className="cc-sel-sub">{t('adm.pol.sim.project')}</span> : null}
              </>
            }
            onChange={setProjectId}
          />
        </div>
      ) : (
        <div className="f12 t3">{t('adm.pol.sim.no_member')}</div>
      )}
      <ScrollArea style={{ flex: 1, minHeight: 0 }}>
        {(people.length ? (rows ?? []) : []).map((c) => (
          <div key={c.key} className="row g10 adm-sim-row">
            <span className="f13 w6 grow ell">{permText(t, p.perms, c.key).name}</span>
            <span
              className={`cc-tag cc-tag-${RESULT_TONE[c.result]} adm-tag`}
              style={{ flex: 'none' }}
            >
              {t(`adm.pol.r.${c.result}`)}
            </span>
            <span className="f11 t3 adm-sim-why ell">{why(c)}</span>
          </div>
        ))}
      </ScrollArea>
      <div className="f11 t3" style={{ lineHeight: 1.6 }}>
        {t('adm.pol.sim.foot')}
      </div>
    </div>
  );
}

/** 新建规则 / 编辑规则 (design PC-企业管理后台-新建规则): every control at the md height. */
function RuleDialog(p: {
  rule: PolicyRule | null;
  members: Member[];
  roles: RoleRow[];
  permissions: PolicyPermission[];
  perms: Map<string, PolicyPermission>;
  projects: PolicyProject[];
  calls: PolicyCalls;
  onClose: () => void;
  onSaved: () => void;
}) {
  const t = useT();
  const r = p.rule;
  const [userId, setUserId] = useState(r?.user_id ?? p.members[0]?.user_id ?? '');
  const [effect, setEffect] = useState<'allow' | 'deny'>(r?.effect ?? 'deny');
  const [key, setKey] = useState(r?.permission_key ?? 'core:releases:run');
  const [inProject, setInProject] = useState(r ? !!r.project_id : p.projects.length > 0);
  const [projectId, setProjectId] = useState(r?.project_id ?? p.projects[0]?.id ?? '');
  const [until, setUntil] = useState(ymd(r?.expires_at ?? null));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const m = p.members.find((x) => x.user_id === userId);
  const role = p.roles.find((x) => m?.roles.includes(x.key));
  const txt = permText(t, p.perms, key);
  const projectName = p.projects.find((x) => x.id === projectId)?.name ?? '';
  const where =
    inProject && projectId
      ? t('adm.pol.dlg.where_project', { name: projectName })
      : t('adm.pol.dlg.where_ws');
  const body = (): PolicyRuleRequest => ({
    user_id: userId,
    effect,
    permission_key: key,
    project_id: inProject && projectId ? projectId : null,
    expires_at: endOfDay(until),
  });
  const run = (fn: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    fn().then(p.onSaved, (e: unknown) => {
      setBusy(false);
      setError(e instanceof Error ? e.message : String(e));
    });
  };
  const deny = effect === 'deny';
  const seg = (items: [string, ReactNode, boolean, () => void][]) => (
    <div className="cc-seg" role="tablist" style={{ width: 'max-content', flex: 'none' }}>
      {items.map(([k, label, on, go]) => (
        <span
          key={k}
          role="tab"
          aria-selected={on}
          className={on ? 'on' : undefined}
          style={on && k === 'deny' ? { color: 'var(--ink-red)' } : undefined}
          onClick={go}
        >
          {label}
        </span>
      ))}
    </div>
  );

  return (
    <>
      <div className="cc-scrim" onClick={p.onClose} />
      <div className="cc-dialog adm-dlg" role="dialog" aria-modal="true">
        <div className="cc-drawer-hd">
          <div className="col grow">
            <div className="f17 w7">{t(r ? 'adm.pol.dlg.edit' : 'adm.pol.dlg.new')}</div>
            <div className="f12 t3" style={{ marginTop: 2 }}>
              {t('adm.pol.dlg.sub')}
            </div>
          </div>
          <button
            type="button"
            className="cc-close"
            aria-label={t('adm.pol.dlg.cancel')}
            onClick={p.onClose}
          >
            <CloseIcon width={15} height={15} />
          </button>
        </div>
        <div className="cc-drawer-bd" style={{ gap: 14 }}>
          <div className="cc-field">
            <div className="cc-field-hd">{t('adm.pol.dlg.member')}</div>
            <Pick
              value={userId}
              className="adm-sel"
              label={t('adm.pol.dlg.member')}
              style={{ display: 'block' }}
              disabled={!!r}
              options={p.members.map(
                (x) =>
                  [
                    x.user_id,
                    <span key={x.user_id} className="row g8">
                      <Person m={x} size={20} />
                      <span>{x.display_name}</span>
                      <span className="f11 t3 mono">{x.email}</span>
                    </span>,
                  ] as const,
              )}
              face={
                <>
                  {m ? <Person m={m} size={22} /> : null}
                  <span className="cc-sel-val">
                    {m?.display_name ?? t('adm.pol.dlg.pick_member')}
                  </span>
                  {m ? (
                    <span className="cc-sel-sub mono">
                      {m.email}
                      {role ? ` · ${roleName(t, role)}` : ''}
                    </span>
                  ) : null}
                </>
              }
              onChange={setUserId}
            />
          </div>
          <div className="adm-dlg-2" style={{ gridTemplateColumns: '150px 1fr' }}>
            <div className="cc-field">
              <div className="cc-field-hd">{t('adm.pol.dlg.effect')}</div>
              {seg([
                ['allow', t('adm.pol.allow'), !deny, () => setEffect('allow')],
                ['deny', t('adm.pol.deny'), deny, () => setEffect('deny')],
              ])}
            </div>
            <div className="cc-field" style={{ minWidth: 0 }}>
              <div className="cc-field-hd">{t('adm.pol.dlg.perm')}</div>
              <Pick
                value={key}
                className="adm-sel"
                label={t('adm.pol.dlg.perm')}
                style={{ display: 'block' }}
                options={p.permissions.map((x) => {
                  const pt = permText(t, p.perms, x.key);
                  return [
                    x.key,
                    <span key={x.key} className="col">
                      <span>{pt.name}</span>
                      {pt.sub ? <span className="f11 t3">{pt.sub}</span> : null}
                    </span>,
                  ] as const;
                })}
                face={
                  <>
                    <span className="cc-sel-val">{txt.name}</span>
                    {txt.sub ? <span className="cc-sel-sub">{txt.sub}</span> : null}
                  </>
                }
                onChange={setKey}
              />
            </div>
          </div>
          <div className="adm-dlg-2" style={{ gridTemplateColumns: '1fr 1fr' }}>
            <div className="cc-field" style={{ minWidth: 0 }}>
              <div className="cc-field-hd">{t('adm.pol.dlg.scope')}</div>
              <div className="row g8">
                {seg([
                  ['ws', t('adm.pol.workspace'), !inProject, () => setInProject(false)],
                  [
                    'project',
                    t('adm.pol.dlg.one_project'),
                    inProject,
                    () => p.projects.length && setInProject(true),
                  ],
                ])}
                {inProject ? (
                  <Pick
                    value={projectId}
                    className="adm-sel"
                    label={t('adm.pol.sim.project')}
                    style={{ flex: 1, minWidth: 0 }}
                    options={p.projects.map((x) => [x.id, x.name] as const)}
                    onChange={setProjectId}
                  />
                ) : null}
              </div>
            </div>
            <div className="cc-field" style={{ minWidth: 0 }}>
              <div className="cc-field-hd">
                <span>{t('adm.pol.dlg.until')}</span>
                <span className="cc-field-hint">{t('adm.pol.dlg.until_hint')}</span>
              </div>
              <label className="cc-select adm-date">
                <ClockIcon width={13} height={13} className="t3" />
                <input
                  type="date"
                  className="cc-sel-val mono"
                  value={until}
                  aria-label={t('adm.pol.dlg.until')}
                  onChange={(e) => setUntil(e.target.value)}
                />
                {until ? <span className="cc-sel-sub">{t('adm.pol.dlg.until_sub')}</span> : null}
              </label>
            </div>
          </div>
          {m ? (
            <div className={`row g8 adm-callout${deny ? ' is-deny' : ''}`}>
              <ShieldIcon width={15} height={15} strokeWidth={2.1} className="adm-callout-ic" />
              <div className="f12 t2" style={{ lineHeight: 1.55 }}>
                {t(deny ? 'adm.pol.dlg.deny_a' : 'adm.pol.dlg.allow_a', {
                  name: m.display_name,
                  where,
                })}
                <b>{t(deny ? 'adm.pol.dlg.deny_b' : 'adm.pol.dlg.allow_b', { perm: txt.name })}</b>
                {t(deny ? 'adm.pol.dlg.deny_c' : 'adm.pol.dlg.allow_c', { where })}
              </div>
            </div>
          ) : null}
          {error ? <div className="f12 adm-ink-red">{error}</div> : null}
        </div>
        <div className="cc-drawer-ft">
          {r ? (
            <button
              type="button"
              className="cc-btn cc-btn-sm cc-btn-ghost adm-ink-red"
              disabled={busy}
              onClick={() => run(() => p.calls.remove(r.id, r.rev))}
            >
              {t('adm.pol.dlg.delete')}
            </button>
          ) : null}
          <button
            type="button"
            className="cc-btn cc-btn-sm cc-btn-glass"
            style={{ marginLeft: 'auto' }}
            onClick={p.onClose}
          >
            {t('adm.pol.dlg.cancel')}
          </button>
          <button
            type="button"
            className="cc-btn cc-btn-sm cc-btn-pri"
            disabled={busy || !userId || (inProject && !projectId)}
            onClick={() =>
              run(() =>
                r ? p.calls.update(r.id, { ...body(), rev: r.rev }) : p.calls.create(body()),
              )
            }
          >
            <CheckIcon width={13} height={13} strokeWidth={2.6} />
            {t('adm.pol.dlg.save')}
          </button>
        </div>
      </div>
    </>
  );
}
