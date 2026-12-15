// `docker` 提供方（docs/06 §16.8、§16.14，AC5-2）：一台服务端电脑 = 一个容器 + 三个卷。容器每次醒来都新建：根文件
// 系统只读，工作目录、HOME 在磁盘卷上，执行器的钥匙和账本在它自己的卷上（只有 root 读写）；休眠就是删掉容器、留下卷。
// 电脑里面的样子（镜像、目录、执行器的环境）各提供方共用，见 computer-inside.ts。出网（AC4d-3）：电脑只在自己的
// --internal 网络里，那里只有它的中继。
import path from 'node:path';
import {
  COMPUTER_LABEL,
  EXECUTOR,
  EXECUTOR_CAPS,
  EXECUTOR_MAIN,
  HOME,
  RELAY,
  ROOT,
  SYS_DIR,
  docker,
  executorEnv,
  localSandboxImage,
  refOf,
  relayForwards,
  sandboxDir,
} from './computer-inside.ts';
import type { EnvCapabilities, EnvProvider } from './env-provider.ts';

export interface DockerProviderSettings {
  runtime: 'runsc' | 'runc';
  /** 仓库根：执行器源码只读挂进电脑，代码沙箱镜像的 Dockerfile 在它的 infra/sandbox 下 */
  executorDir: string;
}

const relayOf = (ref: string) => `${ref}-relay`;
const netOf = (ref: string) => `${ref}-net`;

const volumes = (ref: string) => ({
  disk: `${ref}-disk`,
  home: `${ref}-home`,
  sys: `${ref}-sys`,
});

export function dockerProvider(s: DockerProviderSettings): EnvProvider {
  const { image, ready: ensureImage } = localSandboxImage(s.executorDir);
  const caps: EnvCapabilities = {
    isolation: s.runtime === 'runsc' ? 'gvisor' : 'container',
    suspend: 'disk',
  };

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

  /** 电脑、它的中继和网络都删掉（卷留着） */
  async function down(ref: string) {
    await gone(ref);
    await gone(relayOf(ref));
    await docker(['network', 'rm', netOf(ref)]).catch(() => undefined);
  }

  return {
    name: 'docker',
    capabilities: () => caps,
    status,
    async ensure(envId, spec, connect) {
      const ref = refOf(envId);
      if ((await status(ref)) === 'running' && (await status(relayOf(ref))) === 'running')
        return ref;
      await ensureImage();
      // a container that stopped (its executor ended) goes, and its relay and network; the volumes stay
      await down(ref);
      const label = `${COMPUTER_LABEL}=${envId}`;
      await docker(['network', 'create', '--internal', '--label', label, netOf(ref)]);
      await docker([
        'run',
        '-d',
        '--rm',
        '--init',
        '--name',
        relayOf(ref),
        '--network=bridge',
        '--add-host=host.docker.internal:host-gateway',
        '--label',
        label,
        '--user=1000:1000',
        '--cap-drop=ALL',
        '--security-opt=no-new-privileges',
        '--read-only',
        '--memory=128m',
        '--pids-limit=128',
        `--volume=${path.join(sandboxDir(s.executorDir), 'egress-relay.mjs')}:/relay.mjs:ro`,
        '--env',
        `RELAY_FORWARDS=${relayForwards(connect)}`,
        '--env',
        `RELAY_TOKEN=${connect.egress.token}`,
        image,
        'node',
        '/relay.mjs',
      ]);
      await docker(['network', 'connect', '--alias', RELAY, netOf(ref), relayOf(ref)]);
      const v = volumes(ref);
      for (const name of Object.values(v))
        await docker(['volume', 'create', '--label', `${COMPUTER_LABEL}=${envId}`, name]);
      const env = executorEnv(connect, caps.isolation);
      await docker([
        'run',
        '-d',
        '--rm',
        '--init',
        '--name',
        ref,
        `--runtime=${s.runtime}`,
        '--label',
        label,
        `--network=${netOf(ref)}`,
        '--user=0:0',
        '--cap-drop=ALL',
        // the executor switches to the ordinary user for every run, owns what it writes for that user and
        // stops runs; nothing else
        ...EXECUTOR_CAPS.map((c) => `--cap-add=${c}`),
        '--security-opt=no-new-privileges',
        '--read-only',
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
}
