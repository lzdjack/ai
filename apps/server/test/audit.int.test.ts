// 安全审计 in /admin (M2p-5, docs/06 §2.11): the security_audit events by time and type, and their
// export. Seeing them takes core:audit:read on top of /admin: an owner has it, an admin does not
// until given it by an allow rule, a member never gets into /admin. The counts, the pages and both
// export formats hold exactly what the database holds for the filter, nothing of another workspace;
// a spreadsheet formula in a cell is defused; an export is recorded itself (and never counts
// itself); over the limit nothing is exported nor recorded.
import { AUDIT_TYPES } from '@cloudcraft/core-protocol';
import { eq } from 'drizzle-orm';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.ts';
import { createDb, withWorkspaceTx, type Db } from '../src/db/client.ts';
import { roleBindings, roles, users, workspaceMembers } from '../src/db/schema/index.ts';
import { insertRow } from '../src/db/write.ts';
import { signAccessToken } from '../src/service/auth-crypto.ts';
import { tr } from '../src/service/i18n.ts';
import { createTestDb, type TestDb } from './db.ts';
import { seedSpace, testAccounts, testSources, type Space } from './fixtures.ts';

let t: TestDb;
let db: Db;
let su: pg.Client;
let A: Space;
let B: Space;
let server: ReturnType<typeof buildApp>;
/** the same server, allowing 2 rows per export */
let small: ReturnType<typeof buildApp>;
const { settings } = testAccounts();
let zhouId = '';
let linId = '';

beforeAll(async () => {
  t = await createTestDb();
  db = createDb(t.appUrl, { max: 4 });
  su = new pg.Client({ connectionString: t.superUrl });
  await su.connect();
  A = await seedSpace(db, 'aud-a');
  B = await seedSpace(db, 'aud-b');
  const app = (auditExportMax?: number) =>
    buildApp({
      db,
      runner: { leaseSeconds: 30, pollMs: 100 },
      accounts: { ...settings, auditExportMax },
      sources: testSources(new Map() as never),
    });
  server = app();
  small = app(2);
  await withWorkspaceTx(db, { userId: A.userId, workspaceId: A.workspaceId }, async (tx, ctx) => {
    const roleId = async (key: string) =>
      (await tx.select().from(roles).where(eq(roles.key, key)))[0]!.id;
    for (const [name, role] of [
      ['zhou', 'ws_admin'],
      ['lin', 'member'],
    ] as const) {
      const [u] = await db.orm
        .insert(users)
        .values({ email: `${name}@aud.test`, displayName: name })
        .returning();
      if (name === 'zhou') zhouId = u!.id;
      else linId = u!.id;
      await insertRow(tx, ctx, workspaceMembers, { userId: u!.id });
      await insertRow(tx, ctx, roleBindings, {
        userId: u!.id,
        roleId: await roleId(role),
        scopeType: 'workspace',
      });
    }
  });
});
afterAll(async () => {
  await su?.end();
  await server?.close();
  await small?.close();
  await db?.close();
  await t?.drop();
});

type App = ReturnType<typeof buildApp>;
type Res = {
  status: number;
  body: Record<string, unknown>;
  text: string;
  headers: Record<string, unknown>;
};

/** a signed-in /admin of a user in a workspace, or null when it may not get in */
async function admin(userId: string, wsId: string, app: App = server) {
  const h = await app.inject({
    method: 'POST',
    url: `/v1/workspaces/${wsId}/admin-handoff`,
    headers: { authorization: `Bearer ${signAccessToken(settings, userId)}` },
  });
  if (h.statusCode >= 300) return null;
  const res = await app.inject({
    method: 'POST',
    url: '/v1/auth/admin-handoff/exchange',
    payload: { token: (h.json() as { token: string }).token },
  });
  const cookie = `cc_admin=${/cc_admin=([^;]+)/.exec(res.headers['set-cookie'] as string)![1]}`;
  const session = res.json() as { csrf_token: string; can_audit: boolean };
  const call = async (
    method: string,
    url: string,
    payload?: unknown,
    o: { csrf?: boolean } = {},
  ): Promise<Res> => {
    const r = await app.inject({
      method: method as 'GET',
      url: `/admin/api${url}`,
      payload: payload as object,
      headers: o.csrf === false ? { cookie } : { cookie, 'x-csrf-token': session.csrf_token },
    });
    const ct = String(r.headers['content-type'] ?? '');
    return {
      status: r.statusCode,
      body: ct.includes('application/json') && r.body ? (r.json() as Record<string, unknown>) : {},
      text: r.body,
      headers: r.headers,
    };
  };
  return { call, canAudit: session.can_audit };
}

