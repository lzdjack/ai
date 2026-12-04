// 设置 → 成员与身份 (06 §2.3, §4.4; 01 §10.7; design PC-设置-成员与身份 / 角色与权限). Two tabs:
// 成员与部门 — the department tree, a department's default projects, the members with their roles,
// departments, ticket-system identities and status, and the collected reports still lacking a fixer;
// 角色与权限 — the roles and what each grants. Who may change what follows the caller's permissions
// (core:members:manage / core:roles:manage / core:members:invite); everyone else only looks.
import { grants } from '@cloudcraft/core-protocol';
import type {
  ConnectorRow,
  IdentityIssueRow,
  IdentityRow,
  Member,
  ModuleList,
  ModuleRow,
  OrgUnitRow,
  PluginInfo,
  ProjectRow,
  ResolveIdentityIssueRequest,
  RoleRow,
  WorkspaceDetail,
} from '@cloudcraft/core-protocol';
import {
  Avatar,
  Card,
  ChevronDownIcon,
  ChevronRightIcon,
  LayersIcon,
  LinkIcon,
  PlusIcon,
  ScrollArea,
  Seg,
  UsersIcon,
  useT,
} from '@cloudcraft/ui-kit';
import { useCallback, useEffect, useState } from 'react';
import { FixerDialog, type FixerWay } from './fixer-dialog.tsx';
import { SourceTag, mayDo, platformOf, type IntakeCalls, type Person } from './intake-parts.tsx';
import { errText } from './onboarding-parts.tsx';
import { useOpLog } from './oplog.tsx';
import {
  CloneRoleDialog,
  DeactivateDialog,
  InviteDialog,
  MemberDialog,
  ResetLinkDialog,
  NewUnitDialog,
  UnitDialog,
} from './org-dialogs.tsx';
import { primaryUnit, roleOfKey, unitAndBelow, unitTree, type OrgCalls } from './org-parts.tsx';
import { OrgRoles } from './org-roles.tsx';
import type { SettingsCalls } from './release-config.tsx';
import { SettingsLeft, type SettingsNav } from './settings.tsx';

type Tab = 'members' | 'roles';
type Filter = 'all' | 'limited' | 'disabled';
type Dialog =
  | { kind: 'invite' }
  | { kind: 'member'; userId: string }
  | { kind: 'deactivate'; userId: string }
  | { kind: 'reset'; userId: string }
  | { kind: 'unit'; unitId: string }
  | { kind: 'new-unit' }
  | { kind: 'clone' };

