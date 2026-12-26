// Bot executor process (docs/06 §1.2, §5.3a): `pnpm runner`. Enrolls once with a one-time token,
// then heartbeats cc-app, takes sandbox steps and writes back. No database access, no release
// credentials. Configured from its own environment, not the server's .env.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { removeOrSay } from '@cloudcraft/kernel-git/files';
import {
  EVIDENCE_TYPES,
  KERNEL_GIT,
  KERNEL_LOCAL,
  KERNEL_LOGS,
  STEP_LOG_NAME,
  type StepAssignment,
  type UploadEvidenceRequest,
} from '@cloudcraft/core-protocol';
import { kernelGit } from '@cloudcraft/kernel-git';
import { codeCache, keptCode } from '@cloudcraft/kernel-git/search';
import { allowedFolders, answerLocalCall, localFolders } from '@cloudcraft/kernel-git/local';
import { Type, type Static } from 'typebox';
import Value from 'typebox/value';
import { startRunnerLoop, type StepHandler } from './runner/loop.ts';
import { runnerComputers, type RunnerComputers } from './runner/computers.ts';
import { gitAuthSource } from './runner/credentials.ts';
import { hostInfo, memoryUsed } from './runner/host.ts';
import { loadOrEnroll, rotateIdentity } from './runner/identity.ts';
import { logCommand, logRoots, ownFolders } from './runner/log-roots.ts';
import { LOG_WAIT_MS, logReader } from './runner/logs.ts';
import { defaultComputerSlots, defaultSlots, SlotPool } from './runner/slots.ts';
import { runnerTransport } from './runner/transport.ts';
import { useServerNetwork } from './runner/network.ts';
import { pluginHost } from './runner/plugins.ts';
import { sealedOpener, type SealedOpener } from './runner/sealed.ts';
import { cachesDir, workspaceCaches } from './sandbox/caches.ts';
import { openSandbox } from './sandbox/open.ts';
import { videoEncoder } from './sandbox/encode.ts';
import { playwrightBrowsers } from './sandbox/process.ts';
import type { Sandbox } from './sandbox/sandbox.ts';
import {
  claimWorkRoot,
  OWNER_LABEL,
  ownerText,
  ownOwner,
  RUNNER_LABEL,
  sweepOrphans,
} from './sandbox/orphans.ts';
import { ATLAS_DEFAULTS } from './steps/atlas.ts';
import { envLogin, envSecretOf } from './steps/env-login.ts';
import { commandRelease } from './steps/command-release.ts';
import { pluginCommand } from './steps/plugin-command.ts';
import { prepareStep } from './steps/prepare.ts';
import { releaseBuild } from './steps/release-build.ts';
import { replayStep } from './steps/replay.ts';
import { packLog } from './steps/step-log.ts';
import { depUpgrade, npmRegistry, packagePublish } from './steps/npm-package.ts';
import { allowLocalClones, trustServerCa } from './steps/git.ts';
import { trialBuild } from './steps/trial-build.ts';
import { trialMerge } from './steps/trial-merge.ts';
import { Workspaces } from './steps/workspace.ts';

