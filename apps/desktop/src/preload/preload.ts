// Preload (sandboxed, context-isolated): exposes the host calls to the page as `window.ccHost` and
// nothing else (docs/06 §1.3). Bundled to CommonJS by build-electron.mjs.
import { contextBridge, ipcRenderer } from 'electron';
import { CHANNEL, titleBarOf, type HostBridge } from '../bridge.ts';

const platform =
  process.platform === 'darwin' ? 'mac' : process.platform === 'win32' ? 'windows' : 'linux';

const bridge: HostBridge = {
  platform,
  titleBar: titleBarOf(process.platform),
  clipboardRead: () => ipcRenderer.invoke(CHANNEL.clipboardRead),
  clipboardWrite: (text) => ipcRenderer.invoke(CHANNEL.clipboardWrite, text),
  storageGet: (key) => ipcRenderer.invoke(CHANNEL.storageGet, key),
  storageSet: (key, value, persist) => ipcRenderer.invoke(CHANNEL.storageSet, key, value, persist),
  storageRemove: (key) => ipcRenderer.invoke(CHANNEL.storageRemove, key),
  notify: (n) => ipcRenderer.invoke(CHANNEL.notify, n),
  onOpenLink(fn) {
    const on = (_: unknown, link: string) => fn(link);
    ipcRenderer.on(CHANNEL.openLink, on);
    void ipcRenderer.invoke(CHANNEL.takeLinks).then((links: string[]) => links.forEach(fn));
    return () => void ipcRenderer.off(CHANNEL.openLink, on);
  },
  saveFile: (name, data) => ipcRenderer.invoke(CHANNEL.saveFile, name, data),
};

contextBridge.exposeInMainWorld('ccHost', bridge);
