// The Bot's sign-in to an environment (docs/06 §2.4 env_accounts; 01 §11 step 3 「Bot 实测」): the
// browser container (no network, every request answered by the host) opens the entry page with the
// account's cookie, or fills the page's own login form with the account's password, and checks that the
// page no longer asks for a password. The host's repro runs sign in the same way (signIn on their
// session). No site-specific script: a visible password field is the sign of a login page. The secret only goes to the container over stdin and is masked in anything returned.
import type { AgentSandbox, EnvLoginResult } from '@cloudcraft/core-protocol';
import { parseCookieInput } from '@cloudcraft/core-protocol';
import { fetchUpstream, openBrowser, type BrowserSession, type Msg } from './session.ts';

export interface BrowserLoginOptions {
  sandbox: AgentSandbox;
  entryUrl: string;
  credentialType: 'password' | 'cookie';
  accountName?: string;
  secret: string;
  signal?: AbortSignal;
  timeoutMs?: number;
}

export type BrowserLoginResult = Omit<EnvLoginResult, 'credential_ref' | 'account_id'>;

/** Who to sign in as: the account's secret is a password or a cookie (as people typed it). */
export interface SignInAccount {
  credentialType: 'password' | 'cookie';
  accountName?: string;
  secret: string;
}

export interface SignInResult {
  state: BrowserLoginResult['state'];
  /** the entry page opened at all */
  opened: boolean;
  identity?: string;
  expires_at?: string;
  error?: string;
}

/**
 * Signs in on a running browser session: a cookie goes into the context before the entry page opens;
 * a password fills the entry page's own form. Success is the entry page no longer asking for a
 * password. The secret only goes to the container and is masked in what this returns.
 */
export async function signIn(
  cmd: BrowserSession['cmd'],
  entryUrl: string,
  a: SignInAccount,
): Promise<SignInResult> {
  const mask = (s: string) => (a.secret ? s.split(a.secret).join('***') : s).slice(0, 500);
  const fail = (r: SignInResult): SignInResult => ({
    ...r,
    ...(r.error ? { error: mask(r.error) } : {}),
  });
  let entry: URL;
  try {
    entry = new URL(entryUrl);
  } catch {
    return { state: 'failed', opened: false, error: 'bad entry url' };
  }
  const parsed = a.credentialType === 'cookie' ? parseCookieInput(a.secret) : null;
  if (parsed && !parsed.cookies.length)
    return { state: 'failed', opened: false, error: 'no cookie in the input' };
  const expires = parsed?.expires_at ? { expires_at: parsed.expires_at } : {};
  const step = async (c: Record<string, unknown>) => {
    const r = await cmd(c);
    if (!r.ok) throw new Error(String(r.error ?? `${String(c.op)} failed`));
    return r.data as Record<string, unknown> | null;
  };
  const probe = async () =>
    (await step({ op: 'probe' })) as { login_form: boolean; identity: string | null };
  let entered = false;
  const who = (p: { identity: string | null }) => (p.identity ? { identity: p.identity } : {});
  try {
    if (parsed)
      await step({
        op: 'add_cookies',
        cookies: parsed.cookies.map((c) => ({
          name: c.name,
          value: c.value,
          ...(c.domain ? { domain: c.domain, path: c.path ?? '/' } : { url: entry.origin }),
          ...(c.expires ? { expires: c.expires } : {}),
        })),
      });
    let opened: { status: number };
    try {
      opened = (await step({ op: 'goto', url: entry.href })) as { status: number };
    } catch (e) {
      return fail({ state: 'failed', opened: false, error: (e as Error).message });
    }
    if (opened.status >= 500 || opened.status === 0)
      return { state: 'failed', opened: false, error: `entry page answered ${opened.status}` };
    entered = true;
    const first = await probe();
    if (a.credentialType === 'cookie')
      return first.login_form
        ? { state: 'expired', opened: true, ...expires, error: 'the page asks to sign in' }
        : { state: 'ok', opened: true, ...who(first), ...expires };
    if (!first.login_form) return { state: 'no_login', opened: true, ...who(first) };
    await step({ op: 'login', user: a.accountName ?? '', pass: a.secret });
    // back to the entry page: a login that worked does not show the form again
    await step({ op: 'goto', url: entry.href });
    const after = await probe();
    return after.login_form
      ? { state: 'failed', opened: true, error: 'the password was not accepted' }
      : { state: 'ok', opened: true, ...who(after) };
  } catch (e) {
    return fail({ state: 'failed', opened: entered, error: (e as Error).message });
  }
}

/** The try before an account is saved, or the health check: a session of its own, closed after. */
export async function runBrowserLogin(o: BrowserLoginOptions): Promise<BrowserLoginResult> {
  const started = Date.now();
  // the page may go through a single sign-on host: any http(s) origin is fetched for it
  const answer = async (req: Msg): Promise<Record<string, unknown>> => {
    if (!/^https?:/.test(String(req.url))) return { abort: true };
    const up = await fetchUpstream(req);
    return { status: up.status, headers: up.headers, body: up.body.toString('base64') };
  };
  const session = openBrowser({ sandbox: o.sandbox, answer });
  const timer = setTimeout(() => session.kill(), o.timeoutMs ?? 90_000);
  const onAbort = () => session.kill();
  o.signal?.addEventListener('abort', onAbort, { once: true });
  try {
    await session.ready;
    const r = await signIn(session.cmd, o.entryUrl, {
      credentialType: o.credentialType,
      ...(o.accountName ? { accountName: o.accountName } : {}),
      secret: o.secret,
    });
    return { ...r, ms: Date.now() - started };
  } catch (e) {
    const msg = (e as Error).message;
    return {
      state: 'failed',
      opened: false,
      error: (o.secret ? msg.split(o.secret).join('***') : msg).slice(0, 500),
      ms: Date.now() - started,
    };
  } finally {
    clearTimeout(timer);
    o.signal?.removeEventListener('abort', onAbort);
    await session.close();
  }
}
