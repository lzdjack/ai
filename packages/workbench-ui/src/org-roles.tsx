// 设置 → 成员与身份 → 角色与权限 (06 §2.3; design PC-设置-角色与权限): the built-in roles (fixed) and the
// custom ones cloned from them, each role's permissions by name in two cards, and who holds it.
// Permissions of installed plugins would come as a second group; none registers one yet.
import { grants, type Member, type OrgUnitRow, type RoleRow } from '@cloudcraft/core-protocol';
import { Avatar, CheckIcon, LockIcon, ShieldIcon, useT } from '@cloudcraft/ui-kit';
import { useEffect, useState } from 'react';
import { errText } from './onboarding-parts.tsx';
import { PERMISSION_GROUPS, permKey, primaryUnit, roleName, type OrgCalls } from './org-parts.tsx';

export function OrgRoles(p: {
  calls: OrgCalls;
  roles: RoleRow[];
  members: Member[];
  units: OrgUnitRow[];
  canManage: boolean;
  selected: string | null;
  onSelect: (id: string) => void;
  onChanged: () => void;
}) {
  const t = useT();
  const builtin = p.roles.filter((r) => r.is_builtin);
  const custom = p.roles.filter((r) => !r.is_builtin);
  const role = p.roles.find((r) => r.id === p.selected) ?? custom[0] ?? builtin[0];
  const [perms, setPerms] = useState<string[]>(role?.permissions ?? []);
  const [naming, setNaming] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // a role edited elsewhere (or another one picked) shows what it now grants
  useEffect(() => {
    setPerms(role?.permissions ?? []);
    setNaming(null);
    setError(null);
  }, [role?.id, role?.rev]);

  if (!role) return <div className="org-main" />;
  const editable = p.canManage && !role.is_builtin;
  const dirty =
    perms.length !== role.permissions.length || perms.some((k) => !role.permissions.includes(k));
  const holders = p.members.filter((m) => m.status === 'active' && m.roles.includes(role.key));
  const unitName = (id: string | undefined) => p.units.find((u) => u.id === id)?.name ?? '';

  const save = async (body: { name?: string; permissions?: string[] }) => {
    setBusy(true);
    setError(null);
    try {
      await p.calls.updateRole(role.id, { rev: role.rev, ...body });
      setNaming(null);
      p.onChanged();
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy(false);
    }
  };
  const removeFrom = async (m: Member) => {
    const keep = p.roles
      .filter((r) => m.roles.includes(r.key) && r.id !== role.id)
      .map((r) => r.id);
    try {
      await p.calls.setMemberRoles(m.user_id, keep);
      p.onChanged();
    } catch (e) {
      setError(errText(e));
    }
  };
  const item = (r: RoleRow) => (
    <button
      key={r.id}
      type="button"
      className={`ot-item${r.id === role.id ? ' on' : ''}`}
      onClick={() => p.onSelect(r.id)}
    >
      <ShieldIcon width={12} height={12} />
      <span className="ell">{roleName(t, r)}</span>
      <span className="ot-cnt">{r.member_count}</span>
    </button>
  );

  return (
    <div className="org-wrap">
      <div className="org-tree is-roles">
        <div className="ot-h">{t('org.role.builtin', { n: builtin.length })}</div>
        {builtin.map(item)}
        <div className="ot-h" style={{ marginTop: 8 }}>
          {t('org.role.custom', { n: custom.length })}
        </div>
        {custom.length ? (
          custom.map(item)
        ) : (
          <div className="f11 t3" style={{ padding: '0 8px' }}>
            {t('org.role.no_custom')}
          </div>
        )}
        <span className="grow" />
        <div className="admin-portal">
          <div className="row g6">
            <span className="f12 w7" style={{ color: 'var(--ink-blue)' }}>
              {t('org.role.deny_first')}
            </span>
            <span className="grow" />
            <ShieldIcon width={12} height={12} style={{ color: 'var(--ink-blue)' }} />
          </div>
          <div className="t3" style={{ fontSize: 10.5, lineHeight: 1.45 }}>
            {t('org.role.deny_first_sub')}
          </div>
        </div>
      </div>

      <div className="org-main">
        <div className="inherit-box row g10">
          <span className="org-icbox">
            <ShieldIcon width={17} height={17} strokeWidth={2.2} />
          </span>
          <div className="col grow" style={{ minWidth: 0 }}>
            <div className="row g8">
              {naming !== null ? (
                <label className="cc-input cc-input-sm" style={{ width: 220 }}>
                  <input
                    autoFocus
                    value={naming}
                    maxLength={30}
                    onChange={(e) => setNaming(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && naming.trim()) void save({ name: naming.trim() });
                      if (e.key === 'Escape') setNaming(null);
                    }}
                  />
                </label>
              ) : (
                <span className="f15 w7 ell">{roleName(t, role)}</span>
              )}
              {role.is_builtin ? (
                <span className="cc-tag cc-tag-n org-chip">{t('org.role.locked')}</span>
              ) : (
                <span className="cc-tag cc-tag-g org-chip">{t('org.role.no_plugins')}</span>
              )}
            </div>
            <div className="f11 t3" style={{ marginTop: 2, lineHeight: 1.5 }}>
              {role.is_builtin ? t('org.role.builtin_sub') : t('org.role.custom_sub')}
            </div>
          </div>
          {editable ? (
            <>
              {naming !== null ? (
                <button
                  type="button"
                  className="cc-btn cc-btn-sm cc-btn-glass"
                  disabled={busy || !naming.trim()}
                  onClick={() => void save({ name: naming.trim() })}
                >
                  {t('org.role.rename_ok')}
                </button>
              ) : (
                <button
                  type="button"
                  className="cc-btn cc-btn-sm cc-btn-glass"
                  onClick={() => setNaming(role.name ?? '')}
                >
                  {t('org.role.rename')}
                </button>
              )}
              <button
                type="button"
                className="cc-btn cc-btn-sm cc-btn-pri"
                disabled={busy || !dirty}
                onClick={() => void save({ permissions: perms })}
              >
                <CheckIcon width={13} height={13} strokeWidth={2.6} />
                {t('org.role.save')}
              </button>
            </>
          ) : null}
        </div>
        {error ? <div className="ob-err">{error}</div> : null}

        <div className="grp-lbl">{t('org.role.core')}</div>
        <div className="pgrid">
          {PERMISSION_GROUPS.map((g) => (
            <div key={g.key} className="pcard">
              <div className="ph0">
                <ShieldIcon width={13} height={13} />
                {t(`org.perm.group.${g.key}`)}
              </div>
              {g.perms.map((k) => {
                const on = grants(new Set(perms), k);
                return (
                  <div key={k} className="row g8 org-perm">
                    <div className="col grow" style={{ minWidth: 0 }}>
                      <span className="f12 w6 ell">{t(permKey(k))}</span>
                      <span className="f11 t3 ell">{t(`${permKey(k)}.sub`)}</span>
                    </div>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={on}
                      aria-label={t(permKey(k))}
                      className={`cc-switch${on ? ' on' : ''}${editable ? '' : ' is-disabled'}`}
                      disabled={!editable}
                      onClick={() =>
                        setPerms((xs) => (on ? xs.filter((x) => x !== k) : [...xs, k]))
                      }
                    />
                  </div>
                );
              })}
              <div className="row g8 org-perm">
                <div className="col grow" style={{ minWidth: 0 }}>
                  <span className="f12 w6 ell">{t(`org.perm.lock.${g.key}`)}</span>
                  <span className="f11 t3 ell">{t(`org.perm.lock.${g.key}.sub`)}</span>
                </div>
                <span className="cc-tag cc-tag-r org-chip">
                  <LockIcon width={10} height={10} /> {t('org.role.safety')}
                </span>
              </div>
            </div>
          ))}
        </div>

        <div className="pcard org-holders">
          <div className="row g8" style={{ marginBottom: 6 }}>
            <span className="f14 w7 grow">
              {t('org.role.holders', { name: roleName(t, role), n: holders.length })}
            </span>
          </div>
          {holders.length ? (
            <div className="org-grid2">
              {holders.map((m) => {
                const only = m.roles.length <= 1;
                return (
                  <div key={m.user_id} className="row g8 org-holder">
                    <Avatar
                      name={m.display_name}
                      label={m.display_name.slice(0, 1)}
                      size={22}
                      fontSize={9.5}
                    />
                    <span className="f12 w6">{m.display_name}</span>
                    <span className="f11 t3 grow ell">{unitName(primaryUnit(m))}</span>
                    {p.canManage && !only ? (
                      <button
                        type="button"
                        className="ob-lnk f11"
                        onClick={() => void removeFrom(m)}
                      >
                        {t('org.role.remove')}
                      </button>
                    ) : null}
                  </div>
                );
              })}
            </div>
          ) : (
            <div className="f12 t3">{t('org.role.no_holders')}</div>
          )}
        </div>
      </div>
    </div>
  );
}
