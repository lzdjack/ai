// The MCP client of the host (docs/06 §12.3 item 4): Streamable HTTP, one short exchange per call —
// initialize, then tools/list or tools/call — with the credential of the person it is for in that one
// exchange. Nothing is kept open and no session outlives it; what the service answers is data of a
// stranger and is cut to size.
import { ReadableStream } from 'node:stream/web';
import {
  CAPABILITY_META,
  CONNECTOR_META,
  FIELD_ORDER,
  MANIFEST_URI,
  SLOT_META,
  VIEW_META,
  EVENT_META,
  hasSealed,
  type McpToolResult,
} from '@cloudcraft/core-protocol';
import {
  Client,
  ProtocolError,
  StreamableHTTPClientTransport,
  type StandardSchemaV1,
} from '@modelcontextprotocol/client';
import { fetch } from 'undici';
import { ApiFailure } from './errors.ts';
import { isRefused, outboundDispatcher, urlAllowed } from './outbound.ts';
import { relayCall } from './runner-relay.ts';

const MAX_BODY = 2 * 1024 * 1024;

export interface McpTarget {
  url: string;
  /** sent as a bearer token; null: none */
  token: string | null;
  /**
   * the service runs on this executor of the workspace (M3t): requests go down its tunnel to `url` on
   * that machine's loopback, never from here
   */
  runner?: { id: string; module: string };
}

/**
 * One request to a service on an executor (runner-relay.ts), answered like fetch would: only the
 * headers the MCP exchange reads come back.
 */
async function relayed(
  target: McpTarget & { runner: { id: string; module: string } },
  method: 'POST' | 'DELETE',
  headers: Record<string, string>,
  body: string | null,
  signal: AbortSignal,
): Promise<Response> {
  const url = new URL(target.url);
  const a = await relayCall(
    target.runner.id,
    {
      moduleId: target.runner.module,
      path: url.pathname + url.search,
      method,
      headers,
      body: Buffer.from(body ?? ''),
    },
    signal,
  );
  return new Response(a.status === 204 || a.status === 202 ? null : new Uint8Array(a.body), {
    status: a.status,
    headers: a.headers,
  });
}

/**
 * `code` says what people can do about it; `detail` is for the one who set it up; `reason` is what the
 * service itself said when it refused, written by the plugin for people.
 */
export class McpError extends Error {
  readonly code:
    | 'unreachable'
    | 'timeout'
    | 'sign_in'
    | 'not_mcp'
    | 'refused'
    | 'too_large'
    /** the tool at the service is not the one the plugin's manifest describes (06 §12.7 第 2 条) */
    | 'mismatch';
  readonly reason: string | null;
  /** the call was handed over and nothing says what became of it: it may have been carried out */
  unsure = false;
  /** it says itself that nothing was done */
  notDone = false;
  constructor(code: McpError['code'], detail: string, reason?: string) {
    super(detail.slice(0, 500));
    this.code = code;
    this.reason = reason ? reason.slice(0, 500) : null;
  }
}

/** Addresses the core may call a service at (outbound.ts): a name is judged again once resolved. */
export const mcpUrlAllowed = urlAllowed;

/** Results are the stranger's JSON as it came: what is kept of them is decided below. */
const asIs: StandardSchemaV1<unknown, unknown> = {
  '~standard': { version: 1, vendor: 'cloudcraft', validate: (value) => ({ value }) },
};

/** The service answered with an error: what it said is for people. */
const refusal = (e: unknown): never => {
  throw e instanceof ProtocolError ? new McpError('refused', e.message, e.message) : e;
};

type Ask = (method: string, params: object) => Promise<unknown>;

/**
 * One exchange with a service through the official MCP client. The client speaks the protocol; what a
 * request may reach, with whose credential and how much of an answer is read is decided in `send`,
 * which every request of the client goes through.
 */
