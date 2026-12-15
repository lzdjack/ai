// The HostPlatformAdapter of this page (docs/06 §1.3, §10.1): in the desktop client it goes through
// the preload bridge (window.ccHost); opened in a plain browser (development, design checks) it uses
// what the browser has and says what it lacks.
import type {
  HostAdminHandoff,
  HostCapability,
  HostLocalRunner,
  HostNotificationsDeepLink,
  HostPlatformAdapter,
} from '@cloudcraft/core-protocol';
import type { HostBridge, RunnerBridge } from '../bridge.ts';

declare global {
  interface Window {
    ccHost?: HostBridge;
  }
}

const missing = (reason: 'not_in_this_host' | 'later_phase') =>
  ({ available: false, reason }) as const;

/**
 * /admin opens in a browser tab: in the desktop client the main process hands an http(s) window to
 * the system browser (setWindowOpenHandler), so window.open does it in both hosts.
 */
const adminInBrowser: HostCapability<HostAdminHandoff> = {
  available: true,
  async open(url) {
    window.open(url, '_blank', 'noopener');
  },
};

/** The executors built in (M3j): the page registers them, the main process runs them. */
function localRunner(r: RunnerBridge): HostCapability<HostLocalRunner> {
  return {
    available: true,
    computerName: r.computerName,
    status: r.status,
    onStatus: r.onChanged,
    async prepare(ws, enroll) {
      const c = await r.check(ws);
      if (!c.ok) return;
      let tokens = {};
      if (c.register.length)
        try {
          tokens = await enroll(c.register);
        } catch (e) {
          return r.fail(ws, (e as Error).message || String(e));
        }
      await r.start(ws, tokens);
    },
    resume: r.resume,
    installTool: r.install,
    home: r.home,
    botExecutor: r.botExecutor,
    fingerprints: r.fingerprints,
    pickFolder: r.pickFolder,
    scanFolders: r.scanFolders,
    allowFolders: r.allowFolders,
  };
}

function desktopHost(b: HostBridge): HostPlatformAdapter {
  return {
    host: 'desktop',
    clipboard: {
      available: true,
      readText: b.clipboardRead,
      writeText: b.clipboardWrite,
      // the desktop app asks nobody; the main process only answers while the window is in front
      readTextQuietly: b.clipboardRead,
    },
    secureStorage: {
      available: true,
      get: b.storageGet,
      set: (k, v, o) => b.storageSet(k, v, o.persist),
      remove: b.storageRemove,
    },
    notifications_deepLink: { available: true, show: b.notify, onOpenLink: b.onOpenLink },
    fileTransfer: {
      available: true,
      save: async (name, data) => b.saveFile(name, new Uint8Array(await data.arrayBuffer())),
    },
    windowChrome: { available: true, platform: b.platform, titleBar: b.titleBar ?? 'system' },
    adminHandoff: adminInBrowser,
    // none in a client with no executors to run (a checkout without them, a package built without)
    localRunner: b.runner ? localRunner(b.runner) : missing('not_in_this_host'),
    localComputer: b.runner
      ? {
          available: true,
          status: b.runner.computer.status,
          onStatus: b.runner.computer.onChanged,
          check: b.runner.computer.check,
          register: b.runner.computer.register,
          setMode: b.runner.computer.setMode,
          forget: b.runner.computer.forget,
          resume: b.runner.computer.resume,
          installTool: b.runner.computer.install,
        }
      : missing('not_in_this_host'),
    userPresence: b.verifyMe
      ? { available: true, verify: b.verifyMe }
      : missing('not_in_this_host'),
  };
}

function webNotifications(): HostCapability<HostNotificationsDeepLink> {
  if (typeof Notification === 'undefined') return missing('not_in_this_host');
  const clicked = new Set<(link: string) => void>();
  return {
    available: true,
    async show(n) {
      if (Notification.permission === 'default') await Notification.requestPermission();
      if (Notification.permission !== 'granted') throw new Error('notifications not allowed');
      const note = new Notification(n.title, { body: n.body });
      note.onclick = () => {
        window.focus();
        if (n.link) for (const fn of clicked) fn(n.link);
      };
    },
    // a browser tab is not opened by cloudcraft:// links; only its own notices come back here
    onOpenLink(fn) {
      clicked.add(fn);
      return () => void clicked.delete(fn);
    },
  };
}

/** Only once the browser has been allowed to: reading otherwise puts up its permission prompt. */
async function webReadQuietly(): Promise<string | null> {
  if (!document.hasFocus()) return null;
  try {
    const p = await navigator.permissions.query({ name: 'clipboard-read' as PermissionName });
    if (p.state !== 'granted') return null;
    return await navigator.clipboard.readText();
  } catch {
    // no such permission here (Firefox, Safari): those ask on every read, so not unasked
    return null;
  }
}

function webHost(): HostPlatformAdapter {
  const box = (persist: boolean) => (persist ? localStorage : sessionStorage);
  return {
    host: 'web',
    clipboard: navigator.clipboard
      ? {
          available: true,
          readText: () => navigator.clipboard.readText(),
          writeText: (t) => navigator.clipboard.writeText(t),
          readTextQuietly: webReadQuietly,
        }
      : missing('not_in_this_host'),
    secureStorage: {
      available: true,
      get: async (k) => localStorage.getItem(k) ?? sessionStorage.getItem(k),
      async set(k, v, o) {
        localStorage.removeItem(k);
        sessionStorage.removeItem(k);
        box(o.persist).setItem(k, v);
      },
      async remove(k) {
        localStorage.removeItem(k);
        sessionStorage.removeItem(k);
      },
    },
    notifications_deepLink: webNotifications(),
    fileTransfer: {
      available: true,
      async save(name, data) {
        const a = document.createElement('a');
        a.href = URL.createObjectURL(data);
        a.download = name;
        a.click();
        setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
        return 'saved';
      },
    },
    windowChrome: missing('not_in_this_host'),
    adminHandoff: adminInBrowser,
    localRunner: missing('not_in_this_host'),
    localComputer: missing('not_in_this_host'),
    userPresence: missing('not_in_this_host'),
  };
}

export const host: HostPlatformAdapter = window.ccHost ? desktopHost(window.ccHost) : webHost();