const Env = Type.Object({
  CC_RUNNER_SERVER: Type.String({ pattern: '^https?://', default: 'http://127.0.0.1:4100' }),
  /**
   * the server's certificate, when the machine does not already trust its issuer (a company's own CA);
   * PEM, one or more certificates
   */
  CC_RUNNER_CA_FILE: Type.Optional(Type.String()),
  CC_DATA_DIR: Type.String({ default: path.join(os.homedir(), '.cloudcraft-dev') }),
  /** where this executor keeps its identity; defaults to <data dir>/runner */
  CC_RUNNER_DIR: Type.Optional(Type.String()),
  CC_RUNNER_ENROLL_TOKEN: Type.Optional(Type.String()),
  CC_RUNNER_GIT_TOKEN: Type.Optional(Type.String()),
  /** the team's npm registry for bundle packages (04 §5); unset: package_publish fails */
  CC_NPM_REGISTRY: Type.Optional(Type.String({ pattern: '^https?://' })),
  /** its publish token; stays on the host, never in a container */
  CC_NPM_TOKEN: Type.Optional(Type.String()),
  /**
   * slots (06 §5.3a): rounds fixed at once, and how many browsers, builds and video encodes may run at
   * the same time; unset ones follow the machine's size (runner/slots.ts)
   */
  CC_RUNNER_SLOTS: Type.Optional(Type.Integer({ minimum: 1, maximum: 32 })),
  CC_RUNNER_BROWSER_SLOTS: Type.Optional(Type.Integer({ minimum: 1, maximum: 16 })),
  CC_RUNNER_BUILD_SLOTS: Type.Optional(Type.Integer({ minimum: 1, maximum: 16 })),
  CC_RUNNER_TRANSCODE_SLOTS: Type.Optional(Type.Integer({ minimum: 1, maximum: 16 })),
  /** share of memory in use above which no new round is taken (where the system tells it) */
  CC_RUNNER_MEMORY_PAUSE: Type.Number({ exclusiveMinimum: 0, maximum: 1, default: 0.85 }),
  /** 查一次日志最多读多少 MB（06 §16.23.1 第 13 条）；到了就停，返回已经找到的 */
  CC_RUNNER_LOG_MAX_MB: Type.Integer({ minimum: 64, maximum: 4096, default: 512 }),
  /**
   * 团队执行器开 AI 同事电脑用的 Docker 运行时（06 §16.8 AC8c）：auto 默认优先 KVM+kata，否则 gVisor；
   * 都没有时本机不能开电脑，runc 要显式配置
   */
  CC_COMPUTER_DOCKER_RUNTIME: Type.Union(
    [Type.Literal('auto'), Type.Literal('kata'), Type.Literal('runsc'), Type.Literal('runc')],
    { default: 'auto' },
  ),
  /** 这台执行器同时开几台个人电脑、几台任务工作区；不设按机器核数和内存算默认值 */
  CC_COMPUTER_SLOTS_PERSONAL: Type.Optional(Type.Integer({ minimum: 0, maximum: 32 })),
  CC_COMPUTER_SLOTS_TASK: Type.Optional(Type.Integer({ minimum: 0, maximum: 32 })),
  /**
   * process mode: a browser already on this machine (Chrome, Edge) that browser steps launch instead
   * of a Playwright download (M3j); with its own temporary profile, never the user's
   */
  CC_BROWSER_EXECUTABLE: Type.Optional(Type.String()),
  /** the Repo Atlas of each repository the AI step starts with (06 §5.7 item 4); 0 lines: none */
  CC_ATLAS_MAX_LINES: Type.Integer({ minimum: 0, default: ATLAS_DEFAULTS.maxLines }),
  CC_ATLAS_MAX_TOKENS: Type.Integer({ minimum: 0, default: ATLAS_DEFAULTS.maxTokens }),
  /** commits of a repository whose atlas is kept (06 §3.6) */
  CC_ATLAS_KEEP: Type.Integer({ minimum: 1, default: ATLAS_DEFAULTS.keep }),
  /**
   * process mode: encodes the browser runs' videos (06 §5.2); without it a run keeps replay.json and
   * screenshots. In docker mode the code image brings its own.
   */
  CC_FFMPEG: Type.String({ default: 'ffmpeg' }),
  /**
   * docker: every step in a hardened container (default). process: no Docker, steps run as processes
   * on this machine with a clean environment and their own HOME (06 §5.3 「个人本机 Runner」).
   */
  CC_EXECUTOR_ISOLATION: Type.Union([Type.Literal('docker'), Type.Literal('process')], {
    default: 'docker',
  }),
  /**
   * process mode: also wrap each run in the system's own sandbox, sandbox-exec on macOS and an
   * AppContainer on Windows — the user's keys unreadable, writes in the user's home only to the run's
   * own directories, the network shut unless the phase needs it. Without it a run's network is not
   * fenced at all.
   */
  CC_EXECUTOR_OS_SANDBOX: Type.Boolean({ default: true }),
  /**
   * process mode with sandbox-exec: more files or directories no run may read, comma-separated, on
   * top of the user's keys and logins (~/.ssh, ~/.aws, …), this executor's identity and the dev
   * secrets
   */
  CC_EXECUTOR_DENY_READ: Type.String({ default: '' }),
});
type Env = Static<typeof Env>;

