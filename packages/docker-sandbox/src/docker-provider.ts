// `docker` 提供方（docs/06 §16.8、§16.14，AC5-2、AC8c）：一台电脑 = 一个容器 + 三个卷，服务端和团队执行器共用。
// 容器每次醒来都新建：根文件系统只读，工作目录、HOME 在磁盘卷上，执行器的钥匙和账本在它自己的卷上（只有 root 读写）；
// 休眠就是删掉容器、留下卷。电脑里面的样子（镜像、目录、执行器的环境）见 computer-inside.ts。出网（AC4d-3）：电脑只在
// 自己的 --internal 网络里，那里只有它的中继。中继怎么连到只听本机的网关和出口代理：Docker Desktop 上经
// host.docker.internal；Linux 原生 Docker 连不到宿主机的本机地址，每台电脑一个只有本进程用户进得去的目录，里面两个
// Unix 套接字分别转到网关和出口代理，目录只挂进中继，中继只在电脑的内部网络里、以本进程自己的用户跑。
import fs from 'node:fs';
import type { ComputerIsolation } from '@cloudcraft/core-protocol';
import { hostSockets, type HostSockets } from '@cloudcraft/egress-net';
import {
  COMPUTER_LABEL,
  EXECUTOR,
  EXECUTOR_CAPS,
  EXECUTOR_MAIN,
  HOME,
  RELAY,
  ROOT,
  SYS_DIR,
  executorEnv,
  localSandboxImage,
  refOf,
  relayForwards,
  sandboxDir,
} from './computer-inside.ts';
import type { EnvCapabilities, EnvConnect, EnvProvider, EnvSpec } from './env-provider.ts';
import { LOCKED_DOWN, containerUser, docker, egressRelayArgs, nativeLinuxDocker } from './index.ts';

export interface DockerProviderSettings {
  /** auto（默认）照这台机器有什么定，见 dockerRuntime；填了哪个就用哪个 */
  runtime: DockerRuntime | 'auto';
  /** 仓库根或执行器包目录：执行器源码只读挂进电脑，代码沙箱镜像的 Dockerfile 在它的 infra/sandbox 下 */
  executorDir: string;
  /** 额外加在容器、中继、网络上的标签（不加在卷上），团队执行器用来在重启和退出时清掉自己上次留下的容器 */
  labels?: Record<string, string>;
  /**
   * 只有这个实例自己起的中继才算有效（团队执行器的本机桥接端口每次重启都会换，不能复用上次进程留下的容器）
   */
  requireOwnRelay?: boolean;
}

const relayOf = (ref: string) => `${ref}-relay`;
const netOf = (ref: string) => `${ref}-net`;
/** Linux 原生 Docker：中继里看到套接字目录的位置、两个套接字的名字 */
const HOST_DIR = '/run/cc-host';
const GATEWAY_SOCK = 'gateway.sock';
const EGRESS_SOCK = 'egress.sock';

/** 中继连得到的「宿主机」在跑提供方的这台机器上就是本机 */
const onHost = (host: string) => (host === 'host.docker.internal' ? '127.0.0.1' : host);

function hostPort(address: string): { host: string; port: number } {
  const i = address.lastIndexOf(':');
  return { host: onHost(address.slice(0, i)), port: Number(address.slice(i + 1)) };
}

const volumes = (ref: string) => ({
  disk: `${ref}-disk`,
  home: `${ref}-home`,
  sys: `${ref}-sys`,
});

export type DockerRuntime = 'kata' | 'runsc' | 'runc';

/** Docker 运行时对应的隔离程度：kata 每台电脑一个 microVM，runsc 是 gVisor，runc 只是容器 */
export const dockerIsolation = (runtime: DockerRuntime): ComputerIsolation =>
  runtime === 'kata' ? 'microvm' : runtime === 'runsc' ? 'gvisor' : 'container';

/**
 * 电脑用哪个运行时：auto 照这台机器有什么定，部署的人不用自己判断（06 §16.14）。有 KVM、Docker 登记了 kata 就用
 * kata（microVM），否则登记了 runsc 用 gVisor；都没有就说清楚，不自动退到 runc（runc 要管理员自己配）。填了哪个就查
 * Docker 上有没有那个。查成了记住，没查成（Docker 还没起来）下次再查
 */
