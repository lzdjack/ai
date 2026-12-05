// Token 费用 (docs/06 §12, §13.6; M2o-2): an official, optional plugin. It reads what the AI steps of a
// project's tickets and the assistant counted (Host API usage:read), prices it by model with the
// price in force at the time, and keeps the price history in its own storage. It only reads: nothing
// it says stops or slows a ticket. Its page is its own interface; its top-bar capsule a card from
// `onView`, read across every project the viewer may look at (M2s-4).
import fs from 'node:fs/promises';
import type {
  HostAccess,
  HostUsage,
  McpToolResult,
  McpUiResourceContent,
  ModuleRecordRow,
  PluginCall,
  PluginResourceRequest,
  PluginViewContent,
  PluginViewRequest,
  TokenCostSummary,
  TokenCostTicket,
  TokenPrice,
} from '@cloudcraft/core-protocol';
import t from '../i18n/zh-CN.json' with { type: 'json' };

const DAYS = [7, 14, 30];
/** the page, as its own interface (MCP Apps): src/ui built into one file by `pnpm build` */
const PAGE = 'ui://module-token-cost/cost';
const PAGE_FILE = new URL('../dist/cost.html', import.meta.url);
/** the standard's type of an interface (core-protocol MCP_APP_MIME; a plugin imports only its types) */
const MCP_APP_MIME = 'text/html;profile=mcp-app';
const TOP = 8;
const PRICES = { entity_type: 'prices', key: 'history' };

class Refused extends Error {}

