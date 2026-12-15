// Release executor process (docs/06 §1.2, §2.10): `pnpm release-runner`. Enrolls with its own
// release_exec key pair (a separate runner with the 'release' role), heartbeats cc-app, takes merge /
// publish / release / verify steps and writes back. No database, no sandbox, no repository code and no
// connector plugins: it merges a repository of the core's own Git itself; every other platform is
// reached through the server, which calls the official integrations service (06 §12.5).
import os from 'node:os';
import path from 'node:path';
import { KERNEL_GIT, type ConnectorPlugin } from '@cloudcraft/core-protocol';
import { kernelGit } from '@cloudcraft/kernel-git';
import { answerLocalCall } from '@cloudcraft/kernel-git/local';
import { Type, type Static } from 'typebox';
import Value from 'typebox/value';
import { hostInfo } from '../runner/host.ts';
import { loadOrEnroll, rotateIdentity } from '../runner/identity.ts';
import { startRunnerLoop } from '../runner/loop.ts';
import { sealedOpener } from '../runner/sealed.ts';
import { runnerTransport } from '../runner/transport.ts';
import { useServerNetwork } from '../runner/network.ts';
import { releaseHandlers } from './steps.ts';

const Env = Type.Object({
  CC_RUNNER_SERVER: Type.String({ pattern: '^https?://', default: 'http://127.0.0.1:4100' }),
  /**
   * the server's certificate, when the machine does not already trust its issuer (a company's own CA);
   * PEM, one or more certificates
   */
  CC_RUNNER_CA_FILE: Type.Optional(Type.String()),
  CC_DATA_DIR: Type.String({ default: path.join(os.homedir(), '.cloudcraft-dev') }),
  /** where this executor keeps its identity; defaults to <data dir>/release-runner */
  CC_RUNNER_DIR: Type.Optional(Type.String()),
  CC_RUNNER_ENROLL_TOKEN: Type.Optional(Type.String()),
  CC_RUNNER_SLOTS: Type.Integer({ minimum: 1, maximum: 8, default: 2 }),
});
type Env = Static<typeof Env>;

const raw = Object.fromEntries(
  Object.keys(Env.properties).flatMap((k) => (process.env[k] ? [[k, process.env[k]]] : [])),
);
const env = Value.Default(Env, Value.Convert(Env, raw)) as Env;
useServerNetwork({ caFile: env.CC_RUNNER_CA_FILE });
if (!Value.Check(Env, env)) {
  console.error(
    'invalid release executor config:',
    [...Value.Errors(Env, env)].map((e) => e.instancePath).join(', '),
  );
  process.exit(1);
}
const dir = env.CC_RUNNER_DIR ?? path.join(env.CC_DATA_DIR, 'release-runner');
const log = (m: string) => console.log(`[release] ${m}`);

// the core's own Git: a repository of it is merged with its own token (06 §12.5)
const plugins = new Map<string, ConnectorPlugin>([[KERNEL_GIT, kernelGit()]]);

// unbound (解绑) or no longer recognised: nothing it does would be accepted
const shutdown = (code: number) => process.exit(code);
// set once it knows who it is
let sealed: ReturnType<typeof sealedOpener> | null = null;
const transport = runnerTransport(env.CC_RUNNER_SERVER, {
  onRefused: (e) => {
    log(`${e.message}: stopping`);
    shutdown(3);
  },
  // 数据加密 (M3r): a person's own token for the core's Git, sealed to this executor, is checked here
  onPluginCall: async (c) => {
    const opener = sealed;
    if (c.moduleId !== KERNEL_GIT || !opener)
      return {
        status: 503,
        headers: { 'content-type': 'text/plain' },
        body: Buffer.from('not here'),
      };
    const a = await answerLocalCall(
      kernelGit(),
      c.path,
      c.body,
      async (b) => (await opener.unseal(b.credential ?? {})) as Record<string, unknown>,
    );
    return {
      status: a.status,
      headers: { 'content-type': 'application/json' },
      body: Buffer.from(JSON.stringify(a.body)),
    };
  },
});
const creds = await loadOrEnroll({
  dir,
  server: env.CC_RUNNER_SERVER,
  transport,
  enrollToken: env.CC_RUNNER_ENROLL_TOKEN,
  keyRole: 'release_exec',
});
log(`${creds.enrolled ? 'enrolled as' : 'signed in as'} ${creds.runnerId}`);

const opener = sealedOpener({ transport, creds, keyFile: path.join(dir, 'release_exec.key') });
sealed = opener;
const handlers = releaseHandlers({
  transport,
  creds,
  sealed: opener,
  plugins,
});
const loop = startRunnerLoop({
  transport,
  creds,
  slots: env.CC_RUNNER_SLOTS,
  host: hostInfo({ slots: env.CC_RUNNER_SLOTS, isolation: null }),
  handlerFor: (step) => handlers[String(step.config.action)] ?? null,
  rotateKeys: () =>
    rotateIdentity({ dir, transport, creds, keyRole: 'release_exec', carry: opener.carry }),
  log,
});
// the desktop client that started this executor (M3j) learns it is taking work
process.send?.({ cc_runner: 'up', runner_id: creds.runnerId, workspace_id: creds.workspaceId });
log(`up, ${env.CC_RUNNER_SLOTS} slot(s)`);
for (const sig of ['SIGINT', 'SIGTERM'] as const)
  process.once(sig, () => {
    log('draining: finishing running steps, taking no new ones');
    void loop.stop().then(() => process.exit(0));
  });
// started by the desktop client (M3j): once it quits nothing manages this executor, so it stops now
// instead of waiting for its steps; the server hands them out again
process.once('disconnect', () => {
  log('the desktop client is gone: stopping');
  shutdown(0);
});
