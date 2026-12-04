// Contracts of the enterprise admin `/admin` (docs/06 §10.1): the desktop signs a 60-second one-time
// code, the browser carries it in the URL fragment and trades it for an HttpOnly cookie; writes under
// /admin/api also carry the CSRF token. Wire fields are snake_case.
import { Type, type Static } from 'typebox';

const Uuid = Type.String({ format: 'uuid' });

/** Seconds a handoff code lives (06 §10.1). */
export const ADMIN_HANDOFF_SECONDS = 60;
/** The header writes under /admin/api must carry. */
export const ADMIN_CSRF_HEADER = 'x-csrf-token';
/** Where the admin app lives, same origin as the API. */
export const ADMIN_BASE_PATH = '/admin/';
/** The permission that lets someone into /admin. */
export const ADMIN_PERMISSION = 'core:workspace:manage';

/** `POST /v1/workspaces/:ws/admin-handoff`: the code goes into `/admin/#token=<token>`. */
export const AdminHandoff = Type.Object({ token: Type.String(), expires_in: Type.Integer() });
export type AdminHandoff = Static<typeof AdminHandoff>;

export const AdminHandoffRequest = Type.Object({
  token: Type.String({ minLength: 20, maxLength: 200 }),
});
export type AdminHandoffRequest = Static<typeof AdminHandoffRequest>;

/** What the confirmation page names before the code is used (the code stays valid). */
export const AdminHandoffPreview = Type.Object({
  workspace_id: Uuid,
  workspace_name: Type.String(),
});
export type AdminHandoffPreview = Static<typeof AdminHandoffPreview>;

/** The signed-in /admin: who, which workspace, and the CSRF token for its writes. */
export const AdminSession = Type.Object({
  user: Type.Object({ id: Uuid, display_name: Type.String(), email: Type.String() }),
  workspace: Type.Object({ id: Uuid, name: Type.String(), slug: Type.String() }),
  csrf_token: Type.String(),
  expires_at: Type.String(),
});
export type AdminSession = Static<typeof AdminSession>;

/** The `/admin/#token=…` link of a handoff code on the page's own origin. */
export const adminHandoffUrl = (origin: string, token: string) =>
  `${origin.replace(/\/$/, '')}${ADMIN_BASE_PATH}#token=${encodeURIComponent(token)}`;

/** The code in a `#token=…` fragment, or null. */
export function readAdminHandoffToken(hash: string): string | null {
  const t = new URLSearchParams(hash.replace(/^#/, '')).get('token');
  return t && /^[A-Za-z0-9_-]{20,200}$/.test(t) ? t : null;
}