async function exchange<T>(
  target: McpTarget,
  timeoutMs: number,
  fn: (ask: Ask) => Promise<T>,
  signal?: AbortSignal,
): Promise<T> {
  // an executor's loopback is never called from here: the executor does (M3t)
  if (!target.runner && !mcpUrlAllowed(target.url))
    throw new McpError('refused', 'this address is not allowed');
  const stop = new AbortController();
  const timer = setTimeout(() => stop.abort(), timeoutMs);
  const leave = () => stop.abort();
  signal?.addEventListener('abort', leave, { once: true });
  if (signal?.aborted) leave();
  /** what went wrong on the way; the client only passes some of it on, so it ends the exchange itself */
  let failed: unknown;
  const fail = (e: unknown) => {
    if (failed === undefined && !stop.signal.aborted) failed = e;
    stop.abort();
    return e;
  };

  const send = async (_url: string | URL, init: RequestInit = {}) => {
    const method = init.method === 'DELETE' ? 'DELETE' : 'POST';
    // the client also asks for a stream of what the service says by itself: nothing here listens to it
    if (init.method === 'GET') return new Response(null, { status: 405 });
    const headers = Object.fromEntries(new Headers(init.headers));
    if (target.token) headers.authorization = `Bearer ${target.token}`;
    const body = typeof init.body === 'string' ? init.body : null;
    const asked = body ? (JSON.parse(body) as { id?: unknown; method?: string }) : {};
    // the end of the session is said after the exchange, whatever stopped it
    const until = method === 'DELETE' ? AbortSignal.timeout(2000) : stop.signal;
    try {
      const res = target.runner
        ? await relayed({ ...target, runner: target.runner }, method, headers, body, until)
        : await fetch(target.url, {
            method,
            dispatcher: outboundDispatcher,
            // a redirect could carry the credential somewhere else
            redirect: 'error',
            signal: until,
            headers,
            body,
          });
      if (!res.ok) {
        await res.body?.cancel();
        if (res.status === 401 || res.status === 403)
          throw new McpError('sign_in', `signed in: ${res.status}`);
        const e = new McpError('not_mcp', `HTTP ${res.status}`);
        // turned down before anything was done with it, unlike a service that broke on it (5xx)
        e.notDone = res.status < 500;
        throw e;
      }
      const id = asked.method ? asked.id : undefined;
      const read = ReadableStream.from(upTo(res.body ?? [], id)) as unknown as BodyInit;
      // these two may not have a body at all
      return new Response(res.status === 204 || res.status === 205 ? null : read, {
        status: res.status,
        headers: Object.fromEntries(res.headers),
      });
    } catch (e) {
      throw method === 'DELETE' ? e : fail(e);
    }
  };
  /** the requests that got their reply */
  const answered = new Set<unknown>();
  /**
   * The body as it comes, ended with an error once it is larger than it may be. One that ends without
   * the reply to request `id` ends the exchange too: the client would wait for it until the time is up.
   */
  async function* upTo(body: AsyncIterable<Uint8Array> | Uint8Array[], id: unknown) {
    let size = 0;
    try {
      for await (const c of body) {
        size += c.byteLength;
        if (size > MAX_BODY) throw new McpError('too_large', 'the answer is too large');
        yield c;
      }
    } catch (e) {
      throw fail(e);
    }
    // once the client has read what came
    if (id !== undefined)
      setImmediate(() => answered.has(id) || fail(new McpError('not_mcp', 'no MCP answer')));
  }

  const transport = new StreamableHTTPClientTransport(new URL(target.url), {
    fetch: send,
    // an answer cut off is not asked for again: the exchange is short and the caller tries again
    reconnectionOptions: {
      maxRetries: 0,
      initialReconnectionDelay: 0,
      maxReconnectionDelay: 0,
      reconnectionDelayGrowFactor: 1,
    },
  });
  transport.onmessage = (m) => {
    if ('id' in m && !('method' in m)) answered.add(m.id);
  };
  const client = new Client({ name: 'cloudcraft', version: '1.0.0' });
  // `stop` ends it in time; the client's own limit would only end it earlier
  const wait = { signal: stop.signal, timeout: timeoutMs + 1000 };
  try {
    await client.connect(transport, wait).catch(refusal);
    return await fn((method, params) =>
      client
        .request({ method, params: params as Record<string, unknown> }, asIs, wait)
        .catch(refusal),
    );
  } catch (e) {
    const why = failed ?? e;
    if (why instanceof McpError) throw why;
    if (isRefused(why)) throw new McpError('refused', 'this address is not allowed');
    if (failed === undefined && stop.signal.aborted)
      throw new McpError('timeout', `no answer within ${timeoutMs} ms`);
    const detail = why instanceof Error ? why.message : String(why);
    throw new McpError(failed === undefined ? 'not_mcp' : 'unreachable', detail);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', leave);
    stop.abort();
    // the session ends with the exchange; a service that does not know how is left alone
    void transport
      .terminateSession()
      .catch(() => undefined)
      .then(() => client.close())
      .catch(() => undefined);
  }
}

export interface RemoteTool {
  name: string;
  title: string;
  description: string;
  readOnly: boolean;
  destructive: boolean;
  inputSchema: Record<string, unknown> & { type: 'object' };
  /** the interface it shows (`_meta.ui.resourceUri`) */
  ui: string | null;
  /** `_meta.ui.visibility` leaves the model out: only the interface calls it */
  appOnly: boolean;
  /** `_meta["cloudcraft/slot"]`: the slot of the core it fills (06 §12.5) */
  slot: string | null;
  /** `_meta["cloudcraft/connector"]`: the connector type of a connector service it is for */
  connector: string | null;
  /** `_meta["cloudcraft/capability"]`: the capability of that plugin it runs */
  capability: string | null;
  /** `_meta["cloudcraft/view"]`: it draws that plugin's card views */
  view: boolean;
  /** `_meta["cloudcraft/event"]`: it takes the events that plugin subscribes to */
  event: boolean;
}

