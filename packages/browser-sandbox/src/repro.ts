// Host side of one browser repro run (docs/06 §5.2, §5.7): starts the browser container (no network),
// answers every request it makes through DistAssetMatcher (mock rules first), drives the declarative
// steps and records screenshots, the replacement invariants and the page's own errors (redacted); with
// `record`, also the video, replay.json and, for a run that went against expectation, the trace.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type {
  AgentSandbox,
  BrowserLocator,
  BrowserRepro,
  BrowserRunFacts,
  BrowserStep,
  MockRule,
  ReplayFile,
} from '@cloudcraft/core-protocol';
import { locatorError } from '@cloudcraft/core-protocol';
import { INTEGRITY_GUARD, rewriteEntry } from './entry.ts';
import { DistAssetMatcher } from './matcher.ts';
import { Recorder, redactTrace, sha256Of, type Encode, type NoVideo } from './record.ts';
import { signIn, type SignInAccount } from './login.ts';
import { fetchUpstream, openBrowser, type Msg } from './session.ts';

export interface BrowserRunOptions {
  /** starts the browser in the sandbox: the browser image, no network, workdir /tmp */
  sandbox: AgentSandbox;
  repro: BrowserRepro;
  distDir: string;
  envUrl: string;
  assetUrlPatterns: string[];
  /** screenshots go here as <prefix>-<name>.png */
  outDir: string;
  prefix: string;
  signal?: AbortSignal;
  timeoutMs?: number;
  /** answers injected for matching requests (06 §5.2 route interception, §14.6 item 6) */
  mockRules?: MockRule[];
  /** record the run (06 §5.2) and encode the video with this; replay.json does not need it */
  record?: Encode;
  /** what this run should do; a trace is kept when it does otherwise (default: pass) */
  expectPass?: boolean;
  /** values to take out of the trace wherever they appear (accounts, cookies) */
  secrets?: string[];
  /** the environment account the repro names: signed in on the entry page before the steps */
  login?: SignInAccount;
}

export interface BrowserStepResult {
  step: number;
  op: string;
  ok: boolean;
  ms: number;
  error?: string;
  actual?: string | null;
  /** on the video's clock, when recorded */
  start_ms?: number;
  end_ms?: number;
}

export interface BrowserRunResult extends BrowserRunFacts {
  /** index of the first step that did not hold */
  failed_step: number | null;
  steps: BrowserStepResult[];
  screenshots: { name: string; file: string; sha256: string }[];
  console_errors: string[];
  network_errors: { url: string; status: number }[];
  /** requests refused because they left the allowed origins */
  denied: string[];
  /** old production chunks the page asked for (STALE_PROD_CHUNK_REQUESTED) */
  stale: string[];
  /** the recorded session (06 §5.2): video, replay.json, and the trace of a run gone unexpectedly */
  video?: { file: string; sha256: string };
  no_video?: NoVideo;
  replay?: { file: string; sha256: string; duration_ms: number };
  trace?: { file: string; sha256: string };
  error?: string;
  ms: number;
}

