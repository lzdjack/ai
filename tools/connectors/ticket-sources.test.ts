// The ticket-source plugins against the simulator (06 §4.1, §4.2): what the core relies on — the
// delivery key of one hand-over stays the same and a new hand-over gets a new one, a report that
// entered and left is marked so, conditions pulled together are matched back to each, and a
// credential is refused with its HTTP status first.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import jira from '@cloudcraft/connector-jira';
import tita from '@cloudcraft/connector-tita';
import type { IntakeItem } from '@cloudcraft/core-protocol';
import { buildSim } from '@cloudcraft/sim';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-ticket-sources-'));
let app: Awaited<ReturnType<typeof buildSim>>;
let base = '';
const post = async (p: string, body: unknown) =>
  (await (
    await fetch(`${base}${p}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
  ).json()) as { id: string; no: string; key: string };
const by = (items: IntakeItem[], key: string) => items.find((i) => i.key === key);

beforeAll(async () => {
  app = await buildSim({ dataDir: tmp });
  await app.listen({ port: 0, host: '127.0.0.1' });
  base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
});
afterAll(async () => {
  await app.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe('connector-tita', () => {
  const config = () => ({ base_url: base, tenant_id: 't-demo' });
  const cred = { token: 'tita-tenant-demo-0001' };
  const web = { products: ['p-web'], node: 'AI干活', tester_field: 'reporter' };
  const both = { products: ['p-web', 'p-api'], node: 'AI干活', tester_field: 'none' };
  const collect = (since: string | null) =>
    tita.collect(config(), cred, {
      conditions: [
        { id: 'c-web', condition: web },
        { id: 'c-both', condition: both },
      ],
      since,
      limit: 100,
    });

  it('checks the token belongs to the tenant', async () => {
    expect((await tita.verify(config(), cred)).ok).toBe(true);
    const other = await tita.verify(
      { ...config(), tenant_id: 't-demo' },
      { token: 'tita-tenant-other-0001' },
    );
    expect(other.ok).toBe(false);
    expect(other.error_raw).toMatch(/^403 /);
    expect((await tita.verify(config(), { token: 'wrong-token-0000' })).error_raw).toMatch(/^401 /);
    expect((await tita.listRemoteProjects(config(), cred)).map((p) => p.key)).toEqual([
      'p-web',
      'p-api',
    ]);
    expect(tita.queryText(web)).toBe(
      'product in ("p-web") AND node = "AI干活" AND node_status = in_progress',
    );
  });

  it('takes in what is in the node, keyed by the node instance', async () => {
    const a = await post('/__sim/tita/work-orders', {
      product_id: 'p-web',
      title: '筛选后分页没回到第一页',
      priority: '高',
      reporter: 'u-1003',
      node: 'AI干活',
      owners: ['u-1001', 'u-1002'],
    });
    // only 「解决中」 as a whole (another node) or still at the first node: not taken in
    const busy = await post('/__sim/tita/work-orders', {
      product_id: 'p-api',
      title: 'x',
      node: '人工处理',
    });
    const fresh = await post('/__sim/tita/work-orders', { product_id: 'p-web', title: 'y' });
    // another tenant's order in the same node never shows up
    const foreign = await post('/__sim/tita/work-orders', {
      tenant_id: 't-other',
      product_id: 'p-x',
      title: 'z',
      node: 'AI干活',
    });

    const first = (await collect(null)).items;
    expect(first.map((i) => i.key)).toEqual([a.no]);
    for (const k of [busy.no, fresh.no, foreign.no]) expect(by(first, k)).toBeUndefined();
    const item = by(first, a.no)!;
    expect(item).toMatchObject({
      external_id: a.id,
      still_in_target: true,
      priority_raw: '高',
      fixers: [
        { external_id: 'u-1001', display: '林某' },
        { external_id: 'u-1002', display: '周某' },
      ],
      testers: [{ external_id: 'u-1003', display: '王某' }],
    });
    expect(item.matched.sort()).toEqual(['c-both', 'c-web']);
    expect(item.delivery_key).toMatch(/^ni-/);

    // pulled again: the same hand-over, the same key
    expect(by((await collect(null)).items, a.no)!.delivery_key).toBe(item.delivery_key);

    // out of the node and back in: a new hand-over
    const since = new Date().toISOString();
    await post(`/__sim/tita/work-orders/${a.no}/node`, { node: '人工处理', owners: ['u-1001'] });
    await post(`/__sim/tita/work-orders/${a.no}/node`, { node: 'AI干活', owners: ['u-1001'] });
    // entered and left while we were not looking
    const b = await post('/__sim/tita/work-orders', {
      product_id: 'p-api',
      title: 'w',
      node: 'AI干活',
    });
    await post(`/__sim/tita/work-orders/${b.no}/node`, { node: '验收' });

    const later = (await collect(since)).items;
    const again = by(later, a.no)!;
    expect(again.delivery_key).not.toBe(item.delivery_key);
    expect(again).toMatchObject({ still_in_target: true, fixers: [{ external_id: 'u-1001' }] });
    // p-api is only in one condition, and that one names no tester
    expect(by(later, b.no)).toMatchObject({
      still_in_target: false,
      matched: ['c-both'],
      testers: [],
    });
  });

  it('tells withdrawn, finished and open orders apart (M2k-1)', async () => {
    const open = await post('/__sim/tita/work-orders', { product_id: 'p-web', title: 'o' });
    const gone = await post('/__sim/tita/work-orders', { product_id: 'p-web', title: 'w' });
    const done = await post('/__sim/tita/work-orders', { product_id: 'p-web', title: 'f' });
    await post(`/__sim/tita/work-orders/${gone.no}/withdraw`, {});
    await post(`/__sim/tita/work-orders/${done.no}/finish`, {});
    expect(await tita.states!(config(), cred, [open.id, gone.id, done.id, 'no-such'])).toEqual([
      { external_id: open.id, state: 'open' },
      { external_id: gone.id, state: 'recalled' },
      { external_id: done.id, state: 'closed' },
      { external_id: 'no-such', state: 'recalled' },
    ]);
  });

  it('reports a dead token with its status first', async () => {
    await expect(
      tita.collect(
        config(),
        { token: 'wrong-token-0000' },
        { conditions: [{ id: 'c', condition: web }], since: null, limit: 5 },
      ),
    ).rejects.toThrow(/^401 /);
  });
});

describe('connector-jira', () => {
  const config = () => ({ base_url: base });
  const cred = { token: 'jira-pat-bot-0001' };

  it('keys a hand-over by the change into the status and catches what entered and left', async () => {
    const before = new Date(Date.now() - 120_000).toISOString();
    const a = await post('/__sim/jira/issues', {
      project: 'DEMO',
      summary: 'a',
      assignee: 'lin.mou',
      reporter: 'wang.mou',
      status: 'AI修复',
    });
    const b = await post('/__sim/jira/issues', { project: 'API', summary: 'b', status: 'AI修复' });
    await post(`/__sim/jira/issues/${b.key}/status`, { status: '处理中' });
    const conditions = [
      {
        id: 'demo',
        condition: {
          projects: ['DEMO'],
          status: 'AI修复',
          issue_type: '',
          jql: '',
          fixer_field: 'assignee',
          tester_field: 'reporter',
        },
      },
      {
        id: 'api',
        condition: {
          projects: ['API'],
          status: 'AI修复',
          issue_type: '',
          jql: '',
          fixer_field: 'assignee',
          tester_field: 'reporter',
        },
      },
    ];
    const r = (await jira.collect(config(), cred, { conditions, since: before, limit: 100 })).items;
    expect(by(r, a.key)).toMatchObject({
      matched: ['demo'],
      still_in_target: true,
      fixers: [{ external_id: 'lin.mou' }],
      testers: [{ external_id: 'wang.mou' }],
    });
    expect(by(r, b.key)).toMatchObject({ matched: ['api'], still_in_target: false });

    // back in: a new delivery key
    const k1 = by(r, a.key)!.delivery_key;
    await post(`/__sim/jira/issues/${a.key}/status`, { status: '处理中' });
    await post(`/__sim/jira/issues/${a.key}/status`, { status: 'AI修复' });
    const r2 = (await jira.collect(config(), cred, { conditions, since: before, limit: 100 }))
      .items;
    expect(by(r2, a.key)!.delivery_key).not.toBe(k1);
    await expect(
      jira.collect(config(), { token: 'wrong-token-0000' }, { conditions, since: null, limit: 5 }),
    ).rejects.toThrow(/^401 /);
  });

  it('takes a deleted issue as withdrawn and a done-category status as closed (M2k-1)', async () => {
    const open = await post('/__sim/jira/issues', {
      project: 'DEMO',
      summary: 'o',
      status: 'AI修复',
    });
    const gone = await post('/__sim/jira/issues', { project: 'DEMO', summary: 'g' });
    const shut = await post('/__sim/jira/issues', { project: 'DEMO', summary: 's' });
    await fetch(`${base}/__sim/jira/issues/${gone.key}`, { method: 'DELETE' });
    await post(`/__sim/jira/issues/${shut.key}/status`, { status: '已关闭' });
    expect(await jira.states!(config(), cred, [open.id, gone.id, shut.id])).toEqual([
      { external_id: open.id, state: 'open' },
      { external_id: gone.id, state: 'recalled' },
      { external_id: shut.id, state: 'closed' },
    ]);
    await expect(jira.states!(config(), { token: 'wrong-token-0000' }, [open.id])).rejects.toThrow(
      /^401 /,
    );
  });
});