const str = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const ID = /^[a-z][a-z0-9-]{1,59}$/;
const idOf = (v: unknown) => (ID.test(str(v, 60)) ? str(v, 60) : null);

/**
 * The tools of a `tools/list` page as the core takes them (each name once, up to 200 with `out`); also
 * a market file's tools, which are written the same way (06 §12.6 第 2 条).
 */
export function toolsOf(raws: unknown[], out: RemoteTool[] = []): RemoteTool[] {
  for (const raw of raws as Record<string, unknown>[]) {
    if (!raw || typeof raw !== 'object') continue;
    const name = str(raw.name, 200);
    if (!name || out.some((x) => x.name === name) || out.length >= 200) continue;
    const hints = (raw.annotations ?? {}) as Record<string, unknown>;
    const schema = raw.inputSchema as { type?: unknown; properties?: object } | undefined;
    const fits = schema?.type === 'object' && JSON.stringify(schema).length <= 20_000;
    const meta = (raw._meta ?? {}) as Record<string, unknown>;
    const ui = (meta.ui ?? {}) as { resourceUri?: unknown; visibility?: unknown };
    const uri = str(ui.resourceUri, 500);
    const seenBy = Array.isArray(ui.visibility) ? (ui.visibility as unknown[]) : null;
    const slot = str(meta[SLOT_META], 60);
    out.push({
      name,
      title: str(raw.title, 40) || str(hints.title, 40) || name.slice(0, 40),
      description: str(raw.description, 500),
      // what a service says of itself; an unsaid one changes something
      readOnly: hints.readOnlyHint === true,
      destructive: hints.readOnlyHint !== true && hints.destructiveHint !== false,
      inputSchema: (fits
        ? { ...schema, [FIELD_ORDER]: Object.keys(schema.properties ?? {}) }
        : { type: 'object' }) as RemoteTool['inputSchema'],
      ui: uri.startsWith('ui://') ? uri : null,
      appOnly: !!seenBy && seenBy.includes('app') && !seenBy.includes('model'),
      slot: /^[a-z]+(\.[a-z_]+)+(@\d+)?$/.test(slot) ? slot : null,
      connector: idOf(meta[CONNECTOR_META]),
      capability: str(meta[CAPABILITY_META], 64) || null,
      view: meta[VIEW_META] === true,
      event: meta[EVENT_META] === true,
    });
  }
  return out;
}

async function listTools(ask: Ask): Promise<RemoteTool[]> {
  const out: RemoteTool[] = [];
  let cursor: string | undefined;
  do {
    const page = (await ask('tools/list', cursor ? { cursor } : {})) as {
      tools?: unknown;
      nextCursor?: unknown;
    } | null;
    if (!Array.isArray(page?.tools)) throw new McpError('not_mcp', 'no list of tools');
    toolsOf(page.tools as unknown[], out);
    cursor = typeof page.nextCursor === 'string' && page.nextCursor ? page.nextCursor : undefined;
  } while (cursor && out.length < 200);
  return out;
}

/** Every tool the service offers; a page it cannot read ends the list. */
export function mcpTools(target: McpTarget, timeoutMs: number): Promise<RemoteTool[]> {
  return exchange(target, timeoutMs, listTools);
}

const MANIFEST_LIMIT = 200_000;

/**
 * What a service is (06 §12.7 第 2 条): the manifest it keeps at `cloudcraft://manifest`, null when it
 * keeps none (a plain MCP service), and its tools. The manifest is the stranger's JSON, checked by the
 * caller.
 */
export function mcpDescribe(
  target: McpTarget,
  timeoutMs: number,
): Promise<{ manifest: unknown; tools: RemoteTool[] }> {
  return exchange(target, timeoutMs, async (ask) => {
    let manifest: unknown = null;
    try {
      const r = (await ask('resources/read', { uri: MANIFEST_URI })) as { contents?: unknown };
      const c = Array.isArray(r?.contents) ? (r.contents as { text?: unknown }[])[0] : null;
      if (typeof c?.text === 'string') {
        if (c.text.length > MANIFEST_LIMIT) throw new McpError('too_large', 'manifest too large');
        try {
          manifest = JSON.parse(c.text) as unknown;
        } catch {
          throw new McpError('not_mcp', 'the manifest is not JSON');
        }
      }
    } catch (e) {
      // a service without resources, or without this one, answers with an error: it has none
      if (!(e instanceof McpError) || e.code !== 'refused') throw e;
    }
    return { manifest, tools: await listTools(ask) };
  });
}

