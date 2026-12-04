// /admin 组织架构 (design PC-企业管理后台-组织架构): departments on the left with the people in each
// (sub-departments included), the members of the one picked on the right. Read only here: departments
// and members are changed in the desktop client's 设置 → 成员与身份.
import {
  ADMIN_PERMISSION,
  unitAndBelow,
  unitTree,
  type Member,
  type OrgUnitRow,
  type RoleRow,
} from '@cloudcraft/core-protocol';
import {
  Avatar,
  ChevronDownIcon,
  ExternalIcon,
  LayersIcon,
  ScrollArea,
  UserIcon,
  UsersIcon,
  useT,
} from '@cloudcraft/ui-kit';
import { useMemo, useState, type ReactNode } from 'react';

/** the whole workspace, a department (with those under it), or the members in none */
type Pick = { kind: 'all' } | { kind: 'unit'; id: string } | { kind: 'none' };

const active = (m: Member) => m.status === 'active';
const inAny = (m: Member, ids: Set<string>) => m.org_units.some((o) => ids.has(o.org_unit_id));

export function AdminOrgPage(p: {
  workspaceName: string;
  units: OrgUnitRow[];
  members: Member[];
  roles: RoleRow[];
  onBack: () => void;
}) {
  const t = useT();
  const [pick, setPick] = useState<Pick>({ kind: 'all' });
  const tree = useMemo(() => unitTree(p.units), [p.units]);
  const below = useMemo(
    () => new Map(p.units.map((u) => [u.id, unitAndBelow(p.units, u.id)])),
    [p.units],
  );
  const unitName = useMemo(() => new Map(p.units.map((u) => [u.id, u.name])), [p.units]);
  const hasChildren = (id: string) => p.units.some((u) => u.parent_id === id);
  const unassigned = p.members.filter((m) => m.org_units.length === 0);

  // a picked department that was deleted meanwhile falls back to everyone
  const cur: Pick = pick.kind === 'unit' && !below.has(pick.id) ? { kind: 'all' } : pick;
  const ids = cur.kind === 'unit' ? below.get(cur.id)! : null;
  const shown = (
    cur.kind === 'all'
      ? p.members
      : cur.kind === 'none'
        ? unassigned
        : p.members.filter((m) => inAny(m, ids!))
  )
    .slice()
    .sort((a, b) => Number(b.status === 'active') - Number(a.status === 'active'));

  const roleTag = (key: string) => {
    const r = p.roles.find((x) => x.key === key);
    const name = r ? (r.name ?? t(`ik.role.${r.key}`)) : t(`ik.role.${key}`);
    const tone =
      r?.is_owner || r?.permissions.includes(ADMIN_PERMISSION)
        ? 'p'
        : r?.permissions.includes('core:projects:manage')
          ? 'b'
          : 'n';
    return (
      <span key={key} className={`cc-tag cc-tag-${tone} adm-tag`}>
        {name}
      </span>
    );
  };

  /** 所在部门: this department, a sub-department, a secondment here, or (for everyone) the primary one */
  const deptOf = (m: Member) => {
    if (cur.kind === 'unit') {
      const here = m.org_units.find((o) => ids!.has(o.org_unit_id) && !o.is_primary);
      const primaryHere = m.org_units.find((o) => ids!.has(o.org_unit_id) && o.is_primary);
      if (!primaryHere && here)
        return (
          <span className="cc-tag cc-tag-b adm-tag">
            {here.expires_at
              ? t('adm.org.lent_until', { date: here.expires_at.slice(5, 10).replace('-', '/') })
              : t('adm.org.lent')}
          </span>
        );
      if (primaryHere?.org_unit_id === cur.id)
        return <span className="f12 t2">{t('adm.org.primary')}</span>;
      return <span className="f12 t2">{unitName.get(primaryHere?.org_unit_id ?? '') ?? ''}</span>;
    }
    const primary = m.org_units.find((o) => o.is_primary);
    return (
      <span className="f12 t2">
        {primary ? (unitName.get(primary.org_unit_id) ?? '') : t('adm.org.unassigned')}
      </span>
    );
  };

  const count = (ms: Member[]) => ms.filter(active).length;
  const node = (
    key: string,
    depth: number,
    icon: ReactNode,
    name: string,
    n: number,
    on: boolean,
    go: Pick,
  ) => (
    <button
      key={key}
      type="button"
      className={`adm-node${on ? ' is-on' : ''}`}
      style={{ paddingLeft: 10 + depth * 18 }}
      aria-current={on ? 'true' : undefined}
      onClick={() => setPick(go)}
    >
      {icon}
      <span className="ell">{name}</span>
      <span className="adm-n mono">{n}</span>
    </button>
  );

  let title = p.workspaceName;
  const facts: string[] = [];
  if (cur.kind === 'none') title = t('adm.org.unassigned');
  if (cur.kind === 'unit') {
    const u = p.units.find((x) => x.id === cur.id)!;
    title = u.name;
    const lead = p.members.find((m) => m.user_id === u.lead_user_id);
    if (lead) facts.push(t('adm.org.lead', { name: lead.display_name }));
    if (ids!.size > 1) facts.push(t('adm.org.below', { n: ids!.size - 1 }));
    const lent = shown.filter(
      (m) => active(m) && !m.org_units.some((o) => ids!.has(o.org_unit_id) && o.is_primary),
    ).length;
    if (lent) facts.push(t('adm.org.lent_in', { n: lent }));
  }
  if (cur.kind === 'all') facts.push(t('adm.org.units_in', { n: p.units.length }));

  return (
    <>
      <div className="row g10">
        <div className="col grow">
          <span className="f20 w7">{t('adm.nav.org')}</span>
          <div className="f12 t3" style={{ marginTop: 2 }}>
            {t('adm.org.sub')}
          </div>
        </div>
        <button type="button" className="cc-btn cc-btn-sm cc-btn-glass" onClick={p.onBack}>
          <ExternalIcon width={13} height={13} />
          {t('adm.back')}
        </button>
      </div>
      <div className="adm-grid">
        <div className="adm-card">
          <div className="row g8" style={{ padding: '0 2px 6px' }}>
            <span className="f14 w7 grow">{t('adm.org.units')}</span>
            <span className="f11 t3">{t('adm.org.units_n', { n: p.units.length })}</span>
          </div>
          <ScrollArea style={{ flex: 1, minHeight: 0 }}>
            <div className="col g2">
              {node(
                'all',
                0,
                <ChevronDownIcon />,
                p.workspaceName,
                count(p.members),
                cur.kind === 'all',
                { kind: 'all' },
              )}
              {tree.map(({ unit, depth }) =>
                node(
                  unit.id,
                  depth + 1,
                  hasChildren(unit.id) ? (
                    <ChevronDownIcon />
                  ) : depth === 0 ? (
                    <LayersIcon width={13} height={13} />
                  ) : (
                    <UsersIcon width={13} height={13} />
                  ),
                  unit.name,
                  count(p.members.filter((m) => inAny(m, below.get(unit.id)!))),
                  cur.kind === 'unit' && cur.id === unit.id,
                  { kind: 'unit', id: unit.id },
                ),
              )}
              {unassigned.length
                ? node(
                    'none',
                    1,
                    <UserIcon width={13} height={13} />,
                    t('adm.org.unassigned'),
                    count(unassigned),
                    cur.kind === 'none',
                    { kind: 'none' },
                  )
                : null}
            </div>
          </ScrollArea>
        </div>
        <div className="adm-card is-wide">
          <div className="col">
            <div className="row g8">
              <span className="f16 w7 ell">{title}</span>
              <span className="cc-tag cc-tag-b adm-tag">
                {t('adm.org.people', { n: count(shown) })}
              </span>
            </div>
            {facts.length ? (
              <span className="f11 t3" style={{ marginTop: 3 }}>
                {facts.join(' · ')}
              </span>
            ) : null}
          </div>
          <div className="col" style={{ flex: 1, minHeight: 0 }}>
            <div className="adm-tr is-head f11 t3 w6">
              <span>{t('adm.org.col.member')}</span>
              <span>{t('adm.org.col.role')}</span>
              <span>{t('adm.org.col.dept')}</span>
              <span>{t('adm.org.col.joined')}</span>
            </div>
            <ScrollArea style={{ flex: 1, minHeight: 0 }}>
              {shown.length ? (
                shown.map((m) => (
                  <div key={m.user_id} className={`adm-tr is-row${active(m) ? '' : ' is-off'}`}>
                    <div className="row g10" style={{ minWidth: 0 }}>
                      <Avatar
                        name={m.display_name}
                        label={m.display_name.slice(0, 1)}
                        size={30}
                        fontSize={12}
                      />
                      <div className="col" style={{ minWidth: 0 }}>
                        <span className="row g6 f13 w6">
                          <span className="ell">{m.display_name}</span>
                          {active(m) ? null : (
                            <span className="cc-tag cc-tag-n adm-tag">{t('adm.org.disabled')}</span>
                          )}
                        </span>
                        <span className="f11 t3 mono ell">{m.email}</span>
                      </div>
                    </div>
                    <div className="row g6 wrap" style={{ minWidth: 0 }}>
                      {m.roles.map(roleTag)}
                    </div>
                    <div>{deptOf(m)}</div>
                    <span className="f11 t3 mono">{m.joined_at.slice(0, 10)}</span>
                  </div>
                ))
              ) : (
                <div className="f12 t3" style={{ padding: '24px 6px' }}>
                  {t('adm.org.empty')}
                </div>
              )}
            </ScrollArea>
          </div>
        </div>
      </div>
    </>
  );
}
