// What the client may ask of the host it runs in (docs/06 §1.3, §10.1): eight
// explicit capabilities. Each one is either there or says why not; nothing is a silent no-op, so a
// screen that needs one shows its own way around it (the web build has no window chrome, M2 brings
// the admin hand-off, M3 the local runner). The shared packages reach the host only through this.
import { Value } from 'typebox/value';
import type { FieldFilterOp } from './item-fields.ts';
import { ITEM_TABS, OpenAt, type ItemFilterAt, type ItemTab } from './open-at.ts';
import type { LocalFolder } from './slots.ts';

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

/** the steps of preparing this computer (PC-执行器初始化), in order */
export const LOCAL_RUNNER_STEPS = ['tools', 'register', 'browser', 'connect'] as const;
export type LocalRunnerStep = (typeof LOCAL_RUNNER_STEPS)[number];
/** commands the executor's steps call on this computer */
export type LocalRunnerTool = 'git' | 'node' | 'pnpm' | 'rg';
/** the two executors this computer runs for a personal space, one per key domain (06 §2.10) */
export type LocalRunnerRole = 'bot' | 'release';

export interface LocalRunnerStatus {
  /** none: never prepared for this space, or its executors were removed in 设置 → 执行器 */
  state: 'none' | 'preparing' | 'running' | 'failed';
  /** the step under way, or the one that failed */
  step: LocalRunnerStep | null;
  /** the commands not found (the tools step failed) */
  missing: LocalRunnerTool[];
  /** the browser download, while there is one (no Chrome or Edge on this computer) */
  download: { received_mb: number; total_mb: number; mb_per_s: number } | null;
  /** what went wrong, for 复制出错信息 */
  detail: string | null;
}

/**
 * M3j: the executors built into the desktop client (06 §5.3a). They work for the signed-in user's
 * personal space only; the page registers them (it holds the session) and the host runs them.
 */
export interface HostLocalRunner {
  /** this computer's name, the executors' default name */
  computerName: string;
  status(workspaceId: string): Promise<LocalRunnerStatus>;
  onStatus(fn: (workspaceId: string, s: LocalRunnerStatus) => void): () => void;
  /**
   * Checks the tools, registers the executors not registered yet (`enroll` returns their one-time
   * tokens), gets a browser and starts them. Returns once they are registered; the rest goes on in
   * the background (先进入工作台 · 后台继续准备). Called again after a failure, it starts over.
   */
  prepare(
    workspaceId: string,
    enroll: (roles: LocalRunnerRole[]) => Promise<Partial<Record<LocalRunnerRole, string>>>,
  ): Promise<void>;
  /** starts this computer's executors for the space if they were prepared before (a new app run) */
  resume(workspaceId: string): Promise<void>;
  /** Git: the system's installer; the others: their download page in the browser */
  installTool(tool: LocalRunnerTool): Promise<void>;
  /** the user's home folder, to show paths as ~/… */
  home: string;
  /** 本机代码目录 (M3k): this computer's Bot executor for the space, once it is registered */
  botExecutor(workspaceId: string): Promise<string | null>;
  /** 数据加密 (M3r): this computer's executors for the space and their fingerprints, by executor id */
  fingerprints(workspaceId: string): Promise<Record<string, string[]>>;
  /** the system's choose-folder window; null when it was cancelled */
  pickFolder(): Promise<string | null>;
  /** the Git repositories in each folder */
  scanFolders(roots: string[]): Promise<LocalFolder[]>;
  /** the folders this computer's Bot executor may work in for the space, and no other */
  allowFolders(workspaceId: string, roots: string[]): Promise<void>;
}

/** 登记本机（AC5-4b）的两种用法：隔离的工作区（macOS 沙箱）、直接用这台电脑 */
export type LocalComputerMode = 'sandbox' | 'host';

export interface LocalComputerStatus {
  /** none：这台电脑没为这个空间登记过；starting：正在连；failed：连不上或起不来（detail 是原因） */
  state: 'none' | 'starting' | 'online' | 'offline' | 'failed';
  mode: LocalComputerMode | null;
  detail: string | null;
}

/** 登记前的检查：AI 干活要用的命令、浏览器、这个系统有没有隔离的工作区 */
export interface LocalComputerCheck {
  missing: LocalRunnerTool[];
  /** 找到的浏览器名（Google Chrome、Microsoft Edge…）；null：没找到 */
  browser: string | null;
  sandbox: boolean;
}

