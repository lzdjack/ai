// What the client may ask of the host it runs in (docs/06 §1.3, §10.1): seven
// explicit capabilities. Each one is either there or says why not; nothing is a silent no-op, so a
// screen that needs one shows its own way around it (the web build has no window chrome, M2 brings
// the admin hand-off, M3 the local runner). The shared packages reach the host only through this.

/** why a capability is missing: this host cannot do it, or a later phase brings it */
export type HostUnavailableReason = 'not_in_this_host' | 'later_phase';

export type HostCapability<T> =
  ({ available: true } & T) | { available: false; reason: HostUnavailableReason };

export interface HostClipboard {
  readText(): Promise<string>;
  writeText(text: string): Promise<void>;
  /**
   * Reads without asking: null when reading would put up a permission prompt (a browser that has
   * not been allowed yet) or the host refuses. For looking at the clipboard unasked, such as
   * recognising a copied invitation when the window comes to the front (06 §10.1).
   */
  readTextQuietly(): Promise<string | null>;
}

export interface HostSecureStorage {
  get(key: string): Promise<string | null>;
  /**
   * `persist: false` keeps the value until the app quits (the web build: until the tab closes).
   * Rejects when the host cannot keep it encrypted; the value is then not stored at all.
   */
  set(key: string, value: string, o: { persist: boolean }): Promise<void>;
  remove(key: string): Promise<void>;
}

export interface HostNotice {
  title: string;
  body: string;
  /** opened when the notice is clicked: a `cloudcraft://` link comes back through onOpenLink */
  link: string | null;
}

export interface HostNotificationsDeepLink {
  /** a system notification */
  show(n: HostNotice): Promise<void>;
  /** `cloudcraft://` links opened from outside the app or from a clicked notification */
  onOpenLink(fn: (link: string) => void): () => void;
}

export interface HostFileTransfer {
  /** asks where to save (the web build: the browser's download) */
  save(name: string, data: Blob): Promise<'saved' | 'cancelled'>;
}

export interface HostWindowChrome {
  platform: 'mac' | 'windows' | 'linux';
  /**
   * system: the system draws the title bar and its buttons above the page. inset: the page's top bar
   * is the title bar (it drags the window) and the window buttons sit inside it: macOS's at its left,
   * Windows' over its right end (07 M2m)
   */
  titleBar: 'system' | 'inset';
}

/** M2: opens the enterprise admin (`/admin/#token=…`, signed in by a one-time code) in a browser */
export interface HostAdminHandoff {
  open(url: string): Promise<void>;
}

/** M3: the runner built into the desktop client; its calls come with it (06 §13.6) */
export type HostLocalRunner = Record<string, never>;

export interface HostPlatformAdapter {
  host: 'desktop' | 'web';
  clipboard: HostCapability<HostClipboard>;
  secureStorage: HostCapability<HostSecureStorage>;
  notifications_deepLink: HostCapability<HostNotificationsDeepLink>;
  fileTransfer: HostCapability<HostFileTransfer>;
  windowChrome: HostCapability<HostWindowChrome>;
  adminHandoff: HostCapability<HostAdminHandoff>;
  localRunner: HostCapability<HostLocalRunner>;
}

export const DEEP_LINK_SCHEME = 'cloudcraft:';
/** brings the desktop client to the front without pointing anywhere (/admin's 打开桌面工作台) */
export const DESKTOP_OPEN_LINK = 'cloudcraft://open';

export type DeepLink =
  /** tab: open on the change (「发到 PC」 from the phone) instead of the conversation */
  | { kind: 'ticket'; workspace_id: string; ticket_id: string; tab?: 'code' }
  /** `cloudcraft://join?token=…`: an invitation link opened in the client (06 §10.1) */
  | { kind: 'join'; invitation: string };

/** `cloudcraft://workspaces/<ws>/tickets/<id>[?tab=code]` */
export const ticketLink = (workspaceId: string, ticketId: string, tab?: 'code') =>
  `cloudcraft://workspaces/${encodeURIComponent(workspaceId)}/tickets/${encodeURIComponent(ticketId)}${tab ? `?tab=${tab}` : ''}`;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** what a `cloudcraft://` link points at; anything else (or malformed) is null */
export function parseDeepLink(link: string): DeepLink | null {
  let u: URL;
  try {
    u = new URL(link);
  } catch {
    return null;
  }
  if (u.protocol !== DEEP_LINK_SCHEME) return null;
  if (u.host === 'join') {
    const found = findInvitation(u.searchParams.get('token') ?? '');
    return found ? { kind: 'join', invitation: found } : null;
  }
  const parts = [u.host, ...u.pathname.split('/')].filter(Boolean).map(decodeURIComponent);
  const [a, ws, b, id] = parts;
  if (
    parts.length === 4 &&
    a === 'workspaces' &&
    b === 'tickets' &&
    UUID.test(ws!) &&
    UUID.test(id!)
  )
    return {
      kind: 'ticket',
      workspace_id: ws!,
      ticket_id: id!,
      ...(u.searchParams.get('tab') === 'code' ? { tab: 'code' as const } : {}),
    };
  return null;
}

// Base32 without look-alikes (0/O, 1/I/L), the alphabet of the server's short codes
const CODE = /#CC-([A-HJKMNP-Z2-9]{4})-([A-HJKMNP-Z2-9]{4})-([A-HJKMNP-Z2-9]{4})#/;
const JOIN_URL = /\bhttps?:\/\/[^\s/]+(?:\/[^\s]*)?\/join\/([A-Za-z0-9_-]{32,})(?![A-Za-z0-9_-])/;
const TOKEN = /^[A-Za-z0-9_-]{32,}$/;

/**
 * The invitation in a piece of text, in this product's formats only: a join link
 * `https://<host>/join/<token>` (its token), a short code `#CC-XXXX-XXXX-XXXX#`, or a bare token.
 * Only what this returns is sent to the server, never the text around it (06 §10.1).
 */
export function findInvitation(text: string): string | null {
  if (text.length > 4000) return null;
  const link = JOIN_URL.exec(text);
  if (link) return link[1]!;
  const code = CODE.exec(text);
  if (code) return `#CC-${code[1]}-${code[2]}-${code[3]}#`;
  const t = text.trim();
  return TOKEN.test(t) ? t : null;
}