const raw = Object.fromEntries(
  Object.keys(Env.properties).flatMap((k) => (process.env[k] ? [[k, process.env[k]]] : [])),
);
const env = Value.Default(Env, Value.Convert(Env, raw)) as Env;
useServerNetwork({ caFile: env.CC_RUNNER_CA_FILE });
if (!Value.Check(Env, env)) {
  console.error(
    'invalid executor config:',
    [...Value.Errors(Env, env)].map((e) => e.instancePath).join(', '),
  );
  process.exit(1);
}
const dir = env.CC_RUNNER_DIR ?? path.join(env.CC_DATA_DIR, 'runner');
const log = (m: string) => console.log(`[runner] ${m}`);
// the folders picked for this executor on this computer (the desktop client writes them, 本机代码目录)
const localAllowed = () => allowedFolders(dir);
const localRepos = localFolders({ allowed: localAllowed });
// 数据加密: searched here too, on copies in this executor's own folder (06 §16.20.1 第 34 条)
const sealedRepos = { ...kernelGit(), ...keptCode(codeCache(path.join(dir, 'code-cache'))) };
// server logs the AI may look in (06 §16.23.1): only in folders allowed on this computer
const answerLogs = logReader({
  roots: () => logRoots(dir),
  never: ownFolders(dir, env.CC_DATA_DIR),
  maxBytes: env.CC_RUNNER_LOG_MAX_MB * 1024 * 1024,
  waitMs: LOG_WAIT_MS,
});
allowLocalClones(localAllowed);
trustServerCa(env.CC_RUNNER_SERVER, env.CC_RUNNER_CA_FILE);

// unbound (解绑) or no longer recognised: nothing it does would be accepted
let shutdown: (code: number) => void = (code) => process.exit(code);
/** plugin services this executor runs for its workspace (M3t); set once it knows who it is */
let plugins: ReturnType<typeof pluginHost> | null = null;
/** AI 同事电脑托管（AC8c）；启动完沙箱后就绪 */
let computers: RunnerComputers | null = null;
/** opens what is sealed to this executor or to the workspace key (数据加密); set once it knows who it is */
let sealed: SealedOpener | null = null;
const starting = {
  status: 503,
  headers: { 'content-type': 'text/plain' },
  body: Buffer.from('this executor is still starting'),
};
const transport = runnerTransport(env.CC_RUNNER_SERVER, {
  onRefused: (e) => {
    log(`${e.message}: stopping`);
    shutdown(3);
  },
  onEnvCall: async (c) => {
    if (!computers) throw new Error('this executor is still starting');
    return computers.handle(c);
  },
  onPluginCall: async (c) => {
    // 本机代码目录 (M3k): the server reads and merges the picked folders' repositories here
    // 数据加密 (M3r): the core's Git with a sealed token is called here, the token opened here
    if (c.moduleId === KERNEL_LOCAL || c.moduleId === KERNEL_GIT) {
      const opener = sealed;
      if (c.moduleId === KERNEL_GIT && !opener) return starting;
      const a =
        c.moduleId === KERNEL_LOCAL
          ? await answerLocalCall(localRepos, c.path, c.body)
          : await answerLocalCall(
              sealedRepos,
              c.path,
              c.body,
              async (b) => (await opener!.unseal(b.credential ?? {})) as Record<string, unknown>,
            );
      return {
        status: a.status,
        headers: { 'content-type': 'application/json' },
        body: Buffer.from(JSON.stringify(a.body)),
      };
    }
    if (c.moduleId === KERNEL_LOGS) {
      const a = await answerLogs(c.path, c.body);
      return {
        status: a.status,
        headers: { 'content-type': 'application/json' },
        body: Buffer.from(JSON.stringify(a.body)),
      };
    }
    return plugins ? plugins.call(c) : starting;
  },
});
const creds = await loadOrEnroll({
  dir,
  server: env.CC_RUNNER_SERVER,
  transport,
  enrollToken: env.CC_RUNNER_ENROLL_TOKEN,
});
log(`${creds.enrolled ? 'enrolled as' : 'signed in as'} ${creds.runnerId}`);
const opener = sealedOpener({ transport, creds, keyFile: path.join(dir, 'bot_exec.key') });
sealed = opener;

