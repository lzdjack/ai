// 凭据宿主和回合进程之间的本机 socket（AC4d-1，docs/06 §16.2 D9）：只听 Unix socket，文件只给本系统用户读写，
// 不开网络端口。回合进程这边的客户端和凭据宿主是同一个 Vault 接口；业务上的拒绝（ApiFailure）原样带回去，
// 凭据宿主没起来或断了就说「暂时用不了」，不让 AI 卡在那里等。
import fs from 'node:fs/promises';
import http from 'node:http';
import { ApiFailure } from './errors.ts';
import { isSettingJob, type SettingWho } from './vault-settings.ts';
import type { Vault, VaultCodeAsk, VaultLogAsk, VaultPluginCall } from './vault.ts';

const MAX_BODY = 1024 * 1024;
/** a plugin call has its own limit at the vault; this only catches a vault that stopped answering */
const CALL_MS = 15 * 60_000;
const GUIDES_MS = 60_000;
/** one repository is waited for 10 seconds at most (code-search-service.ts) */
const CODE_MS = 30_000;
/** a platform's whole list of repositories, as long as it is waited for (ai-access-service.ts), and a little */
const PLACES_MS = 60_000;
/** a service's log is waited for 25 seconds (log-search.ts) */
const LOG_MS = 40_000;
/** a platform asked for a setting, as long as its whole list is waited for */
const SETTING_MS = 150_000;

type Answer = { ok: unknown } | { failure: { status: number; code: string; data?: unknown } };

/** Serves `v` on `socketPath` until the server is closed. */
export async function serveVault(socketPath: string, v: Vault): Promise<http.Server> {
  await fs.rm(socketPath, { force: true });
  const server = http.createServer((req, res) => {
    let text = '';
    req.on('data', (d: Buffer) => {
      text += d.toString();
      if (text.length > MAX_BODY) req.destroy();
    });
    req.on('end', () => {
      const send = (status: number, a?: Answer) => {
        res.writeHead(status, { 'content-type': 'application/json' });
        res.end(a === undefined ? undefined : JSON.stringify(a));
      };
      let body: {
        c?: VaultPluginCall;
        ws?: string;
        userId?: string;
        taskId?: string;
        ticketId?: string;
      } & {
        ask?: VaultCodeAsk;
        log?: VaultLogAsk;
        who?: SettingWho;
        job?: string;
        setting?: unknown;
        query?: string;
        limit?: number;
        path?: string;
        from?: number;
        to?: number;
      };
      try {
        body = JSON.parse(text) as typeof body;
      } catch {
        return send(400);
      }
      const run =
        req.method === 'POST' && req.url === '/plugin-call' && body.c
          ? () => v.pluginCall(body.c!)
          : req.method === 'POST' && req.url === '/repo-guides' && body.ws && body.userId
            ? () => v.repoGuides(body.ws!, body.userId!)
            : req.method === 'POST' &&
                req.url === '/task-git' &&
                body.ws &&
                body.userId &&
                body.taskId
              ? () => v.taskGit(body.ws!, body.userId!, body.taskId!)
              : req.method === 'POST' && req.url === '/search-place' && body.ask
                ? () => v.searchPlace(body.ask!, body.query ?? '', body.limit ?? 20)
                : req.method === 'POST' && req.url === '/read-place' && body.ask && body.path
                  ? () => v.readPlace(body.ask!, body.path!, body.from ?? 1, body.to ?? 1)
                  : req.method === 'POST' && req.url === '/remote-places' && body.ask
                    ? () => v.remotePlaces(body.ask!)
                    : req.method === 'POST' && req.url === '/search-log' && body.log
                      ? () => v.searchLog(body.log!, left.signal)
                      : req.method === 'POST' &&
                          req.url === '/setting' &&
                          body.who &&
                          isSettingJob(body.job)
                        ? () => v.setting(body.who!, body.job as never, body.setting as never)
                        : req.method === 'POST' && req.url === '/branch-to-take' && body.ticketId
                          ? () => v.branchToTake(body.ws!, body.userId!, body.ticketId!)
                          : req.method === 'POST' &&
                              req.url === '/heads-to-hand-in' &&
                              body.ticketId
                            ? () => v.headsToHandIn(body.ws!, body.userId!, body.ticketId!)
                            : null;
      // the turn was stopped: whoever is asked for it is left too
      const left = new AbortController();
      res.on('close', () => left.abort());
      if (!run) return send(404);
      (run() as Promise<unknown>).then(
        (ok) => send(200, { ok }),
        (e: unknown) => {
          if (left.signal.aborted) return;
          if (e instanceof ApiFailure)
            return send(200, { failure: { status: e.status, code: e.code, data: e.data } });
          console.error('cc-vault', e);
          send(500);
        },
      );
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(socketPath, resolve);
  });
  await fs.chmod(socketPath, 0o600);
  return server;
}

/** Nobody was there to take the call. */
const NEVER_SENT = new Set(['ECONNREFUSED', 'ENOENT']);

/** The vault as a turn worker reaches it. */
export function vaultClient(socketPath: string): Vault {
  const call = <T>(
    path: string,
    body: unknown,
    timeoutMs: number,
    signal?: AbortSignal,
    cut = new ApiFailure(503, 'capability.unavailable'),
  ) =>
    new Promise<T>((resolve, reject) => {
      const away = (e: NodeJS.ErrnoException) =>
        reject(NEVER_SENT.has(e.code ?? '') ? new ApiFailure(503, 'capability.unavailable') : cut);
      const at = { socketPath, method: 'POST', path, timeout: timeoutMs, signal };
      const req = http.request(at, (res) => {
        let text = '';
        // a character may be cut in two between two pieces
        res.setEncoding('utf8');
        res.on('data', (d: string) => (text += d));
        res.on('error', away);
        res.on('end', () => {
          if (res.statusCode !== 200) return reject(new Error(`vault ${path}: ${res.statusCode}`));
          const a = JSON.parse(text) as Answer;
          if ('failure' in a)
            reject(new ApiFailure(a.failure.status, a.failure.code, a.failure.data));
          else resolve(a.ok as T);
        });
      });
      req.on('timeout', () => req.destroy(new Error('timeout')));
      // not there, refused, cut off or silent: the vault is down for now
      req.on('error', away);
      req.end(JSON.stringify(body));
    });
  return {
    // it had the call and went away: one that changes something may have been made
    pluginCall: (c) =>
      call(
        '/plugin-call',
        { c },
        CALL_MS,
        undefined,
        c.direct ? undefined : new ApiFailure(502, 'capability.unsure'),
      ),
    repoGuides: (ws, userId) => call('/repo-guides', { ws, userId }, GUIDES_MS),
    taskGit: (ws, userId, taskId) => call('/task-git', { ws, userId, taskId }, GUIDES_MS),
    branchToTake: (ws, userId, ticketId) =>
      call('/branch-to-take', { ws, userId, ticketId }, CODE_MS),
    headsToHandIn: (ws, userId, ticketId) =>
      call('/heads-to-hand-in', { ws, userId, ticketId }, CODE_MS),
    remotePlaces: (ask) => call('/remote-places', { ask }, PLACES_MS),
    searchPlace: (ask, query, limit) => call('/search-place', { ask, query, limit }, CODE_MS),
    searchLog: (log, signal) => call('/search-log', { log }, LOG_MS, signal),
    setting: (who, job, setting) => call('/setting', { who, job, setting }, SETTING_MS) as never,
    readPlace: (ask, path, from, to) => call('/read-place', { ask, path, from, to }, CODE_MS),
  };
}
