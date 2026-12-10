// Never a blank window (01「桌面客户端出错页」): watches the window's page and, when the workbench is
// not on screen, loads the error page built into the client in its place. The cases:
//   - the page could not be fetched (did-fail-load), or nothing came within `loadSeconds`;
//   - the server answered it with an error status (did-navigate, 4xx / 5xx);
//   - its process died (render-process-gone), or stopped answering for `hungSeconds` (a heartbeat:
//     Electron's `unresponsive` waits for input the page does not answer, and may never come);
//   - it loaded but drew nothing into #root within `blankSeconds`.
// A page that throws while drawing is the renderer's own error boundary (renderer/error-boundary.tsx).
// Fetch and server failures retry by themselves every `retrySeconds`; the others wait for「重新加载」.
import type { BrowserWindow } from 'electron';
import logo from '@cloudcraft/ui-kit/assets/app-logo.svg';
import components from '../../../../tokens/components.css';
import theme from '../../../../tokens/theme.css';
import {
  ERROR_STYLE,
  errorPage,
  wireErrorPage,
  type Failure,
  type Translate,
} from '../error-page.ts';

export interface GuardOptions {
  page: URL;
  t: Translate;
  version?: string;
  loadSeconds: number;
  retrySeconds: number;
  blankSeconds: number;
  hungSeconds: number;
}

const DRAWN = `(() => { const r = document.getElementById('root'); return !!r && r.childElementCount > 0; })()`;

export function guardPage(win: BrowserWindow, o: GuardOptions) {
  const wc = win.webContents;
  let tries = 0;
  let loadTimer: NodeJS.Timeout | undefined;
  let blankTimer: NodeJS.Timeout | undefined;
  let beat: NodeJS.Timeout | undefined;
  let hung = false;
  /** this load of the page already failed: the finish that follows is Chromium's error page or the
   * server's, not the workbench, and its own error page is on the way */
  let failed = false;
  const onPage = (url: string) => {
    try {
      return new URL(url).origin === o.page.origin;
    } catch {
      return false;
    }
  };
  const clear = () => {
    clearTimeout(loadTimer);
    clearInterval(blankTimer);
    blankTimer = undefined;
    clearInterval(beat);
  };

  /** asks the page every second; one unanswered for `hungSeconds` ends it (not while DevTools is open:
   * a breakpoint holds the page too) */
  function heartbeat() {
    let asked = 0;
    clearInterval(beat);
    beat = setInterval(() => {
      if (wc.isDevToolsOpened()) return;
      if (!asked) {
        asked = Date.now();
        wc.executeJavaScript('1').then(
          () => (asked = 0),
          () => (asked = 0),
        );
      } else if (Date.now() - asked >= o.hungSeconds * 1000) {
        clearInterval(beat);
        hung = true;
        wc.forcefullyCrashRenderer();
      }
    }, 1000);
  }

  function fail(failure: Failure) {
    if (win.isDestroyed()) return;
    clear();
    failed = true;
    if (failure.kind !== 'page') tries += 1;
    const auto = failure.kind === 'page' ? null : o.retrySeconds;
    const { body, copy } = errorPage(
      {
        url: o.page.href,
        failure,
        at: new Date(),
        tries,
        retrySeconds: auto,
        version: o.version,
        logo,
      },
      o.t,
    );
    const html = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; script-src 'unsafe-inline'">
<title>${o.t('app.name')}</title>
<script>if (matchMedia('(prefers-color-scheme: dark)').matches) document.documentElement.classList.add('dark')</script>
<style>${theme}${components}${ERROR_STYLE}</style></head><body>${body}
<script>(${wireErrorPage.toString()})(document, () => location.replace(${JSON.stringify(o.page.href)}), ${JSON.stringify(copy)})</script>
</body></html>`;
    void wc.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
    if (!win.isVisible()) win.show();
  }

  wc.on('did-start-navigation', (d) => {
    if (!d.isMainFrame || d.isSameDocument || !onPage(d.url)) return;
    clear();
    failed = false;
    loadTimer = setTimeout(() => {
      wc.stop();
      fail({ kind: 'net', code: -7, name: 'ERR_TIMED_OUT', seconds: o.loadSeconds });
    }, o.loadSeconds * 1000);
  });
  wc.on('did-fail-load', (_e, code, name, url, isMainFrame) => {
    // -3: aborted, by a newer navigation or the timeout above
    if (!isMainFrame || code === -3 || !onPage(url)) return;
    fail({ kind: 'net', code, name });
  });
  wc.on('did-navigate', (_e, url, status, text) => {
    if (!onPage(url)) return;
    clearTimeout(loadTimer);
    if (status >= 400) fail({ kind: 'server', status, text });
  });
  wc.on('did-finish-load', () => {
    if (!onPage(wc.getURL()) || failed) return;
    clearTimeout(loadTimer);
    const started = Date.now();
    clearInterval(blankTimer);
    const timer = setInterval(() => {
      // timed here, not on the answer: a page stuck from the start never answers
      if (Date.now() - started >= o.blankSeconds * 1000) {
        fail({ kind: 'page', why: 'blank', seconds: o.blankSeconds });
        return;
      }
      wc.executeJavaScript(DRAWN, true).then(
        (drawn: boolean) => {
          // an answer that comes after this check was stopped is not about the page on screen
          if (!drawn || blankTimer !== timer) return;
          clearInterval(timer);
          blankTimer = undefined;
          tries = 0;
          heartbeat();
        },
        () => undefined,
      );
    }, 1000);
    blankTimer = timer;
  });
  wc.on('render-process-gone', (_e, d) => {
    if (d.reason === 'clean-exit') return;
    const why = hung
      ? 'hung'
      : d.reason === 'oom'
        ? 'oom'
        : d.reason === 'killed'
          ? 'killed'
          : 'crashed';
    hung = false;
    fail({ kind: 'page', why, seconds: o.hungSeconds });
  });
  win.on('closed', clear);
}
