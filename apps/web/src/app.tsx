// How /admin opens (docs/06 §10.1): with `#token=…` from the desktop client it names the workspace
// and waits for 确认 before using the one-time code; without one it carries on with the session in
// its cookie. No session, an expired code, or no permission each get their page (design
// PC-企业管理后台-进入与失效), all pointing back to the desktop client.
import {
  AdminConfirm,
  AdminGroupAdminsPage,
  AdminGroupConfirm,
  AdminGroupMembershipPage,
  AdminGroupRenameDialog,
  AdminGroupSummaryPage,
  AdminNotice,
  AdminOrgPage,
  AdminPoliciesPage,
  AdminAuditPage,
  AdminDomainsPage,
  AdminScopedPage,
  AdminSsoPage,
  AdminEncryptionPage,
  type EncryptionCalls,
  AdminShell,
  type PolicyCalls,
  type AuditCalls,
  type DomainCalls,
  type SsoCalls,
  type ScopedCalls,
  type AdminNoticeKind,
  type AdminSection,
  type GroupAdminCalls,
  type GroupMembershipCalls,
  type GroupSummaryCalls,
  firstSection,
} from '@cloudcraft/admin-ui';
import {
  DESKTOP_OPEN_LINK,
  readAdminHandoffToken,
  type AdminHandoffPreview,
  type AdminSession,
  type ChangeData,
  type Member,
  type OrgUnitRow,
  type PolicyPermission,
  type PolicyProject,
  type PolicyRule,
  type RoleRow,
  type ScopedConfig,
  type DomainList,
  type SsoProvider,
  type EncryptionStatus,
  type GroupAdmin,
  type GroupMembership,
  type GroupPeriod,
  type GroupSummary,
} from '@cloudcraft/core-protocol';
import { useLiveStream, useT, useTheme } from '@cloudcraft/ui-kit';
import { useEffect, useState } from 'react';
import { AdminApiError, adminApi } from './api.ts';

type State =
  | { at: 'loading' }
  | {
      at: 'confirm';
      token: string;
      workspaceName: string;
      /** a 集团管理后台 code (M3q) */
      group: AdminHandoffPreview['organization'];
      busy: boolean;
    }
  | { at: 'notice'; kind: AdminNoticeKind; workspaceName?: string | undefined }
  | { at: 'in'; session: AdminSession };

/** the page a refused call leads to; anything else stays where it is */
function noticeOf(e: unknown): State | null {
  if (!(e instanceof AdminApiError)) return null;
  if (e.code === 'admin.handoff_invalid') return { at: 'notice', kind: 'expired' };
  if (e.code === 'group.forbidden') return { at: 'notice', kind: 'group_forbidden' };
  if (e.code === 'admin.forbidden')
    return {
      at: 'notice',
      kind: 'forbidden',
      workspaceName: (e.data?.workspace_name as string | undefined) || undefined,
    };
  if (e.status === 401) return { at: 'notice', kind: 'signed_out' };
  return null;
}

// the code leaves the address bar (and history) before anything else happens
const handoffToken = readAdminHandoffToken(location.hash);
if (location.hash) history.replaceState(null, '', location.pathname + location.search);

const openDesktop = () => {
  location.href = DESKTOP_OPEN_LINK;
};

function Themed() {
  useTheme();
  return null;
}