// a previous run of this executor may have died mid-step: its runs and work dirs are stale
// (the server reclaims its leases on its own)
const sandboxesDir = path.join(env.CC_DATA_DIR, 'sandboxes');
const caches = workspaceCaches(env.CC_DATA_DIR, creds.workspaceId);
const workRoot = path.join(sandboxesDir, `runner-${creds.runnerId}`);
const executorDir = path.resolve(import.meta.dirname, '../../..');
const sandboxDir = path.join(executorDir, 'infra', 'sandbox');
// the executor's identity and key, the dev secrets
const denyRead = [
  dir,
  path.join(env.CC_DATA_DIR, '.env'),
  ...env.CC_EXECUTOR_DENY_READ.split(',').flatMap((x) => (x.trim() ? [x.trim()] : [])),
];
// every workspace's caches and every executor's work dirs on this machine: a run reads only its own
const shared = [cachesDir(env.CC_DATA_DIR), sandboxesDir];
let sandbox: Sandbox;
try {
  sandbox = await openSandbox(
    {
      isolation: env.CC_EXECUTOR_ISOLATION,
      osSandbox: env.CC_EXECUTOR_OS_SANDBOX,
      denyRead,
      shared,
      ...(env.CC_BROWSER_EXECUTABLE ? { browserExecutable: env.CC_BROWSER_EXECUTABLE } : {}),
    },
    { sandboxesDir, contextDir: sandboxDir },
  );
} catch (e) {
  console.error((e as Error).message);
  process.exit(1);
}
if (
  sandbox.isolation !== 'container' &&
  !env.CC_BROWSER_EXECUTABLE &&
  !fs.existsSync(playwrightBrowsers())
)
  log(
    'no Playwright browsers on this machine: fixes are not checked on a page until `npx playwright install chromium` or CC_BROWSER_EXECUTABLE',
  );
if (sandbox.weaker) log(`this computer's sandbox does not work here: ${sandbox.weaker}`);
if (sandbox.isolation === 'process')
  log(
    'steps run as processes on this machine without a sandbox: the network is not fenced, and they can read and write what this user can',
  );
log(`isolation: ${sandbox.isolation}`);
const pluginsAt = pluginHost({
  dir: path.join(env.CC_DATA_DIR, 'plugins', creds.runnerId),
  sealed: opener,
  runnerId: creds.runnerId,
  ...(env.CC_NPM_REGISTRY ? { registry: env.CC_NPM_REGISTRY } : {}),
  isolation: sandbox.isolation,
  contextDir: sandboxDir,
  denyRead,
  shared,
  log,
});
plugins = pluginsAt;
const defaultComp = defaultComputerSlots(os.cpus().length, os.totalmem() / 1024 ** 3);
const computersAt = runnerComputers({
  server: env.CC_RUNNER_SERVER,
  creds,
  executorDir,
  stepIsolation: sandbox.isolation,
  runtime: env.CC_COMPUTER_DOCKER_RUNTIME,
  slots: {
    personal: env.CC_COMPUTER_SLOTS_PERSONAL ?? defaultComp.personal,
    task: env.CC_COMPUTER_SLOTS_TASK ?? defaultComp.task,
  },
  log,
});
computers = computersAt;
const computerState = await computersAt.ready();
if (computerState.isolation)
  log(
    `computers: ${computerState.isolation}, slots personal ${computerState.slots.personal}, task ${computerState.slots.task}`,
  );
else if (computerState.unavailable && computerState.unavailable !== 'process_mode')
  log(
    `computers unavailable (${computerState.unavailable}): ${computerState.unavailable_detail ?? ''}`,
  );
const leftoverComputers = await computersAt.cleanupLeftovers();
if (leftoverComputers)
  log(
    `ended ${leftoverComputers} computer container(s) left from a previous life of this executor`,
  );