/** what the database holds: A's security audit rows in the range, by type */
async function dbCount(ws: string, from: string, to: string, types: string[] = []) {
  const r = await su.query(
    `select count(*)::int n from events
      where workspace_id = $1 and event_category = 'security_audit'
        and created_at >= $2 and created_at < $3
        and ($4::text[] = '{}' or entity_type = any($4))`,
    [ws, from, to, types],
  );
  return r.rows[0].n as number;
}

describe('审计类型的名字', () => {
  // the list itself is kept complete by the types: recordEvent takes no type outside AUDIT_TYPES
  it('会记进安全审计的每一种类型都有中文名和英文名', () => {
    for (const type of AUDIT_TYPES) {
      const key = `adm.aud.type.${type}`;
      expect(tr(key), key).toMatch(/\p{Script=Han}/u);
      expect(tr(key, undefined, 'en-US'), key).not.toMatch(/\p{Script=Han}|^adm\./u);
    }
  });
});

describe('安全审计（M2p-5，06 §2.11）', () => {
  it('只有有审计权限的人看得到；条数、翻页和两种导出都和库里一致；导出本身记一条', async () => {
    // an owner sees it; an admin gets into /admin but not into the audit; a member not even in
    const owner = (await admin(A.userId, A.workspaceId))!;
    expect(owner.canAudit).toBe(true);
    const zhou = (await admin(zhouId, A.workspaceId))!;
    expect(zhou.canAudit).toBe(false);
    expect(await admin(linId, A.workspaceId)).toBeNull();

    const from = new Date(Date.now() - 3600_000).toISOString();
    const to = new Date(Date.now() + 3600_000).toISOString();
    const qs = (o: Record<string, string> = {}) =>
      new URLSearchParams({ from, to, ...o }).toString();
    const denied = await zhou.call('GET', `/audit?${qs()}`);
    expect(denied.status).toBe(403);
    expect(denied.body.code).toBe('audit.forbidden');
    expect(
      (await zhou.call('POST', '/audit/export', { from, to, types: [], format: 'csv' })).status,
    ).toBe(403);

    // something to audit: domains added and deleted, the admin given the audit by an allow rule
    for (const d of ['acme.test', 'acme-old.test', 'acme-cn.test'])
      expect((await owner.call('POST', '/domains', { domain: d })).status).toBe(201);
    const listed = (await owner.call('GET', '/domains')).body.items as {
      id: string;
      rev: number;
    }[];
    expect(
      (await owner.call('DELETE', `/domains/${listed[1]!.id}?rev=${listed[1]!.rev}`)).status,
    ).toBe(204);
    const rule = await owner.call('POST', '/policies', {
      user_id: zhouId,
      effect: 'allow',
      permission_key: 'core:audit:read',
      project_id: null,
      expires_at: null,
    });
    expect(rule.status).toBe(201);
    // another workspace's audit stays out of A's
    const b = (await admin(B.userId, B.workspaceId))!;
    await b.call('POST', '/domains', { domain: 'beta.test' });
    // a cell a spreadsheet would run as a formula
    await su.query(
      `insert into events (workspace_id, event_category, action_kind, entity_type, entity_id,
         entity_display, scope_type, client_source)
       values ($1, 'security_audit', 'update', 'roles', gen_random_uuid(),
         '=HYPERLINK("http://evil.test","x")', 'workspace', 'pc_ui')`,
      [A.workspaceId],
    );

    // the admin now holds it (a new session reads the permissions again)
    const zhou2 = (await admin(zhouId, A.workspaceId))!;
    expect(zhou2.canAudit).toBe(true);

    // 类型 chips: the counts of each type are the database's
    const types = (await zhou2.call('GET', `/audit/types?${qs()}`)).body.items as {
      entity_type: string;
      count: number;
    }[];
    const byType = Object.fromEntries(types.map((x) => [x.entity_type, x.count]));
    expect(byType.workspace_domains).toBe(4);
    expect(byType.role_bindings).toBe(1);
    const total = await dbCount(A.workspaceId, from, to);
    expect(types.reduce((n, x) => n + x.count, 0)).toBe(total);

    // the list, two at a time: every row once, newest first, none of B's
    const seen: {
      seq: number;
      entity_type: string;
      subject: { name: string } | null;
      actor: unknown;
    }[] = [];
    let cursor: string | null = null;
    do {
      const p = (
        await zhou2.call('GET', `/audit?${qs({ limit: '2', ...(cursor ? { cursor } : {}) })}`)
      ).body;
      seen.push(...(p.items as typeof seen));
      cursor = p.next_cursor as string | null;
      expect(p.export_max).toBe(50_000);
    } while (cursor);
    expect(seen).toHaveLength(total);
    expect(seen.map((x) => x.seq)).toEqual([...seen.map((x) => x.seq)].sort((x, y) => y - x));
    expect(seen.find((x) => x.entity_type === 'role_bindings')!.subject!.name).toBe('zhou');
    expect(seen.find((x) => x.entity_type === 'roles')!.actor).toBeNull();
    // by type
    const onlyDomains = (await zhou2.call('GET', `/audit?${qs({ types: 'workspace_domains' })}`))
      .body;
    expect((onlyDomains.items as unknown[]).length).toBe(4);

    // CSV: a header and one line per row; the BOM; formulas defused
    const csv = await zhou2.call('POST', '/audit/export', { from, to, types: [], format: 'csv' });
    expect(csv.status).toBe(200);
    expect(String(csv.headers['content-type'])).toContain('text/csv');
    expect(String(csv.headers['content-disposition'])).toMatch(
      /attachment; filename="security-audit-\d{8}-\d{8}\.csv"/,
    );
    expect(csv.text.charCodeAt(0)).toBe(0xfeff);
    const lines = csv.text.slice(1).trimEnd().split('\r\n');
    expect(lines[0]).toBe(
      '时间,操作人,操作人邮箱,类型,动作,对象,涉及成员,项目 ID,序号,记录 ID,对象 ID,改前,改后',
    );
    expect(lines.length - 1).toBe(total);
    expect(Number(csv.headers['x-audit-count'])).toBe(total);
    expect(csv.text).toContain(`"'=HYPERLINK(""http://evil.test"",""x"")"`);
    expect(csv.text).not.toContain(',=HYPERLINK');
    expect(csv.text).toContain('域名验证,新增,');
    expect(csv.text).not.toContain('beta.test');

    // the export is recorded, with what it held; the next one counts the first, not itself
    const exports = await su.query(
      `select actor_user_id, after_snapshot from events
        where workspace_id = $1 and entity_type = 'audit_exports' order by seq`,
      [A.workspaceId],
    );
    expect(exports.rows).toHaveLength(1);
    expect(exports.rows[0].actor_user_id).toBe(zhouId);
    expect(exports.rows[0].after_snapshot).toMatchObject({
      format: 'csv',
      count: total,
      types: [],
    });

    // JSON, one type: what the database holds for that type
    const json = await zhou2.call('POST', '/audit/export', {
      from,
      to,
      types: ['workspace_domains', 'audit_exports'],
      format: 'json',
    });
    const file = JSON.parse(json.text) as { count: number; items: { entity_type: string }[] };
    expect(file.count).toBe(
      (await dbCount(A.workspaceId, from, to, ['workspace_domains', 'audit_exports'])) - 1,
    );
    expect(file.items).toHaveLength(5);
    expect(new Set(file.items.map((x) => x.entity_type))).toEqual(
      new Set(['workspace_domains', 'audit_exports']),
    );
    expect(await dbCount(A.workspaceId, from, to)).toBe(total + 2);
  }, 30_000);

  it('超过上限不导出也不记；时间范围不对、不带 CSRF 都拒绝', async () => {
    const owner = (await admin(A.userId, A.workspaceId, small))!;
    const from = new Date(Date.now() - 3600_000).toISOString();
    const to = new Date(Date.now() + 3600_000).toISOString();
    const before = await dbCount(A.workspaceId, from, to, ['audit_exports']);
    const over = await owner.call('POST', '/audit/export', { from, to, types: [], format: 'csv' });
    expect(over.status).toBe(400);
    expect(over.body.code).toBe('audit.too_many');
    expect(over.body.data).toMatchObject({ max: 2 });
    expect(await dbCount(A.workspaceId, from, to, ['audit_exports'])).toBe(before);
    // within the limit it goes through
    const two = await owner.call('POST', '/audit/export', {
      from,
      to,
      types: ['role_bindings'],
      format: 'csv',
    });
    expect(two.status).toBe(200);
    expect(Number(two.headers['x-audit-count'])).toBe(1);

    const back = await owner.call('GET', `/audit?${new URLSearchParams({ from: to, to: from })}`);
    expect(back.status).toBe(400);
    expect(back.body.code).toBe('audit.bad_range');
    const noCsrf = await owner.call(
      'POST',
      '/audit/export',
      { from, to, types: [], format: 'csv' },
      { csrf: false },
    );
    expect(noCsrf.status).toBe(403);
  });
});
