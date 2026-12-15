// A member's own computer for the AI colleague (docs/06 §16.2 D4, §16.8 local-host, AC5-1):
// `pnpm computer`. The first start takes the code from 「连上我的电脑」 (CC_COMPUTER_CODE); afterwards it
// connects with the key it made then. The AI works in one folder (CC_COMPUTER_ROOT): in a sandbox where
// the system has one (macOS), or directly on this computer when the member chose that.
import os from 'node:os';
import path from 'node:path';
import { Type } from 'typebox';
import Value from 'typebox/value';
import { loadOrEnroll } from './identity.ts';
import { connectComputer } from './link.ts';
import { computerWorkspace } from './workspace.ts';

const VERSION = '1';

const Env = Type.Object({
  CC_COMPUTER_SERVER: Type.String({ pattern: '^https?://', default: 'http://127.0.0.1:4100' }),
  CC_DATA_DIR: Type.String({ default: path.join(os.homedir(), '.cloudcraft-dev') }),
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
  CC_COMPUTER_ISOLATION: Type.Optional(Type.Union([Type.Literal('sandbox'), Type.Literal('host')])),
});

const env = Value.Parse(Env, { ...process.env });
const isolation = env.CC_COMPUTER_ISOLATION ?? (process.platform === 'darwin' ? 'sandbox' : 'host');
if (isolation === 'sandbox' && process.platform !== 'darwin') {
  console.error('this system has no sandbox the computer can use; set CC_COMPUTER_ISOLATION=host');
  process.exit(1);
}
const dir = env.CC_COMPUTER_DIR ?? path.join(env.CC_DATA_DIR, 'computer');
const id = await loadOrEnroll({
  dir,
  server: env.CC_COMPUTER_SERVER,
  code: env.CC_COMPUTER_CODE,
  isolation,
});
const workspace = computerWorkspace({ root: env.CC_COMPUTER_ROOT, dir, isolation });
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
