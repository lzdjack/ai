// pnpm plugins:load —— 插件分发压测（docs/07 M2v-8；06 §12.6）：公共目录里有 1000 个插件、几百个空间
// 同时调用插件工具时，核心接口（工单列表、插件市场、我的信息）的响应时间不受影响。
//
// 三个进程各跑各的，免得互相拖慢、测不准：
//   - 核心服务（`load.ts core <库名>`）：和线上一样的接口服务，连一个一次性的数据库（新建、迁移，跑完删掉）
//   - 模拟插件服务（`load.ts service`）：测试用的 MCP 服务，1000 个插件都指向它
//   - 本进程：建空间和插件、发请求、量时间
// 分四段量核心接口：只有空间、没有插件 → 公共目录 1000 个插件、没人调用 → 各空间按每秒 100 次（合计）
// 随机调用装上的插件工具 → 200 个连接不停调用（一个核心进程的上限）。
// 可调：--plugins 1000 --tenants 300 --installs 3 --rate 100 --workers 200 --seconds 30；--profile 给核心服务录 CPU 采样
// （写进 evidence/M2v-8/profile/，Chrome 开发者工具能打开）。需要 pnpm dev:up 起好的 PostgreSQL。
// 结果打印出来，同时写进 ~/.cloudcraft-dev/evidence/M2v-8/load-<时间>.md。
import { fork, type ChildProcess } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig, type Config } from '@cloudcraft/config';
import {
  accountSettings,
  buildApp,
  createDb,
  createWorkspace,
  insertRow,
  migrateDatabase,
  schema,
  signAccessToken,
  withWorkspaceTx,
} from '@cloudcraft/server';
import pg from 'pg';
import { startMcpAppService } from '../../fixtures/mcp-app-service/index.ts';

const KEY = 'load-key';
const c = loadConfig();
const PASSWORDS = {
  postgres: (x: Config) => x.CC_PG_SUPERUSER_PASSWORD,
  cc_migrator: (x: Config) => x.CC_PG_MIGRATOR_PASSWORD,
  cc_app: (x: Config) => x.CC_PG_APP_PASSWORD,
};
/** A database of the local PostgreSQL as one of its users; children get only its name. */
const dbUrl = (user: keyof typeof PASSWORDS, name: string) =>
  `postgres://${user}:${encodeURIComponent(PASSWORDS[user](c))}@${c.CC_PG_HOST}:${c.CC_PG_PORT}/${name}`;
async function asSuperuser(name: string, text: string) {
  const q = new pg.Client({ connectionString: dbUrl('postgres', name) });
  await q.connect();
  try {
    await q.query(text);
  } finally {
    await q.end();
  }
}
const SELF = fileURLToPath(import.meta.url);
const role = ['core', 'service'].includes(process.argv[2] ?? '') ? process.argv[2] : undefined;

// ── 子进程：模拟插件服务 ─────────────────────────────────────────────────────────
if (role === 'service') {
  const s = await startMcpAppService({ token: KEY });
  // the fixture keeps every call for tests to look at; nobody looks here
  setInterval(() => (s.calls.length = 0), 1000).unref();
  process.send!({ url: s.url });
  process.on('disconnect', () => void s.close().then(() => process.exit(0)));
}

// ── 子进程：核心服务 ─────────────────────────────────────────────────────────────
if (role === 'core') {
  const db = createDb(dbUrl('cc_app', process.argv[3]!), { max: 20 });
  const plugins = {
    hostUrl: '',
    timeoutMs: 10_000,
    attempts: 2,
    retrySeconds: 1,
    concurrency: 8,
    stepTimeoutMs: 60_000,
    stepAttempts: 2,
  };
  const app = buildApp({
    db,
    runner: { leaseSeconds: 30, pollMs: 1000 },
    accounts: accountSettings(c),
    sources: { masterKey: crypto.randomBytes(32), connectors: new Map() },
    plugins,
  });
  await app.listen({ host: '127.0.0.1', port: 0 });
  const base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
  plugins.hostUrl = `${base}/v1/host`;
  process.send!({ url: base });
  process.on(
    'disconnect',
    () =>
      void app
        .close()
        .then(() => db.close())
        .then(() => process.exit(0)),
  );
}