export function IntakeMembers(p: {
  calls: SettingsCalls;
  intake: IntakeCalls;
  org: OrgCalls;
  nav: SettingsNav;
  /** the signed-in user */
  meId: string;
  /** reads again whenever a member, role or department changes (the change stream) */
  follow?: (read: () => Promise<unknown>) => () => void;
  /** the installed plugins, whose permissions roles can be given */
  modules: () => Promise<ModuleList>;
  onMarket: () => void;
  onChanged?: () => void;
}) {
  const t = useT();
  const { calls, intake, org, modules: readModules } = p;
  const [tab, setTab] = useState<Tab>('members');
  const [ws, setWs] = useState<WorkspaceDetail | null>(null);
  const [members, setMembers] = useState<Member[] | null>(null);
  const [roles, setRoles] = useState<RoleRow[]>([]);
  const [modules, setModules] = useState<ModuleRow[]>([]);
  const [units, setUnits] = useState<OrgUnitRow[]>([]);
  const [projects, setProjects] = useState<ProjectRow[]>([]);
  const [identities, setIdentities] = useState<IdentityRow[]>([]);
  const [issues, setIssues] = useState<IdentityIssueRow[]>([]);
  const [connectors, setConnectors] = useState<ConnectorRow[]>([]);
  const [plugins, setPlugins] = useState<PluginInfo[]>([]);
  const [unitId, setUnitId] = useState<string | null>(null);
  const [roleId, setRoleId] = useState<string | null>(null);
  const [filter, setFilter] = useState<Filter>('all');
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [fixer, setFixer] = useState<{ issue: IdentityIssueRow; way: FixerWay } | null>(null);
  const [error, setError] = useState<string | null>(null);

  // members, roles, departments and plugins: what the change stream announces
  const loadOrg = useCallback(async () => {
    try {
      const [w, ms, rs, us, pls] = await Promise.all([
        org.workspace(),
        org.members(),
        org.roles(),
        org.orgUnits(),
        readModules(),
      ]);
      setWs(w);
      setRoles(rs);
      setModules(pls.items);
      setUnits(us);
      setMembers(ms);
    } catch (e) {
      setError(errText(e));
    }
  }, [org, readModules]);
  // identities, connectors, projects and the open fixer issues
  const loadRest = useCallback(async () => {
    try {
      const [ids, cs, pl, ps] = await Promise.all([
        intake.identities(),
        calls.connectors(),
        calls.plugins(),
        calls.projects(),
      ]);
      setIdentities(ids);
      setConnectors(cs);
      setPlugins(pl);
      setProjects(ps);
      intake.issues().then(
        (xs) => setIssues(xs.filter((x) => x.status === 'open')),
        () => setIssues([]),
      );
    } catch (e) {
      setError(errText(e));
    }
  }, [calls, intake]);
  useEffect(() => {
    if (p.follow) return p.follow(loadOrg);
    void loadOrg();
  }, [loadOrg, p.follow]);
  useEffect(() => {
    void loadRest();
  }, [loadRest]);
  const reload = () => {
    void loadOrg();
    void loadRest();
  };

  const allowed = (k: keyof WorkspaceDetail['actions']) => !!ws?.actions[k].allowed;
  const canInvite = allowed('invite_members');
  const canMembers = allowed('manage_members');
  const canRoles = allowed('manage_roles');
  const sources = connectors.filter((c) => c.category === 'ticket_source');
  const connector = (id: string) => connectors.find((c) => c.id === id);
  const unit = units.find((u) => u.id === unitId) ?? null;
  const unitName = (id: string | undefined) => units.find((u) => u.id === id)?.name ?? '';
  const people: Person[] = (members ?? [])
    .filter((m) => m.status === 'active')
    .map((m) => ({ id: m.user_id, name: m.display_name, email: m.email, roles: m.roles }));
  const me = people.find((x) => x.id === p.meId);

  // the members of the selected department and those under it
  const inUnit = (members ?? []).filter((m) => {
    if (!unitId) return true;
    const ids = unitAndBelow(units, unitId);
    return m.org_units.some((o) => ids.has(o.org_unit_id));
  });
  const limited = (m: Member) =>
    m.status === 'active' &&
    m.roles.every((k) => {
      const r = roles.find((x) => x.key === k);
      return !!r && !r.permissions.some((x) => x === 'core:*' || x === 'core:members:view');
    });
  const counts = {
    all: inUnit.length,
    limited: inUnit.filter(limited).length,
    disabled: inUnit.filter((m) => m.status === 'disabled').length,
  };
  const shown = inUnit.filter((m) =>
    filter === 'all' ? true : filter === 'limited' ? limited(m) : m.status === 'disabled',
  );

  const resolve = async (body: ResolveIdentityIssueRequest) => {
    await intake.resolveIssue(fixer!.issue.id, body);
    setFixer(null);
    await loadRest();
    p.onChanged?.();
  };
  const unbind = async (id: string) => {
    try {
      await intake.unbind(id);
      await loadRest();
    } catch (e) {
      setError(errText(e));
    }
  };
  const close = () => setDialog(null);
  const done = () => {
    setDialog(null);
    void loadOrg();
  };
  const way = (issue: IdentityIssueRow, w: FixerWay, label: string, cls: string) => {
    const perm = {
      bind: 'core:members:manage',
      temp: 'core:tickets:create',
      cancel: 'core:tickets:cancel',
    }[w];
    return (
      <button
        type="button"
        className={`cc-btn cc-btn-xs ${cls}`}
        style={w === 'cancel' ? { color: 'var(--ink-red)' } : undefined}
        disabled={!mayDo(me, perm)}
        onClick={() => setFixer({ issue, way: w })}
      >
        {label}
      </button>
    );
  };
  const opLog = useOpLog({ calls, onRestored: reload });
  const target =
    dialog && (dialog.kind === 'member' || dialog.kind === 'deactivate' || dialog.kind === 'reset')
      ? members?.find((m) => m.user_id === dialog.userId)
      : undefined;

  const roleTag = (k: string) => {
    const r = roles.find((x) => x.key === k);
    const name = roleOfKey(t, roles, k);
    if (r?.is_owner || r?.permissions.includes('core:members:manage'))
      return (
        <span key={k} className="cc-tag cc-tag-b org-chip">
          {name}
        </span>
      );
    if (r?.permissions.includes('core:projects:manage'))
      return (
        <span key={k} className="cc-tag cc-tag-p org-chip">
          {name}
        </span>
      );
    if (r && !r.permissions.includes('core:members:view'))
      return (
        <span key={k} className="cc-tag cc-tag-o org-chip">
          {name}
        </span>
      );
    return (
      <span key={k} className="f11 t3">
        {name}
      </span>
    );
  };

  const members_ = (
    <div className="org-wrap">
      <div className="org-tree">
        <div className="ot-h">
          <span className="grow">{t('org.tree.title')}</span>
          {canMembers ? (
            <button
              type="button"
              className="ob-lnk"
              style={{ fontSize: 11.5 }}
              onClick={() => setDialog({ kind: 'new-unit' })}
            >
              {t('org.tree.new')}
            </button>
          ) : null}
        </div>
        <ScrollArea style={{ flex: 1, minHeight: 0 }}>
          <div className="col" style={{ gap: 3 }}>
            <button
              type="button"
              className={`ot-item${unitId ? '' : ' on'}`}
              onClick={() => setUnitId(null)}
            >
              <UsersIcon width={13} height={13} />
              <span>{t('org.tree.all')}</span>
              <span className="ot-cnt">
                {members?.filter((m) => m.status === 'active').length ?? ''}
              </span>
            </button>
            {unitTree(units).map(({ unit: u, depth }) => {
              const parent = units.some((x) => x.parent_id === u.id);
              return (
                <button
                  key={u.id}
                  type="button"
                  className={`ot-item${u.id === unitId ? ' on' : ''}${parent ? ' is-parent' : ''}`}
                  style={{ paddingLeft: 8 + depth * 12 }}
                  onClick={() => setUnitId(u.id)}
                >
                  {parent ? (
                    <ChevronDownIcon width={12} height={12} />
                  ) : (
                    <LayersIcon width={12} height={12} />
                  )}
                  <span className="ell">{u.name}</span>
                  <span className="ot-cnt">{u.member_count}</span>
                </button>
              );
            })}
            {!units.length ? (
              <div className="f11 t3" style={{ padding: '4px 8px' }}>
                {t('org.tree.empty')}
              </div>
            ) : null}
          </div>
        </ScrollArea>
        <button type="button" className="admin-portal" onClick={() => setTab('roles')}>
          <div className="row g6">
            <span className="f12 w7" style={{ color: 'var(--ink-blue)' }}>
              {t('org.tree.roles', { n: roles.length })}
            </span>
            <span className="grow" />
            <ChevronRightIcon width={12} height={12} style={{ color: 'var(--ink-blue)' }} />
          </div>
          <div className="t3" style={{ fontSize: 10.5, lineHeight: 1.45 }}>
            {t('org.tree.roles_sub')}
          </div>
        </button>
      </div>

      <ScrollArea style={{ flex: 1, minWidth: 0, minHeight: 0 }}>
        <div className="org-main">
          {error ? <div className="ob-err">{error}</div> : null}
          {issues.length ? (
            <Card
              style={{
                padding: '9px 12px 6px',
                boxShadow: '0 0 0 1.5px color-mix(in srgb, var(--orange) 45%, transparent)',
              }}
            >
              <div className="row g8" style={{ marginBottom: 4 }}>
                <span className="ik-warn">!</span>
                <span className="f13 w7">{t('ik.iss.title')}</span>
                <span className="cc-tag cc-tag-o org-chip">{issues.length}</span>
                <span className="f11 t3 grow">{t('ik.iss.sub')}</span>
              </div>
              {issues.map((x) => (
                <div
                  key={x.id}
                  className="row g8"
                  style={{ padding: '6px 0', borderTop: '1px solid var(--hair)' }}
                >
                  <SourceTag connector={connector(x.connector_id)} connectors={connectors} />
                  <span className="mono f12 w6">{x.ticket_no}</span>
                  <span className="f12 t2 ell grow" style={{ minWidth: 0 }}>
                    {x.external_id
                      ? t('ik.iss.who', {
                          name: x.external_display ?? x.external_id,
                          id: x.external_id,
                        })
                      : t('ik.iss.nobody')}
                  </span>
                  {x.external_id ? way(x, 'bind', t('ik.iss.bind'), 'cc-btn-pri') : null}
                  {way(x, 'temp', t('ik.iss.temp'), 'cc-btn-glass')}
                  {way(x, 'cancel', t('ik.iss.cancel'), 'cc-btn-ghost')}
                </div>
              ))}
            </Card>
          ) : null}

          {unit ? (
            <div className="inherit-box">
              <div className="row g8">
                <span className="org-icbox is-sm">
                  <LayersIcon width={12} height={12} />
                </span>
                <span className="f13 w7">{t('org.unit.card', { name: unit.name })}</span>
                <span className="cc-tag cc-tag-b org-chip">{t('org.unit.no_personal')}</span>
                <span className="grow" />
                {canMembers ? (
                  <button
                    type="button"
                    className="ob-lnk f12 w6"
                    onClick={() => setDialog({ kind: 'unit', unitId: unit.id })}
                  >
                    {t('org.unit.edit')}
                  </button>
                ) : null}
              </div>
              <div className="inh-cell">
                <div className="f11 t3">{t('org.unit.projects_short')}</div>
                <div className="row g4" style={{ marginTop: 4, flexWrap: 'wrap' }}>
                  {unit.default_package.projects.length ? (
                    unit.default_package.projects.map((x) => (
                      <span
                        key={x.project_id}
                        className={`cc-tag org-chip ${x.access === 'write' ? 'cc-tag-g' : 'cc-tag-b'}`}
                      >
                        {t('org.unit.grant', {
                          project: projects.find((y) => y.id === x.project_id)?.name ?? '—',
                          access: t(`org.access.short.${x.access}`),
                        })}
                      </span>
                    ))
                  ) : (
                    <span className="f12 t3">{t('org.unit.no_grants')}</span>
                  )}
                </div>
              </div>
            </div>
          ) : null}

          <Card style={{ padding: '10px 14px 4px' }}>
            <div className="row g8" style={{ marginBottom: 5 }}>
              <span className="wb-sec grow">
                {unit
                  ? t('org.mem.list_unit', { name: unit.name, n: counts.all })
                  : t('ik.mem.list', { n: counts.all })}
              </span>
              <Seg
                size="xs"
                value={filter}
                onChange={setFilter}
                items={[
                  { key: 'all', label: t('org.mem.f.all', { n: counts.all }) },
                  { key: 'limited', label: t('org.mem.f.limited', { n: counts.limited }) },
                  { key: 'disabled', label: t('org.mem.f.disabled', { n: counts.disabled }) },
                ]}
              />
            </div>
            {!members ? (
              <div className="f12 t3" style={{ padding: '8px 0' }}>
                {t('set.loading')}
              </div>
            ) : (
              <table className="wb-tbl ik-mtbl">
                <thead>
                  <tr>
                    <th>{t('ik.mem.c.name')}</th>
                    <th>{t('ik.mem.c.email')}</th>
                    <th>{t('org.mem.c.unit')}</th>
                    {sources.map((c) => (
                      <th key={c.id}>{t('ik.mem.c.identity', { name: c.name })}</th>
                    ))}
                    <th>{t('ik.mem.c.role')}</th>
                    <th style={{ width: 64 }}>{t('ik.mem.c.status')}</th>
                  </tr>
                </thead>
                <tbody>
                  {shown.map((m) => {
                    const off = m.status === 'disabled';
                    const seconds = m.org_units.filter((o) => !o.is_primary).length;
                    return (
                      <tr
                        key={m.user_id}
                        className={`org-row${off ? ' is-off' : ''}`}
                        onClick={() => setDialog({ kind: 'member', userId: m.user_id })}
                      >
                        <td>
                          <div className="row g6">
                            <Avatar
                              name={m.display_name}
                              label={m.display_name.slice(0, 1)}
                              size={24}
                              fontSize={10}
                            />
                            <span className="w6 ell">{m.display_name}</span>
                          </div>
                        </td>
                        <td className="mono f11 t2 ell">{m.email}</td>
                        <td>
                          {primaryUnit(m) ? (
                            <span className="cc-tag cc-tag-n org-chip">
                              {unitName(primaryUnit(m))}
                              {seconds ? ` +${seconds}` : ''}
                            </span>
                          ) : (
                            <span className="f11 t3">—</span>
                          )}
                        </td>
                        {sources.map((c) => {
                          const id = identities.find(
                            (x) => x.user_id === m.user_id && x.connector_id === c.id,
                          );
                          return (
                            <td key={c.id} className="mono f11 t2">
                              {id ? (
                                <span className="row g6">
                                  <span className="ell" title={id.external_id}>
                                    {id.external_display || id.external_id}
                                  </span>
                                  {canMembers ? (
                                    <button
                                      type="button"
                                      className="ob-lnk f11 ik-unb"
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        void unbind(id.id);
                                      }}
                                    >
                                      {t('ik.mem.unbind')}
                                    </button>
                                  ) : null}
                                </span>
                              ) : (
                                '—'
                              )}
                            </td>
                          );
                        })}
                        <td>
                          <span className="row g4">{m.roles.map(roleTag)}</span>
                        </td>
                        <td>
                          <span className={`cc-tag org-chip ${off ? 'cc-tag-n' : 'cc-tag-g'}`}>
                            {off ? t('org.mem.disabled') : t('ik.mem.active')}
                          </span>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
            {members && !shown.length ? (
              <div className="f12 t3" style={{ padding: '8px 0 10px' }}>
                {t('org.mem.none')}
              </div>
            ) : null}
          </Card>
        </div>
      </ScrollArea>
    </div>
  );

  const rail =
    tab === 'members' ? (
      <>
        {unit && canInvite ? (
          <Card style={{ padding: '12px 14px' }}>
            <div className="row">
              <div className="wb-mini grow" style={{ margin: 0 }}>
                {t('org.rail.link')}
              </div>
              <span className="cc-tag cc-tag-g org-chip">{unit.name}</span>
            </div>
            <div className="f12 t2" style={{ marginTop: 6, lineHeight: 1.6 }}>
              {t('org.rail.link_sub')}
            </div>
            <button
              type="button"
              className="cc-btn cc-btn-sm cc-btn-glass"
              style={{ marginTop: 8, width: '100%' }}
              onClick={() => setDialog({ kind: 'invite' })}
            >
              <LinkIcon width={13} height={13} />
              {t('org.rail.link_go')}
            </button>
          </Card>
        ) : null}
        <Card style={{ padding: '12px 14px' }}>
          <div className="wb-mini">{t('org.rail.layers')}</div>
          <div className="col g4 f12 t2" style={{ lineHeight: 1.6 }}>
            <div>
              <b className="org-rail-b">{t('org.rail.l1')}</b>
              {t('org.rail.l1_t')}
            </div>
            <div>
              <b className="org-rail-b">{t('org.rail.l2')}</b>
              {t('org.rail.l2_t')}
            </div>
            <div>
              <b className="org-rail-b is-red">{t('org.rail.l3')}</b>
              {t('org.rail.l3_t')}
            </div>
          </div>
        </Card>
        <Card style={{ padding: '12px 14px' }}>
          <div className="wb-mini">{t('org.rail.duty')}</div>
          <div className="col f12 t2" style={{ lineHeight: 1.6, gap: 6 }}>
            {(['who', 'fix', 'limited'] as const).map((k) => (
              <div key={k} className="row g10">
                <span className="grow">{t(`org.rail.duty.${k}`)}</span>
                <span style={{ textAlign: 'right', color: 'var(--text)' }}>
                  {t(`org.rail.duty.${k}_v`)}
                </span>
              </div>
            ))}
            <div className="t3">{t('org.rail.duty_note')}</div>
          </div>
        </Card>
      </>
    ) : (
      <>
        <Card style={{ padding: '12px 14px' }}>
          <div className="row">
            <div className="wb-mini grow" style={{ margin: 0 }}>
              {t('org.rail.plugins')}
            </div>
            <span className="cc-tag cc-tag-b org-chip">{t('org.rail.about')}</span>
          </div>
          <div className="f12 t2" style={{ marginTop: 6, lineHeight: 1.6 }}>
            {t('org.rail.plugins_t')}
          </div>
        </Card>
        <Card style={{ padding: '12px 14px' }}>
          <div className="wb-mini">{t('org.rail.four')}</div>
          <div className="col g4 f12 t2" style={{ lineHeight: 1.6 }}>
            {[1, 2, 3, 4].map((i) => (
              <div key={i}>
                <b className={`org-rail-b${i === 2 ? ' is-red' : ''}`}>{t(`org.rail.four.${i}`)}</b>
                {t(`org.rail.four.${i}_t`)}
              </div>
            ))}
          </div>
        </Card>
        <Card style={{ padding: '12px 14px' }}>
          <div className="wb-mini">{t('org.rail.why')}</div>
          <div className="f12 t2" style={{ lineHeight: 1.6 }}>
            {t('org.rail.why_t')}
          </div>
        </Card>
      </>
    );

  return (
    <>
      <SettingsLeft nav={p.nav} />
      <main className="glass panel col grow wb-main">
        <header className="wb-head row g10">
          <div className="col grow">
            <div className="row g10">
              <h1>{t('ik.mem.title')}</h1>
              <Seg
                size="xs"
                value={tab}
                onChange={setTab}
                items={[
                  { key: 'members', label: t('org.tab.members') },
                  { key: 'roles', label: t('org.tab.roles', { n: roles.length }) },
                ]}
              />
            </div>
            <div className="f12 t3" style={{ marginTop: 3 }}>
              {tab === 'members' ? t('org.sub.members') : t('org.sub.roles')}
            </div>
          </div>
          {tab === 'members' ? (
            <>
              {opLog.button}
              {unit && canInvite ? (
                <button
                  type="button"
                  className="cc-btn cc-btn-sm cc-btn-glass"
                  onClick={() => setDialog({ kind: 'invite' })}
                >
                  <LinkIcon width={13} height={13} />
                  {t('org.head.unit_link')}
                </button>
              ) : null}
              {canInvite ? (
                <button
                  type="button"
                  className="cc-btn cc-btn-sm cc-btn-pri"
                  onClick={() => setDialog({ kind: 'invite' })}
                >
                  <PlusIcon width={14} height={14} strokeWidth={2.4} />
                  {t('org.head.add')}
                </button>
              ) : null}
            </>
          ) : canRoles ? (
            <button
              type="button"
              className="cc-btn cc-btn-sm cc-btn-pri"
              onClick={() => setDialog({ kind: 'clone' })}
            >
              <PlusIcon width={14} height={14} strokeWidth={2.4} />
              {t('org.head.clone')}
            </button>
          ) : null}
        </header>
        {tab === 'members' ? (
          members_
        ) : (
          <OrgRoles
            calls={org}
            roles={roles}
            members={members ?? []}
            units={units}
            modules={modules}
            canManage={canRoles}
            selected={roleId}
            onSelect={setRoleId}
            onChanged={() => void loadOrg()}
            onMarket={p.onMarket}
          />
        )}
      </main>
      <aside className="glass panel wb-rail col g12 org-rail">{rail}</aside>
      {opLog.drawer}
      {fixer ? (
        <FixerDialog
          issue={fixer.issue}
          platform={platformOf(connector(fixer.issue.connector_id), plugins)}
          people={people}
          identities={identities}
          me={me}
          initial={fixer.way}
          onClose={() => setFixer(null)}
          onResolve={resolve}
        />
      ) : null}
      {dialog?.kind === 'invite' ? (
        <InviteDialog
          calls={org}
          roles={roles}
          units={units}
          unitId={unitId}
          members={members ?? []}
          onClose={close}
        />
      ) : null}
      {dialog?.kind === 'member' && target ? (
        <MemberDialog
          key={target.user_id}
          calls={org}
          member={target}
          roles={roles}
          units={units}
          sources={sources}
          identities={identities}
          canManage={canMembers}
          onDeactivate={
            target.status === 'active' && target.user_id !== p.meId
              ? () => setDialog({ kind: 'deactivate', userId: target.user_id })
              : undefined
          }
          onResetLink={
            org.resetLink &&
            target.status === 'active' &&
            target.user_id !== p.meId &&
            ws &&
            grants(new Set(ws.permissions), 'core:members:reset_password')
              ? () => setDialog({ kind: 'reset', userId: target.user_id })
              : undefined
          }
          onClose={close}
          onSaved={done}
        />
      ) : null}
      {dialog?.kind === 'reset' && target && org.resetLink ? (
        <ResetLinkDialog member={target} make={org.resetLink} onClose={close} />
      ) : null}
      {dialog?.kind === 'deactivate' && target ? (
        <DeactivateDialog
          calls={org}
          member={target}
          members={members ?? []}
          units={units}
          projects={projects}
          onClose={close}
          onDone={() => {
            done();
            p.onChanged?.();
          }}
        />
      ) : null}
      {dialog?.kind === 'unit' && units.some((u) => u.id === dialog.unitId) ? (
        <UnitDialog
          calls={org}
          unit={units.find((u) => u.id === dialog.unitId)!}
          projects={projects}
          onClose={close}
          onSaved={done}
        />
      ) : null}
      {dialog?.kind === 'new-unit' ? (
        <NewUnitDialog
          calls={org}
          units={units}
          parentId={unitId}
          onClose={close}
          onSaved={(u) => {
            setUnitId(u.id);
            done();
          }}
        />
      ) : null}
      {dialog?.kind === 'clone' ? (
        <CloneRoleDialog
          calls={org}
          roles={roles}
          fromId={roleId}
          onClose={close}
          onSaved={(r) => {
            setRoleId(r.id);
            done();
          }}
        />
      ) : null}
    </>
  );
}
