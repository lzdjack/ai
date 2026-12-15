// `docker` 提供方（docs/06 §16.8、§16.14，AC5-2）：一台服务端电脑 = 一个容器 + 三个卷。容器每次醒来都新建：根文件
// 系统只读，工作目录（/work）、HOME（/home/work）在磁盘卷上，执行器的钥匙和账本在它自己的卷上（只有 root 读写）；
// 休眠就是删掉容器、留下卷。执行器以 root 跑、只留切换用户和改文件属主的能力，命令一律以普通用户（1000）跑。
// 开发时执行器以源码跑：仓库只读挂进 /opt/cloudcraft，Node 直接剥类型。镜像沿用代码沙箱的镜像（infra/sandbox）。
// 出网（AC4d-3）：电脑只在自己的 --internal 网络里，那里只有它的中继（infra/sandbox/egress-relay.mjs）：网关和出口
// 代理都经中继到；命令的 HTTP(S)_PROXY 指向中继，只认出口代理的 CA。
import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import type { EnvCapabilities, EnvProvider } from './env-provider.ts';

const run = promisify(execFile);

const EXECUTOR = '/opt/cloudcraft';
const SYS_DIR = '/var/lib/cc-computer';
const ROOT = '/work';
const HOME = '/home/work';
const RUN_AS = '1000:1000';
/** 电脑里看到的中继的名字和端口 */
const RELAY = 'cc-relay';
const CA_FILE = '/tmp/cc-egress-ca.pem';
/** 能找到某台电脑留下的东西（容器、卷）的标签 */
export const COMPUTER_LABEL = 'cloudcraft.computer';

export interface DockerProviderSettings {
  runtime: 'runsc' | 'runc';
  /** 仓库根：执行器源码只读挂进电脑，代码沙箱镜像的 Dockerfile 在它的 infra/sandbox 下 */
  executorDir: string;
}

async function docker(args: string[]): Promise<string> {
  try {
    const r = await run('docker', args, { maxBuffer: 4 * 1024 * 1024 });
    return r.stdout.trim();
  } catch (e) {
    const err = e as { stderr?: string; message: string };
    throw new Error(`docker ${args[0]} failed: ${(err.stderr ?? err.message).trim()}`, {
      cause: e,
    });
  }
}

/** 电脑里每个命令的出网设置：都经中继到出口代理，只认它的 CA；网关不走代理 */
function runEnv(placeholders: Record<string, string>): Record<string, string> {
  const proxy = `http://${RELAY}:3128`;
  return {
    ...placeholders,
    HTTP_PROXY: proxy,
    HTTPS_PROXY: proxy,
    http_proxy: proxy,
    https_proxy: proxy,
    NO_PROXY: RELAY,
    no_proxy: RELAY,
    SSL_CERT_FILE: CA_FILE,
    NODE_EXTRA_CA_CERTS: CA_FILE,
    CURL_CA_BUNDLE: CA_FILE,
    REQUESTS_CA_BUNDLE: CA_FILE,
    GIT_SSL_CAINFO: CA_FILE,
    NPM_CONFIG_CAFILE: CA_FILE,
    PIP_CERT: CA_FILE,
  };
}

const relayOf = (ref: string) => `${ref}-relay`;
const netOf = (ref: string) => `${ref}-net`;

const volumes = (ref: string) => ({
  disk: `${ref}-disk`,
  home: `${ref}-home`,
  sys: `${ref}-sys`,
});

export function dockerProvider(s: DockerProviderSettings): EnvProvider {
  const context = path.join(s.executorDir, 'infra', 'sandbox');
  const image = `cloudcraft/sandbox:${crypto
    .createHash('sha256')
    .update(fs.readFileSync(path.join(context, 'Dockerfile')))
    .digest('hex')
    .slice(0, 12)}`;
  let imageReady: Promise<void> | null = null;
  const ensureImage = () =>
    (imageReady ??= docker(['image', 'inspect', image]).then(
      () => undefined,
      () => docker(['build', '-q', '-t', image, context]).then(() => undefined),
    )).catch((e: unknown) => {
      imageReady = null;
      throw e;
    });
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
      const ref = `cc-env-${envId}`;
      if ((await status(ref)) === 'running' && (await status(relayOf(ref))) === 'running')
        return ref;
      await ensureImage();
      // a container that stopped (its executor ended) goes, and its relay and network; the volumes stay
      await down(ref);
      const label = `${COMPUTER_LABEL}=${envId}`;
      await docker(['network', 'create', '--internal', '--label', label, netOf(ref)]);
      const gateway = new URL(connect.gatewayUrl);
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
        `--volume=${path.join(context, 'egress-relay.mjs')}:/relay.mjs:ro`,
        '--env',
        `RELAY_GATEWAY=${gateway.hostname}:${gateway.port || (gateway.protocol === 'https:' ? 443 : 80)}`,
        '--env',
        `RELAY_EGRESS=${connect.egress.address}`,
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
      const env: Record<string, string> = {
        CC_COMPUTER_SERVER: `http://${RELAY}:8080`,
        CC_COMPUTER_CODE: connect.code,
        CC_COMPUTER_LIFE: connect.life,
        CC_COMPUTER_DIR: SYS_DIR,
        CC_COMPUTER_ROOT: ROOT,
        CC_COMPUTER_HOME: HOME,
        CC_COMPUTER_RUN_AS: RUN_AS,
        CC_COMPUTER_ISOLATION: caps.isolation,
        CC_COMPUTER_RUN_ENV: JSON.stringify(runEnv(connect.egress.env)),
        CC_COMPUTER_CA_PEM: connect.egress.caPem,
        CC_COMPUTER_CA_FILE: CA_FILE,
      };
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
        ...['CHOWN', 'DAC_OVERRIDE', 'FOWNER', 'KILL', 'SETUID', 'SETGID'].map(
          (c) => `--cap-add=${c}`,
        ),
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
        `${EXECUTOR}/apps/bot-executor/src/computer/main.ts`,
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