export function dockerRuntime(
  want: DockerProviderSettings['runtime'],
): () => Promise<DockerRuntime> {
  let picked: Promise<DockerRuntime> | undefined;
  return () =>
    (picked ??= docker(['info', '--format', '{{json .Runtimes}}'])
      .then((json) => {
        const has = JSON.parse(json) as Record<string, unknown>;
        if (want === 'auto') {
          if ('kata' in has && fs.existsSync('/dev/kvm')) return 'kata';
          if ('runsc' in has) return 'runsc';
          throw new Error(
            'Docker has neither Kata Containers (with KVM) nor gVisor: install one and register it as "kata" or "runsc", or set CC_COMPUTER_DOCKER_RUNTIME=runc (members are weakly isolated from each other)',
          );
        }
        if (!(want in has))
          throw new Error(
            `Docker has no "${want}" runtime: install ${want === 'kata' ? 'Kata Containers' : 'gVisor'} and register it as "${want}", or set CC_COMPUTER_DOCKER_RUNTIME=runc (local development only)`,
          );
        return want;
      })
      .catch((e: unknown) => {
        picked = undefined;
        throw e;
      }));
}

/** 删掉带指定标签的电脑容器、中继和内部网络，留下磁盘卷（团队执行器启动或退出时清理用） */
export async function stopLabeledComputers(labelKey: string, labelValue: string): Promise<number> {
  const filter = `label=${labelKey}=${labelValue}`;
  const containers = (await docker(['ps', '-aq', '--filter', filter]).catch(() => ''))
    .split('\n')
    .filter(Boolean);
  if (containers.length) await docker(['rm', '-f', ...containers]).catch(() => undefined);
  const nets = (await docker(['network', 'ls', '-q', '--filter', filter]).catch(() => ''))
    .split('\n')
    .filter(Boolean);
  if (nets.length) await docker(['network', 'rm', ...nets]).catch(() => undefined);
  return containers.length;
}

