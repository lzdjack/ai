// A member's own computer for the AI colleague (docs/06 §16.2 D4, §16.8 local-host, AC5-1):
// `pnpm computer`. The first start takes the code from 「连上我的电脑」 (CC_COMPUTER_CODE); afterwards it
// connects with the key it made then. The AI works in one folder (CC_COMPUTER_ROOT): in a sandbox where
// the system has one (macOS, Windows), or directly on this computer when the member chose that.
// The same executor runs in every server computer (AC5-2): the environment controller starts it in the
// container as root with a fresh code each time it makes the container, and every run is CC_COMPUTER_RUN_AS.
// The desktop client starts it too (登记本机, AC5-4b), and hears from it over IPC whether it is online.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Type } from 'typebox';
import Value from 'typebox/value';
import { openComputerEgress } from './egress.ts';
import { loadOrEnroll } from './identity.ts';
import { connectComputer } from './link.ts';
import { computerWorkspace } from './workspace.ts';
import { containerProblem } from '../sandbox/container-check.ts';

const VERSION = '1';

const Env = Type.Object({
  /** default http://127.0.0.1:4100 */
  CC_COMPUTER_SERVER: Type.Optional(Type.String({ pattern: '^https?://' })),
  /** default ~/.cloudcraft-dev */
  CC_DATA_DIR: Type.Optional(Type.String()),
  /** this computer's identity, runs and call records; defaults to <data dir>/computer */
  CC_COMPUTER_DIR: Type.Optional(Type.String()),
  /** the folder the AI works in */
  CC_COMPUTER_ROOT: Type.String({ minLength: 1 }),
  /** the one-time code from 「连上我的电脑」; only for the first start (or to connect again) */
  CC_COMPUTER_CODE: Type.Optional(Type.String()),
  /**
   * sandbox: each run in the system's sandbox, the member's keys and logins out of reach, out to the
   * network only under the AI network rules (macOS, Windows).
   * host: directly on this computer, with the member's own environment.
   */
  CC_COMPUTER_ISOLATION: Type.Optional(
    Type.Union([
      Type.Literal('sandbox'),
      Type.Literal('host'),
      Type.Literal('container'),
      Type.Literal('gvisor'),
      Type.Literal('microvm'),
    ]),
  ),
  /** a server computer: uid:gid every run and file is, and its HOME */
  CC_COMPUTER_RUN_AS: Type.Optional(Type.String({ pattern: '^[0-9]+:[0-9]+$' })),
  CC_COMPUTER_HOME: Type.Optional(Type.String()),
  /** a server computer: what every run gets on top (the egress proxy, its CA, secret placeholders; JSON) */
  CC_COMPUTER_RUN_ENV: Type.Optional(Type.String()),
  /** a server computer: the egress proxy's CA, written to CC_COMPUTER_CA_FILE for runs to trust */
  CC_COMPUTER_CA_PEM: Type.Optional(Type.String()),
  CC_COMPUTER_CA_FILE: Type.Optional(Type.String()),
  /** more paths a sandboxed run never reads, comma-separated (the desktop client's profile) */
  CC_COMPUTER_DENY_READ: Type.Optional(Type.String()),
});

const env = Value.Parse(Env, { ...process.env });
const sandboxable = process.platform === 'darwin' || process.platform === 'win32';
const isolation = env.CC_COMPUTER_ISOLATION ?? (sandboxable ? 'sandbox' : 'host');
if (isolation === 'sandbox' && !sandboxable) {
  console.error('this system has no sandbox the computer can use; set CC_COMPUTER_ISOLATION=host');
  process.exit(1);
}
const dir =
  env.CC_COMPUTER_DIR ??
  path.join(env.CC_DATA_DIR ?? path.join(os.homedir(), '.cloudcraft-dev'), 'computer');
// before the one-time code is used: a computer whose sandbox does not hold is not connected as one
if (isolation === 'sandbox' && process.platform === 'win32') {
  const why = await containerProblem(path.join(dir, 'check'));
  if (why !== null) {
    console.error(`the sandbox does not work on this computer: ${why}`);
    process.exit(1);
  }
}
const id = await loadOrEnroll({
  dir,
  server: env.CC_COMPUTER_SERVER ?? 'http://127.0.0.1:4100',
  code: env.CC_COMPUTER_CODE,
  isolation,
});
const [uid, gid] = (env.CC_COMPUTER_RUN_AS ?? '').split(':').map(Number);
// root's file in the sticky /tmp: runs read it and can't replace it
if (env.CC_COMPUTER_CA_PEM && env.CC_COMPUTER_CA_FILE)
  fs.writeFileSync(env.CC_COMPUTER_CA_FILE, env.CC_COMPUTER_CA_PEM, { mode: 0o644 });
const runEnv = env.CC_COMPUTER_RUN_ENV
  ? (JSON.parse(env.CC_COMPUTER_RUN_ENV) as Record<string, string>)
  : {};
// a member's computer in a sandbox: its runs go out only through the gateway, under the AI network rules
const egress =
  isolation === 'sandbox' && !env.CC_COMPUTER_RUN_AS ? await openComputerEgress({ id }) : null;
const workspace = computerWorkspace({
  root: env.CC_COMPUTER_ROOT,
  dir,
  isolation,
  ...(egress ? { egress } : {}),
  ...(env.CC_COMPUTER_DENY_READ
    ? { denyRead: env.CC_COMPUTER_DENY_READ.split(',').filter(Boolean) }
    : {}),
  ...(env.CC_COMPUTER_RUN_AS
    ? {
        runAs: { uid: uid!, gid: gid!, home: env.CC_COMPUTER_HOME ?? env.CC_COMPUTER_ROOT },
        runEnv,
      }
    : {}),
});
workspace.prune();
setInterval(() => workspace.prune(), 3_600_000).unref();
const link = connectComputer({
  id,
  workspace,
  version: VERSION,
  isolation,
  onWelcome: (w) => egress?.welcome(w.egress),
  onState: (s) => {
    console.log(`computer ${id.envId}: ${s}`);
    // started by the desktop client (登记本机): it shows the state
    process.send?.({ cc_computer: s });
  },
});
for (const signal of ['SIGTERM', 'SIGINT'] as const)
  process.once(signal, () => {
    link.stop();
    egress?.close();
    void workspace.close().finally(() => process.exit(0));
  });
const why = await link.refused;
await workspace.close();
console.error(
  `the server no longer accepts this computer (${why}); connect it again with a new code`,
);
process.exit(2);
