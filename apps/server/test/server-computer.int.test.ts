// 服务端电脑的排队、休眠和回收（06 §16.2 D4、D5，§16.8，AC5-2），用记账的假提供方：4C8G 紧凑档下个人电脑同时
// 只醒两台，第三台排队、空出来按先后补上，排着的人不再来问就不排了；有人占着不休眠，没人占着、空闲过了时长才休眠；
// 起了却一直没连上又有人占着的重新起；个人电脑 90 天、任务工作区任务结束 3 天、草稿沙箱和验证环境 1 天回收，个人
// 电脑提前 7 天通知主人。会话选电脑：话题用个人电脑，任务会话用任务的工作区。
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDb, type Db } from '../src/db/client.ts';
import { loadConfig } from '@cloudcraft/config';
import { computerFor, useComputer, type ServerComputers } from '../src/service/computer-service.ts';
import { computerSettings } from '../src/service/settings.ts';
import {
  ENV_CONTROLLER_DEFAULTS,
  startEnvController,
  type EnvController,
} from '../src/service/env-controller.ts';
import { egressCa } from '../src/service/egress-tls.ts';
import type { EnvProvider } from '../src/service/env-provider.ts';
import { createTestDb, type TestDb } from './db.ts';
import { seedSpace, testSources, type Space } from './fixtures.ts';
import { newAiSession, type AiSession } from './ai/seed.ts';

let t: TestDb;
let db: Db;
let su: pg.Client;
let controller: EnvController;
const servers: ServerComputers = {
  provider: 'docker',
  isolation: async () => 'container',
  pilots: null,
};
const calls: string[] = [];
const provider: EnvProvider = {
  name: 'docker',
  capabilities: () => ({ isolation: 'container', suspend: 'disk' }),
  async ensure(envId, spec) {
    calls.push(`ensure ${envId} ${spec.kind} ${spec.memoryMb}`);
    return `fake-${envId}`;
  },
  async suspend(ref) {
    calls.push(`suspend ${ref}`);
  },
  async destroy(ref) {
    calls.push(`destroy ${ref}`);
  },
  status: async () => 'running',
};

interface Member {
  s: Space;
  session: AiSession;
  env: string;
}
const members: Member[] = [];

const who = (m: Member) => ({
  userId: m.s.userId,
  workspaceId: m.s.workspaceId,
  sessionId: m.session.sessionId,
});
const want = (m: Member, ms = 300_000) => useComputer(db, who(m), m.env, new Date(Date.now() + ms));
const row = async (env: string) =>
  (
    await su.query<{ state: string; provider_ref: string | null; isolation_level: string }>(
      'select state, provider_ref, isolation_level from ai_environments where id = $1',
      [env],
    )
  ).rows[0]!;
/** 执行器连上了（网关记的） */
const online = (env: string) =>
  su.query(`update ai_environments set state = 'online', updated_at = now() where id = $1`, [env]);
/** 这么久没人用、也没人占着 */
async function idle(env: string, interval: string) {
  await su.query('update ai_environments set last_active_at = now() - $2::interval where id = $1', [
    env,
    interval,
  ]);
  await su.query(
    `update ai_env_leases set expires_at = now() - interval '1 second' where env_id = $1`,
    [env],
  );
}

beforeAll(async () => {
  t = await createTestDb();
  db = createDb(t.appUrl, { max: 8 });
  su = new pg.Client({ connectionString: t.superUrl });
  await su.connect();
  for (const name of ['p1', 'p2', 'p3', 'p4']) {
    const s = await seedSpace(db, `server-computer-${name}`);
    const session = await newAiSession(db, s);
    const c = await computerFor(db, { ...s, sessionId: session.sessionId }, servers);
    members.push({ s, session, env: c!.id });
  }
  const masterKey = testSources().masterKey;
  controller = startEnvController({
    db,
    provider,
    masterKey,
    ca: await egressCa(masterKey),
    settings: {
      ...ENV_CONTROLLER_DEFAULTS,
      gatewayUrl: 'http://host.docker.internal:1',
      egressAddress: 'host.docker.internal:2',
      sweepMs: 3_600_000,
    },
  });
}, 60_000);

afterAll(async () => {
  await controller?.stop();
  await su?.end();
  await db?.close();
  await t?.drop();
});

