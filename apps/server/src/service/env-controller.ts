// 环境控制器（docs/06 §16.2 D4、D5，§16.8，AC5-2）：服务端电脑的起、休眠、回收和排队，只在这里调提供方。跑在
// cc-sys 里（单机 all 也是它）：Docker 的接口等于宿主的 root，不进跑回合的进程。AI 用电脑时只在库里把电脑记成
// 排队并发 NOTIFY（computer-service.ts useComputer），这里醒来按槽位先来先起；每隔一会儿也看一遍该休眠、该回收、
// 起了没连上的。跨空间的查找都在 sys_computer* 函数里（functions.sql）。
import crypto from 'node:crypto';
import type { Db } from '../db/client.ts';
import { withWorkspaceTx } from '../db/client.ts';
import { notifications } from '../realtime/notifications.ts';
import { aiSettings } from '../db/schema/index.ts';
import { COMPUTER_WANTED, serverComputerCode } from './computer-service.ts';
import { egressPlaceholders, egressRelayToken } from './egress-proxy.ts';
import type { EgressCa } from './egress-tls.ts';
import type { EnvProvider, EnvSpec, ServerComputerKind } from '@cloudcraft/docker-sandbox';
import { tr } from './i18n.ts';
import { notify } from './notify-service.ts';
import type { RunnerEnvProvider } from './runner-provider.ts';

export interface EnvControllerSettings {
  /** 电脑里的执行器从哪连网关（中继能连到的地址） */
  gatewayUrl: string;
  /** 出口代理在哪（host:port，中继能连到的地址） */
  egressAddress: string;
  /** 每种同时醒着几台，超出的排队 */
  slots: Record<ServerComputerKind, number>;
  spec: Record<ServerComputerKind, Omit<EnvSpec, 'kind'>>;
  /** 没人占着、空闲多久就休眠（验证环境不休眠：用完即毁） */
  idleMs: Record<Exclude<ServerComputerKind, 'verify'>, number>;
  /** 多久回收：个人电脑、草稿沙箱、验证环境按多久没用，任务工作区按任务结束了多久 */
  keepDays: Record<ServerComputerKind, number>;
  /** 个人电脑提前几天通知要回收了 */
  noticeDays: number;
  /** 起了这么久执行器还没连上、或掉了这么久，又有人占着：重新起 */
  lostMs: number;
  /** 多久看一遍该休眠、该回收的 */
  sweepMs: number;
  /** 团队执行器那台机器内存用到这个比例就不再开新电脑，留给修单（AC8c） */
  runnerMemoryMax: number;
}

export const ENV_CONTROLLER_DEFAULTS: Omit<EnvControllerSettings, 'gatewayUrl' | 'egressAddress'> =
  {
    slots: { personal: 2, task: 2, verify: 1, scratch: 2 },
    spec: {
      personal: { memoryMb: 1229, cpus: 1 },
      task: { memoryMb: 3072, cpus: 2 },
      verify: { memoryMb: 3072, cpus: 2 },
      scratch: { memoryMb: 1229, cpus: 1 },
    },
    idleMs: { personal: 10 * 60_000, task: 10 * 60_000, scratch: 5 * 60_000 },
    keepDays: { personal: 90, task: 3, scratch: 1, verify: 1 },
    noticeDays: 7,
    lostMs: 120_000,
    sweepMs: 30_000,
    runnerMemoryMax: 0.8,
  };

const KINDS: ServerComputerKind[] = ['verify', 'task', 'personal', 'scratch'];
/** 团队执行器开电脑的顺序（AC8c）：任务工作区优先于个人电脑；验证环境和草稿沙箱这次不动 */
const RUNNER_KINDS: ('task' | 'personal')[] = ['task', 'personal'];

interface Waiting {
  workspace_id: string;
  env_id: string;
  env_key: string;
  owner_user_id: string;
  isolation_level: string;
  provider?: string;
  runner_id?: string | null;
  provider_ref?: string | null;
}

interface RunnerWaiting extends Waiting {
  runner_id: string;
  provider_ref: string;
  had_ref: boolean;
}

export interface EnvController {
  /** 看一遍：排队的、该休眠的、该回收的、起了没连上的（测试和 NOTIFY 都走它） */
  tick(): Promise<void>;
  stop(): Promise<void>;
}

