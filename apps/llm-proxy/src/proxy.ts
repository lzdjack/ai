// Model egress proxy (docs/06 §1.2, §5.3, §11.1).
// - Only accepts requests carrying a registered round token; the real API key is injected here.
// - Pins the upstream base URL, the completion endpoint of the configured protocol, and the model:
//   the server's own upstream, or the one a workspace's sealed gateway named for this round.
// - Streams responses through unchanged while reading token usage; caps requests per round.
// Where it listens is the caller's choice (a loopback port, control.ts).
import crypto from 'node:crypto';
import http from 'node:http';
import { Readable } from 'node:stream';
import { chatText, LLM_ENDPOINTS, type LlmApi } from '@cloudcraft/llm-gateway';
import { digitsPng } from './digits-png.ts';

export type { LlmApi };

export interface LlmUpstream {
  api: LlmApi;
  /** e.g. https://example.com/v1 for OpenAI-compatible, https://example.com for Anthropic */
  baseUrl: string;
  apiKey: string;
  model: string;
}

export interface Usage {
  requests: number;
  /** answers that were not 2xx, or did not arrive */
  failed: number;
  /**
   * the model did not answer the last request: not reached, refused (other than for what the request
   * asked), or broken off half way. A request turned away by the round's own limits is no failure.
   */
  last_failed: boolean;
  /** from sending a request to the end of its answer, all requests */
  ms: number;
  input: number;
  output: number;
  cacheRead: number;
}

export interface RoundLimits {
  /** model requests allowed in one round before the proxy answers 429 */
  maxRequests: number;
}

export const DEFAULT_ROUND_LIMITS: RoundLimits = { maxRequests: 200 };

/** Path (after the /llm prefix) of the one completion endpoint each protocol may call. */
const ENDPOINT = LLM_ENDPOINTS;

const FORWARD_HEADERS = ['content-type', 'accept', 'anthropic-version', 'anthropic-beta'];
/** the request itself was turned down (too long, not understood): the model was there */
const REFUSED_AS_ASKED = new Set([400, 413, 422]);
const MAX_BODY = 32 * 1024 * 1024;

/**
 * An AI session and the lease token it is held under (docs/06 §16.5 第 4 条). Once a round of a higher
 * epoch is open, rounds of lower ones are cut off and no more of them open; those of one epoch coexist.
 */
export interface RoundHolder {
  id: string;
  epoch: number;
}

interface Round {
  upstream: LlmUpstream;
  limits: RoundLimits;
  usage: Usage;
  holder?: RoundHolder;
  /** aborted when the round's holder was taken over */
  cut: AbortController;
}

/** how many holders' epochs are kept once they have no open round */
const IDLE_HOLDERS = 10_000;

export interface LlmProxy {
  server: http.Server;
  /** no_upstream: neither given nor the server's own; superseded: the holder was taken over */
  openRound(
    token: string,
    limits?: Partial<RoundLimits>,
    upstream?: LlmUpstream,
    holder?: RoundHolder,
  ): 'opened' | 'no_upstream' | 'superseded';
  closeRound(token: string): Usage | undefined;
  usage(token: string): Usage | undefined;
}

const baseOf = (u: LlmUpstream) => u.baseUrl.replace(/\/+$/, '');
const authOf = (u: LlmUpstream): Record<string, string> =>
  u.api === 'anthropic-messages'
    ? { 'x-api-key': u.apiKey }
    : { authorization: `Bearer ${u.apiKey}` };

