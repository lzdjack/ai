// 用单点登录 (docs/06 §10.1, M3p): the PKCE pair this client keeps while the company's sign-in is open
// in the browser, and the way back. The desktop client opens the system browser and gets
// `cloudcraft://sso?code=…`; the page in a browser goes to the company's sign-in in the same tab and
// comes back to `/#sso_code=…`, so what it must keep across that trip waits in the tab's storage.
import { SSO_WEB_CODE, SSO_WEB_ERROR, type Me, type SsoStart } from '@cloudcraft/core-protocol';
import type { AuthSso, SsoBack } from '@cloudcraft/workbench-ui';
import { api } from './api.ts';
import { host } from './host.ts';
import { onLink } from './links.ts';

const KEPT = 'cc.sso.pending';

interface Pending {
  verifier: string;
  provider: string;
}

const b64url = (b: Uint8Array) =>
  btoa(String.fromCharCode(...b))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');

async function pkce() {
  const verifier = b64url(crypto.getRandomValues(new Uint8Array(32)));
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
  return { verifier, challenge: b64url(new Uint8Array(digest)) };
}

const inBrowser = host.host === 'web';
let pending: Pending | null = null;
const listeners = new Set<(b: SsoBack) => void>();
let waiting: SsoBack | null = null;

function tell(b: SsoBack) {
  if (listeners.size) for (const fn of listeners) fn(b);
  else waiting = b;
}

function keep(p: Pending | null) {
  pending = p;
  if (!inBrowser) return;
  try {
    if (p) sessionStorage.setItem(KEPT, JSON.stringify(p));
    else sessionStorage.removeItem(KEPT);
  } catch {
    // storage blocked: the trip back finds nothing and says the sign-in expired
  }
}

/** what the browser handed back: traded for tokens with the verifier this client kept */
type Back = { code: string } | { error: string; email?: string | undefined };

async function arrived(back: Back, signedIn: SignedIn) {
  const p = pending;
  keep(null);
  if ('error' in back) return tell({ kind: 'failed', error: back.error, email: back.email });
  // a code for a sign-in this client did not start, or one cancelled
  if (!p) return tell({ kind: 'failed', error: 'sso.code_invalid' });
  try {
    const r = await api.ssoExchange(back.code, p.verifier);
    const me = await api.me();
    const ws = me.workspaces.find((w) => w.id === r.workspace_id);
    tell({
      kind: 'signed_in',
      name: me.display_name,
      email: me.email,
      workspace: ws?.name ?? '',
      provider: p.provider,
    });
    signedIn(me, r.workspace_id);
  } catch (e) {
    const code = (e as { code?: string }).code;
    tell({ kind: 'failed', error: code?.startsWith('sso.') ? code : 'sso.code_invalid' });
  }
}

type SignedIn = (me: Me, workspaceId: string) => void;

/** the page in a browser came back from the company's sign-in: `/#sso_code=…` */
function fromThisPage(): Back | null {
  if (!inBrowser) return null;
  const h = new URLSearchParams(location.hash.slice(1));
  const code = h.get(SSO_WEB_CODE);
  const error = h.get(SSO_WEB_ERROR);
  if (!code && !error) return null;
  history.replaceState(null, '', `${location.pathname}${location.search}`);
  if (code && /^[A-Za-z0-9_-]{20,200}$/.test(code)) return { code };
  if (!error || !/^[a-z_.]{1,80}$/.test(error)) return { error: 'sso.code_invalid' };
  return { error, email: h.get('email')?.slice(0, 320) };
}

/** read once at start: the sign-in this page came back from, if it did */
const cameBack = fromThisPage();
export const ssoCameBack = !!cameBack;

/** The sign-in calls for the login screen; none where nothing can come back from the browser. */
export function ssoCalls(): AuthSso | undefined {
  if (!inBrowser && !host.notifications_deepLink.available) return undefined;
  return {
    async start(email) {
      const k = await pkce();
      const s: SsoStart = await api.ssoStart(email, inBrowser ? 'web' : 'desktop', k.challenge);
      keep({ verifier: k.verifier, provider: s.provider_name });
      if (inBrowser) location.assign(s.url);
      else window.open(s.url, '_blank', 'noopener');
      return s;
    },
    open: (url) => void window.open(url, '_blank', 'noopener'),
    copy: (text) => (host.clipboard.available ? host.clipboard.writeText(text) : Promise.resolve()),
    onBack(fn) {
      listeners.add(fn);
      if (waiting) {
        const b = waiting;
        waiting = null;
        fn(b);
      }
      return () => void listeners.delete(fn);
    },
    cancel: () => keep(null),
  };
}

let started = false;
/** listens for the way back, once; `signedIn` runs when a code is traded, after the card is told */
export function listenForSso(signedIn: SignedIn) {
  if (started) return;
  started = true;
  if (cameBack) {
    try {
      const kept = sessionStorage.getItem(KEPT);
      pending = kept ? (JSON.parse(kept) as Pending) : null;
    } catch {
      pending = null;
    }
    void arrived(cameBack, signedIn);
  }
  if (!inBrowser)
    onLink(
      'sso',
      (l) =>
        void arrived('code' in l ? { code: l.code } : { error: l.error, email: l.email }, signedIn),
    );
}