/**
 * What the manifest says of a tool, checked against the service before the tool is called: the same
 * input schema and, where the manifest is the author's own word, the same reading flag.
 */
export interface ToolExpect {
  schema: Record<string, unknown> | null;
  /** null: not compared (a draft takes every tool as writing, whatever the service says) */
  readOnly: boolean | null;
}

const canonical = (v: unknown): unknown =>
  Array.isArray(v)
    ? v.map(canonical)
    : v && typeof v === 'object'
      ? Object.fromEntries(
          Object.entries(v)
            .filter(([k]) => k !== FIELD_ORDER)
            .sort(([a], [b]) => (a < b ? -1 : 1))
            .map(([k, x]) => [k, canonical(x)]),
        )
      : v;
/** Two input schemas say the same, whatever order their keys are in. */
export const sameSchema = (a: unknown, b: unknown) =>
  JSON.stringify(canonical(a ?? { type: 'object' })) ===
  JSON.stringify(canonical(b ?? { type: 'object' }));

/** 'mismatch' when the service's tool is gone or is not what the manifest describes. */
function check(tools: RemoteTool[], name: string, want: ToolExpect) {
  const t = tools.find((x) => x.name === name);
  if (!t) throw new McpError('mismatch', `${name}: not at the service`);
  if (want.readOnly !== null && t.readOnly !== want.readOnly)
    throw new McpError('mismatch', `${name}: the service changed whether it only reads`);
  if (want.schema && !sameSchema(t.inputSchema, want.schema))
    throw new McpError('mismatch', `${name}: the service changed what it takes`);
}

/** An interface of the service (`resources/read`): its first content, as the service gave it. */
export function mcpResource(
  target: McpTarget,
  timeoutMs: number,
  uri: string,
): Promise<Record<string, unknown> | null> {
  return exchange(target, timeoutMs, async (ask) => {
    const r = (await ask('resources/read', { uri })) as { contents?: unknown } | null;
    const c = Array.isArray(r?.contents) ? (r.contents as unknown[])[0] : null;
    return c && typeof c === 'object' ? (c as Record<string, unknown>) : null;
  });
}

/** Errors that say the call was not carried out. */
const NOT_DONE = new Set<McpError['code']>(['refused', 'sign_in', 'mismatch']);

/**
 * One call. Only text comes back to people and models; anything else is left out. `structuredLimit`:
 * how large the JSON answer may be (a connector's slot answers a page of reports). `signal`: whoever asked
 * no longer waits for it.
 */
export function mcpCall(
  target: McpTarget,
  timeoutMs: number,
  name: string,
  args: Record<string, unknown>,
  meta?: Record<string, unknown>,
  structuredLimit = 60_000,
  expect?: ToolExpect,
  signal?: AbortSignal,
): Promise<McpToolResult> {
  // 数据加密 (M3r): a sealed secret is opened only by an executor holding the workspace key; a service
  // anywhere else would get nothing it can use, so the plugin is paused rather than called
  if (!target.runner && (hasSealed(args) || hasSealed(meta)))
    return Promise.reject(new ApiFailure(409, 'encryption.plugin_paused'));
  let sent = false;
  return exchange(
    target,
    timeoutMs,
    async (ask) => {
      // tools/list only to check the tool against the manifest, in the same exchange (06 §12.7 第 2 条)
      if (expect) check(await listTools(ask), name, expect);
      sent = true;
      const r = (await ask('tools/call', {
        name,
        arguments: args,
        ...(meta ? { _meta: meta } : {}),
      })) as {
        content?: unknown;
        structuredContent?: unknown;
        isError?: unknown;
      } | null;
      if (!r || typeof r !== 'object') throw new McpError('not_mcp', 'no result');
      const content = (Array.isArray(r.content) ? (r.content as Record<string, unknown>[]) : [])
        .flatMap((c) => {
          const res = c?.resource as { text?: unknown } | undefined;
          const text = c?.type === 'text' ? c.text : c?.type === 'resource' ? res?.text : undefined;
          return typeof text === 'string'
            ? [{ type: 'text' as const, text: text.slice(0, 20_000) }]
            : [];
        })
        .slice(0, 20);
      const data = r.structuredContent;
      const plain = !!data && typeof data === 'object' && !Array.isArray(data);
      return {
        content,
        ...(plain && JSON.stringify(data).length <= structuredLimit
          ? { structuredContent: data as Record<string, unknown> }
          : {}),
        ...(r.isError === true ? { isError: true } : {}),
      };
    },
    signal,
  ).catch((e: unknown) => {
    if (sent && e instanceof McpError && !e.notDone && !NOT_DONE.has(e.code)) e.unsure = true;
    throw e;
  });
}