// ── 本进程：建数据、发请求、量时间 ───────────────────────────────────────────────
if (!role) {
  const arg = (name: string, d: number) => {
    const i = process.argv.indexOf(`--${name}`);
    return i > 0 ? Number(process.argv[i + 1]) : d;
  };
  const N_PLUGINS = arg('plugins', 1000);
  const N_TENANTS = arg('tenants', 300);
  const N_INSTALLS = arg('installs', 3);
  const N_WORKERS = arg('workers', 200);
  const SECONDS = arg('seconds', 30);
  const RATE = arg('rate', 100);
  const N_AUTHORS = Math.min(10, N_TENANTS);
  const PROBERS = 4;

  const evidence = path.join(c.CC_DATA_DIR, 'evidence', 'M2v-8');
  const profDir = path.join(evidence, 'profile');
  const children: ChildProcess[] = [];
  const start = (r: string, ...more: string[]) =>
    new Promise<string>((ok, bad) => {
      const prof = r === 'core' && process.argv.includes('--profile');
      const ch = fork(SELF, [r, ...more], {
        execArgv: ['--import', 'tsx', ...(prof ? ['--cpu-prof', `--cpu-prof-dir=${profDir}`] : [])],
        stdio: 'inherit',
      });
      children.push(ch);
      ch.once('message', (m) => ok((m as { url: string }).url));
      ch.once('exit', (code) => bad(new Error(`${r} 进程退出（${code}）`)));
    });
  // a throwaway database, set up as infra/postgres/init does the main one, dropped at the end
  const name = `cc_load_${crypto.randomBytes(4).toString('hex')}`;
  await asSuperuser('postgres', `create database ${name} owner cc_migrator`);
  await asSuperuser(
    name,
    `create extension if not exists pg_bigm;
     alter schema public owner to cc_migrator;
     revoke all on schema public from public;
     grant usage on schema public to cc_app;`,
  );
  const db = createDb(dbUrl('cc_app', name), { max: 8 });
  const stopAll = async () => {
    // a child writes its profile as it exits: give it time to
    await Promise.all(
      children.map(
        (ch) =>
          new Promise<void>((d) => {
            if (ch.exitCode !== null) return d();
            const kill = setTimeout(() => (ch.kill(), d()), 10_000);
            ch.once('exit', () => (clearTimeout(kill), d()));
            ch.disconnect();
          }),
      ),
    );
    await db.close();
    await asSuperuser('postgres', `drop database if exists ${name} with (force)`);
  };
  process.on('SIGINT', () => void stopAll().then(() => process.exit(130)));

  try {
    let at = Date.now();
    await migrateDatabase(dbUrl('cc_migrator', name));
    console.log(`· 一次性数据库建好并迁移（${((Date.now() - at) / 1000).toFixed(1)}s）`);
    const [service, core] = await Promise.all([start('service'), start('core', name)]);
    const settings = accountSettings(c);
    const log = (m: string) => console.log(`· ${m}`);
    const sec = (ms: number) => `${(ms / 1000).toFixed(1)}s`;

    async function call(tok: string, method: string, url: string, body?: unknown) {
      const res = await fetch(`${core}${url}`, {
        method,
        headers: {
          authorization: `Bearer ${tok}`,
          ...(body ? { 'content-type': 'application/json' } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
      });
      const text = await res.text();
      return {
        status: res.status,
        body: (text ? JSON.parse(text) : {}) as Record<string, unknown>,
        bytes: text.length,
      };
    }
    async function ok<T>(tok: string, method: string, url: string, body?: unknown) {
      const r = await call(tok, method, url, body);
      if (r.status >= 300)
        throw new Error(`${method} ${url}: ${r.status} ${JSON.stringify(r.body)}`);
      return r.body as T;
    }
    /** runs `f` over `items`, `n` at a time */
    async function pool<T>(items: T[], n: number, f: (x: T, i: number) => Promise<void>) {
      let next = 0;
      await Promise.all(
        Array.from({ length: Math.min(n, items.length) }, async () => {
          while (next < items.length) {
            const i = next++;
            await f(items[i]!, i);
          }
        }),
      );
    }

    // 1. spaces, each with an owner, a project and a ticket
    at = Date.now();
    interface Tenant {
      userId: string;
      workspaceId: string;
      token: string;
      ticket: string;
      installed: string[];
    }
    const tenants: Tenant[] = [];
    await pool(
      Array.from({ length: N_TENANTS }, (_, i) => i),
      8,
      async (i) => {
        const slug = `load-${i}`;
        const [user] = await db.orm
          .insert(schema.users)
          .values({ email: `${slug}@load.local`, displayName: slug })
          .returning();
        const userId = user!.id;
        const { workspaceId, projectId } = await db.orm.transaction(async (tx) => {
          const ctx = await createWorkspace(tx, userId, { kind: 'organization', slug, name: slug });
          const p = await insertRow(tx, ctx, schema.projects, { name: slug, slug: 'main' });
          return { workspaceId: ctx.workspaceId, projectId: p.id };
        });
        // a new transaction sees the new project
        const ticket = await withWorkspaceTx(db, { userId, workspaceId }, async (tx, ctx) => {
          const t = await insertRow(tx, ctx, schema.tickets, {
            projectId,
            title: '压测',
            seqNo: 1,
          });
          return t.id;
        });
        tenants[i] = {
          userId,
          workspaceId,
          token: signAccessToken(settings, userId),
          ticket,
          installed: [],
        };
      },
    );
    log(`建好 ${N_TENANTS} 个空间（${sec(Date.now() - at)}）`);

    // core endpoints, sampled by a few probers while `running`
    // core endpoints, measured all along: a few probers ask for the ticket list and who they are, 0.1 s
    // apart, as people using the product; the market page, which lists the whole catalog, is opened
    // twice a second
    const CORE = [
      ['工单列表', (x: Tenant) => `/v1/workspaces/${x.workspaceId}/tickets`],
      ['我的信息', () => `/v1/me`],
    ] as const;
    const MARKET = '插件市场';
    const NAMES = [...CORE.map(([n]) => n), MARKET];
    type Sample = Record<string, number[]>;
    const pick = <T>(a: T[]) => a[Math.floor(Math.random() * a.length)]!;
    let marketBytes = 0;
    async function timed(s: Sample, name: string, url: string, x: Tenant) {
      const t0 = performance.now();
      const r = await call(x.token, 'GET', url);
      if (r.status !== 200) throw new Error(`${name}: ${r.status}`);
      s[name]!.push(performance.now() - t0);
      return r;
    }
    async function probe(until: () => boolean): Promise<Sample> {
      const s: Sample = Object.fromEntries(NAMES.map((n) => [n, []]));
      await Promise.all([
        ...Array.from({ length: PROBERS }, async () => {
          while (!until())
            for (const [name, url] of CORE) {
              const x = pick(tenants);
              await timed(s, name, url(x), x);
              await new Promise((d) => setTimeout(d, 100));
            }
        }),
        (async () => {
          while (!until()) {
            const x = pick(tenants);
            marketBytes = (await timed(s, MARKET, `/v1/workspaces/${x.workspaceId}/modules`, x))
              .bytes;
            await new Promise((d) => setTimeout(d, 500));
          }
        })(),
      ]);
      return s;
    }
    const forSeconds = (n: number) => {
      const end = Date.now() + n * 1000;
      return () => Date.now() >= end;
    };
    const pct = (a: number[], p: number) => {
      const b = [...a].sort((x, y) => x - y);
      return b.length ? b[Math.min(b.length - 1, Math.floor((p / 100) * b.length))]! : NaN;
    };

    // warm up, then the baseline without plugins
    await probe(forSeconds(2));
    const phases: [string, Sample][] = [];
    phases.push(['没有插件', await probe(forSeconds(10))]);

    // 2. plugins: authors make MCP plugins on the mock service and put them in the public catalog
    at = Date.now();
    const pluginIds: string[] = [];
    await pool(
      Array.from({ length: N_PLUGINS }, (_, i) => i),
      8,
      async (i) => {
        const a = tenants[i % N_AUTHORS]!;
        const ws = `/v1/workspaces/${a.workspaceId}`;
        const made = await ok<{ id: string }>(a.token, 'POST', `${ws}/own-plugins/mcp`, {
          url: service,
          who: 'shared',
          how: 'token',
          token: KEY,
          name: `压测插件 ${i + 1}`,
          look: 'service',
          place: 'ticket',
        });
        await ok(a.token, 'PUT', `${ws}/own-plugins/${made.id}/visibility`, {
          visibility: 'public',
        });
        pluginIds[i] = made.id;
      },
    );
    log(`发布 ${N_PLUGINS} 个公共插件（${sec(Date.now() - at)}）`);

    // 3. the other spaces each install a few and give the owner the reading key
    at = Date.now();
    const users = tenants.slice(N_AUTHORS);
    await pool(users, 8, async (x, i) => {
      const ids = Array.from(
        { length: N_INSTALLS },
        (_, k) => pluginIds[(i * N_INSTALLS + k) % N_PLUGINS]!,
      );
      for (const id of ids)
        await ok(x.token, 'POST', `/v1/workspaces/${x.workspaceId}/modules/${id}/install`, {
          settings: { token: KEY },
        });
      await withWorkspaceTx(
        db,
        { userId: x.userId, workspaceId: x.workspaceId },
        async (tx, ctx) => {
          const r = await insertRow(tx, ctx, schema.roles, {
            key: 'load',
            name: '压测',
            permissions: ids.map((id) => `ext:${id}:view`),
          });
          await insertRow(tx, ctx, schema.roleBindings, {
            userId: x.userId,
            roleId: r.id,
            scopeType: 'workspace',
          });
        },
      );
      x.installed = ids;
    });
    log(`${users.length} 个空间各装 ${N_INSTALLS} 个（${sec(Date.now() - at)}）`);

    await probe(forSeconds(2));
    phases.push([`${N_PLUGINS} 个插件，没人调用`, await probe(forSeconds(10))]);

    // 4. load, twice: at a steady rate as spaces use their plugins, then as fast as one core process
    // takes them (its capacity). The probers measure the core endpoints all along.
    interface Run {
      name: string;
      ok: number[];
      refused: Map<string, number>;
      /** calls not sent: as many as the in-flight cap were already waiting */
      dropped: number;
    }
    async function one(run: Run) {
      const x = pick(users);
      const id = pick(x.installed);
      const t0 = performance.now();
      const r = await call(
        x.token,
        'POST',
        `/v1/workspaces/${x.workspaceId}/modules/${id}/tools/list-items/call`,
        { ticket_id: x.ticket, arguments: {} },
      );
      if (r.status === 200) run.ok.push(performance.now() - t0);
      else {
        const why = String(
          (r.body.data as { error?: string } | undefined)?.error ?? r.body.code ?? r.status,
        );
        run.refused.set(why, (run.refused.get(why) ?? 0) + 1);
      }
    }
    async function load(name: string, rate: number) {
      const run: Run = { name, ok: [], refused: new Map(), dropped: 0 };
      log(`${name} ${SECONDS} 秒…`);
      const t0 = Date.now();
      const end = t0 + SECONDS * 1000;
      const done = () => Date.now() >= end;
      const send = async () => {
        if (rate === 0)
          return void (await Promise.all(
            Array.from({ length: N_WORKERS }, async () => {
              while (!done()) await one(run);
            }),
          ));
        const inflight = new Set<Promise<void>>();
        let sent = 0;
        while (!done()) {
          for (let due = Math.floor(((Date.now() - t0) / 1000) * rate) - sent; due > 0; due--) {
            sent++;
            if (inflight.size >= N_WORKERS) {
              run.dropped++;
              continue;
            }
            const p: Promise<void> = one(run).finally(() => inflight.delete(p));
            inflight.add(p);
          }
          await new Promise((d) => setTimeout(d, 5));
        }
        await Promise.all(inflight);
      };
      const [, s] = await Promise.all([send(), probe(done)]);
      phases.push([name, s]);
      return run;
    }
    const runs = [
      await load(`每秒 ${RATE} 次插件调用`, RATE),
      await load(`${N_WORKERS} 个连接不停调用`, 0),
    ];

    // report
    const ms = (n: number) => `${n.toFixed(0)} ms`;
    const lines = [
      `# 插件分发压测（M2v-8）`,
      ``,
      `${new Date().toISOString()}：公共目录 ${N_PLUGINS} 个插件（${N_AUTHORS} 个空间发布），${N_TENANTS} 个空间，` +
        `${users.length} 个空间各装 ${N_INSTALLS} 个；先按每秒 ${RATE} 次随机调用插件工具 ${SECONDS} 秒，` +
        `再用 ${N_WORKERS} 个连接不停调用 ${SECONDS} 秒（看一个核心进程的上限）。` +
        `核心服务、模拟插件服务、发请求的脚本各一个进程，数据库是本机 PostgreSQL。`,
      ``,
      `## 核心接口响应时间`,
      ``,
      `${PROBERS} 个连接轮流请求工单列表和我的信息（每次间隔 0.1 秒），另一个连接每半秒打开一次插件市场（列出全部插件，` +
        `${N_PLUGINS} 个时返回 ${(marketBytes / 1024 / 1024).toFixed(1)} MB），都是随机空间。`,
      ``,
      `| 接口 | 阶段 | 次数 | p50 | p95 | p99 |`,
      `|---|---|---|---|---|---|`,
      ...NAMES.flatMap((name) =>
        phases.map(
          ([phase, s]) =>
            `| ${name} | ${phase} | ${s[name]!.length} | ${ms(pct(s[name]!, 50))} | ${ms(pct(s[name]!, 95))} | ${ms(pct(s[name]!, 99))} |`,
        ),
      ),
      ``,
      `## 插件工具调用`,
      ``,
      ...runs.map(
        (r) =>
          `- ${r.name}：成功 ${r.ok.length} 次（每秒 ${(r.ok.length / SECONDS).toFixed(0)} 次），` +
          `p50 ${ms(pct(r.ok, 50))}、p95 ${ms(pct(r.ok, 95))}、p99 ${ms(pct(r.ok, 99))}；` +
          (r.refused.size
            ? `没成功 ${[...r.refused].map(([k, v]) => `${v} 次「${k}」`).join('、')}`
            : `没有失败或被拒绝的`) +
          (r.dropped ? `；${r.dropped} 次因为在途已满 ${N_WORKERS} 个没发出去` : ''),
      ),
      ``,
    ];
    const report = lines.join('\n');
    console.log(`\n${report}`);
    fs.mkdirSync(evidence, { recursive: true });
    const file = path.join(evidence, `load-${new Date().toISOString().replace(/[:.]/g, '-')}.md`);
    fs.writeFileSync(file, report);
    console.log(`写进了 ${file}`);
  } finally {
    await stopAll();
  }
}
