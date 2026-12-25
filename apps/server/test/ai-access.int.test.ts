// AI 能看哪些代码 (docs/06 §16.20.1 第 39 条; SE7a): groups listed from the platform, set by who manages
// connectors only, there only on a connector whose platform lists its repositories, one save at a time,
// kept in 操作记录 and restorable from it, never across workspaces.
import {
  KERNEL_GIT,
  REQUIRED_SLOTS,
  type AiAccess,
  type ConnectorRow,
  type OpLogItem,
  type RestorePreview,
} from '@cloudcraft/core-protocol';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { TestPlugin } from '../../../fixtures/plugin-service/index.ts';
import { buildApp } from '../src/app.ts';
import { createDb, withWorkspaceTx, type Db } from '../src/db/client.ts';
import {
  connectors,
  roleBindings,
  roles,
  secretItems,
  users,
  workspaceMembers,
} from '../src/db/schema/index.ts';
import { insertRow } from '../src/db/write.ts';
import { signAccessToken } from '../src/service/auth-crypto.ts';
import { kernelConnectors } from '../src/service/plugins.ts';
import { createTestDb, type TestDb } from './db.ts';
import { seedSpace, serveTestPlugins, testAccounts, testSources, type Space } from './fixtures.ts';

type Obj = Record<string, unknown>;
const json = { type: 'object', properties: {} };
const CODE = 'connector-code';
const TICKETS = 'connector-tickets';

/** 240 repositories (three pages): 100 in web, 120 in hr/time, 19 in hr, one in no group */
const PATHS = [
  ...Array.from({ length: 100 }, (_, i) => `web/app-${i}`),
  ...Array.from({ length: 120 }, (_, i) => `hr/time/svc-${i}`),
  ...Array.from({ length: 19 }, (_, i) => `hr/svc-${i}`),
  'alone',
];
let down = false;
/** how long the platform takes for a page */
let slowMs = 0;
const onSlot = async (slot: string, args: Obj): Promise<unknown> => {
  if (slot === 'code.list_repos@1') {
    if (slowMs) await new Promise((r) => setTimeout(r, slowMs));
    if (down) throw new Error('503 from the platform');
    const [page, per] = [args.page as number, args.per_page as number];
    return {
      items: PATHS.slice((page - 1) * per, page * per).map((path) => ({
        remote_id: path,
        path,
        name: path.split('/').at(-1),
        description: null,
        default_branch: 'main',
        clone_url: `https://code.test/${path}.git`,
        web_url: null,
      })),
      has_more: PATHS.length > page * per,
    };
  }
  return {
    ok: true,
    latency_ms: 1,
    identity: 'bot',
    scopes: [],
    has_merge_perm: false,
    visible_repo_count: 1,
  };
};
const plugin = (id: string, category: 'code_source' | 'ticket_source'): TestPlugin => ({
  manifest: {
    id,
    name: id,
    version: '1.0.0',
    contributes: { connectors: [{ id, name: id, category, configSchema: json, authSchema: json }] },
  } as TestPlugin['manifest'],
  slots: REQUIRED_SLOTS[category],
  onSlot,
});

let stopPlugins: (() => Promise<void>) | undefined;
let t: TestDb;
let db: Db;
let A: Space;
let B: Space;
let server: ReturnType<typeof buildApp>;
let member = '';
const { settings } = testAccounts();
const sources = testSources(kernelConnectors());
/** the connectors made below: listing its repositories, one address, a ticket source */
let code = '';
let git = '';
let tickets = '';

async function call(method: string, url: string, payload?: unknown, as = A.userId, ws = A) {
  const res = await server.inject({
    method: method as 'GET',
    url: `/v1/workspaces/${ws.workspaceId}${url}`,
    payload: payload as object,
    headers: {
      authorization: `Bearer ${signAccessToken(settings, as)}`,
      'idempotency-key': crypto.randomUUID(),
    },
  });
  return { status: res.statusCode, body: (res.body ? res.json() : {}) as Obj };
}
async function ok<T>(method: string, url: string, payload?: unknown): Promise<T> {
  const r = await call(method, url, payload);
  if (r.status >= 300) throw new Error(`${method} ${url}: ${r.status} ${JSON.stringify(r.body)}`);
  return r.body as T;
}
const rowOf = async (id: string, as = A.userId) =>
  ((await call('GET', '/connectors', undefined, as)).body.items as ConnectorRow[]).find(
    (c) => c.id === id,
  )!;
