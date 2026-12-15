// A member's own computer for the AI colleague (docs/06 §16.2 D4, §16.8 local-host, AC5-1):
// `pnpm computer`. The first start takes the code from 「连上我的电脑」 (CC_COMPUTER_CODE); afterwards it
// connects with the key it made then. The AI works in one folder (CC_COMPUTER_ROOT): in a sandbox where
// the system has one (macOS), or directly on this computer when the member chose that.
// The same executor runs in every server computer (AC5-2): the environment controller starts it in the
// container as root with a fresh code each time it makes the container, and every run is CC_COMPUTER_RUN_AS.
import os from 'node:os';
import path from 'node:path';
import { Type } from 'typebox';
import Value from 'typebox/value';
import { loadOrEnroll } from './identity.ts';
import { connectComputer } from './link.ts';
import { computerWorkspace } from './workspace.ts';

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
   * sandbox: each run in the system's sandbox, the member's keys and logins out of reach (macOS only).
   * host: directly on this computer, with the member's own environment.
   */
  CC_COMPUTER_ISOLATION: Type.Optional(
    Type.Union([
      Type.Literal('sandbox'),
      Type.Literal('host'),
      Type.Literal('container'),
      Type.Literal('gvisor'),
    ]),
  ),
  /** a server computer: uid:gid every run and file is, and its HOME */
  CC_COMPUTER_RUN_AS: Type.Optional(Type.String({ pattern: '^[0-9]+:[0-9]+$' })),
  CC_COMPUTER_HOME: Type.Optional(Type.String()),
});

const env = Value.Parse(Env, { ...process.env });
const isolation = env.CC_COMPUTER_ISOLATION ?? (process.platform === 'darwin' ? 'sandbox' : 'host');
if (isolation === 'sandbox' && process.platform !== 'darwin') {
  console.error('this system has no sandbox the computer can use; set CC_COMPUTER_ISOLATION=host');
  process.exit(1);
}
const dir =
  env.CC_COMPUTER_DIR ??
  path.join(env.CC_DATA_DIR ?? path.join(os.homedir(), '.cloudcraft-dev'), 'computer');
const id = await loadOrEnroll({
  dir,
  server: env.CC_COMPUTER_SERVER ?? 'http://127.0.0.1:4100',
  code: env.CC_COMPUTER_CODE,
  isolation,
});
const [uid, gid] = (env.CC_COMPUTER_RUN_AS ?? '').split(':').map(Number);
const workspace = computerWorkspace({
  root: env.CC_COMPUTER_ROOT,
  dir,
  isolation,
  ...(env.CC_COMPUTER_RUN_AS
    ? { runAs: { uid: uid!, gid: gid!, home: env.CC_COMPUTER_HOME ?? env.CC_COMPUTER_ROOT } }
    : {}),
});
workspace.prune();
setInterval(() => workspace.prune(), 3_600_000).unref();
const link = connectComputer({
  id,
  workspace,
  version: VERSION,
  isolation,
  onState: (s) => console.log(`computer ${id.envId}: ${s}`),
});
for (const signal of ['SIGTERM', 'SIGINT'] as const)
  process.once(signal, () => {
    link.stop();
    process.exit(0);
  });
const why = await link.refused;
console.error(
  `the server no longer accepts this computer (${why}); connect it again with a new code`,
);
process.exit(2);
