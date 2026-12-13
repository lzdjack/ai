// The error page (01「桌面客户端出错页」, reference/images/splash/PC-桌面端出错-*): the window is never
// left blank. The main process shows it when the workbench cannot be loaded (the server unreachable
// or answering with an error, the page crashed, hung or never drew), the renderer when the page
// itself throws while drawing. One markup for both; it uses only the tokens' classes, so the caller
// brings tokens/theme.css and tokens/components.css.

/** why the workbench is not on screen */
export type Failure =
  /** the page could not be fetched: `name` is the network error's name (ERR_CONNECTION_REFUSED) */
  | { kind: 'net'; code: number; name: string; seconds?: number }
  /** the server answered the page with an error status */
  | { kind: 'server'; status: number; text: string }
  /** the page was fetched but is not there: its process died or hung, it drew nothing, or it threw */
  | {
      kind: 'page';
      why: 'crashed' | 'oom' | 'killed' | 'hung' | 'blank' | 'error';
      seconds?: number;
      detail?: string;
    };

export interface ErrorView {
  url: string;
  failure: Failure;
  at: Date;
  /** loads tried and failed in a row (net, server) */
  tries: number;
  /** seconds to the next automatic retry; null: none */
  retrySeconds: number | null;
  version?: string;
  /** the logo's image source */
  logo: string;
}

export type Translate = (key: string, values?: Record<string, string | number>) => string;

const NET_REASON: Record<string, string> = {
  ERR_CONNECTION_REFUSED: 'refused',
  ERR_NAME_NOT_RESOLVED: 'name',
  ERR_NAME_RESOLUTION_FAILED: 'name',
  ERR_INTERNET_DISCONNECTED: 'offline',
  ERR_NETWORK_CHANGED: 'offline',
  ERR_ADDRESS_UNREACHABLE: 'unreachable',
  ERR_CONNECTION_TIMED_OUT: 'timeout',
  ERR_TIMED_OUT: 'timeout',
  ERR_CONNECTION_RESET: 'reset',
  ERR_CONNECTION_CLOSED: 'reset',
  ERR_EMPTY_RESPONSE: 'reset',
};

/** statuses with words of their own */
const KNOWN_STATUS = new Set([404, 500, 502, 503, 504]);

/** the failure in words a user reads */
export function reasonOf(f: Failure, t: Translate): string {
  if (f.kind === 'server')
    return KNOWN_STATUS.has(f.status)
      ? t(`desktop.error.reason.status_${f.status}`)
      : t('desktop.error.reason.status', { status: f.status });
  if (f.kind === 'net' && f.seconds) return t('desktop.error.reason.slow', { seconds: f.seconds });
  if (f.kind === 'page')
    return f.why === 'error'
      ? t('desktop.error.reason.page_error', { detail: f.detail ?? '' })
      : t(`desktop.error.reason.page_${f.why}`, { seconds: f.seconds ?? 0 });
  if (/^ERR_CERT_|^ERR_SSL_/.test(f.name)) return t('desktop.error.reason.cert');
  const r = NET_REASON[f.name];
  return r
    ? t(`desktop.error.reason.${r}`, { seconds: f.seconds ?? 0 })
    : t('desktop.error.reason.net');
}

const esc = (s: string) =>
  s.replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!,
  );