const leftovers = sandbox.killLabeled(RUNNER_LABEL, creds.runnerId);
shutdown = (code) => {
  sandbox.killLabeled(RUNNER_LABEL, creds.runnerId);
  removeOrSay(workRoot, log);
  void Promise.all([pluginsAt.stop(), computersAt.stop()]).finally(() => process.exit(code));
};
removeOrSay(workRoot, log);
if (leftovers) log(`ended ${leftovers} run(s) left from a previous life of this executor`);
// so may others on this machine, that never came back as themselves
const orphans = sweepOrphans(sandboxesDir, sandbox);
if (orphans.runs || orphans.dirs)
  log(`removed ${orphans.runs} run(s), ${orphans.dirs} work dir(s) of dead executors`);
const owner = ownOwner();
claimWorkRoot(workRoot, owner);

const labels = {
  [RUNNER_LABEL]: creds.runnerId,
  ...(owner ? { [OWNER_LABEL]: ownerText(owner) } : {}),
};
const cacheRoot = caches.deps;
const slots = new SlotPool({
  ...defaultSlots(os.cpus().length, os.totalmem() / 1024 ** 3),
  ...(env.CC_RUNNER_SLOTS ? { fix: env.CC_RUNNER_SLOTS } : {}),
  ...(env.CC_RUNNER_BROWSER_SLOTS ? { browser: env.CC_RUNNER_BROWSER_SLOTS } : {}),
  ...(env.CC_RUNNER_BUILD_SLOTS ? { build: env.CC_RUNNER_BUILD_SLOTS } : {}),
  ...(env.CC_RUNNER_TRANSCODE_SLOTS ? { transcode: env.CC_RUNNER_TRANSCODE_SLOTS } : {}),
});
// git through the server's Git proxy (数据加密: envelopes, pushes checked here); the executor's own
// token only for repos without a credential reference (local drills)
const gitAuth = gitAuthSource({
  transport,
  creds,
  sealed: opener,
  server: env.CC_RUNNER_SERVER,
  fallbackToken: env.CC_RUNNER_GIT_TOKEN,
});
const workspaces = new Workspaces({
  sandbox,
  root: workRoot,
  cacheRoot,
  gitAuth,
  labels,
  atlas: {
    dir: caches.atlas,
    limits: {
      maxLines: env.CC_ATLAS_MAX_LINES,
      maxTokens: env.CC_ATLAS_MAX_TOKENS,
      keep: env.CC_ATLAS_KEEP,
    },
  },
});
const uploadEvidence = async (
  step: StepAssignment,
  name: string,
  contentType: string,
  data: Buffer,
) => {
  await transport.uploadEvidence(creds, {
    work_item_id: step.work_item_id,
    lease_token: step.lease_token,
    fence: step.fence,
    name,
    sha256: crypto.createHash('sha256').update(data).digest('hex'),
    content_type: contentType as UploadEvidenceRequest['content_type'],
    data_base64: data.toString('base64'),
  });
};
// publishing a package is a release: its dependencies come from the release cache
const npm = {
  sandbox,
  cacheRoot: caches.release,
  slots,
  workRoot,
  gitAuth,
  labels,
  registry: env.CC_NPM_REGISTRY
    ? npmRegistry({
        url: env.CC_NPM_REGISTRY,
        ...(env.CC_NPM_TOKEN ? { token: env.CC_NPM_TOKEN } : {}),
      })
    : null,
};
// secrets of environment accounts a step names, opened here (sign-in, the Bot's browser, replays)
const envSecret = envSecretOf({ transport, creds, sealed: opener });
const handlers: Record<string, StepHandler> = {
  // a bundle's component package and the units upgraded to it (04 §5 rules ②③)
  package_publish: packagePublish(npm),
  dep_upgrade: depUpgrade(npm),
  trial_build: trialBuild({
    sandbox,
    cacheRoot,
    workRoot,
    gitAuth,
    labels,
    slots,
  }),
  // the Bot signs in to an environment with an account people registered (01 §11 step 3)
  env_login: envLogin({
    secret: envSecret,
    sandbox,
    labels,
    slots,
  }),
  prepare: prepareStep(workspaces),
  // craft build of a release (build sandbox: no credentials in the container, no network)
  release_build: releaseBuild({
    sandbox,
    cacheRoot: caches.release,
    slots,
    workRoot,
    gitAuth,
    labels,
    upload: (step, a) =>
      transport.uploadArtifact(creds, {
        work_item_id: step.work_item_id,
        lease_token: step.lease_token,
        fence: step.fence,
        ...a,
      }),
  }),
  // 06 §6.5: a trial merge before an MR; a test branch's conflict is resolved by the ticket's task on
  // a port/ branch, which this step then checks and builds
  trial_merge: trialMerge({
    sandbox,
    workspaces,
    workRoot,
    gitAuth,
    labels,
    slots,
  }),
  plugin_command: pluginCommand({ sandbox, workRoot, gitAuth, labels }),
  command_release: commandRelease({ sandbox, workRoot, gitAuth, labels }),
  replay: replayStep({
    sandbox,
    workspaces,
    gitAuth,
    labels,
    uploadEvidence,
    encode: videoEncoder({ sandbox, ffmpeg: env.CC_FFMPEG, labels, slots }),
    slots,
    envSecret,
  }),
};
/** By node kind; a deterministic_verify node names its check in config.action. */
const handlerFor = (step: { node_kind: string; config: Record<string, unknown> }) => {
  if (step.node_kind === 'host_prepare') return handlers.prepare!;
  if (step.node_kind === 'release_deploy')
    return String(step.config.action).startsWith('command_')
      ? handlers.command_release!
      : handlers.release_build!;
  if (step.node_kind === 'plugin_command') return handlers.plugin_command!;
  return handlers[String(step.config.action)] ?? null;
};

