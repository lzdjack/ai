// 服务端电脑里面长什么样（docs/06 §16.8、§16.14）：各提供方（docker、k8s）共用。镜像沿用代码沙箱的镜像
// （infra/sandbox），开发时执行器以源码跑（仓库只读挂进 /opt/cloudcraft，Node 直接剥类型）；工作目录、HOME、执行器
// 自己的钥匙和账本各在一块盘上；执行器以 root 跑，命令一律以普通用户（1000）跑。出网（AC4d-3）：电脑只连得到它的
// 中继（infra/sandbox/egress-relay.mjs），网关和出口代理都经中继到；命令的 HTTP(S)_PROXY 指向中继，只认出口代理的 CA。
import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import type { ComputerIsolation } from '@cloudcraft/core-protocol';
import type { EnvConnect } from './env-provider.ts';

const run = promisify(execFile);

export const EXECUTOR = '/opt/cloudcraft';
export const SYS_DIR = '/var/lib/cc-computer';
export const ROOT = '/work';
export const HOME = '/home/work';
export const RUN_AS = '1000:1000';
/** 电脑里看到的中继的名字；8080 到网关，3128 到出口代理 */
export const RELAY = 'cc-relay';
export const CA_FILE = '/tmp/cc-egress-ca.pem';
/** 执行器以 root 跑，只留这些：切换到普通用户跑命令、替它把写下的东西改成它的、停掉命令 */
export const EXECUTOR_CAPS = ['CHOWN', 'DAC_OVERRIDE', 'FOWNER', 'KILL', 'SETUID', 'SETGID'];
/** 能找到某台电脑留下的东西（容器、卷、k8s 对象）的标签 */
export const COMPUTER_LABEL = 'cloudcraft.computer';

/** 提供方那边怎么叫这台电脑 */
export const refOf = (envId: string) => `cc-env-${envId}`;

/** 代码沙箱镜像的目录（Dockerfile、中继脚本） */
export const sandboxDir = (executorDir: string) => path.join(executorDir, 'infra', 'sandbox');

export async function docker(args: string[]): Promise<string> {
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

/** 本机 Docker 里的代码沙箱镜像：标签是 Dockerfile 的摘要，没有就现建（开发时；正式部署由镜像仓库给） */
export function localSandboxImage(executorDir: string): {
  image: string;
  ready: () => Promise<void>;
} {
  const context = sandboxDir(executorDir);
  const image = `cloudcraft/sandbox:${crypto
    .createHash('sha256')
    .update(fs.readFileSync(path.join(context, 'Dockerfile')))
    .digest('hex')
    .slice(0, 12)}`;
  let built: Promise<void> | null = null;
  const ready = () =>
    (built ??= docker(['image', 'inspect', image]).then(
      () => undefined,
      () => docker(['build', '-q', '-t', image, context]).then(() => undefined),
    )).catch((e: unknown) => {
      built = null;
      throw e;
    });
  return { image, ready };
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

/** 电脑里执行器的环境：经中继连网关、这次开机的码、各目录、跑命令的用户、命令的出网设置 */
export function executorEnv(
  connect: EnvConnect,
  isolation: ComputerIsolation,
): Record<string, string> {
  return {
    CC_COMPUTER_SERVER: `http://${RELAY}:8080`,
    CC_COMPUTER_CODE: connect.code,
    CC_COMPUTER_LIFE: connect.life,
    CC_COMPUTER_DIR: SYS_DIR,
    CC_COMPUTER_ROOT: ROOT,
    CC_COMPUTER_HOME: HOME,
    CC_COMPUTER_RUN_AS: RUN_AS,
    CC_COMPUTER_ISOLATION: isolation,
    CC_COMPUTER_RUN_ENV: JSON.stringify(runEnv(connect.egress.env)),
    CC_COMPUTER_CA_PEM: connect.egress.caPem,
    CC_COMPUTER_CA_FILE: CA_FILE,
  };
}

/** 中继的转发：8080 → 网关，3128 → 出口代理 */
export function relayForwards(connect: EnvConnect): string {
  const g = new URL(connect.gatewayUrl);
  const port = g.port || (g.protocol === 'https:' ? '443' : '80');
  return `8080=${g.hostname}:${port},3128=${connect.egress.address}`;
}

/** 执行器的入口（相对执行器目录） */
export const EXECUTOR_MAIN = `${EXECUTOR}/apps/bot-executor/src/computer/main.ts`;