async function api<T>(host: HostAccess, method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(`${host.url}${path}`, {
    method,
    headers: {
      authorization: `Bearer ${host.token}`,
      ...(body ? { 'content-type': 'application/json' } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const json = (await res.json()) as { code?: string; message?: string };
  if (!res.ok) {
    const e = new Refused(`${json.code ?? res.status}: ${json.message ?? 'refused'}`);
    (e as Refused & { code?: string }).code = json.code;
    throw e;
  }
  return json as T;
}

const fill = (s: string, v: Record<string, string | number>) =>
  s.replace(/\{(\w+)\}/g, (_, k: string) => String(v[k] ?? ''));
const yuan = (n: number) => Math.round(n * 100) / 100;

async function priceHistory(host: HostAccess): Promise<TokenPrice[]> {
  try {
    const q = new URLSearchParams(PRICES);
    const r = await api<ModuleRecordRow>(host, 'GET', `/storage?${q}`);
    const items = (r.data as { items?: TokenPrice[] } | null)?.items;
    return Array.isArray(items) ? items : [];
  } catch (e) {
    if ((e as { code?: string }).code === 'host.record_not_found') return [];
    throw e;
  }
}

/** the price of a model in force at a time: the last one set before it */
function priceAt(history: TokenPrice[], model: string, at: string): TokenPrice | null {
  let found: TokenPrice | null = null;
  for (const p of history) if (p.model === model && p.from <= at) found = p;
  return found;
}

const cost = (p: TokenPrice | null, input: number, output: number, cache: number) =>
  p ? ((input + cache) * p.input + output * p.output) / 1_000_000 : 0;

/** the day a time falls on, in the time zone */
const dayOf = (at: string | Date, tz: string) =>
  new Intl.DateTimeFormat('en-CA', { timeZone: tz }).format(new Date(at));

function summarize(
  usage: HostUsage,
  history: TokenPrice[],
  days: number,
  tz: string,
  now = new Date(),
): TokenCostSummary {
  const today = dayOf(now, tz);
  const keys: string[] = [];
  for (let i = days - 1; i >= 0; i--) keys.push(dayOf(new Date(+now - i * 86_400_000), tz));
  const daily = new Map(keys.map((k) => [k, 0]));
  // models with no price at all: what they ran counts as ¥0 until one is set
  const priced = new Set(history.map((p) => p.model));
  const unpriced = new Set<string>();
  const tickets = new Map<string, TokenCostTicket & { roundNos: Set<number> }>();
  const todayTickets = new Set<string>();
  const todayRounds = new Set<string>();
  let todayCost = 0;
  for (const r of usage.runs) {
    // a step that called no model (a replay, a check) costs nothing and is no AI work
    if (!r.input && !r.output && !r.cache_read) continue;
    const p = priceAt(history, r.model, r.at);
    if (!priced.has(r.model)) unpriced.add(r.model || '—');
    const c = cost(p, r.input, r.output, r.cache_read);
    const d = dayOf(r.at, tz);
    if (daily.has(d)) daily.set(d, daily.get(d)! + c);
    if (d === today) {
      todayCost += c;
      todayTickets.add(r.ticket_id);
      todayRounds.add(`${r.ticket_id}:${r.round_no}`);
    }
    const x = tickets.get(r.ticket_id) ?? {
      ticket_id: r.ticket_id,
      ticket_no: r.ticket_no,
      title: r.title,
      rounds: 0,
      input: 0,
      output: 0,
      cost: 0,
      roundNos: new Set<number>(),
    };
    x.roundNos.add(r.round_no);
    x.input += r.input + r.cache_read;
    x.output += r.output;
    x.cost += c;
    tickets.set(r.ticket_id, x);
  }
  let assistant = 0;
  let assistantToday = 0;
  for (const a of usage.assistant) {
    const p = priceAt(history, a.model, `${a.day}T23:59:59Z`);
    if (!priced.has(a.model) && (a.input || a.output)) unpriced.add(a.model || '—');
    const c = cost(p, a.input, a.output, a.cache_read);
    if (!daily.has(a.day)) continue;
    assistant += c;
    if (a.day === today) assistantToday += c;
  }
  const period = [...daily.values()].reduce((s, c) => s + c, 0);
  const all = [...tickets.values()].map(({ roundNos, ...x }) => ({
    ...x,
    rounds: roundNos.size,
    cost: yuan(x.cost),
  }));
  const current = new Map<string, TokenPrice>();
  for (const p of history) current.set(p.model, p);
  return {
    days,
    today: { cost: yuan(todayCost), tickets: todayTickets.size, rounds: todayRounds.size },
    period: { cost: yuan(period), per_day: yuan(period / days) },
    per_ticket: {
      cost: all.length ? yuan(period / all.length) : 0,
      tickets: all.length,
    },
    assistant: { cost: yuan(assistant), today: yuan(assistantToday) },
    daily: [...daily].map(([day, c]) => ({ day, cost: yuan(c) })),
    top: all.sort((a, b) => b.cost - a.cost).slice(0, TOP),
    prices: [...current.values()].sort((a, b) => a.model.localeCompare(b.model)),
    unpriced: [...unpriced].sort(),
  };
}

const zoneOf = (host: HostAccess) =>
  typeof host.settings.timezone === 'string' ? host.settings.timezone : 'Asia/Shanghai';

/** 「今日费用 ¥x」: today's cost of the projects the credential reaches, and the assistant's */
async function today(host: HostAccess): Promise<PluginViewContent> {
  const tz = zoneOf(host);
  const since = new Date(Date.now() - 2 * 86_400_000).toISOString();
  const [usage, history] = await Promise.all([
    api<HostUsage>(host, 'GET', `/usage?${new URLSearchParams({ since, tz })}`),
    priceHistory(host),
  ]);
  const s = summarize(usage, history, 1, tz);
  return { text: fill(t.today, { v: (s.today.cost + s.assistant.today).toFixed(1) }) };
}

async function run(call: PluginCall, host: HostAccess): Promise<McpToolResult> {
  const a = call.arguments;
  const tz = zoneOf(host);
  if (call.tool === 'summary') {
    const days = DAYS.includes(Number(a.days)) ? Number(a.days) : 14;
    const since = new Date(Date.now() - (days + 1) * 86_400_000).toISOString();
    const q = new URLSearchParams({ since, tz });
    const [usage, history] = await Promise.all([
      api<HostUsage>(host, 'GET', `/usage?${q}`),
      priceHistory(host),
    ]);
    const s = summarize(usage, history, days, tz);
    return {
      content: [
        {
          type: 'text',
          text: fill(t.summary, {
            days,
            period: s.period.cost,
            today: s.today.cost,
            tickets: s.per_ticket.tickets,
          }),
        },
      ],
      structuredContent: s as unknown as Record<string, unknown>,
    };
  }
  if (call.tool === 'set-price') {
    const model = typeof a.model === 'string' ? a.model.trim() : '';
    const input = Number(a.input);
    const output = Number(a.output);
    if (!model) throw new Refused(t.bad_model);
    if (!(input >= 0) || !(output >= 0)) throw new Refused(t.bad_price);
    const history = await priceHistory(host);
    const next = [...history, { model, input, output, from: new Date().toISOString() }];
    await api(host, 'PUT', '/storage', { ...PRICES, data: { items: next } });
    return {
      content: [{ type: 'text', text: fill(t.prices_set, { model, input, output }) }],
      structuredContent: { model, input, output },
    };
  }
  throw new Refused(`plugin.unknown_tool: ${call.tool}`);
}

/** the capsule's outline bolt (design PC-Token费用 top bar) */
const GLYPH =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path d="M13 2 3 14h9l-1 8 10-12h-9z" fill="none" stroke="#f0458f" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/></svg>';

/** 粉色闪电 (design PC-Token费用) */
const ICON =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 44 44"><defs><linearGradient id="g" x1=".33" y1="0" x2=".67" y2="1"><stop offset="0" stop-color="#ff7eb3"/><stop offset=".55" stop-color="#f0458f"/><stop offset="1" stop-color="#d42a73"/></linearGradient></defs><rect width="44" height="44" fill="url(#g)"/><path d="M24.5 9.5 13.5 24h8.5l-2 10.5L31 20h-8.5z" fill="none" stroke="#fff" stroke-width="2.3" stroke-linejoin="round"/></svg>';

export default {
  async onCall(call: PluginCall, host: HostAccess): Promise<McpToolResult> {
    try {
      return await run(call, host);
    } catch (e) {
      if (!(e instanceof Refused)) throw e;
      return { content: [{ type: 'text', text: e.message }], isError: true };
    }
  },
  /** the top-bar capsule; the viewer reaches no project: nothing to show */
  async onView(view: PluginViewRequest, host: HostAccess): Promise<PluginViewContent | null> {
    if (view.view_id !== 'today' || !view.project_ids.length) return null;
    return today(host);
  },
  async onResource(req: PluginResourceRequest): Promise<McpUiResourceContent> {
    if (req.uri !== PAGE) throw new Error(`no interface ${req.uri}`);
    const html = await fs.readFile(PAGE_FILE, 'utf8').catch(() => {
      throw new Error('the page is not built: run pnpm build in plugins/module-token-cost');
    });
    return { uri: PAGE, mimeType: MCP_APP_MIME, text: html };
  },
  manifest: {
    id: 'module-token-cost',
    name: t.manifest.name,
    version: '1.2.0',
    permissions: [
      { action: 'view', name: t.manifest.perm_view },
      { action: 'manage', name: t.manifest.perm_manage },
    ],
    host_scopes: ['usage:read', 'storage.get', 'storage.put'],
    icon: ICON,
    contributes: {
      views: [
        { id: 'cost', slot: 'dock.items', required_permission: 'view', ui: PAGE },
        { id: 'today', slot: 'topbar.widgets', required_permission: 'view', glyph: GLYPH },
      ],
      capabilities: [
        {
          name: 'summary',
          kind: 'tool',
          read_only: true,
          required_permission: 'view',
          title: t.manifest.summary,
          description: t.manifest.summary_desc,
          input_schema: { type: 'object', properties: { days: { type: 'integer', enum: DAYS } } },
        },
        {
          name: 'set-price',
          kind: 'command',
          required_permission: 'manage',
          title: t.manifest.set_prices,
          description: t.manifest.set_prices_desc,
          input_schema: {
            type: 'object',
            properties: {
              model: { type: 'string' },
              input: { type: 'number', minimum: 0 },
              output: { type: 'number', minimum: 0 },
            },
            required: ['model', 'input', 'output'],
          },
        },
      ],
      configuration: {
        type: 'object',
        properties: {
          timezone: {
            type: 'string',
            title: t.manifest.timezone,
            description: t.manifest.timezone_desc,
            default: 'Asia/Shanghai',
          },
        },
      },
    },
  },
};