export function AdminApp(p: { forcedTheme: boolean }) {
  const t = useT();
  const [state, setState] = useState<State>({ at: 'loading' });
  const fail = (e: unknown) => setState(noticeOf(e) ?? { at: 'notice', kind: 'signed_out' });

  useEffect(() => {
    document.title = t('adm.title');
  }, [t]);
  useEffect(() => {
    if (handoffToken)
      adminApi.preview(handoffToken).then(
        (pv) =>
          setState({
            at: 'confirm',
            token: handoffToken,
            workspaceName: pv.workspace_name,
            group: pv.organization,
            busy: false,
          }),
        fail,
      );
    else adminApi.session().then((session) => setState({ at: 'in', session }), fail);
  }, []);

  const cancel = () => {
    setState({ at: 'notice', kind: 'signed_out' });
    openDesktop();
  };
  let page = null;
  if (state.at === 'confirm' && state.group) {
    const { token, group } = state;
    page = (
      <AdminGroupConfirm
        groupName={group.name}
        invitedBy={group.invited_by}
        pending={group.pending}
        busy={state.busy}
        onCancel={cancel}
        onDecline={() => {
          setState({ ...state, busy: true });
          adminApi.declineHandoff(token).then(cancel, fail);
        }}
        onConfirm={() => {
          setState({ ...state, busy: true });
          adminApi
            .exchange(token, group.pending)
            .then((session) => setState({ at: 'in', session }), fail);
        }}
      />
    );
  } else if (state.at === 'confirm')
    page = (
      <AdminConfirm
        workspaceName={state.workspaceName}
        busy={state.busy}
        onCancel={cancel}
        onConfirm={() => {
          setState({ ...state, busy: true });
          adminApi.exchange(state.token).then((session) => setState({ at: 'in', session }), fail);
        }}
      />
    );
  else if (state.at === 'notice')
    page = (
      <AdminNotice
        kind={state.kind}
        workspaceName={state.workspaceName}
        onOpenDesktop={openDesktop}
      />
    );
  else if (state.at === 'in')
    page = state.session.organization ? (
      <GroupSigned
        session={state.session}
        onRefused={fail}
        onLogout={() =>
          adminApi.logout().finally(() => setState({ at: 'notice', kind: 'signed_out' }))
        }
      />
    ) : (
      <Signed
        session={state.session}
        onRefused={fail}
        onLogout={() =>
          adminApi.logout().finally(() => setState({ at: 'notice', kind: 'signed_out' }))
        }
      />
    );
  return (
    <>
      {p.forcedTheme ? null : <Themed />}
      {page}
    </>
  );
}

// rule writes bump the member's epoch, so a 'member' change covers them; a plugin switched on or
// off changes which rules wait; a same-domain request changes what waits for an admin
const aboutAdmin = (c: ChangeData) =>
  c.entity === 'member' ||
  c.entity === 'role' ||
  c.entity === 'org_unit' ||
  c.entity === 'module' ||
  c.entity === 'domain_join' ||
  c.entity === 'encryption';

const policyCalls: PolicyCalls = {
  create: adminApi.createPolicy,
  update: adminApi.updatePolicy,
  remove: adminApi.removePolicy,
  check: adminApi.checkPolicy,
};

const scopedCalls: ScopedCalls = {
  update: adminApi.updateConfig,
  projects: adminApi.configProjects,
};

const domainCalls: DomainCalls = {
  add: adminApi.addDomain,
  verify: adminApi.verifyDomain,
  remove: adminApi.removeDomain,
  update: adminApi.updateDomain,
  joins: adminApi.domainJoins,
  decide: adminApi.decideJoin,
  approveAll: adminApi.approveAllJoins,
};

const ssoCalls: SsoCalls = {
  add: adminApi.addSso,
  update: adminApi.updateSso,
  remove: adminApi.removeSso,
  test: adminApi.testSso,
  testResult: adminApi.ssoTestResult,
};

const encryptionCalls: EncryptionCalls = {
  enable: adminApi.enableEncryption,
  disable: adminApi.disableEncryption,
  secrets: adminApi.sealedSecrets,
  rotate: adminApi.rotateWorkspaceKey,
  invite: adminApi.inviteHolder,
  remove: adminApi.removeHolder,
  remind: adminApi.remindHolder,
  confirm: adminApi.confirmHolder,
  me: adminApi.myHolderKey,
  setMe: adminApi.setHolderKey,
  markDevice: adminApi.markMyDevice,
  grant: adminApi.grantRunner,
  reject: adminApi.rejectRunner,
};

const auditCalls: AuditCalls = {
  types: adminApi.auditTypes,
  list: adminApi.audit,
  exportFile: adminApi.exportAudit,
};

const membershipCalls: GroupMembershipCalls = {
  create: adminApi.createGroup,
  decide: adminApi.decideGroupInvite,
  leave: adminApi.leaveGroup,
};

