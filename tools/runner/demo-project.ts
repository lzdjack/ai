// The demo team's project as the drills need it (tickets:try, release:try), reused when it exists:
// the simulated GitLab connected, demo-lib and demo-web writable in one project (probed on the way),
// a test environment on the simulator's environment site.
import { DEMO_NAMESPACE, DEMO_REPOS } from '../fixtures/lib.ts';

type Json = Record<string, unknown>;
export type Call = (method: string, p: string, body?: unknown) => Promise<Json>;

/**
 * A plugin of the preset market installed, on the version on offer and enabled in the workspace, as an
 * admin does in the market before connecting (a connector type is usable only while its plugin is):
 * nothing when it is. An older version installed before is upgraded: a workspace calls the service
 * where its version was, and the drill's integrations service listens elsewhere than the last one.
 */
export async function ensurePlugin(call: Call, ws: string, id: string, hostScopes: string[] = []) {
  const found = ((await call('GET', `${ws}/modules`)).items as Json[]).find((m) => m.id === id);
  if (!found) throw new Error(`插件市场里没有 ${id}（预置市场没同步好？）`);
  if (!found.installed_version) {
    await call('POST', `${ws}/modules/${id}/install`, { host_scopes: hostScopes });
    return;
  }
  if (found.installed_version !== found.version)
    await call('POST', `${ws}/modules/${id}/upgrade`, { approve: true });
  if (found.state !== 'enabled')
    await call('PUT', `${ws}/modules/${id}/state`, { state: 'enabled' });
}

/** The workspace's connector to the simulated GitLab, made when it has none. */
export async function simGitlab(call: Call, ws: string, simBase: string, botToken: string) {
  await ensurePlugin(call, ws, 'connector-gitlab');
  const conns = (await call('GET', `${ws}/connectors`)).items as Json[];
  return (
    conns.find(
      (x) => x.plugin_id === 'connector-gitlab' && (x.config as Json).base_url === simBase,
    ) ??
    (await call('POST', `${ws}/connectors`, {
      plugin_id: 'connector-gitlab',
      name: '模拟 GitLab',
      config: { base_url: simBase },
      credential: { token: botToken },
    }))
  );
}

export async function setupDemoProject(o: {
  call: Call;
  ws: string;
  simBase: string;
  botToken: string;
  testEnvUrl: string;
  /** the demo repos' namespace on the simulated GitLab (default demo) */
  namespace?: string;
}) {
  const { call, ws, simBase } = o;
  const namespace = o.namespace ?? DEMO_NAMESPACE;
  const conn = await simGitlab(call, ws, simBase, o.botToken);
  const remote = (
    (await call('GET', `${ws}/connectors/${conn.id}/remote-repos?q=${namespace}`)).items as Json[]
  ).filter((r) => DEMO_REPOS.some((n) => r.path === `${namespace}/${n}`));
  const attached = (
    (await call('POST', `${ws}/repos/batch-attach`, {
      connector_id: conn.id,
      remote_ids: remote.map((r) => r.remote_id),
    })) as { items: Json[] }
  ).items;
  const web = attached.find((r) => String(r.path).endsWith('demo-web'))!;
  const lib = attached.find((r) => String(r.path).endsWith('demo-lib'))!;
  const webRw = web.project_id
    ? web
    : await call('PATCH', `${ws}/repos/${web.id}`, { access_mode: 'read_write' });
  const project = webRw.project_id as string;
  if (!lib.project_id)
    await call('PATCH', `${ws}/repos/${lib.id}`, {
      access_mode: 'read_write',
      project_id: project,
    });
  await call('POST', `${ws}/projects/${project}/environments`, {
    env_code: 'test',
    name: '测试环境',
    env_tier: 'test_gate',
    entry_url: o.testEnvUrl,
  }).catch(() => null);
  return { project, connectorId: conn.id as string, webRepoId: web.id as string };
}

/**
 * The simulated Apollo's TEST and PRO set to what the drill's demo-web main runs before a release
 * drill starts: the drill pushes its repos afresh (drill-db.ts DRILL_NAMESPACE), so a version an
 * earlier drill released is in no history of them and every release would stop as superseded
 * (06 §7.4.2 never backwards). Same config value with the commit and version changed, released as
 * the simulator's release account; nothing when an environment has never been released to.
 */
export async function apolloBaseline(simBase: string, namespace: string, botToken: string) {
  const head = (await (
    await fetch(
      `${simBase}/api/v4/projects/${encodeURIComponent(`${namespace}/demo-web`)}/repository/branches/main`,
      { headers: { 'PRIVATE-TOKEN': botToken } },
    )
  ).json()) as { commit: { id: string } };
  const signin = await fetch(`${simBase}/signin`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ username: 'qa-releaser', password: 'sim-apollo-pass' }),
    redirect: 'manual',
  });
  const cookie = signin.headers.get('set-cookie')?.split(';')[0];
  if (!cookie) throw new Error(`模拟 Apollo 登录失败：${signin.status}`);
  const done: string[] = [];
  for (const env of ['TEST', 'PRO']) {
    const ns = `${simBase}/apps/demo-web/envs/${env}/clusters/default/namespaces/application`;
    const items = (
      (await (await fetch(ns, { headers: { cookie } })).json()) as {
        items: { item: { key: string; value: string } }[];
      }
    ).items;
    const raw = items.find((i) => i.item.key === 'demo-web')?.item.value;
    if (!raw) continue;
    const v = JSON.parse(raw) as Json;
    if (v.CommitId === head.commit.id) continue;
    const value = JSON.stringify({
      ...v,
      Version: `drill-${head.commit.id.slice(0, 7)}`,
      CommitId: head.commit.id,
    });
    const send = async (method: string, p: string, body: Json) => {
      const r = await fetch(`${ns}${p}`, {
        method,
        headers: { cookie, 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      if (!r.ok) throw new Error(`模拟 Apollo ${env} ${method} ${p}：${r.status}`);
    };
    await send('PUT', '/item', { key: 'demo-web', value });
    await send('POST', '/releases', { releaseTitle: '演练起点' });
    done.push(env);
  }
  return done;
}
