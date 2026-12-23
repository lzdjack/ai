// git on the host for the round's repos. The credential stays on the host: it is sent as an HTTP
// header for one command and never written into .git/config or the container.
import { execFile } from 'node:child_process';
import path from 'node:path';
import { promisify } from 'node:util';
import { LOCAL_RECEIVE_PACK } from '@cloudcraft/kernel-git';
import { insideAllowed } from '@cloudcraft/kernel-git/local';
import {
  pushRefusals,
  refusalIn,
  type PushRefusal,
  type RefUpdate,
} from '@cloudcraft/kernel-git/push';
import type { GitCredential } from '../runner/credentials.ts';

const ZERO = '0'.repeat(40);

const exec = promisify(execFile);

export const BOT_AUTHOR = [
  '-c',
  'user.name=CloudCraft Bot',
  '-c',
  'user.email=cc-bot@cloudcraft.local',
];

export interface GitOptions {
  token?: string;
  /** a full header line (the Git proxy's token, or a credential opened here); wins over token */
  header?: string;
  /** the Git proxy's address used in place of the repository's own */
  via?: { proxy: string; url: string };
  signal?: AbortSignal;
}

/** the server's certificate (CC_RUNNER_CA_FILE), for the Git proxy; asked of no other address */
let serverCa: [string, string][] = [];
export function trustServerCa(server: string, caFile: string | undefined) {
  const at = `http.${new URL(server).origin}/`;
  serverCa = caFile
    ? [
        [`${at}.sslCAInfo`, path.resolve(caFile)],
        // Git for Windows: the system's TLS reads the file only when both are named, and then lets a
        // company's own CA, which says nothing about revoked certificates, pass
        ...(process.platform === 'win32'
          ? ([
              [`${at}.sslBackend`, 'schannel'],
              [`${at}.schannelUseSSLCAInfo`, 'true'],
            ] as [string, string][])
          : []),
      ]
    : [];
}

function env(o: GitOptions): NodeJS.ProcessEnv {
  const line =
    o.header ??
    (o.token ? `Authorization: Basic ${Buffer.from(`x:${o.token}`).toString('base64')}` : null);
  const config: [string, string][] = [
    ...(line ? [['http.extraHeader', line] as [string, string]] : []),
    ...(o.via ? [[`url.${o.via.proxy}.insteadOf`, o.via.url] as [string, string]] : []),
    ...serverCa,
  ];
  return {
    PATH: process.env.PATH,
    HOME: process.env.HOME,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_TERMINAL_PROMPT: '0',
    ...(config.length ? { GIT_CONFIG_COUNT: String(config.length) } : {}),
    ...Object.fromEntries(
      config.flatMap(([k, v], i) => [
        [`GIT_CONFIG_KEY_${i}`, k],
        [`GIT_CONFIG_VALUE_${i}`, v],
      ]),
    ),
  };
}

/** Runs git in `cwd`; credentials only for commands that talk to the remote. */
export async function git(cwd: string, args: string[], o: GitOptions = {}): Promise<string> {
  // node_modules paths outgrow what Windows takes by default
  const long = process.platform === 'win32' ? ['-c', 'core.longpaths=true'] : [];
  const r = await exec('git', ['-c', 'credential.helper=', ...long, ...args], {
    cwd,
    env: env(o),
    signal: o.signal,
    maxBuffer: 16 * 1024 * 1024,
  });
  return r.stdout;
}

/** 本机代码目录 (M3k): the folders a repository may be cloned from by its path; none until set */
let localFolders: () => string[] = () => [];
export function allowLocalClones(allowed: () => string[]) {
  localFolders = allowed;
}

export async function clone(url: string, ref: string, dir: string, o: GitOptions = {}) {
  const local = path.isAbsolute(url) || url.startsWith('file:') || url.startsWith('.');
  if (!local) return void (await git(process.cwd(), ['clone', '-q', '--branch', ref, url, dir], o));
  const from = insideAllowed(url, localFolders());
  if (!from) throw new Error(`${url} is not in a folder picked on this computer`);
  // copied, never hard-linked: nothing done in the copy reaches the folder's own files; pushes back
  // (the fix branch) run none of its hooks
  await git(process.cwd(), ['clone', '-q', '--no-local', '--branch', ref, from, dir], o);
  await git(dir, ['config', 'remote.origin.receivepack', LOCAL_RECEIVE_PACK]);
}

/** A push the rules turned down: trying again gives the same answer, so the step is not retried. */
export class PushRefused extends Error {
  constructor(r: PushRefusal, repo: string) {
    super(`push_refused:${r.reason}:${repo}${r.paths?.length ? `:${r.paths.join(', ')}` : ''}`);
  }
}

/**
 * Pushes `src` to the branch on origin (06 §16.13). Through the Git proxy the server checks it; with
 * a credential opened here (数据加密) the same rules are checked on this clone first and the push is
 * reported after. A push the rules refuse fails as `push_refused:<reason>:<repo>[:<paths>]`.
 */
export async function pushBranch(
  dir: string,
  src: string,
  branch: string,
  repo: string,
  o: GitOptions & { direct?: GitCredential['direct'] },
) {
  const ref = `refs/heads/${branch}`;
  const refusal = (r: PushRefusal) => new PushRefused(r, repo);
  let update: RefUpdate | null = null;
  if (o.direct) {
    const seen = (await git(dir, ['ls-remote', 'origin', ref], o)).split(/\s/)[0] || ZERO;
    // the branch's commits, to tell a fast-forward and what is new on it
    if (seen !== ZERO)
      await git(dir, ['fetch', '-q', 'origin', `+${ref}:refs/remotes/origin/${branch}`], o);
    update = { ref, old: seen, new: (await git(dir, ['rev-parse', `${src}^{commit}`])).trim() };
    const [refused] = await pushRefusals(dir, [update], o.direct.policy, { known: ['--remotes'] });
    if (refused) throw refusal(refused);
  }
  try {
    await git(dir, ['push', 'origin', `${src}:${ref}`], o);
  } catch (e) {
    const r = refusalIn(String((e as { stderr?: unknown }).stderr ?? ''));
    throw r ? refusal(r) : e;
  }
  if (update) await o.direct!.report(update);
}