/** @param fallback the server's own upstream; null: only rounds that bring a gateway work */
export function createLlmProxy(fallback: LlmUpstream | null): LlmProxy {
  const rounds = new Map<string, Round>();
  /** latest epoch and open rounds of each holder, least recently opened first */
  const holders = new Map<string, { epoch: number; open: Set<string> }>();

  function take(holder: RoundHolder, token: string): boolean {
    const known = holders.get(holder.id);
    if (known && known.epoch > holder.epoch) return false;
    if (known && known.epoch < holder.epoch)
      for (const old of known.open) {
        rounds.get(old)?.cut.abort();
        rounds.delete(old);
      }
    const open = known?.epoch === holder.epoch ? known.open : new Set<string>();
    holders.delete(holder.id);
    holders.set(holder.id, { epoch: holder.epoch, open: open.add(token) });
    for (const [id, h] of holders) {
      if (holders.size <= IDLE_HOLDERS) break;
      if (!h.open.size) holders.delete(id);
    }
    return true;
  }

  const server = http.createServer((req, res) => {
    void handle(req, res).catch(() => {
      if (!res.headersSent) res.writeHead(502);
      res.end();
    });
  });

  async function handle(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const token =
      /^Bearer (.+)$/.exec(req.headers.authorization ?? '')?.[1] ??
      (req.headers['x-api-key'] as string | undefined);
    const round = token ? rounds.get(token) : undefined;
    if (!round) return void res.writeHead(401).end();
    const { upstream } = round;
    // an SDK may add a query of its own (`?beta=true`); the upstream is not sent one
    if (req.method !== 'POST' || req.url?.split('?')[0] !== `/llm${ENDPOINT[upstream.api]}`)
      return void res.writeHead(404).end();
    if (round.usage.requests >= round.limits.maxRequests) {
      round.usage.last_failed = false;
      return void res
        .writeHead(429, { 'content-type': 'application/json' })
        .end(JSON.stringify({ error: { message: 'round request limit reached' } }));
    }
    const body = await readBody(req);
    let model: unknown;
    try {
      model = (JSON.parse(body.toString()) as { model?: unknown }).model;
    } catch {
      model = undefined;
    }
    if (model !== upstream.model) return void res.writeHead(400).end('model not allowed');
    round.usage.requests += 1;

    const headers: Record<string, string> = {};
    for (const h of FORWARD_HEADERS) {
      const v = req.headers[h];
      if (typeof v === 'string') headers[h] = v;
    }
    Object.assign(headers, authOf(upstream));

    // nobody reads the answer any more (a stop, a takeover): the model need not write the rest of it
    const gone = new AbortController();
    res.on('close', () => {
      if (!res.writableFinished) gone.abort();
    });
    const unread = () => gone.signal.aborted || round.cut.signal.aborted;
    const started = Date.now();
    let up: Response;
    try {
      up = await fetch(`${baseOf(upstream)}${ENDPOINT[upstream.api]}`, {
        method: 'POST',
        headers,
        body: new Uint8Array(body),
        signal: AbortSignal.any([AbortSignal.timeout(10 * 60_000), gone.signal, round.cut.signal]),
      });
    } catch (e) {
      if (!unread()) {
        round.usage.failed += 1;
        round.usage.last_failed = true;
      }
      round.usage.ms += Date.now() - started;
      throw e;
    }
    if (!up.ok) round.usage.failed += 1;
    round.usage.last_failed = !up.ok && !REFUSED_AS_ASKED.has(up.status);
    const outHeaders: Record<string, string> = {};
    const ct = up.headers.get('content-type');
    if (ct) outHeaders['content-type'] = ct;
    res.writeHead(up.status, outHeaders);
    if (!up.body) {
      round.usage.ms += Date.now() - started;
      return void res.end();
    }

    const meter = usageMeter();
    const stream = Readable.fromWeb(up.body as import('node:stream/web').ReadableStream);
    stream.on('data', (chunk: Buffer) => meter.push(chunk));
    stream.on('close', () => {
      addUsage(round.usage, meter.finish());
      round.usage.ms += Date.now() - started;
    });
    // the answer broke off half way: the caller sees the connection close
    stream.on('error', () => {
      if (!unread()) {
        round.usage.failed += 1;
        round.usage.last_failed = true;
      }
      res.destroy();
    });
    stream.pipe(res);
  }

  return {
    server,
    openRound(token, limits, own, holder) {
      const upstream = own ?? fallback;
      if (!upstream) return 'no_upstream';
      if (holder && !take(holder, token)) return 'superseded';
      rounds.set(token, {
        upstream,
        holder,
        cut: new AbortController(),
        limits: { ...DEFAULT_ROUND_LIMITS, ...limits },
        usage: {
          requests: 0,
          failed: 0,
          last_failed: false,
          ms: 0,
          input: 0,
          output: 0,
          cacheRead: 0,
        },
      });
      return 'opened';
    },
    closeRound(token) {
      const r = rounds.get(token);
      rounds.delete(token);
      if (r?.holder) holders.get(r.holder.id)?.open.delete(token);
      return r?.usage;
    },
    usage: (token) => rounds.get(token)?.usage,
  };
}

async function readBody(req: http.IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > MAX_BODY) throw new Error('request body too large');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

function addUsage(total: Usage, u: Pick<Usage, 'input' | 'output' | 'cacheRead'>): void {
  total.input += u.input;
  total.output += u.output;
  total.cacheRead += u.cacheRead;
}

type Json = Record<string, unknown>;
const num = (v: unknown) => (typeof v === 'number' ? v : 0);
const obj = (v: unknown) => (v && typeof v === 'object' ? (v as Json) : undefined);

/**
 * Reads token usage from a streamed (SSE) or plain JSON response of any of the three protocols:
 * - responses:   response.completed → response.usage {input_tokens, output_tokens, input_tokens_details.cached_tokens}
 * - completions: last chunk usage {prompt_tokens, completion_tokens, prompt_tokens_details.cached_tokens}
 * - anthropic:   message_start.message.usage.input_tokens (+ cache_read_input_tokens), message_delta.usage.output_tokens
 */
