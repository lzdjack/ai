// Updates of the packaged client (docs/06 §1.3, 07 M2m): electron-updater reads the feed the package
// was built with (app-update.yml, by default the server's /desktop/updates/), checks after start and
// every few hours, downloads in the background and installs when the app quits. A finished download
// shows a system notification; the app menu can check now and restart into the new version. The
// page is not involved: it comes from the server and is new on every load anyway.
import { Notification, app } from 'electron';
import electronUpdater from 'electron-updater';

const { autoUpdater } = electronUpdater;

export interface UpdaterText {
  readyTitle: string;
  /** {version} */
  readyBody: string;
  latest: string;
  failed: string;
}

export interface Updater {
  /** asked from the menu: says the outcome when nothing new is found or the check fails */
  checkNow(): void;
  /** a downloaded version waiting for the quit */
  ready(): string | null;
  installNow(): void;
}

/** null when the client runs unpackaged (pnpm desktop) or the package has no feed */
export function startUpdater(o: {
  hours: number;
  text: UpdaterText;
  changed: () => void;
  tell: (msg: string) => void;
}): Updater | null {
  if (!app.isPackaged) return null;
  let downloaded: string | null = null;
  let asked = false;
  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = true;
  autoUpdater.logger = console;
  autoUpdater.on('update-downloaded', (info) => {
    downloaded = info.version;
    o.changed();
    new Notification({
      title: o.text.readyTitle,
      body: o.text.readyBody.replace('{version}', info.version),
    }).show();
  });
  autoUpdater.on('update-not-available', () => {
    if (asked) o.tell(o.text.latest);
    asked = false;
  });
  autoUpdater.on('error', (e) => {
    console.error('update', e);
    // the system refused what was downloaded (macOS: not signed like this app): nothing to install
    if (downloaded) {
      downloaded = null;
      o.changed();
    }
    if (asked) o.tell(o.text.failed);
    asked = false;
  });
  const check = () => void autoUpdater.checkForUpdates().catch(() => undefined);
  setTimeout(check, 10_000);
  setInterval(check, o.hours * 3600_000).unref();
  return {
    checkNow() {
      asked = true;
      check();
    },
    ready: () => downloaded,
    installNow: () => autoUpdater.quitAndInstall(),
  };
}
