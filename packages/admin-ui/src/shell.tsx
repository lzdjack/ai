// The enterprise admin's frame (design PC-企业管理后台-组织架构; docs/06 §10.1): the workspace on top
// of the left column, the sections that exist so far, and who is signed in with 退出 at the bottom.
// Sections join the list as their tasks land (02 「/admin 口径」). An enterprise workspace has 所属集团;
// a 集团管理后台 session (M3q, design PC-企业管理后台-集团汇总) shows the group instead, with its two pages.
import type { AdminSession } from '@cloudcraft/core-protocol';
import {
  Avatar,
  GlobeIcon,
  KeyIcon,
  LayersIcon,
  LinkIcon,
  LockIcon,
  PencilIcon,
  ShieldIcon,
  UsersIcon,
  VaultIcon,
  useT,
} from '@cloudcraft/ui-kit';
import type { ReactNode } from 'react';

export type AdminSection =
  | 'org'
  | 'policies'
  | 'scoped'
  | 'domains'
  | 'sso'
  | 'encryption'
  | 'audit'
  | 'membership'
  | 'group_sum'
  | 'group_admins';

const NAV: { key: AdminSection; icon: ReactNode }[] = [
  { key: 'org', icon: <UsersIcon width={15} height={15} /> },
  { key: 'policies', icon: <LockIcon width={15} height={15} /> },
  { key: 'scoped', icon: <LayersIcon width={15} height={15} /> },
  { key: 'domains', icon: <GlobeIcon width={15} height={15} /> },
  { key: 'sso', icon: <KeyIcon width={15} height={15} /> },
  { key: 'encryption', icon: <VaultIcon width={15} height={15} /> },
  { key: 'audit', icon: <ShieldIcon width={15} height={15} /> },
  { key: 'membership', icon: <LinkIcon width={15} height={15} /> },
];

const GROUP_NAV: { key: AdminSection; icon: ReactNode }[] = [
  { key: 'group_sum', icon: <LayersIcon width={15} height={15} /> },
  { key: 'group_admins', icon: <UsersIcon width={15} height={15} /> },
];

/** the first page of a session: the group's summary, or 组织架构 */
export const firstSection = (s: AdminSession): AdminSection =>
  s.organization ? 'group_sum' : 'org';

export function AdminShell(p: {
  session: AdminSession;
  section: AdminSection;
  /** a number next to a section (组织架构: active members) */
  counts?: Partial<Record<AdminSection, number>>;
  onSection: (s: AdminSection) => void;
  onLogout: () => void;
  /** 改集团名称, on a group session (design PC-企业管理后台-改集团名称) */
  onRename?: () => void;
  children: ReactNode;
}) {
  const t = useT();
  const { user, workspace, organization } = p.session;
  const nav = organization
    ? GROUP_NAV
    : NAV.filter(
        (n) =>
          (n.key !== 'audit' || p.session.can_audit) &&
          (n.key !== 'membership' || p.session.enterprise) &&
          (n.key !== 'sso' || p.session.enterprise),
      );
  return (
    <div className="adm-root">
      <div className="adm-win glass">
        <aside className="adm-side">
          <div className="row g10 adm-brand">
            <span className={`adm-logo${organization ? ' is-group' : ''}`}>
              {organization ? (
                <LayersIcon width={16} height={16} strokeWidth={2} />
              ) : (
                <ShieldIcon width={16} height={16} strokeWidth={2} />
              )}
            </span>
            <div className="col grow" style={{ minWidth: 0 }}>
              <span className="f13 w7 ell">
                {organization ? organization.name : workspace.name}
              </span>
              <span className="f11 t3">
                {t(organization ? 'adm.brand.group_sub' : 'adm.brand.sub')}
              </span>
            </div>
            {organization && p.onRename ? (
              <button
                type="button"
                className="cc-btn cc-btn-xs cc-btn-ghost adm-rename"
                aria-label={t('adm.grp.ren.title')}
                title={t('adm.grp.ren.title')}
                onClick={p.onRename}
              >
                <PencilIcon width={13} height={13} strokeWidth={2.2} />
              </button>
            ) : null}
          </div>
          <nav className="col g4">
            {nav.map((n) => (
              <button
                key={n.key}
                type="button"
                className={`adm-nav${n.key === p.section ? ' is-on' : ''}`}
                aria-current={n.key === p.section ? 'page' : undefined}
                onClick={() => p.onSection(n.key)}
              >
                {n.icon}
                <span className="grow ell">{t(`adm.nav.${n.key}`)}</span>
                {p.counts?.[n.key] !== undefined ? (
                  <span className="f11 t3 mono">{p.counts[n.key]}</span>
                ) : null}
              </button>
            ))}
          </nav>
          <span className="grow" />
          <div className="row g8 adm-user">
            <Avatar
              name={user.display_name}
              label={user.display_name.slice(0, 1)}
              size={30}
              fontSize={12}
            />
            <div className="col grow" style={{ minWidth: 0 }}>
              <span className="f12 w7 ell">{user.display_name}</span>
              <span className="f11 t3 mono ell">{user.email}</span>
            </div>
            <button type="button" className="cc-btn cc-btn-xs cc-btn-sec" onClick={p.onLogout}>
              {t('adm.logout')}
            </button>
          </div>
        </aside>
        <main className="adm-main">{p.children}</main>
      </div>
    </div>
  );
}