export function startEnvController(o: {
  db: Db;
  /** 服务端电脑提供方（docker / k8s）；为 null 时只管团队执行器上的电脑（AC8c） */
  provider?: EnvProvider | null;
  /** 团队执行器电脑提供方（AC8c）；经执行器出站隧道开关电脑 */
  runners?: RunnerEnvProvider | null;
  masterKey: Buffer;
  /** 出口代理的 CA：起电脑时装进去 */
  ca: EgressCa;
  settings: EnvControllerSettings;
  onError?: (e: unknown) => void;
}): EnvController {
  const { db, provider = null, runners = null, settings: s } = o;
  const q = <T extends object>(text: string, args: unknown[] = []) =>
    db.pool.query<T & Record<string, unknown>>(text, args).then((r) => r.rows);
  const mark = (
    env: string,
    state: string | null,
    ref: string | null,
    clear = false,
    forget = false,
    isolation: string | null = null,
  ) =>
    q('select sys_computer_mark($1, $2, $3, $4, $5, $6)', [
      env,
      state,
      ref,
      clear,
      forget,
      isolation,
    ]);

  async function egressFor(w: Waiting, kind: ServerComputerKind) {
    const stored = await withWorkspaceTx(
      db,
      { userId: w.owner_user_id, workspaceId: w.workspace_id },
      async (tx) => (await tx.select({ e: aiSettings.egress }).from(aiSettings))[0]?.e ?? null,
    );
    return {
      token: egressRelayToken(o.masterKey, {
        ws: w.workspace_id,
        u: w.owner_user_id,
        env: w.env_id,
        kind,
      }),
      caPem: o.ca.certPem,
      env: egressPlaceholders(o.masterKey, w.env_id, kind, stored),
    };
  }

  /** 起一台服务端电脑（docker / k8s）：先作废上次开机的钥匙，再带一串只认这台、这次开机的码起执行器 */
  async function startServer(w: Waiting, kind: ServerComputerKind) {
    if (!provider) return;
    try {
      const code = serverComputerCode(o.masterKey, {
        workspaceId: w.workspace_id,
        ownerUserId: w.owner_user_id,
        envId: w.env_id,
      });
      const eg = await egressFor(w, kind);
      const ref = await provider.ensure(
        w.env_id,
        { kind, ...s.spec[kind] },
        {
          gatewayUrl: s.gatewayUrl,
          code,
          life: crypto.randomUUID(),
          egress: { address: s.egressAddress, ...eg },
        },
      );
      // the executor may already be online: only the name is written here
      await mark(w.env_id, null, ref);
    } catch (e) {
      await mark(w.env_id, 'suspended', null, false, true).catch(() => undefined);
      o.onError?.(e);
    }
  }

  /** 在团队执行器上起一台电脑（AC8c）；首次起失败时清掉未建盘的绑定，已建过盘的保留 */
  async function startRunner(w: RunnerWaiting, kind: ServerComputerKind) {
    if (!runners) return;
    try {
      const code = serverComputerCode(o.masterKey, {
        workspaceId: w.workspace_id,
        ownerUserId: w.owner_user_id,
        envId: w.env_id,
      });
      const eg = await egressFor(w, kind);
      const res = await runners.ensureOn(
        w.runner_id,
        w.env_id,
        { kind, ...s.spec[kind] },
        { code, life: crypto.randomUUID(), egress: eg },
      );
      await mark(w.env_id, null, res.ref, false, false, res.isolation);
    } catch (e) {
      await mark(w.env_id, 'suspended', null, !w.had_ref, true).catch(() => undefined);
      o.onError?.(e);
    }
  }

  async function suspendOne(r: {
    provider?: string;
    runner_id?: string | null;
    provider_ref?: string | null;
  }) {
    const ref = r.provider_ref;
    if (!ref) return;
    if (r.provider === 'runner') {
      if (r.runner_id)
        await runners?.suspend(r.runner_id, ref).catch((e: unknown) => o.onError?.(e));
    } else await provider?.suspend(ref).catch((e: unknown) => o.onError?.(e));
  }

  async function sweep() {
    // 到点回收的标成移除，连同之前移除的一起删掉容器和磁盘
    const k = s.keepDays;
    for (const r of await q<{ env_id: string }>(
      'select * from sys_computers_expired($1, $2, $3, $4)',
      [k.personal, k.task, k.scratch, k.verify],
    ))
      await mark(r.env_id, 'removed', null, false, true);
    for (const r of await q<{
      env_id: string;
      provider: string;
      runner_id: string | null;
      provider_ref: string;
      runner_gone: boolean;
    }>('select * from sys_computers_to_destroy()')) {
      if (r.runner_gone) {
        await mark(r.env_id, null, null, true);
        continue;
      }
      try {
        if (r.provider === 'runner') {
          if (!runners || !r.runner_id) continue;
          await runners.destroy(r.runner_id, r.provider_ref);
        } else {
          if (!provider) continue;
          await provider.destroy(r.provider_ref);
        }
        await mark(r.env_id, null, null, true);
      } catch (e) {
        o.onError?.(e);
      }
    }
    // 个人电脑快到回收的时候告诉主人一次（再用一次就重新算）
    if (s.noticeDays > 0)
      for (const r of await q<{
        workspace_id: string;
        env_id: string;
        owner_user_id: string;
        last_active_at: Date;
      }>('select * from sys_computers_expiring($1, $2)', [k.personal, s.noticeDays])) {
        const on = new Date(r.last_active_at.getTime() + k.personal * 86_400_000);
        await withWorkspaceTx(
          db,
          { userId: r.owner_user_id, workspaceId: r.workspace_id },
          (tx, ctx) =>
            notify(tx, ctx, r.owner_user_id, {
              eventType: 'computer_expiring',
              dedupeKey: `computer_expiring:${r.env_id}:${r.last_active_at.getTime()}`,
              title: tr('computer.expiring_title'),
              body: tr('computer.expiring_body', { date: on.toISOString().slice(0, 10) }),
              refType: 'computer',
              refId: r.env_id,
            }),
        );
      }
    // 没人占着、空闲过了时长的休眠：删掉容器、留下磁盘
    for (const kind of ['personal', 'task', 'scratch'] as const)
      for (const r of await q<{
        env_id: string;
        provider: string;
        runner_id: string | null;
        provider_ref: string | null;
      }>('select * from sys_computers_idle($1, $2)', [kind, Math.round(s.idleMs[kind] / 1000)])) {
        await mark(r.env_id, 'suspended', null, false, true);
        await suspendOne(r);
      }
    // 有人占着、执行器却一直没连上：重新起
    for (const r of await q<Waiting>('select * from sys_computers_lost($1)', [
      Math.round(s.lostMs / 1000),
    ])) {
      if (r.provider === 'runner') {
        if (!runners || !r.runner_id || !r.provider_ref) continue;
        await mark(r.env_id, 'starting', null, false, true);
        await suspendOne(r);
        await startRunner(
          { ...r, runner_id: r.runner_id, provider_ref: r.provider_ref, had_ref: true },
          kindOf(r.env_key),
        );
      } else if (provider) {
        await mark(r.env_id, 'starting', null, false, true);
        await suspendOne({ ...r, provider: r.provider ?? 'docker' });
        await startServer(r, kindOf(r.env_key));
      }
    }
  }

  /** 槽位空着就按排队先后起 */
  async function admit() {
    if (runners)
      for (const kind of RUNNER_KINDS)
        for (;;) {
          const [w] = await q<RunnerWaiting>(
            'select * from sys_runner_computer_take_slot($1, $2)',
            [kind, s.runnerMemoryMax],
          );
          if (!w) break;
          await startRunner(w, kind);
        }
    if (provider)
      for (const kind of KINDS)
        for (;;) {
          const [w] = await q<Waiting>('select * from sys_computer_take_slot($1, $2)', [
            kind,
            s.slots[kind],
          ]);
          if (!w) break;
          await startServer(w, kind);
        }
  }

  let chain: Promise<void> = Promise.resolve();
  let lastSweep = 0;
  const tick = () =>
    (chain = chain.then(async () => {
      try {
        if (Date.now() - lastSweep >= s.sweepMs) {
          lastSweep = Date.now();
          await sweep();
        }
        await admit();
      } catch (e) {
        o.onError?.(e);
      }
    }));
  const timer = setInterval(() => void tick(), Math.min(s.sweepMs, 5_000));
  const notes = notifications(db);
  void notes.on(COMPUTER_WANTED, () => void tick()).catch((e: unknown) => o.onError?.(e));
  return {
    tick: async () => {
      lastSweep = 0;
      await tick();
    },
    async stop() {
      clearInterval(timer);
      await notes.close();
      await chain;
    },
  };
}

const kindOf = (envKey: string) => envKey.split(':')[0] as ServerComputerKind;