const save = (id: string, ai_access: unknown, rev: number, as = A.userId, ws = A) =>
  call('PUT', `/connectors/${id}/ai-access`, { ai_access, rev }, as, ws);
const changes = async () =>
  (await ok<{ items: OpLogItem[] }>('GET', '/operation-logs?entity_type=connectors')).items.filter(
    (x) => x.changed_fields.includes('ai_access') && x.action !== 'create',
  );

const groups = (...g: [string, 'look' | 'fix'][]): AiAccess => ({
  mode: 'groups',
  groups: g.map(([path, level]) => ({ path, level })),
});
const ATTACHED: AiAccess = { mode: 'attached', groups: [] };

beforeAll(async () => {
  t = await createTestDb();
  db = createDb(t.appUrl, { max: 4 });
  A = await seedSpace(db, 'aia-a');
  B = await seedSpace(db, 'aia-b');
  stopPlugins = await serveTestPlugins(db, sources, [
    plugin(CODE, 'code_source'),
    plugin(TICKETS, 'ticket_source'),
  ]);
  server = buildApp({ db, runner: { leaseSeconds: 30, pollMs: 100 }, accounts: settings, sources });
  const connect = async (id: string) => {
    await ok('POST', `/modules/${id}/install`, { host_scopes: [] });
    return (
      await ok<{ id: string }>('POST', '/connectors', {
        plugin_id: id,
        name: id,
        config: {},
        credential: { token: 'tok' },
      })
    ).id;
  };
  code = await connect(CODE);
  tickets = await connect(TICKETS);
  const [m] = await db.orm
    .insert(users)
    .values({ email: 'member@aia.test', displayName: 'M' })
    .returning();
  member = m!.id;
  await withWorkspaceTx(db, { userId: A.userId, workspaceId: A.workspaceId }, async (tx, ctx) => {
    await insertRow(tx, ctx, workspaceMembers, { userId: member });
    const [r] = await tx.select().from(roles).where(eq(roles.key, 'member'));
    await insertRow(tx, ctx, roleBindings, {
      userId: member,
      roleId: r!.id,
      scopeType: 'workspace',
    });
    // connected by its address: saved as it is, connecting would ask the address
    const secret = await insertRow(tx, ctx, secretItems, { credentialClass: 'shared_readonly' });
    git = (
      await insertRow(tx, ctx, connectors, {
        name: 'one address',
        pluginId: KERNEL_GIT,
        category: 'code_source',
        config: { url: 'https://code.test/web/app-1.git' },
        secretId: secret.id,
      })
    ).id;
  });
});
afterAll(async () => {
  await server?.close();
  await db?.close();
  await t?.drop();
  await stopPlugins?.();
});

