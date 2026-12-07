// How /admin opens (docs/06 §10.1): with `#token=…` from the desktop client it names the workspace
// and waits for 确认 before using the one-time code; without one it carries on with the session in
// its cookie. No session, an expired code, or no permission each get their page (design
// PC-企业管理后台-进入与失效), all pointing back to the desktop client.
import {
  AdminConfirm,
  AdminNotice,
  AdminOrgPage,
  AdminPoliciesPage,
  AdminAuditPage,
  AdminDomainsPage,
  AdminScopedPage,
  AdminShell,
  type PolicyCalls,
  type AuditCalls,
  type DomainCalls,
  type ScopedCalls,
  type AdminNoticeKind,
  type AdminSection,
} from '@cloudcraft/admin-ui';
import {
  DESKTOP_OPEN_LINK,
  readAdminHandoffToken,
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
} from '@cloudcraft/core-protocol';
import { useLiveStream, useT, useTheme } from '@cloudcraft/ui-kit';
import { useEffect, useState } from 'react';
import { AdminApiError, adminApi } from './api.ts';

type State =
  | { at: 'loading' }
  | { at: 'confirm'; token: string; workspaceName: string; busy: boolean }
  | { at: 'notice'; kind: AdminNoticeKind; workspaceName?: string | undefined }
  | { at: 'in'; session: AdminSession };

/** the page a refused call leads to; anything else stays where it is */
function noticeOf(e: unknown): State | null {
  if (!(e instanceof AdminApiError)) return null;
  if (e.code === 'admin.handoff_invalid') return { at: 'notice', kind: 'expired' };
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
            busy: false,
          }),
        fail,
      );
    else adminApi.session().then((session) => setState({ at: 'in', session }), fail);
  }, []);

  let page = null;
  if (state.at === 'confirm')
    page = (
      <AdminConfirm
        workspaceName={state.workspaceName}
        busy={state.busy}
        onCancel={() => {
          setState({ at: 'notice', kind: 'signed_out' });
          openDesktop();
        }}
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
    page = (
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
  c.entity === 'domain_join';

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

const auditCalls: AuditCalls = {
  types: adminApi.auditTypes,
  list: adminApi.audit,
  exportFile: adminApi.exportAudit,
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
}

async function loadAll(): Promise<AdminData> {
  const [units, members, roles, rules, permissions, projects, configs, domains] = await Promise.all(
    [
      adminApi.orgUnits(),
      adminApi.members(),
      adminApi.roles(),
      adminApi.policies(),
      adminApi.policyPermissions(),
      adminApi.projects(),
      adminApi.configs(),
      adminApi.domains(),
    ],
  );
  return { units, members, roles, rules, permissions, projects, configs, domains };
}

const waiting = (d: AdminData) => d.domains.items.reduce((n, x) => n + x.pending_count, 0);

function Signed(p: {
  session: AdminSession;
  onRefused: (e: unknown) => void;
  onLogout: () => void;
}) {
  const [section, setSection] = useState<AdminSection>('org');
  const [data, setData] = useState<AdminData | null>(null);
  const live = useLiveStream<ChangeData>(adminApi.streamUrl, p.session.workspace.id);
  const reload = async () => {
    try {
      setData(await loadAll());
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
      {section === 'audit' && p.session.can_audit ? (
        <AdminAuditPage calls={auditCalls} stamp={data} />
      ) : null}
    </AdminShell>
  );
}