interface AdminData {
  units: OrgUnitRow[];
  members: Member[];
  roles: RoleRow[];
  rules: PolicyRule[];
  permissions: PolicyPermission[];
  projects: PolicyProject[];
  configs: ScopedConfig[];
  domains: DomainList;
  /** 单点登录; empty for a personal workspace */
  sso: SsoProvider[];
  /** 所属集团; null for a personal workspace */
  membership: GroupMembership | null;
  /** 数据加密 */
  encryption: EncryptionStatus;
}

async function loadAll(enterprise: boolean): Promise<AdminData> {
  const [
    units,
    members,
    roles,
    rules,
    permissions,
    projects,
    configs,
    domains,
    membership,
    sso,
    encryption,
  ] = await Promise.all([
    adminApi.orgUnits(),
    adminApi.members(),
    adminApi.roles(),
    adminApi.policies(),
    adminApi.policyPermissions(),
    adminApi.projects(),
    adminApi.configs(),
    adminApi.domains(),
    enterprise ? adminApi.membership() : null,
    enterprise ? adminApi.ssoProviders().then((r) => r.items) : [],
    adminApi.encryption(),
  ]);
  return {
    units,
    members,
    roles,
    rules,
    permissions,
    projects,
    configs,
    domains,
    membership,
    sso,
    encryption,
  };
}

const waiting = (d: AdminData) => d.domains.items.reduce((n, x) => n + x.pending_count, 0);

function Signed(p: {
  session: AdminSession;
  onRefused: (e: unknown) => void;
  onLogout: () => void;
}) {
  const [section, setSection] = useState<AdminSection>(firstSection(p.session));
  const [data, setData] = useState<AdminData | null>(null);
  const live = useLiveStream<ChangeData>(adminApi.streamUrl, p.session.workspace.id);
  const reload = async () => {
    try {
      setData(await loadAll(p.session.enterprise));
    } catch (e) {
      // signed out elsewhere or the permission taken away: say so; otherwise keep what is shown
      if (noticeOf(e)) p.onRefused(e);
      throw e;
    }
  };
  useEffect(() => live.follow(reload, aboutAdmin), [live]);
  return (
    <AdminShell
      session={p.session}
      section={section}
      counts={
        data
          ? {
              org: data.members.filter((m) => m.status === 'active').length,
              // requests waiting for an admin (同域同事自动加入)
              ...(waiting(data) ? { domains: waiting(data) } : {}),
              // groups asking this workspace to join
              ...(data.membership?.invites.length
                ? { membership: data.membership.invites.length }
                : {}),
            }
          : {}
      }
      onSection={setSection}
      onLogout={p.onLogout}
    >
      {data && section === 'org' ? (
        <AdminOrgPage
          workspaceName={p.session.workspace.name}
          units={data.units}
          members={data.members}
          roles={data.roles}
          onBack={openDesktop}
        />
      ) : null}
      {data && section === 'policies' ? (
        <AdminPoliciesPage
          rules={data.rules}
          permissions={data.permissions}
          projects={data.projects}
          members={data.members}
          roles={data.roles}
          selfId={p.session.user.id}
          calls={policyCalls}
          onChanged={() => void reload().catch(() => {})}
        />
      ) : null}
      {data && section === 'scoped' ? (
        <AdminScopedPage
          configs={data.configs}
          members={data.members}
          calls={scopedCalls}
          onChanged={() => void reload().catch(() => {})}
        />
      ) : null}
      {data && section === 'domains' ? (
        <AdminDomainsPage
          domains={data.domains.items}
          autoJoinAvailable={data.domains.auto_join_available}
          roles={data.roles}
          units={data.units}
          calls={domainCalls}
          onChanged={() => void reload().catch(() => {})}
        />
      ) : null}
      {data && section === 'sso' && p.session.enterprise ? (
        <AdminSsoPage
          providers={data.sso}
          domains={data.domains.items}
          roles={data.roles}
          units={data.units}
          calls={ssoCalls}
          onChanged={() => void reload().catch(() => {})}
        />
      ) : null}
      {data && section === 'encryption' ? (
        <AdminEncryptionPage
          session={p.session}
          status={data.encryption}
          members={data.members}
          roles={data.roles}
          units={data.units}
          calls={encryptionCalls}
          onChanged={() => void reload().catch(() => {})}
          onAudit={() => setSection('audit')}
          onOpenPlugins={openDesktop}
        />
      ) : null}
      {data?.membership && section === 'membership' ? (
        <AdminGroupMembershipPage
          membership={data.membership}
          calls={membershipCalls}
          onChanged={() => void reload().catch(() => {})}
        />
      ) : null}
      {section === 'audit' && p.session.can_audit ? (
        <AdminAuditPage calls={auditCalls} stamp={data} />
      ) : null}
    </AdminShell>
  );
}

