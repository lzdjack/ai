// 命令行登录（docs/10 §9.5）：打开浏览器，本人在云匠的页面上点了同意，这里拿到一把「我自己用」的钥匙。只在 Node 里用。
// 浏览器只带回一次性的短码。换钥匙还要拿得出这里手里那串随机字，所以别的程序截到短码也没用；只听 127.0.0.1，
// 带着这次的暗号来的才认。钥匙不进地址，也不经过浏览器。
import type { CliLogin } from '@cloudcraft/core-protocol';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { createServer, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { CloudcraftError, request, trimUrl } from './http.ts';

/** 等本人点同意等这么久 */
const WAIT_MS = 10 * 60_000;

export interface LoginOptions {
  /** 云匠的地址 */
  url: string;
  /** 哪台电脑：同意页上给本人看，也写进钥匙的名字 */
  device: string;
  /** 打开同意页；number 是核对号码，页面上也有一个，一样才是这一次 */
  open(page: { url: string; number: string }): void;
  language?: string | undefined;
  /** 不等了 */
  signal?: AbortSignal | undefined;
}

export interface LoggedIn {
  key: string;
  /** 进的哪个空间 */
  workspace: string;
  expires_at: string;
}

export const checkNumber = (challenge: string) => {
  const hex = Buffer.from(challenge, 'base64url').toString('hex').slice(0, 6).toUpperCase();
  return `${hex.slice(0, 3)}-${hex.slice(3)}`;
};

const same = (a: string, b: string) => {
  const [x, y] = [a, b].map((s) => createHash('sha256').update(s).digest());
  return timingSafeEqual(x!, y!);
};

export async function login(o: LoginOptions): Promise<LoggedIn> {
  const base = trimUrl(o.url);
  const verifier = randomBytes(32).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  const state = randomBytes(24).toString('base64url');
  const page = `${base}/cli-login`;

  const server = createServer();
  /** 回完这一句就关掉 */
  const sendBack = (res: ServerResponse, end: 'done' | 'cancelled' | 'failed') =>
    res
      .writeHead(302, {
        location: `${page}#${end}`,
        'cache-control': 'no-store',
        'referrer-policy': 'no-referrer',
        connection: 'close',
      })
      .end();
  await new Promise<void>((up, failed) => {
    server.once('error', failed);
    server.listen(0, '127.0.0.1', up);
  });
  const quit = new AbortController();
  try {
    return await new Promise<LoggedIn>((ok, no) => {
      const over = AbortSignal.any([
        quit.signal,
        AbortSignal.timeout(WAIT_MS),
        ...(o.signal ? [o.signal] : []),
      ]);
      over.addEventListener('abort', () =>
        no(new CloudcraftError('sdk.login_timeout', 'nobody agreed in time')),
      );
      let answered = false;
      server.on('request', (req, res) => {
        const q = new URLSearchParams(/^\/\?(.*)$/.exec(req.url ?? '')?.[1]);
        // 别的网页、别的程序乱撞的：不理，接着等真的那一个
        if (req.method !== 'GET' || answered || !same(q.get('state') ?? '', state))
          return void res.writeHead(400, { connection: 'close' }).end();
        answered = true;
        const code = q.get('code');
        if (!code) {
          res.on('close', () => no(new CloudcraftError('sdk.login_cancelled', 'cancelled')));
          return sendBack(res, 'cancelled');
        }
        request<CliLogin>(`${base}/v1/auth/cli/exchange`, {
          method: 'POST',
          body: { code, verifier },
          language: o.language,
        }).then(
          (r) => {
            res.on('close', () =>
              ok({ key: r.key, workspace: r.workspace_name, expires_at: r.expires_at }),
            );
            sendBack(res, 'done');
          },
          (e: unknown) => {
            res.on('close', () => no(e as Error));
            sendBack(res, 'failed');
          },
        );
      });
      const q = new URLSearchParams({
        challenge,
        state,
        port: String((server.address() as AddressInfo).port),
        device: o.device,
      });
      o.open({ url: `${page}#${q}`, number: checkNumber(challenge) });
    });
  } finally {
    quit.abort();
    server.close();
    server.closeAllConnections();
  }
}
