// What the preload script hands the page as `window.ccHost` (docs/06 §1.3): plain calls into the
// main process. The renderer turns them into the HostPlatformAdapter (renderer/host.ts); the page
// never sees Electron or Node.

export const CHANNEL = {
  clipboardRead: 'host:clipboard:read',
  clipboardWrite: 'host:clipboard:write',
  storageGet: 'host:storage:get',
  storageSet: 'host:storage:set',
  storageRemove: 'host:storage:remove',
  notify: 'host:notify',
  /** links that arrived before the page listened, handed over once */
  takeLinks: 'host:links:take',
  /** main → page: a link to open */
  openLink: 'host:links:open',
  saveFile: 'host:file:save',
} as const;

export interface HostBridge {
  platform: 'mac' | 'windows' | 'linux';
  clipboardRead(): Promise<string>;
  clipboardWrite(text: string): Promise<void>;
  storageGet(key: string): Promise<string | null>;
  storageSet(key: string, value: string, persist: boolean): Promise<void>;
  storageRemove(key: string): Promise<void>;
  notify(n: { title: string; body: string; link: string | null }): Promise<void>;
  /** calls fn with every link, the ones that came before first; returns the unsubscribe */
  onOpenLink(fn: (link: string) => void): () => void;
  saveFile(name: string, data: Uint8Array): Promise<'saved' | 'cancelled'>;
}