const pad = (n: number) => String(n).padStart(2, '0');
const clock = (d: Date) => `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;

/** the page's own styles, on top of the tokens (the design's gen-desktop-error.py) */
export const ERROR_STYLE = `
.cc-err{position:fixed;inset:0;overflow:hidden;background:var(--wall);font-family:var(--font);color:var(--text);-webkit-app-region:drag;user-select:none}
.cc-err-ring{position:absolute;border-radius:50%;border:1px solid color-mix(in srgb,var(--text) 6%,transparent);left:50%;top:calc(50% - 150px);transform:translate(-50%,-50%)}
.cc-err-aura{position:absolute;width:300px;height:300px;left:50%;top:calc(50% - 210px);transform:translate(-50%,-50%);border-radius:50%;background:conic-gradient(from 210deg,var(--blue),var(--purple),var(--red),var(--orange),var(--teal),var(--blue));filter:blur(70px);opacity:.26}
html.dark .cc-err-aura{opacity:.32}
.cc-err-stage{position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;padding:24px}
.cc-err-ic{position:relative}
.cc-err-ic img{width:112px;height:112px;display:block;filter:grayscale(.35);opacity:.92}
.cc-err-badge{position:absolute;right:-6px;bottom:-4px;width:34px;height:34px;border-radius:50%;display:flex;align-items:center;justify-content:center;font-size:20px;font-weight:800;border:3px solid var(--surface)}
.cc-err-h{font-size:26px;font-weight:700;margin-top:26px;letter-spacing:.5px}
.cc-err-p{font-size:14.5px;line-height:1.7;color:var(--text-2);margin-top:10px;text-align:center;max-width:520px}
.cc-err-card{width:520px;max-width:100%;box-sizing:border-box;margin-top:26px;padding:6px 18px;-webkit-app-region:no-drag;user-select:text}
.cc-err-kv{display:flex;align-items:baseline;gap:16px;padding:11px 0;font-size:13.5px}
.cc-err-kv+.cc-err-kv{border-top:1px solid var(--hair)}
.cc-err-kv b{width:64px;flex:none;color:var(--text-3);font-weight:500}
.cc-err-kv span{min-width:0;overflow-wrap:anywhere}
.cc-err-kv .mono{font-size:13px}
.cc-err-acts{display:flex;gap:12px;margin-top:26px;-webkit-app-region:no-drag}
.cc-err-acts .cc-btn-pri{min-width:120px}
.cc-err-auto{display:inline-flex;align-items:center;gap:8px;margin-top:16px;font-size:12.5px;color:var(--text-3)}
.cc-err-spin{width:12px;height:12px;border-radius:50%;border:2px solid color-mix(in srgb,var(--text) 15%,transparent);border-top-color:var(--blue);animation:cc-err-spin 1s linear infinite}
@keyframes cc-err-spin{to{transform:rotate(360deg)}}
.cc-err-ver{position:absolute;right:30px;top:26px;font-size:12px;color:var(--text-3)}
`;

/** the page's markup, and the text「复制出错信息」puts on the clipboard */
export function errorPage(v: ErrorView, t: Translate): { body: string; copy: string } {
  const f = v.failure;
  const title = t(`desktop.error.${f.kind}.title`);
  const reason = reasonOf(f, t);
  const when =
    f.kind === 'page'
      ? clock(v.at)
      : t('desktop.error.tries', { time: clock(v.at), count: Math.max(1, v.tries) });
  const rows: [string, string, boolean][] = [
    [t('desktop.error.row.url'), v.url, true],
    [t('desktop.error.row.reason'), reason, false],
    [t('desktop.error.row.time'), when, false],
  ];
  const kv = rows
    .map(
      ([k, val, mono]) =>
        `<div class="cc-err-kv"><b>${esc(k)}</b><span${mono ? ' class="mono"' : ''}>${esc(val)}</span></div>`,
    )
    .join('');
  const auto =
    v.retrySeconds === null
      ? ''
      : `<div class="cc-err-auto"><span class="cc-err-spin"></span><span data-countdown="${v.retrySeconds}" data-text="${esc(t('desktop.error.auto'))}">${esc(t('desktop.error.auto', { seconds: v.retrySeconds }))}</span></div>`;
  const ver = v.version ? `<span class="cc-err-ver">v${esc(v.version)}</span>` : '';
  const body = `<div class="cc-err">
<div class="cc-err-ring" style="width:620px;height:620px"></div>
<div class="cc-err-ring" style="width:900px;height:900px"></div>
<div class="cc-err-aura"></div>${ver}
<div class="cc-err-stage">
<div class="cc-err-ic"><img src="${esc(v.logo)}" alt=""><span class="cc-err-badge cc-btn-danger-solid">!</span></div>
<div class="cc-err-h">${esc(title)}</div>
<div class="cc-err-p">${esc(t(`desktop.error.${f.kind}.body`)).replace('\n', '<br>')}</div>
<div class="cc-err-card glass cc-card">${kv}</div>
<div class="cc-err-acts">
<button class="cc-btn cc-btn-lg cc-btn-pri" data-act="retry">${esc(t(f.kind === 'page' ? 'desktop.error.reload' : 'desktop.error.retry'))}</button>
<button class="cc-btn cc-btn-lg cc-btn-glass" data-act="copy" data-done="${esc(t('desktop.error.copied'))}">${esc(t('desktop.error.copy'))}</button>
</div>${auto}
</div></div>`;
  const detail =
    f.kind === 'net'
      ? `${f.name} (${f.code})`
      : f.kind === 'server'
        ? `HTTP ${f.status} ${f.text}`.trim()
        : `${f.why}${f.detail ? `: ${f.detail}` : ''}`;
  const copy = [
    `${t('app.name')}${v.version ? ` ${v.version}` : ''} · ${title}`,
    `${t('desktop.error.row.url')}: ${v.url}`,
    `${t('desktop.error.row.reason')}: ${reason} [${detail}]`,
    `${t('desktop.error.row.time')}: ${v.at.toISOString()} · ${Math.max(1, v.tries)}`,
  ].join('\n');
  return { body, copy };
}

/**
 * Wires the buttons and the countdown. Self-contained (no outside names): the main process inlines
 * its source into the page it builds.
 */
export function wireErrorPage(root: ParentNode, retry: () => void, copy: string) {
  root.querySelector('[data-act="retry"]')?.addEventListener('click', retry);
  const btn = root.querySelector<HTMLElement>('[data-act="copy"]');
  btn?.addEventListener('click', () => {
    const done = () => {
      const was = btn.textContent;
      btn.textContent = btn.dataset.done ?? was;
      setTimeout(() => (btn.textContent = was), 1600);
    };
    const area = document.createElement('textarea');
    area.value = copy;
    area.style.position = 'fixed';
    area.style.opacity = '0';
    document.body.appendChild(area);
    area.select();
    document.execCommand('copy');
    area.remove();
    done();
  });
  const cd = root.querySelector<HTMLElement>('[data-countdown]');
  if (cd) {
    let left = Number(cd.dataset.countdown);
    const tmpl = cd.dataset.text ?? '';
    const tick = setInterval(() => {
      left -= 1;
      if (left <= 0) {
        clearInterval(tick);
        retry();
        return;
      }
      cd.textContent = tmpl.replace('{seconds}', String(left));
    }, 1000);
  }
}
