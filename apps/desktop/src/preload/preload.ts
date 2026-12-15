// Preload (sandboxed, context-isolated): exposes the host calls to the page as `window.ccHost` and
// nothing else (docs/06 §1.3). Bundled to CommonJS by build-electron.mjs.
import { contextBridge, ipcRenderer } from 'electron';
import {
  CHANNEL,
  HOME_ARG,
  RUNNER_ARG,
  titleBarOf,
  type HostBridge,
  type RunnerBridge,
} from '../bridge.ts';

const platform =
  process.platform === 'darwin' ? 'mac' : process.platform === 'win32' ? 'windows' : 'linux';

/** the main process says whether this build runs executors, and this computer's name */
const runnerArg = process.argv.find((a) => a.startsWith(RUNNER_ARG));
const homeArg = process.argv.find((a) => a.startsWith(HOME_ARG)) ?? HOME_ARG;
const runner: RunnerBridge | undefined = runnerArg
  ? {
      computerName: decodeURIComponent(runnerArg.slice(RUNNER_ARG.length)),
      status: (ws) => ipcRenderer.invoke(CHANNEL.runnerStatus, ws),
      check: (ws) => ipcRenderer.invoke(CHANNEL.runnerCheck, ws),
      start: (ws, tokens) => ipcRenderer.invoke(CHANNEL.runnerStart, ws, tokens),
      fail: (ws, detail) => ipcRenderer.invoke(CHANNEL.runnerFail, ws, detail),
      resume: (ws) => ipcRenderer.invoke(CHANNEL.runnerResume, ws),
      install: (tool) => ipcRenderer.invoke(CHANNEL.runnerInstall, tool),
      home: decodeURIComponent(homeArg.slice(HOME_ARG.length)),
      botExecutor: (ws) => ipcRenderer.invoke(CHANNEL.runnerBot, ws),
      fingerprints: (ws) => ipcRenderer.invoke(CHANNEL.runnerFingerprints, ws),
      pickFolder: () => ipcRenderer.invoke(CHANNEL.folderPick),
      scanFolders: (roots) => ipcRenderer.invoke(CHANNEL.folderScan, roots),
      allowFolders: (ws, roots) => ipcRenderer.invoke(CHANNEL.folderAllow, ws, roots),
      onChanged(fn) {
        const on = (_: unknown, ws: string, s: Parameters<typeof fn>[1]) => fn(ws, s);
        ipcRenderer.on(CHANNEL.runnerChanged, on);
        return () => void ipcRenderer.off(CHANNEL.runnerChanged, on);
      },
      computer: {
        status: (ws) => ipcRenderer.invoke(CHANNEL.computerStatus, ws),
        check: () => ipcRenderer.invoke(CHANNEL.computerCheck),
        register: (ws, mode, code) => ipcRenderer.invoke(CHANNEL.computerRegister, ws, mode, code),
        setMode: (ws, mode) => ipcRenderer.invoke(CHANNEL.computerSetMode, ws, mode),
        forget: (ws) => ipcRenderer.invoke(CHANNEL.computerForget, ws),
        resume: (ws) => ipcRenderer.invoke(CHANNEL.computerResume, ws),
        install: (tool) => ipcRenderer.invoke(CHANNEL.computerInstall, tool),
        onChanged(fn) {
          const on = (_: unknown, ws: string, s: Parameters<typeof fn>[1]) => fn(ws, s);
          ipcRenderer.on(CHANNEL.computerChanged, on);
          return () => void ipcRenderer.off(CHANNEL.computerChanged, on);
        },
      },
    }
  : undefined;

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
  ...(process.platform === 'darwin'
    ? { verifyMe: (reason: string) => ipcRenderer.invoke(CHANNEL.verifyMe, reason) }
    : {}),
  ...(runner ? { runner } : {}),
};

contextBridge.exposeInMainWorld('ccHost', bridge);