export function usageMeter() {
  let text = '';
  const u = { input: 0, output: 0, cacheRead: 0 };
  const take = (j: Json) => {
    const resp = obj(j.response);
    const usage = obj(resp?.usage) ?? obj(j.usage) ?? obj(obj(j.message)?.usage);
    if (!usage) return;
    if (resp) {
      u.input = num(usage.input_tokens);
      u.output = num(usage.output_tokens);
      u.cacheRead = num(obj(usage.input_tokens_details)?.cached_tokens);
    } else if ('prompt_tokens' in usage) {
      u.input = num(usage.prompt_tokens);
      u.output = num(usage.completion_tokens);
      u.cacheRead = num(obj(usage.prompt_tokens_details)?.cached_tokens);
    } else {
      // anthropic: input arrives in message_start, output in message_delta
      if (num(usage.input_tokens)) u.input = num(usage.input_tokens);
      if ('cache_read_input_tokens' in usage) u.cacheRead = num(usage.cache_read_input_tokens);
      if (num(usage.output_tokens)) u.output = num(usage.output_tokens);
    }
  };
  const parse = (s: string) => {
    try {
      const j = obj(JSON.parse(s));
      if (j) take(j);
    } catch {
      // not JSON (e.g. [DONE]); ignore
    }
  };
  return {
    push(chunk: Buffer) {
      text += chunk.toString();
      if (text.length > 4 * 1024 * 1024) text = text.slice(-1024 * 1024);
    },
    finish() {
      const lines = text.split('\n').filter((l) => l.startsWith('data:'));
      if (lines.length === 0) parse(text);
      for (const l of lines) parse(l.slice(5).trim());
      return u;
    },
  };
}

const PING = 'Reply with the single word: ok';
const PING_BODY: Record<LlmApi, (model: string) => unknown> = {
  'openai-completions': (model) => ({ model, messages: [{ role: 'user', content: PING }] }),
  'openai-responses': (model) => ({ model, input: PING }),
  'anthropic-messages': (model) => ({
    model,
    max_tokens: 16,
    messages: [{ role: 'user', content: PING }],
  }),
};

const LOOK = 'What number is written in this picture? Reply with the digits only.';
const LOOK_BODY: Record<LlmApi, (model: string, png: string) => unknown> = {
  'openai-completions': (model, png) => ({
    model,
    messages: [
      {
        role: 'user',
        content: [
          { type: 'text', text: LOOK },
          { type: 'image_url', image_url: { url: `data:image/png;base64,${png}` } },
        ],
      },
    ],
  }),
  'openai-responses': (model, png) => ({
    model,
    input: [
      {
        role: 'user',
        content: [
          { type: 'input_text', text: LOOK },
          { type: 'input_image', image_url: `data:image/png;base64,${png}`, detail: 'auto' },
        ],
      },
    ],
  }),
  'anthropic-messages': (model, png) => ({
    model,
    max_tokens: 1024,
    messages: [
      {
        role: 'user',
        content: [
          { type: 'image', source: { type: 'base64', media_type: 'image/png', data: png } },
          { type: 'text', text: LOOK },
        ],
      },
    ],
  }),
};

export interface TryResult {
  ok: boolean;
  ms: number;
  error: string | null;
  /** asked to look at a picture and got it wrong (error `wrong_digits`): what the model said */
  said?: string;
}

/**
 * One short request, to see whether address, credential and model work together; with `look`, whether the
 * model reads a picture too: it must give back the random digits drawn in it.
 */
export async function tryUpstream(
  u: LlmUpstream,
  o: { timeoutMs?: number; look?: boolean } = {},
): Promise<TryResult> {
  const started = Date.now();
  const done = (ok: boolean, error: string | null) => ({ ok, ms: Date.now() - started, error });
  const digits = o.look ? String(crypto.randomInt(1000, 10_000)) : null;
  try {
    const r = await fetch(`${baseOf(u)}${ENDPOINT[u.api]}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(u.api === 'anthropic-messages' ? { 'anthropic-version': '2023-06-01' } : {}),
        ...authOf(u),
      },
      body: JSON.stringify(
        digits
          ? LOOK_BODY[u.api](u.model, digitsPng(digits).toString('base64'))
          : PING_BODY[u.api](u.model),
      ),
      signal: AbortSignal.timeout(o.timeoutMs ?? 30_000),
    });
    const text = await r.text();
    if (r.ok && !digits) return done(true, null);
    if (r.ok && digits) {
      const said = chatText(u.api, JSON.parse(text)).trim();
      // some write the digits apart, or say more than the number
      if (said.replace(/[\s,]/g, '').match(/\d+/g)?.includes(digits)) return done(true, null);
      return { ...done(false, 'wrong_digits'), said: said.slice(0, 80) };
    }
    // some systems echo the credential back in their error
    return done(false, `${r.status} ${text.replaceAll(u.apiKey, '••••').slice(0, 300)}`);
  } catch (e) {
    const cause = (e as { cause?: { code?: string } }).cause?.code;
    return done(false, cause ?? (e as Error).name);
  }
}