const machine = hostInfo({
  slots: slots.limits.fix,
  isolation: sandbox.isolation,
  computers: () => computersAt.report(),
  logs: { roots: () => logRoots(dir), command: logCommand(dir, env.CC_DATA_DIR) },
});
const loop = startRunnerLoop({
  transport,
  creds,
  slots: slots.limits.fix,
  handlerFor,
  uploadLog: (step, sections) =>
    uploadEvidence(step, STEP_LOG_NAME, EVIDENCE_TYPES.log, packLog(sections)),
  host: () => ({ ...machine(), plugins: pluginsAt.states() }),
  onPlugins: (specs) => pluginsAt.apply(specs),
  // memory above the line: no new round until it is back under (systems that do not tell: never)
  paused: () => (memoryUsed() ?? 0) > env.CC_RUNNER_MEMORY_PAUSE,
  onSegmentEnd: (step) => {
    // the step is done and said so: files that will not go are no reason to end this executor
    try {
      workspaces.release(step.flow_instance_id);
    } catch (e) {
      log(`could not remove the workspace of ${step.flow_instance_id}: ${(e as Error).message}`);
    }
  },
  rotateKeys: () => rotateIdentity({ dir, transport, creds, carry: opener.carry }),
  log,
});
// the desktop client that started this executor (M3j) learns it is taking work
process.send?.({ cc_runner: 'up', runner_id: creds.runnerId, workspace_id: creds.workspaceId });
log(
  `up, slots ${Object.entries(slots.limits)
    .map(([k, n]) => `${k} ${n}`)
    .join(', ')}, isolation ${sandbox.isolation}`,
);
for (const sig of ['SIGINT', 'SIGTERM'] as const)
  process.once(sig, () => {
    log('draining: finishing running steps, taking no new ones');
    void loop
      .stop()
      .then(() => Promise.all([pluginsAt.stop(), computersAt.stop()]))
      .then(() => process.exit(0));
  });
// started by the desktop client (M3j): when it quits, the channel closes and nothing manages this
// executor any more, so it does not wait for its steps (one stuck would keep it alive for good): it
// ends its runs and stops now, and the server hands those steps out again
process.once('disconnect', () => {
  log('the desktop client is gone: ending running steps and stopping');
  shutdown(0);
});