/**
 * 登记本机（AC5-4b，06 §16.8 local-host）：桌面端自己跑 AI 同事用的电脑执行器。页面拿登记码（它有登录态），
 * 宿主起执行器、守着它；移除时页面先在服务端移除，再叫宿主删掉这台电脑的身份。
 */
export interface HostLocalComputer {
  status(workspaceId: string): Promise<LocalComputerStatus>;
  onStatus(fn: (workspaceId: string, s: LocalComputerStatus) => void): () => void;
  check(): Promise<LocalComputerCheck>;
  /** 用一次性码登记并起执行器；连上（或失败）才返回 */
  register(
    workspaceId: string,
    mode: LocalComputerMode,
    code: string,
  ): Promise<LocalComputerStatus>;
  /** 换用法：按新的用法重起 */
  setMode(workspaceId: string, mode: LocalComputerMode): Promise<LocalComputerStatus>;
  /** 停掉并删掉这台电脑在这个空间的身份 */
  forget(workspaceId: string): Promise<void>;
  /** 新开客户端：登记过的接着连 */
  resume(workspaceId: string): Promise<void>;
  installTool(tool: LocalRunnerTool): Promise<void>;
}

/**
 * 验证本人（06 D10：不能撤回的动作要本机生物识别）：系统的触控 ID 窗口。unavailable 是这台电脑没有
 * 或没设置生物识别，failed 是没通过或取消。
 */
export interface HostUserPresence {
  verify(reason: string): Promise<'ok' | 'failed' | 'unavailable'>;
}

export interface HostPlatformAdapter {
  host: 'desktop' | 'web';
  clipboard: HostCapability<HostClipboard>;
  secureStorage: HostCapability<HostSecureStorage>;
  notifications_deepLink: HostCapability<HostNotificationsDeepLink>;
  fileTransfer: HostCapability<HostFileTransfer>;
  windowChrome: HostCapability<HostWindowChrome>;
  adminHandoff: HostCapability<HostAdminHandoff>;
  localRunner: HostCapability<HostLocalRunner>;
  localComputer: HostCapability<HostLocalComputer>;
  userPresence: HostCapability<HostUserPresence>;
}

export const DEEP_LINK_SCHEME = 'cloudcraft:';
/** brings the desktop client to the front without pointing anywhere (/admin's 打开桌面工作台) */
export const DESKTOP_OPEN_LINK = 'cloudcraft://open';

export type DeepLink =
  /** tab: open on the change (「发到 PC」 from the phone) instead of the conversation */
  | { kind: 'ticket'; workspace_id: string; ticket_id: string; tab?: ItemTab }
  /** a page of the workbench, or the ticket list filtered (docs/10 §3.6) */
  | { kind: 'page'; workspace_id: string; at: OpenAt }
  /** an AI colleague topic (a card the phone sent to the computer, 「在电脑上提醒我」) */
  | { kind: 'ai_session'; workspace_id: string; session_id: string }
  /** something said that has no ticket yet (06 §16.20.1) */
  | { kind: 'request'; workspace_id: string; request_id: string }
  /** `cloudcraft://join?token=…`: an invitation link opened in the client (06 §10.1) */
  | { kind: 'join'; invitation: string }
  /** `cloudcraft://sso?code=…` / `?error=…`: the company's sign-in finished in the browser (M3p) */
  | { kind: 'sso'; code: string }
  | { kind: 'sso'; error: string; email?: string };

/** `cloudcraft://workspaces/<ws>/tickets/<id>[?tab=<tab>]` */
export const ticketLink = (workspaceId: string, ticketId: string, tab?: ItemTab) =>
  `cloudcraft://workspaces/${encodeURIComponent(workspaceId)}/tickets/${encodeURIComponent(ticketId)}${tab ? `?tab=${tab}` : ''}`;

/** `cloudcraft://workspaces/<ws>/ai/<session>` */
export const aiSessionLink = (workspaceId: string, sessionId: string) =>
  `cloudcraft://workspaces/${encodeURIComponent(workspaceId)}/ai/${encodeURIComponent(sessionId)}`;

/** `cloudcraft://workspaces/<ws>/requests/<id>` */
export const requestLink = (workspaceId: string, requestId: string) =>
  `cloudcraft://workspaces/${encodeURIComponent(workspaceId)}/requests/${encodeURIComponent(requestId)}`;

