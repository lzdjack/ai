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
  /** the system draws the title bar and its buttons above the page */
  titleBar: 'system';
}

/** M2: opens the enterprise admin (`/admin`) in the system browser, signed in */
export interface HostAdminHandoff {
  open(path: string): Promise<void>;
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

export type DeepLink = { kind: 'ticket'; workspace_id: string; ticket_id: string };

/** `cloudcraft://workspaces/<ws>/tickets/<id>` */
export const ticketLink = (workspaceId: string, ticketId: string) =>
  `cloudcraft://workspaces/${encodeURIComponent(workspaceId)}/tickets/${encodeURIComponent(ticketId)}`;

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
  const parts = [u.host, ...u.pathname.split('/')].filter(Boolean).map(decodeURIComponent);
  const [a, ws, b, id] = parts;
  if (
    parts.length === 4 &&
    a === 'workspaces' &&
    b === 'tickets' &&
    UUID.test(ws!) &&
    UUID.test(id!)
  )
    return { kind: 'ticket', workspace_id: ws!, ticket_id: id! };
  return null;
}
