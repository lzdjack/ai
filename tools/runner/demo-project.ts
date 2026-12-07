// The demo team's project as the drills need it (tickets:try, release:try), reused when it exists:
// the simulated GitLab connected, demo-lib and demo-web writable in one project (probed on the way),
// a test environment on the simulator's environment site.
import fs from 'node:fs';
import path from 'node:path';
import { BUGS_DIR, DEMO_NAMESPACE, DEMO_REPOS, browserReproOf, type Bug } from '../fixtures/lib.ts';

type Json = Record<string, unknown>;
export type Call = (method: string, p: string, body?: unknown) => Promise<Json>;

/**
 * A plugin of the preset market installed and enabled in the workspace, as an admin does in the
 * market before connecting (a connector type is usable only while its plugin is): nothing when it is.
 */
export async function ensurePlugin(call: Call, ws: string, id: string, hostScopes: string[] = []) {
  const found = ((await call('GET', `${ws}/modules`)).items as Json[]).find((m) => m.id === id);
  if (!found) throw new Error(`插件市场里没有 ${id}（预置市场没同步好？）`);
  if (!found.installed_version)
    await call('POST', `${ws}/modules/${id}/install`, { host_scopes: hostScopes });
  else if (found.state !== 'enabled')
    await call('PUT', `${ws}/modules/${id}/state`, { state: 'enabled' });
}

export async function setupDemoProject(o: {
  call: Call;
  ws: string;
  simBase: string;
  botToken: string;
  testEnvUrl: string;
}) {
  const { call, ws, simBase } = o;
  await ensurePlugin(call, ws, 'connector-gitlab');
  const conns = (await call('GET', `${ws}/connectors`)).items as Json[];
  const conn =
    conns.find(
      (x) => x.plugin_id === 'connector-gitlab' && (x.config as Json).base_url === simBase,
    ) ??
    (await call('POST', `${ws}/connectors`, {
      plugin_id: 'connector-gitlab',
      name: '模拟 GitLab',
      config: { base_url: simBase },
      credential: { token: o.botToken },
    }));
  const remote = (
    (await call('GET', `${ws}/connectors/${conn.id}/remote-repos?q=demo`)).items as Json[]
  ).filter((r) => DEMO_REPOS.some((n) => r.path === `${DEMO_NAMESPACE}/${n}`));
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
 * The drill engine's settings for a bug (tools/runner/patch-engine.ts): its reference fix, and the
 * repro an agent would hand in. A bug without browser steps brings its own unit test as a new file
 * next to the fix. Written to `<dir>/engine.json`; returns that path for CC_PATCH_ENGINE_FILE.
 */
export function drillEngineFile(bug: Bug, dir: string): string {
  const browser = browserReproOf(bug);
  const reproFile = `src/__repro__/${bug.id}.test.ts`;
  const patches = new Map<string, string>(
    [...bug.patches('fix')].map(([repo, f]) => [repo, fs.readFileSync(f, 'utf8')]),
  );
  if (!browser) {
    const lines = fs
      .readFileSync(path.join(BUGS_DIR, bug.verify.unit), 'utf8')
      .replace(/\n$/, '')
      .split('\n');
    const add =
      `diff --git a/${reproFile} b/${reproFile}\nnew file mode 100644\n--- /dev/null\n` +
      `+++ b/${reproFile}\n@@ -0,0 +1,${lines.length} @@\n${lines.map((l) => `+${l}\n`).join('')}`;
    const own = patches.get(bug.runIn) ?? '';
    patches.set(bug.runIn, own && !own.endsWith('\n') ? `${own}\n${add}` : own + add);
  }
  const file = path.join(dir, 'engine.json');
  fs.writeFileSync(
    file,
    JSON.stringify({
      patches: Object.fromEntries(patches),
      delivery: {
        root_cause: `reference fix of ${bug.id}`,
        summary: `applied the reference patch of ${bug.id}`,
        repro_tests: browser ? [] : [`${bug.runIn}/${reproFile}`],
        ...(browser ? { browser_repro: browser } : {}),
        verification: 'drill: replayed by the host',
      },
    }),
  );
  return file;
}