/** one value of a source field in a link: connector, field, value and the two names the filter chip shows */
const fieldPart = (f: ItemFilterAt['fields'][number], v: { id: string; text: string }) =>
  [f.connector_id, f.key, v.id, f.name, v.text].map(encodeURIComponent).join(':');

function filterOf(q: URLSearchParams): ItemFilterAt | undefined {
  const scope = q.get('scope');
  if (scope !== 'mine' && scope !== 'all') return;
  const fields: ItemFilterAt['fields'] = [];
  for (const raw of q.getAll('field')) {
    const [connector_id = '', key = '', id = '', name = '', text = ''] = raw
      .split(':')
      .map(decodeURIComponent);
    const same = fields.find((f) => f.connector_id === connector_id && f.key === key);
    if (same) same.values.push({ id, text });
    else fields.push({ connector_id, key, name, values: [{ id, text }] });
  }
  const own = q.getAll('item_field').map((raw) => {
    const [key = '', op = '', value = '', name = '', text = ''] = raw
      .split(':')
      .map(decodeURIComponent);
    return { key, op: op as FieldFilterOp, value, name, text };
  });
  return {
    scope,
    kind: q.get('kind') as ItemFilterAt['kind'],
    phase: q.get('phase') as ItemFilterAt['phase'],
    label: q.get('label'),
    fields,
    ...(own.length ? { item_fields: own } : {}),
  };
}

/** the address of a place in the workbench: a ticket, or `cloudcraft://workspaces/<ws>/pages/<page>[?…]` */
export function openLink(workspaceId: string, at: OpenAt): string {
  if (at.ticket_id) return ticketLink(workspaceId, at.ticket_id, at.tab);
  const q = new URLSearchParams();
  if (at.project_id) q.set('project', at.project_id);
  if (at.filter) {
    q.set('scope', at.filter.scope);
    if (at.filter.kind) q.set('kind', at.filter.kind);
    if (at.filter.phase) q.set('phase', at.filter.phase);
    if (at.filter.label) q.set('label', at.filter.label);
    for (const f of at.filter.fields) for (const v of f.values) q.append('field', fieldPart(f, v));
    for (const f of at.filter.item_fields ?? [])
      q.append(
        'item_field',
        [f.key, f.op, f.value, f.name, f.text].map(encodeURIComponent).join(':'),
      );
  }
  const query = q.toString();
  return `cloudcraft://workspaces/${encodeURIComponent(workspaceId)}/pages/${at.page}${query ? `?${query}` : ''}`;
}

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
  if (u.host === 'sso') {
    const code = u.searchParams.get('code') ?? '';
    if (/^[A-Za-z0-9_-]{20,200}$/.test(code)) return { kind: 'sso', code };
    const error = u.searchParams.get('error') ?? '';
    const email = u.searchParams.get('email')?.slice(0, 320);
    if (!/^[a-z_.]{1,80}$/.test(error)) return null;
    return email ? { kind: 'sso', error, email } : { kind: 'sso', error };
  }
  const parts = [u.host, ...u.pathname.split('/')].filter(Boolean).map(decodeURIComponent);
  const [a, ws, b, id] = parts;
  if (parts.length === 4 && a === 'workspaces' && b === 'pages' && UUID.test(ws!)) {
    const project_id = u.searchParams.get('project');
    let filter: ItemFilterAt | undefined;
    try {
      filter = filterOf(u.searchParams);
    } catch {
      return null;
    }
    const at = { page: id, ...(project_id ? { project_id } : {}), ...(filter ? { filter } : {}) };
    return Value.Check(OpenAt, at) ? { kind: 'page', workspace_id: ws!, at } : null;
  }
  if (parts.length === 4 && a === 'workspaces' && b === 'ai' && UUID.test(ws!) && UUID.test(id!))
    return { kind: 'ai_session', workspace_id: ws!, session_id: id! };
  if (
    parts.length === 4 &&
    a === 'workspaces' &&
    b === 'requests' &&
    UUID.test(ws!) &&
    UUID.test(id!)
  )
    return { kind: 'request', workspace_id: ws!, request_id: id! };
  if (
    parts.length === 4 &&
    a === 'workspaces' &&
    b === 'tickets' &&
    UUID.test(ws!) &&
    UUID.test(id!)
  ) {
    const tab = ITEM_TABS.find((x) => x === u.searchParams.get('tab'));
    return {
      kind: 'ticket',
      workspace_id: ws!,
      ticket_id: id!,
      ...(tab ? { tab } : {}),
    };
  }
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