export function dockerProvider(s: DockerProviderSettings): EnvProvider {
  const { image, ready: ensureImage } = localSandboxImage(s.executorDir);
  const runtime = dockerRuntime(s.runtime);
  // auto 时开第一台电脑、查出用哪个运行时以后才是实际的隔离程度
  const caps: EnvCapabilities = {
    isolation: s.runtime === 'auto' ? 'container' : dockerIsolation(s.runtime),
    suspend: 'disk',
  };
  const extraLabels = Object.entries(s.labels ?? {}).flatMap(([k, v]) => ['--label', `${k}=${v}`]);

  async function status(ref: string): Promise<'running' | 'stopped' | 'missing'> {
    try {
      return (await docker(['inspect', '-f', '{{.State.Running}}', ref])) === 'true'
        ? 'running'
        : 'stopped';
    } catch {
      return 'missing';
    }
  }

  /** 删掉容器并等它真没了：`--rm` 的自动删除和这里的删除会撞上，撞上时 docker 先报错、过一会儿才删完 */
  async function gone(ref: string) {
    await docker(['rm', '-f', ref]).catch(() => undefined);
    for (let i = 0; i < 100 && (await status(ref)) !== 'missing'; i++)
      await new Promise((r) => setTimeout(r, 200));
  }

  /** 这个进程里起过、中继还指着它的电脑 */
  const owned = new Set<string>();

  /** 电脑、它的中继和网络都删掉（卷留着） */
  async function down(ref: string) {
    owned.delete(ref);
    await gone(ref);
    await gone(relayOf(ref));
    await docker(['network', 'rm', netOf(ref)]).catch(() => undefined);
    const sockets = hostDirs.get(ref);
    hostDirs.delete(ref);
    await sockets?.close();
  }

  /** Linux 原生 Docker 上每台在跑的电脑的套接字目录：进程重启后没了，电脑要重新开机 */
  const hostDirs = new Map<string, HostSockets>();
  let host: { native: boolean; user: string } | undefined;
  const hostMode = () => {
    if (host) return host;
    const native = nativeLinuxDocker();
    return (host = { native, user: containerUser(native) });
  };

  /** 中继怎么连网关和出口代理、它在哪个网络上 */
  async function relayLink(ref: string, connect: EnvConnect, native: boolean) {
    if (!native)
      return {
        args: ['--network=bridge', '--add-host=host.docker.internal:host-gateway'],
        forwards: relayForwards(connect),
        joinLater: true,
      };
    const g = new URL(connect.gatewayUrl);
    const sockets = await hostSockets('cc-computer-', {
      [GATEWAY_SOCK]: {
        host: onHost(g.hostname),
        port: Number(g.port || (g.protocol === 'https:' ? 443 : 80)),
      },
      [EGRESS_SOCK]: hostPort(connect.egress.address),
    });
    hostDirs.set(ref, sockets);
    return {
      // 不连默认网桥：中继只在电脑的内部网络里，出去只靠挂进来的套接字
      args: [
        `--network=${netOf(ref)}`,
        `--network-alias=${RELAY}`,
        `--volume=${sockets.dir}:${HOST_DIR}:ro`,
      ],
      forwards: `8080=unix:${HOST_DIR}/${GATEWAY_SOCK},3128=unix:${HOST_DIR}/${EGRESS_SOCK}`,
      joinLater: false,
    };
  }

  return {
    name: 'docker',
    capabilities: () => caps,
    status,
    async ensure(envId, spec, connect) {
      const ref = refOf(envId);
      const { native, user } = hostMode();
      if (
        (await status(ref)) === 'running' &&
        (await status(relayOf(ref))) === 'running' &&
        (!native || hostDirs.has(ref)) &&
        (!s.requireOwnRelay || owned.has(ref))
      )
        return ref;
      // 运行时 Docker 上没有就说清楚，不让电脑一直停在启动中（Docker Desktop 只有 runc）
      const rt = await runtime();
      caps.isolation = dockerIsolation(rt);
      await ensureImage();
      // a container that stopped (its executor ended) goes, and its relay and network; the volumes stay
      await down(ref);
      try {
        await up(ref, envId, spec, connect, native, user, rt);
        owned.add(ref);
      } catch (e) {
        // half started (the relay is up, the computer is not): nothing of it stays behind
        await down(ref);
        throw e;
      }
      return ref;
    },
    async suspend(ref) {
      await down(ref);
    },
    async destroy(ref) {
      await down(ref);
      await docker(['volume', 'rm', '-f', ...Object.values(volumes(ref))]);
    },
  };

  /** 网络、中继、卷和电脑本身 */
  async function up(
    ref: string,
    envId: string,
    spec: EnvSpec,
    connect: EnvConnect,
    native: boolean,
    user: string,
    rt: DockerRuntime,
  ) {
    const label = `${COMPUTER_LABEL}=${envId}`;
    await docker(['network', 'create', '--internal', '--label', label, ...extraLabels, netOf(ref)]);
    const link = await relayLink(ref, connect, native);
    await docker(
      egressRelayArgs({
        name: relayOf(ref),
        contextDir: sandboxDir(s.executorDir),
        image,
        user,
        forwards: link.forwards,
        token: connect.egress.token,
        place: [...link.args, '--label', label, ...extraLabels],
      }),
    );
    if (link.joinLater)
      await docker(['network', 'connect', '--alias', RELAY, netOf(ref), relayOf(ref)]);
    // 中继的地址直接写进电脑的 hosts：Docker 自带的域名解析在容器的网络命名空间里，kata 的 microVM 有自己的
    // 网络栈、连不到它，查不到中继的名字
    const relayIp = await docker([
      'inspect',
      '-f',
      `{{(index .NetworkSettings.Networks "${netOf(ref)}").IPAddress}}`,
      relayOf(ref),
    ]);
    const v = volumes(ref);
    for (const name of Object.values(v))
      await docker(['volume', 'create', '--label', `${COMPUTER_LABEL}=${envId}`, name]);
    const env = executorEnv(connect, dockerIsolation(rt));
    await docker([
      'run',
      '-d',
      '--rm',
      '--init',
      '--name',
      ref,
      `--runtime=${rt}`,
      '--label',
      label,
      ...extraLabels,
      `--network=${netOf(ref)}`,
      `--add-host=${RELAY}:${relayIp}`,
      '--user=0:0',
      ...LOCKED_DOWN,
      // the executor switches to the ordinary user for every run, owns what it writes for that user and
      // stops runs; nothing else
      ...EXECUTOR_CAPS.map((c) => `--cap-add=${c}`),
      '--tmpfs=/tmp:rw,exec,mode=1777,size=1g',
      `--memory=${spec.memoryMb}m`,
      `--memory-swap=${spec.memoryMb}m`,
      `--cpus=${spec.cpus}`,
      '--pids-limit=1024',
      `--volume=${v.disk}:${ROOT}`,
      `--volume=${v.home}:${HOME}`,
      `--volume=${v.sys}:${SYS_DIR}`,
      `--volume=${s.executorDir}:${EXECUTOR}:ro`,
      ...Object.entries(env).flatMap(([k, val]) => ['--env', `${k}=${val}`]),
      `--workdir=${ROOT}`,
      image,
      'node',
      EXECUTOR_MAIN,
    ]);
  }
}
