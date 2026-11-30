// The Apollo connector's rollback against the simulated Apollo (docs/06 §7.4 item 4): the history,
// going back one version with Apollo's own rollback, going further back by publishing that version's
// configuration again.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import apollo from '@cloudcraft/connector-tita-apollo';
import type { ReleaseContext } from '@cloudcraft/core-protocol';
import { buildSim } from '@cloudcraft/sim';
import { afterAll, beforeAll, expect, it } from 'vitest';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-apollo-'));
let sim: Awaited<ReturnType<typeof buildSim>>;
let base = '';
let cookie = '';
let ctx: ReleaseContext;
const rb = apollo.rollback!;

beforeAll(async () => {
  sim = await buildSim({ dataDir: tmp });
  await sim.listen({ host: '127.0.0.1', port: 0 });
  base = `http://127.0.0.1:${(sim.server.address() as AddressInfo).port}`;
  ctx = {
    config: { apollo_url: base, oss_url: base },
    credential: { oss_access_key: 'sim-oss-access-key' },
    personal: { username: 'qa-releaser', password: 'sim-apollo-pass' },
    target: {
      app_id: 'demo-web',
      cluster: 'default',
      namespace: 'application',
      config_key: 'demo-web',
      oss_bucket: 'ux',
      oss_prefix: 'demo-web/release/',
    },
  } as unknown as ReleaseContext;
  const login = await fetch(`${base}/signin`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: 'username=qa-releaser&password=sim-apollo-pass',
    redirect: 'manual',
  });
  cookie = login.headers.get('set-cookie')!.split(';')[0]!;
});
afterAll(async () => {
  await sim.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});

const ns = '/apps/demo-web/envs/PRO/clusters/default/namespaces/application';
const api = (method: string, p: string, body: object) =>
  fetch(`${base}${p}`, {
    method,
    headers: { cookie, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
const set = (key: string, value: string) => api('PUT', `${ns}/item`, { key, value });
async function publish(version: string, more: Record<string, string> = {}) {
  await set('demo-web', JSON.stringify({ Version: version, CommitId: 'a'.repeat(40) }));
  for (const [k, v] of Object.entries(more)) await set(k, v);
  expect((await api('POST', `${ns}/releases`, { releaseTitle: version })).status).toBe(200);
}
const history = () => rb.history(ctx, 'PRO', 50);
const back = (to_revision: string) =>
  rb.rollback(ctx, { env: 'PRO', to_revision, title: 'back', reason: 'white screen' });

it('上一版用 Apollo 自己的回滚，草稿不动；更早的版本重新发布那份配置，多出来的配置项删掉', async () => {
  await publish('1.0.0', { flag: 'off' });
  await publish('1.0.1', { flag: 'on' });
  await set('draft.only', '1');
  const [live, prev] = await history();
  expect([live!.version, live!.active, live!.by]).toEqual(['1.0.1', true, 'qa-releaser']);
  expect((await rb.snapshot(ctx, 'PRO', null))!.unpublished).toEqual(['draft.only']);

  expect((await back(prev!.revision)).method).toBe('rollback');
  let now = await history();
  expect(now.find((x) => x.active)!.revision).toBe(prev!.revision);
  expect(now.find((x) => x.version === '1.0.1')!.withdrawn).toBe(true);
  expect((await rb.snapshot(ctx, 'PRO', null))!.items.flag).toBe('off');
  // the draft is what it was: the next publish would bring it all along, and the preview says so
  expect((await rb.snapshot(ctx, 'PRO', null))!.unpublished.sort()).toEqual([
    'demo-web',
    'draft.only',
    'flag',
  ]);

  await publish('1.0.2');
  await publish('1.0.3');
  expect((await back(prev!.revision)).method).toBe('republish');
  now = await history();
  expect([now[0]!.version, now[0]!.active]).toEqual(['1.0.0', true]);
  const s = (await rb.snapshot(ctx, 'PRO', null))!;
  expect([s.items.flag, s.items['draft.only'], s.unpublished]).toEqual(['off', undefined, []]);
  expect(await rb.snapshot(ctx, 'PRO', '99999')).toBeNull();
});