// 集团管理后台 (M3q): the group's numbers and its admins, nothing of any workspace's own
function GroupSigned(p: {
  session: AdminSession;
  onRefused: (e: unknown) => void;
  onLogout: () => void;
}) {
  const [section, setSection] = useState<AdminSection>(firstSection(p.session));
  const [period, setPeriod] = useState<GroupPeriod>('30d');
  const [summary, setSummary] = useState<GroupSummary | null>(null);
  const [admins, setAdmins] = useState<GroupAdmin[] | null>(null);
  /** the group's name now: another group admin may rename it while this page is open */
  const [organization, setOrganization] = useState(p.session.organization!);
  const [renaming, setRenaming] = useState(false);
  const reload = async (at: GroupPeriod) => {
    try {
      const [me, s, a] = await Promise.all([
        adminApi.session(),
        adminApi.groupSummary(at),
        adminApi.groupAdmins(),
      ]);
      if (me.organization) setOrganization(me.organization);
      setSummary(s);
      setAdmins(a);
    } catch (e) {
      if (noticeOf(e)) p.onRefused(e);
    }
  };
  /** a change refused because the person is no group admin any more leads to that page, not a line in a dialog */
  const guarded =
    <A extends unknown[]>(f: (...a: A) => Promise<unknown>) =>
    (...a: A) =>
      f(...a).catch((e: unknown) => {
        if (noticeOf(e)) p.onRefused(e);
        throw e;
      });
  const summaryCalls: GroupSummaryCalls = {
    invite: guarded(adminApi.inviteWorkspace),
    resend: guarded(adminApi.resendInvite),
    withdraw: guarded(adminApi.withdrawInvite),
  };
  const groupAdminCalls: GroupAdminCalls = {
    add: guarded(adminApi.addGroupAdmin),
    remove: guarded(adminApi.removeGroupAdmin),
  };
  const rename = guarded(async (name: string) => {
    try {
      await adminApi.renameGroup({ name, rev: organization.rev });
    } catch (e) {
      // someone else renamed it: the dialog says so, and saving again goes over that name
      if (e instanceof AdminApiError && e.code === 'group.name_changed')
        setOrganization((o) => ({ ...o, name: String(e.data?.name), rev: Number(e.data?.rev) }));
      throw e;
    }
    await reload(period);
  });
  useEffect(() => {
    void reload(period);
  }, [period]);
  const changed = () => void reload(period);
  return (
    <AdminShell
      session={{ ...p.session, organization }}
      section={section}
      counts={
        summary && admins
          ? {
              group_sum: summary.workspaces.length,
              group_admins: admins.filter((a) => a.status === 'active').length,
            }
          : {}
      }
      onSection={setSection}
      onLogout={p.onLogout}
      onRename={() => setRenaming(true)}
    >
      {summary && section === 'group_sum' ? (
        <AdminGroupSummaryPage
          groupName={organization.name}
          summary={summary}
          period={period}
          onPeriod={setPeriod}
          calls={summaryCalls}
          onChanged={changed}
        />
      ) : null}
      {admins && section === 'group_admins' ? (
        <AdminGroupAdminsPage
          admins={admins}
          selfId={p.session.user.id}
          calls={groupAdminCalls}
          onChanged={changed}
        />
      ) : null}
      {renaming ? (
        <AdminGroupRenameDialog
          groupName={organization.name}
          onSave={rename}
          onClose={() => setRenaming(false)}
        />
      ) : null}
    </AdminShell>
  );
}
