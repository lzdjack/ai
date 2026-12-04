// /admin's calls (docs/06 §10.1): same origin, the HttpOnly cookie rides along by itself and is never
// read here; no Bearer token ever. Writes carry the session's CSRF token.
import {
  ADMIN_CSRF_HEADER,
  type AdminHandoffPreview,
  type AdminSession,
  type Member,
  type OrgUnitRow,
  type RoleRow,
} from '@cloudcraft/core-protocol';

export class AdminApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly data?: Record<string, unknown>,
  ) {
    super(message);
  }
}

let csrf = '';
let locale = 'zh-CN';
/** the server writes its error messages in the language on screen (06 §9.3) */
export const setRequestLocale = (l: string) => {
  locale = l;
};

async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  const r = await fetch(path, {
    method,
    credentials: 'same-origin',
    headers: {
      'accept-language': locale,
      ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
      ...(method !== 'GET' && csrf ? { [ADMIN_CSRF_HEADER]: csrf } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await r.text();
  const json = (text ? JSON.parse(text) : {}) as Record<string, unknown>;
  if (!r.ok)
    throw new AdminApiError(
      r.status,
      String(json.code ?? 'common.internal'),
      String(json.message ?? r.statusText),
      json.data as Record<string, unknown> | undefined,
    );
  return json as T;
}

const signedIn = (s: AdminSession) => {
  csrf = s.csrf_token;
  return s;
};
const items = <T>(p: Promise<{ items: T[] }>) => p.then((r) => r.items);

export const adminApi = {
  /** names the workspace; the code stays usable */
  preview: (token: string) =>
    call<AdminHandoffPreview>('POST', '/v1/auth/admin-handoff/preview', { token }),
  /** uses the code; the cookie is set by the answer */
  exchange: (token: string) =>
    call<AdminSession>('POST', '/v1/auth/admin-handoff/exchange', { token }).then(signedIn),
  session: () => call<AdminSession>('GET', '/admin/api/session').then(signedIn),
  logout: () => call<unknown>('POST', '/admin/api/logout'),
  orgUnits: () => items(call<{ items: OrgUnitRow[] }>('GET', '/admin/api/org-units')),
  members: () => items(call<{ items: Member[] }>('GET', '/admin/api/members')),
  roles: () => items(call<{ items: RoleRow[] }>('GET', '/admin/api/roles')),
  /** /admin's own change stream (ws_tickets channel 'admin'), with a ticket good for 15 seconds */
  async streamUrl(): Promise<string> {
    const { ticket } = await call<{ ticket: string }>('POST', '/admin/api/ws-ticket');
    const scheme = location.protocol === 'https:' ? 'wss' : 'ws';
    return `${scheme}://${location.host}/admin/api/ws?ticket=${encodeURIComponent(ticket)}`;
  },
};