const SECRET_PARAM = /^(token|access_token|auth|authorization|session|sid|key|api_key|password)$/i;
/** Query values that look like credentials are masked before anything is stored. */
export function redactUrl(raw: string): string {
  try {
    const u = new URL(raw);
    for (const k of [...u.searchParams.keys()])
      if (SECRET_PARAM.test(k)) u.searchParams.set(k, '***');
    return u.href;
  } catch {
    return raw.slice(0, 200);
  }
}
export const redactText = (s: string) =>
  s.replace(/(cookie|authorization|token|set-cookie)(["']?\s*[:=]\s*)[^\s,;"']+/gi, '$1$2***');

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.map': 'application/json',
};

/** The mock rule that answers a request: the first whose prefix and method match. */
export function mockFor(rules: MockRule[], envUrl: string, url: string, method: string) {
  return rules.find(
    (r) =>
      url.startsWith(new URL(r.url, envUrl).href) &&
      (!r.method || r.method.toUpperCase() === method.toUpperCase()),
  );
}

export const mockAnswer = (r: MockRule, origin?: string) => ({
  status: r.status,
  headers: {
    'content-type': r.content_type ?? 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    ...(origin ? { 'access-control-allow-origin': origin, vary: 'Origin' } : {}),
  },
  body: Buffer.from(r.body).toString('base64'),
});

export async function runBrowserRepro(o: BrowserRunOptions): Promise<BrowserRunResult> {
  const started = Date.now();
  const m = new DistAssetMatcher({
    distDir: o.distDir,
    envUrl: o.envUrl,
    assetUrlPatterns: o.assetUrlPatterns,
  });
  const entryFiles = new Set(m.entryScripts());
  const served = new Set<string>();
  const res: BrowserRunResult = {
    passed: false,
    failed_step: null,
    failed_on_assert: false,
    steps: [],
    screenshots: [],
    invariants: {
      entry_js_replaced: false,
      stale_prod_chunk_blocked: 0,
      dist_asset_hits: 0,
      page_crash: false,
    },
    console_errors: [],
    network_errors: [],
    denied: [],
    stale: [],
    ms: 0,
  };
  fs.mkdirSync(o.outDir, { recursive: true });

  const answer = async (req: Msg): Promise<Record<string, unknown>> => {
    const url = String(req.url);
    const mock = mockFor(o.mockRules ?? [], o.envUrl, url, String(req.method));
    if (mock) return mockAnswer(mock, (req.headers as Record<string, string>).origin);
    const d = m.decide(url, req.nav === true);
    // the sign-in may go through a single sign-on host of the company; the steps may not
    if (d.kind === 'denied' && signingIn && /^https?:/.test(url)) {
      try {
        const up = await fetchUpstream(req);
        return { status: up.status, headers: up.headers, body: up.body.toString('base64') };
      } catch {
        return { abort: true };
      }
    }
    if (d.kind === 'denied') {
      res.denied.push(redactUrl(url));
      return { abort: true };
    }
    if (d.kind === 'stale') {
      res.invariants.stale_prod_chunk_blocked++;
      res.stale.push(redactUrl(url));
      return { abort: true };
    }
    if (d.kind === 'local') {
      res.invariants.dist_asset_hits++;
      served.add(d.key);
      if (entryFiles.has(d.key)) res.invariants.entry_js_replaced = true;
      const origin = (req.headers as Record<string, string>).origin;
      return {
        status: 200,
        headers: {
          'content-type': MIME[path.extname(d.file)] ?? 'application/octet-stream',
          'cache-control': 'no-store',
          ...(origin ? { 'access-control-allow-origin': origin, vary: 'Origin' } : {}),
        },
        body: fs.readFileSync(d.file).toString('base64'),
      };
    }
    try {
      const up = await fetchUpstream(req);
      let body = up.body;
      const out = up.headers;
      if (up.status >= 400) res.network_errors.push({ url: redactUrl(url), status: up.status });
      if (d.kind === 'entry' && (out['content-type'] ?? '').includes('text/html')) {
        const rw = rewriteEntry(body.toString('utf8'), url, m);
        body = Buffer.from(rw.html);
        out['cache-control'] = 'no-store';
      }
      return { status: up.status, headers: out, body: body.toString('base64') };
    } catch {
      res.network_errors.push({ url: redactUrl(url), status: 0 });
      return { abort: true };
    }
  };

  let signingIn = false;
  const rec = o.record ? new Recorder(path.join(o.outDir, `${o.prefix}-frames`)) : null;
  const replay: ReplayFile['steps'] = [];
  const session = openBrowser({
    sandbox: o.sandbox,
    answer,
    init: { initScript: INTEGRITY_GUARD, trace: !!rec },
    onEvent: (msg) => {
      if (msg.t === 'frame') rec?.frame(String(msg.data));
      else if (msg.t === 'console' || msg.t === 'pageerror')
        res.console_errors.push(redactText(String(msg.text)));
      else if (msg.t === 'crash') res.invariants.page_crash = true;
    },
  });
  const cmd = session.cmd;
  const shot = async (name: string) => {
    const r = await cmd({ op: 'screenshot' });
    if (!r.ok || typeof r.data !== 'string') return;
    const png = Buffer.from(r.data, 'base64');
    const file = path.join(o.outDir, `${o.prefix}-${name}.png`);
    fs.writeFileSync(file, png);
    res.screenshots.push({
      name,
      file,
      sha256: crypto.createHash('sha256').update(png).digest('hex'),
    });
  };

  const timer = setTimeout(() => session.kill(), o.timeoutMs ?? 3 * 60_000);
  const onAbort = () => session.kill();
  o.signal?.addEventListener('abort', onAbort, { once: true });
  try {
    try {
      await session.ready;
    } catch (e) {
      res.stopped = 'start';
      throw e;
    }
    if (o.login) {
      signingIn = true;
      const r = await signIn(cmd, o.envUrl, o.login).finally(() => (signingIn = false));
      if (r.state !== 'ok' && r.state !== 'no_login') {
        res.stopped = session.gone() ? 'lost' : r.opened ? 'sign_in' : 'env';
        throw new Error(`sign-in: ${r.state}${r.error ? ` (${r.error})` : ''}`);
      }
    }
    const steps: BrowserStep[] = o.repro.steps;
    for (let i = 0; i < steps.length; i++) {
      const s = steps[i]! as Record<string, unknown>;
      const t0 = Date.now();
      const at = rec?.now();
      const errorsBefore = res.console_errors.length;
      const op = Object.keys(s).find((k) =>
        ['goto', 'click', 'fill', 'select', 'expect_text', 'screenshot'].includes(k),
      )!;
      const loc = (s.click ?? s.fill ?? s.select ?? s.in) as BrowserLocator | undefined;
      const bad = loc ? locatorError(loc) : null;
      let r: Msg;
      if (bad) r = { t: 'done', ok: false, error: bad };
      else if (op === 'screenshot') {
        await shot(String(s.screenshot));
        r = { t: 'done', ok: true };
      } else if (op === 'goto')
        r = await cmd({ op, url: new URL(String(s.goto).replace(/^\/+/, ''), o.envUrl).href });
      else if (op === 'expect_text')
        r = await cmd({ op, text: s.expect_text, in: s.in, mode: s.mode });
      else r = await cmd({ op, loc, value: s.value });

      const data = r.data as
        | {
            ok?: boolean;
            actual?: string | null;
            box?: ReplayFile['steps'][number]['box'];
            status?: number;
          }
        | undefined;
      // the environment itself is down: there is no page to look at
      if (op === 'goto' && r.ok === true && (data?.status ?? 0) >= 500)
        r = { t: 'done', ok: false, error: `the page answered ${data!.status}` };
      const ok = r.ok === true && (op !== 'expect_text' || data?.ok === true);
      const end = rec?.now();
      res.steps.push({
        step: i,
        op,
        ok,
        ms: Date.now() - t0,
        ...(r.error ? { error: String(r.error) } : {}),
        ...(op === 'expect_text' && data ? { actual: data.actual ?? null } : {}),
        ...(at !== undefined ? { start_ms: at, end_ms: end! } : {}),
      });
      if (at !== undefined)
        replay.push({
          step: i,
          op,
          ok,
          start_ms: at,
          end_ms: end!,
          box: data?.box ?? null,
          errors: res.console_errors.slice(errorsBefore, errorsBefore + 5),
        });
      if (!ok) {
        res.failed_step = i;
        res.failed_on_assert = op === 'expect_text' && r.ok === true && !res.invariants.page_crash;
        if (session.gone()) res.stopped = 'lost';
        await shot('failed');
        break;
      }
      // from the first page on, once it shows something: before that there is only blank
      if (rec && !rec.begun && op === 'goto') {
        await cmd({ op: 'content' });
        rec.begin();
        await cmd({ op: 'record_start' });
      }
    }
    if (res.failed_step === null) {
      res.passed = !res.invariants.page_crash;
      await shot('final');
    }
    if (rec?.begun) await recorded(rec);
    else
      for (const s of res.steps) {
        // there is no video these would be on
        delete s.start_ms;
        delete s.end_ms;
      }
  } catch (e) {
    res.error = (e as Error).message;
  } finally {
    clearTimeout(timer);
    o.signal?.removeEventListener('abort', onAbort);
    await session.close();
  }
  res.ms = Date.now() - started;
  return res;

  /** the video ends 1.5 s after the last step (06 §5.2), so its outcome stays on screen */
  async function recorded(r: Recorder) {
    await new Promise((ok) => setTimeout(ok, 1500));
    await cmd({ op: 'record_stop' });
    const duration = r.now();
    const base = path.join(o.outDir, o.prefix);
    const video = await r.encode(o.record!, `${base}-replay.mp4`, duration);
    if (typeof video === 'string') res.no_video = video;
    else res.video = video;
    const file: ReplayFile = {
      schema: 1,
      duration_ms: duration,
      viewport: { width: 1280, height: 800 },
      steps: replay,
    };
    fs.writeFileSync(`${base}-replay.json`, JSON.stringify(file));
    res.replay = {
      file: `${base}-replay.json`,
      sha256: sha256Of(`${base}-replay.json`),
      duration_ms: duration,
    };
    const keep = res.passed !== (o.expectPass ?? true) || !!res.error;
    const t = await cmd({ op: 'trace_stop', keep });
    if (keep && t.ok && typeof t.data === 'string') {
      const zip = redactTrace(
        Buffer.from(t.data, 'base64'),
        [...(o.secrets ?? []), ...(o.login?.secret ? [o.login.secret] : [])],
        redactText,
      );
      fs.writeFileSync(`${base}-trace.zip`, zip);
      res.trace = { file: `${base}-trace.zip`, sha256: sha256Of(`${base}-trace.zip`) };
    }
  }
}