describe('服务端电脑', () => {
  it('话题用个人电脑，建出来是休眠的，隔离程度照提供方记', async () => {
    const [p1] = members;
    const c = await computerFor(db, who(p1!), servers);
    expect(c).toMatchObject({ id: p1!.env, kind: 'personal', server: true, state: 'suspended' });
    expect(await row(p1!.env)).toMatchObject({ isolation_level: 'container', provider_ref: null });
    // 没有服务端电脑时，话题没有电脑可用
    const s = await seedSpace(db, 'server-computer-none');
    const session = await newAiSession(db, s);
    expect(await computerFor(db, { ...s, sessionId: session.sessionId }, null)).toBeNull();
  });

  it('托管时电脑不是 microVM，服务端电脑只给内部试点的空间；microVM 和自部署不限', async () => {
    const servers = (env: Record<string, string>) =>
      computerSettings(loadConfig({ ...process.env, CC_COMPUTER_PROVIDER: 'docker', ...env })).tools
        .servers!;
    const pilot = { CC_COMPUTER_PILOT_WORKSPACES: 'server-computer-pilot, other' };
    const gated = servers({
      CC_DEPLOY_MODE: 'saas',
      CC_COMPUTER_DOCKER_RUNTIME: 'runsc',
      ...pilot,
    });
    expect(await gated.isolation()).toBe('gvisor');
    expect([...gated.pilots!]).toEqual(['server-computer-pilot', 'other']);
    const vm = servers({ CC_DEPLOY_MODE: 'saas', CC_COMPUTER_DOCKER_RUNTIME: 'kata', ...pilot });
    expect(await vm.isolation()).toBe('microvm');
    expect(
      servers({ CC_DEPLOY_MODE: 'self_hosted', CC_COMPUTER_DOCKER_RUNTIME: 'runc' }).pilots,
    ).toBeNull();
    // 不是 microVM 时试点空间照常有个人电脑，别的空间只能用成员自己的电脑（没有就没有电脑）；microVM 不限
    for (const [slug, gatedHas] of [
      ['server-computer-pilot', true],
      ['server-computer-outside', false],
    ] as const) {
      const s = await seedSpace(db, slug);
      const session = await newAiSession(db, s);
      const who = { ...s, sessionId: session.sessionId };
      expect((await computerFor(db, who, gated))?.server ?? false).toBe(gatedHas);
      expect((await computerFor(db, who, vm))?.server).toBe(true);
    }
  });

  it('超出槽位的排队，空出来按先后补上；不再来问的不排了', async () => {
    const [p1, p2, p3, p4] = members as [Member, Member, Member, Member];
    for (const m of [p1, p2, p3]) {
      expect(await want(m)).toBe('queued');
      await new Promise((r) => setTimeout(r, 20));
    }
    await controller.tick();
    expect(calls.filter((c) => c.startsWith('ensure'))).toEqual([
      `ensure ${p1.env} personal 1229`,
      `ensure ${p2.env} personal 1229`,
    ]);
    expect((await row(p1.env)).state).toBe('starting');
    expect(await row(p1.env)).toMatchObject({ provider_ref: `fake-${p1.env}` });
    expect((await row(p3.env)).state).toBe('queued');
    await online(p1.env);
    await online(p2.env);
    // 排着的再来问一次，还在排
    expect(await want(p3)).toBe('queued');

    // p4 排上以后就不来问了
    expect(await want(p4)).toBe('queued');
    await su.query(
      `update ai_environments set last_active_at = now() - interval '1 minute' where id = $1`,
      [p4.env],
    );
    // p1 没人占着、空闲过了 10 分钟：休眠，p3 补上
    await idle(p1.env, '11 minutes');
    calls.length = 0;
    await controller.tick();
    expect(calls).toEqual([`suspend fake-${p1.env}`, `ensure ${p3.env} personal 1229`]);
    expect((await row(p1.env)).state).toBe('suspended');
    expect((await row(p3.env)).state).toBe('starting');
    expect((await row(p4.env)).state).toBe('suspended');
  });

  it('有人占着不休眠，占约过了才休眠', async () => {
    const [, p2] = members as [Member, Member];
    // 空闲很久了，但会话还占着（比如命令还在后台跑）
    await su.query(
      `update ai_environments set last_active_at = now() - interval '1 hour' where id = $1`,
      [p2.env],
    );
    calls.length = 0;
    await controller.tick();
    expect((await row(p2.env)).state).toBe('online');
    expect(calls).toEqual([]);
    await idle(p2.env, '1 hour');
    await controller.tick();
    expect((await row(p2.env)).state).toBe('suspended');
    expect(calls).toEqual([`suspend fake-${p2.env}`]);
  });

  it('起了一直没连上、又有人占着的，重新起', async () => {
    const [, , p3] = members as [Member, Member, Member];
    expect((await row(p3.env)).state).toBe('starting');
    await want(p3);
    await su.query(
      `update ai_environments set updated_at = now() - interval '3 minutes' where id = $1`,
      [p3.env],
    );
    calls.length = 0;
    await controller.tick();
    expect(calls).toEqual([`suspend fake-${p3.env}`, `ensure ${p3.env} personal 1229`]);
    expect((await row(p3.env)).state).toBe('starting');
    await idle(p3.env, '11 minutes');
    await controller.tick();
    expect((await row(p3.env)).state).toBe('suspended');
  });

  it('任务会话用任务的工作区（构建档），并记到任务上', async () => {
    const [p1] = members as [Member];
    const [task] = (
      await su.query<{ id: string }>(
        `insert into ai_tasks (workspace_id, work_item_kind, kind, owner_user_id, session_id)
         values ($1, 'bug', 'code', $2, $3) returning id`,
        [p1.s.workspaceId, p1.s.userId, p1.session.sessionId],
      )
    ).rows;
    await su.query(`update ai_sessions set kind = 'task' where id = $1`, [p1.session.sessionId]);
    const c = await computerFor(db, who(p1), servers);
    expect(c).toMatchObject({ kind: 'task', server: true });
    const env = (
      await su.query<{ env_id: string }>('select env_id from ai_tasks where id = $1', [task!.id])
    ).rows[0]!.env_id;
    expect(env).toBe(c!.id);
    calls.length = 0;
    await useComputer(db, who(p1), c!.id, new Date(Date.now() + 300_000));
    await controller.tick();
    expect(calls).toEqual([`ensure ${c!.id} task 3072`]);
    // 任务结束了，会话还占着、也刚用过：不等空闲时长，马上休眠，槽位让给排队的任务
    await online(c!.id);
    calls.length = 0;
    await controller.tick();
    expect((await row(c!.id)).state).toBe('online');
    await su.query(`update ai_tasks set status = 'done' where id = $1`, [task!.id]);
    await controller.tick();
    expect(calls).toEqual([`suspend fake-${c!.id}`]);
    expect((await row(c!.id)).state).toBe('suspended');
    await su.query(`update ai_sessions set kind = 'topic' where id = $1`, [p1.session.sessionId]);
  });

  it('回收按 D5 的默认值，个人电脑提前 7 天通知主人', async () => {
    const [p1, p2, p3, p4] = members as [Member, Member, Member, Member];
    const ws = p1.s.workspaceId;
    const add = async (kind: string, key: string, ago: string) =>
      (
        await su.query<{ id: string }>(
          `insert into ai_environments (workspace_id, env_key, owner_user_id, kind, provider, isolation_level,
             state, provider_ref, last_active_at)
           values ($1, $2, $3, $4, 'docker', 'container', 'suspended', $2, now() - $5::interval)
           returning id`,
          [ws, key, p1.s.userId, kind, ago],
        )
      ).rows[0]!.id;
    const task = async (env: string, status: string, ago: string) =>
      su.query(
        `insert into ai_tasks (workspace_id, work_item_kind, kind, owner_user_id, env_id, status, updated_at)
         values ($1, 'bug', 'code', $2, $3, $4, now() - $5::interval)`,
        [ws, p1.s.userId, env, status, ago],
      );
    // 个人电脑：91 天没用的收，85 天的通知，60 天的不动
    await idle(p2.env, '91 days');
    await idle(p3.env, '85 days');
    await idle(p4.env, '60 days');
    // 任务工作区：任务结束 4 天的收，2 天的、还在做的不收
    const taskOld = await add('task', 'task:old', '4 days');
    await task(taskOld, 'done', '4 days');
    const taskRecent = await add('task', 'task:recent', '4 days');
    await task(taskRecent, 'done', '2 days');
    const taskActive = await add('task', 'task:active', '10 days');
    await task(taskActive, 'active', '10 days');
    // 草稿沙箱、验证环境：1 天
    const scratchOld = await add('scratch', 'scratch:old', '25 hours');
    const scratchNew = await add('scratch', 'scratch:new', '20 hours');
    const verifyOld = await add('verify', 'verify:old', '25 hours');

    calls.length = 0;
    await controller.tick();
    const removed = [p2.env, taskOld, scratchOld, verifyOld];
    for (const env of removed)
      expect(await row(env)).toMatchObject({ state: 'removed', provider_ref: null });
    for (const env of [p3.env, p4.env, taskRecent, taskActive, scratchNew])
      expect((await row(env)).state).not.toBe('removed');
    expect(calls.filter((c) => c.startsWith('destroy')).sort()).toEqual(
      [`fake-${p2.env}`, 'task:old', 'scratch:old', 'verify:old'].map((r) => `destroy ${r}`).sort(),
    );

    const notes = async (s: Space) =>
      (
        await su.query<{ title: string }>(
          `select title from notifications where user_id = $1 and event_type = 'computer_expiring'`,
          [s.userId],
        )
      ).rows;
    expect(await notes(p3.s)).toHaveLength(1);
    expect(await notes(p4.s)).toHaveLength(0);
    // 再看一遍不重复通知
    await controller.tick();
    expect(await notes(p3.s)).toHaveLength(1);

    // 回收了的再用：重新排队、重新起（新磁盘）
    expect(await want(p2)).toBe('queued');
  });
});