describe('AI 能看哪些代码（SE7a）', () => {
  it('默认只看已经接进来的；分组和仓库数从平台上读，翻完每一页，下级分组也算进上级', async () => {
    expect((await rowOf(code)).ai_access).toEqual(ATTACHED);
    expect(await ok('GET', `/connectors/${code}/repo-groups`)).toEqual({
      items: [
        { path: 'hr', repos: 139 },
        { path: 'hr/time', repos: 120 },
        { path: 'web', repos: 100 },
      ],
      next_cursor: null,
      has_more: false,
    });
  });

  it('列不出仓库的连接器没有这一项：通用 Git、工单来源，读和存都当没有', async () => {
    for (const id of [git, tickets]) {
      const row = await rowOf(id);
      expect(row.id).toBe(id);
      expect(row).not.toHaveProperty('ai_access');
      expect((await call('GET', `/connectors/${id}/repo-groups`)).status).toBe(404);
      expect((await save(id, groups(['web', 'look']), row.rev)).status).toBe(404);
    }
  });

  it('不能管连接器的人看不到、读不了、改不了', async () => {
    const row = await rowOf(code, member);
    expect(row.id).toBe(code);
    expect(row).not.toHaveProperty('ai_access');
    expect((await call('GET', `/connectors/${code}/repo-groups`, undefined, member)).status).toBe(
      403,
    );
    const r = await save(code, groups(['web', 'fix']), row.rev, member);
    expect([r.status, r.body.code]).toEqual([403, 'auth.forbidden']);
    expect((await rowOf(code)).ai_access).toEqual(ATTACHED);
  });

  it('别的空间读不到也改不了；不是那个空间的人也进不来', async () => {
    const { rev } = await rowOf(code);
    const list = await call('GET', '/connectors', undefined, B.userId, B);
    expect(list.body.items).toEqual([]);
    const url = `/connectors/${code}/repo-groups`;
    expect((await call('GET', url, undefined, B.userId, B)).status).toBe(404);
    expect((await save(code, groups(['web', 'fix']), rev, B.userId, B)).status).toBe(404);
    expect((await save(code, groups(['web', 'fix']), rev, B.userId)).status).toBeGreaterThan(400);
    expect((await rowOf(code)).ai_access).toEqual(ATTACHED);
  });

  it('保存后读得到；过期的 rev 报 409，不覆盖别人刚改的', async () => {
    const { rev } = await rowOf(code);
    const want = groups(['web', 'look'], ['hr', 'fix']);
    const saved = await save(code, want, rev);
    expect(saved).toEqual({ status: 200, body: { ai_access: want, rev: rev + 1 } });
    const late = await save(code, ATTACHED, rev);
    expect([late.status, late.body.code]).toEqual([409, 'common.rev_conflict']);
    expect(await rowOf(code)).toMatchObject({ ai_access: want, rev: rev + 1 });
  });

  it('存不进去的：一个分组也没选、重复、套在另一个分组里、空的一段、没有的档', async () => {
    const { rev, ai_access } = await rowOf(code);
    for (const bad of [
      groups(),
      groups(['web', 'look'], ['web', 'fix']),
      groups(['hr', 'look'], ['hr/time', 'fix']),
      groups(['hr//time', 'look']),
      groups(['web', 'all' as 'look']),
    ])
      expect((await save(code, bad, rev)).status, JSON.stringify(bad)).toBe(400);
    // a name that only starts the same is another group
    expect((await save(code, groups(['hr', 'look'], ['hr2', 'fix']), rev)).status).toBe(200);
    expect((await save(code, ai_access, rev + 1)).status).toBe(200);
  });

  it('改动进操作记录：谁改的、改前改后，能恢复；换回「只看接进来的」不留分组', async () => {
    const before = await rowOf(code);
    const n = (await changes()).length;
    const r = await save(code, { ...groups(['web', 'fix']), mode: 'attached' }, before.rev);
    expect(r.body.ai_access).toEqual(ATTACHED);
    const log = await changes();
    expect(log).toHaveLength(n + 1);
    expect(log[0]).toMatchObject({ actor: { id: A.userId }, entity_id: code, restorable: true });
    const url = `/operation-logs/${log[0]!.id}`;
    const { state_digest, changes: diff } = await ok<RestorePreview>(
      'GET',
      `${url}/restore-preview`,
    );
    expect(diff).toEqual([{ field: 'ai_access', restored: before.ai_access, current: ATTACHED }]);
    await ok('POST', `${url}/restore`, { state_digest });
    expect((await rowOf(code)).ai_access).toEqual(before.ai_access);
  });

  it('普通成员从操作记录的恢复预览里看不到分组名和档位，记录照旧列出；能管连接器的人看得到', async () => {
    const { rev, ai_access } = await rowOf(code);
    const want = groups(['web', 'look'], ['hr/time', 'fix']);
    expect((await save(code, want, rev)).status).toBe(200);
    const list = await call('GET', '/operation-logs?entity_type=connectors', undefined, member);
    const ev = (list.body.items as OpLogItem[]).find(
      (x) => x.changed_fields.includes('ai_access') && x.action !== 'create',
    )!;
    expect(ev.entity_id).toBe(code);
    expect(JSON.stringify(list.body)).not.toContain('hr/time');
    const url = `/operation-logs/${ev.id}/restore-preview`;
    const seen = await call('GET', url, undefined, member);
    expect(seen.status).toBe(200);
    expect(seen.body).toMatchObject({ changes: [], steps: [], hidden: true });
    expect(JSON.stringify(seen.body)).not.toMatch(/hr|"web"|look|fix/);
    const mine = await ok<RestorePreview>('GET', url);
    expect(mine.hidden).toBe(false);
    expect(mine.changes).toEqual([{ field: 'ai_access', restored: ai_access, current: want }]);
  });

  it('改了连接器的设置（平台地址）退回「只看接进来的」；只改名字、换令牌、原样再存都不动', async () => {
    const before = await rowOf(code);
    expect(before.ai_access!.mode).toBe('groups');
    const patch = async (body: Obj) => {
      const r = await call('PATCH', `/connectors/${code}`, body);
      expect(r.status, JSON.stringify(r.body)).toBe(200);
      return (await rowOf(code)).ai_access;
    };
    expect(await patch({ name: 'renamed' })).toEqual(before.ai_access);
    expect(await patch({ credential: { token: 'new' } })).toEqual(before.ai_access);
    expect(await patch({ config: {} })).toEqual(before.ai_access);
    expect(await patch({ config: { base_url: 'https://other.test' } })).toEqual(ATTACHED);
    // the same change says so in 操作记录
    expect((await changes())[0]!.changed_fields).toEqual(
      expect.arrayContaining(['config', 'ai_access']),
    );
  });

  it('换过平台地址以后，换之前的分组授权从操作记录恢复不回来；没换过的照样能恢复', async () => {
    const pick = async (...g: Array<[string, 'look' | 'fix']>) => {
      const r = await save(code, groups(...g), (await rowOf(code)).rev);
      expect(r.status).toBe(200);
      return (await changes())[0]!;
    };
    const restore = async (id: string) => {
      const p = await ok<RestorePreview>('GET', `/operation-logs/${id}/restore-preview`);
      const r = await call('POST', `/operation-logs/${id}/restore`, {
        state_digest: p.state_digest,
      });
      return { block: p.event.block, status: r.status, code: r.body.code };
    };
    const refused = { block: 'settings_changed', status: 409, code: 'oplog.not_restorable' };
    await pick(['web', 'look'], ['hr', 'fix']);
    const narrowed = await pick(['web', 'look']);
    expect(narrowed.restorable).toBe(true);

    const moved = await call('PATCH', `/connectors/${code}`, {
      config: { base_url: 'https://b.test' },
    });
    expect(moved.status).toBe(200);
    const move = (await changes())[0]!;
    expect(move).toMatchObject({ restorable: false, block: 'settings_changed' });
    // the move itself, and what was granted before it
    expect(await restore(move.id)).toEqual(refused);
    expect(await restore(narrowed.id)).toEqual(refused);
    expect((await rowOf(code)).ai_access).toEqual(ATTACHED);

    // granted on the new platform: restorable among themselves
    await pick(['web', 'fix']);
    const again = await pick(['hr', 'look']);
    expect(await restore(again.id)).toMatchObject({ block: null, status: 200 });
    expect((await rowOf(code)).ai_access).toEqual(groups(['web', 'fix']));
  });

  it('只读到配置的页数；整个读取超过时限就报错，不一直等', async () => {
    const url = `/connectors/${code}/repo-groups`;
    sources.repoGroups = { maxPages: 1, atOnce: 5, waitMs: 5000 };
    expect(await ok('GET', url)).toMatchObject({
      items: [{ path: 'web', repos: 100 }],
      has_more: true,
    });
    slowMs = 250;
    sources.repoGroups = { maxPages: 50, atOnce: 1, waitMs: 400 };
    const r = await call('GET', url);
    expect([r.status, r.body.code]).toEqual([502, 'connector.groups_timeout']);
    slowMs = 0;
    delete sources.repoGroups;
  });

  it('平台连不上：分组读不出来写明原因，已经选的照样能改', async () => {
    down = true;
    const r = await call('GET', `/connectors/${code}/repo-groups`);
    expect([r.status, r.body.code]).toEqual([502, 'connector.groups_failed']);
    const { rev } = await rowOf(code);
    expect((await save(code, ATTACHED, rev)).status).toBe(200);
    down = false;
  });
});
