// Tita work-order connector (docs/06 §4.1, §4.2): Tita's open API with a tenant token. Only the base
// URL tells the real Tita from the simulator (07 §5.2).
//   collect: a ticket is taken in when it is *in a workflow node* (not when the whole order is merely
//            「解决中」, 05 step 1). Conditions are grouped by node and pulled once per node across all
//            their products, then matched back locally. delivery_key is the node instance id, so the
//            same entry is never collected twice and every new entry is a new hand-over (06 §4.2);
//            fixers are the instance's owners (several allowed, 05 step 2).
//   states:  one GET per order the core still works on; status_code withdrawn or gone (404) is
//            withdrawn, finished is closed (M2k-1). The code is the simulator's, an assumption (06 §15).
//   errors start with the HTTP status ("401 …"), which the core reads to tell a dead credential.
// Assumption (06 §15 item 2, not tried on the company's Tita; 07 §10): the API shape the simulator
// serves — /open-api/v1/{me,products,work-orders}, Bearer tenant token, node instances with owners,
// filters product_ids / node_name / node_status / entered_after. Node names and priority values are
// configuration, never written into the core.
import type {
  ExternalPerson,
  IntakeItem,
  SourceState,
  TicketSourceConnector,
  VerifyResult,
} from '@cloudcraft/core-protocol';
import { TRIGGER_WIDGET } from '@cloudcraft/core-protocol';
import { Type } from 'typebox';

interface Person {
  user_id: string;
  name: string;
}
interface NodeInstance {
  instance_id: string | null;
  node_id: string;
  node_name: string;
  status: 'in_progress' | 'done';
  entered_at: string;
  left_at: string | null;
  owners: Person[];
}
interface Order {
  id: string;
  no: string;
  url: string;
  product: { product_id: string; name: string };
  title: string;
  content: string;
  priority: string | null;
  status: string;
  reporter: Person | null;
  env: string | null;
  version: string | null;
  comments: { author: Person | null; content: string; created_at: string }[];
  attachments: { name: string; url: string; size: number }[];
  nodes: NodeInstance[];
}

interface Cond {
  products: string[];
  node: string;
  tester_field: 'reporter' | 'none';
}

function api(config: Record<string, unknown>, credential: Record<string, unknown>) {
  const base = String(config.base_url).replace(/\/$/, '');
  const token = String(credential.token);
  const get = async <T>(path: string): Promise<T> => {
    const res = await fetch(`${base}/open-api/v1${path}`, {
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
      signal: AbortSignal.timeout(15_000),
    });
    const text = await res.text();
    if (!res.ok) {
      let msg = text.slice(0, 300);
      try {
        msg = (JSON.parse(text) as { message?: string }).message ?? msg;
      } catch {
        // not JSON: keep the raw text
      }
      throw new Error(`${res.status} ${msg}`);
    }
    return JSON.parse(text) as T;
  };
  return { get };
}

function cond(c: Record<string, unknown>): Cond {
  return {
    products: Array.isArray(c.products) ? c.products.map(String) : [],
    node: String(c.node ?? ''),
    tester_field: c.tester_field === 'none' ? 'none' : 'reporter',
  };
}

const quote = (s: string) => `"${s.replace(/(["\\])/g, '\\$1')}"`;

function queryText(raw: Record<string, unknown>): string {
  const c = cond(raw);
  return [
    ...(c.products.length ? [`product in (${c.products.map(quote).join(', ')})`] : []),
    `node = ${quote(c.node)}`,
    'node_status = in_progress',
  ].join(' AND ');
}

const people = (xs: (Person | null)[]): ExternalPerson[] =>
  xs
    .filter((p): p is Person => !!p?.user_id)
    .map((p) => ({ external_id: p.user_id, display: p.name }));

/** the order's last entry into `node` */
const lastEntry = (o: Order, node: string) =>
  [...o.nodes].reverse().find((n) => n.node_name === node);

function toItem(o: Order, c: Cond, n: NodeInstance, matched: string[]): IntakeItem {
  return {
    external_id: o.id,
    key: o.no,
    url: o.url,
    title: o.title,
    // no instance id (06 §4.2): the node and the time it was entered
    delivery_key: n.instance_id || `entered:${n.node_id}:${n.entered_at}`,
    entered_at: new Date(n.entered_at).toISOString(),
    still_in_target: n.status === 'in_progress',
    priority_raw: o.priority ?? null,
    env_raw: o.env ?? null,
    fixers: people(n.owners),
    testers: c.tester_field === 'reporter' ? people([o.reporter]) : [],
    snapshot: {
      body: o.content ?? '',
      reporter: o.reporter?.name ?? null,
      environment: o.env ?? null,
      affected_version: o.version ?? null,
      comments: (o.comments ?? []).map((x) => ({
        author: x.author?.name ?? '',
        body: x.content,
        at: x.created_at,
      })),
      attachments: (o.attachments ?? []).map((a) => ({
        name: a.name,
        url: a.url,
        size: a.size ?? null,
      })),
    },
    matched,
  };
}

const connector: TicketSourceConnector = {
  manifest: {
    id: 'connector-tita',
    name: 'Tita',
    category: 'ticket_source',
    // a fixed ticket is closed on the platform by a person (06 §2.7)
    capabilities: { requires_external_confirm: true },
    icon: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="7" fill="#F05A28"/><path d="M9 10h14v3.2h-5.4V23h-3.2v-9.8H9z" fill="#fff"/></svg>',
    configSchema: Type.Object({
      base_url: Type.String({ pattern: '^https?://', minLength: 8 }),
      tenant_id: Type.String({ minLength: 1 }),
    }),
    authSchema: Type.Object({ token: Type.String({ minLength: 8 }) }),
    // node names are each company's own workflow (06 §15 item 2): no defaults written here
    triggerSchema: Type.Object({
      products: Type.Array(Type.String(), { minItems: 1, [TRIGGER_WIDGET]: 'remote-projects' }),
      node: Type.String({ minLength: 1 }),
      tester_field: Type.Union([Type.Literal('reporter'), Type.Literal('none')], {
        default: 'reporter',
      }),
    }),
  },

  async verify(config, credential): Promise<VerifyResult> {
    const t0 = Date.now();
    const failed = (error_raw: string): VerifyResult => ({
      ok: false,
      latency_ms: Date.now() - t0,
      identity: null,
      scopes: [],
      has_merge_perm: null,
      visible_repo_count: null,
      error_raw,
    });
    try {
      const a = api(config, credential);
      const me = await a.get<{ tenant_id: string; name: string; user_id: string }>('/me');
      // a token of another tenant would collect someone else's tickets
      if (me.tenant_id !== String(config.tenant_id))
        return failed(
          `403 token belongs to tenant ${me.tenant_id}, not ${String(config.tenant_id)}`,
        );
      const products = await a.get<{ items: unknown[] }>('/products');
      return {
        ok: true,
        latency_ms: Date.now() - t0,
        identity: me.name || me.user_id,
        scopes: ['read'],
        has_merge_perm: null,
        visible_repo_count: products.items.length,
      };
    } catch (e) {
      return failed((e as Error).message);
    }
  },

  async listRemoteProjects(config, credential) {
    const r = await api(config, credential).get<{
      items: { product_id: string; name: string }[];
    }>('/products');
    return r.items.map((p) => ({ key: p.product_id, name: p.name }));
  },

  queryText,

  async collect(config, credential, { conditions, since, limit }) {
    const a = api(config, credential);
    const search = async (params: URLSearchParams, max: number) => {
      const out: Order[] = [];
      let total = 0;
      for (let page = 1; out.length < max; page += 1) {
        params.set('page', String(page));
        params.set('page_size', String(Math.min(50, max - out.length)));
        const r = await a.get<{ total: number; items: Order[] }>(`/work-orders?${params}`);
        total = r.total;
        out.push(...r.items);
        if (!r.items.length || out.length >= r.total) break;
      }
      return { orders: out, total };
    };
    const structured = conditions
      .map((x) => ({ id: x.id, c: cond(x.condition) }))
      .filter((x) => x.c.node);
    const items = new Map<string, IntakeItem>();
    let total = 0;
    for (const node of new Set(structured.map((x) => x.c.node))) {
      const group = structured.filter((x) => x.c.node === node);
      const products = [...new Set(group.flatMap((x) => x.c.products))];
      const params = new URLSearchParams({ product_ids: products.join(','), node_name: node });
      // with a cursor: every entry since then, still there or already gone (06 §4.1
      // skipped_transient); a minute of slack for clocks. Without one: what is in the node now.
      if (since) params.set('entered_after', new Date(Date.parse(since) - 60_000).toISOString());
      else params.set('node_status', 'in_progress');
      const r = await search(params, limit);
      total += r.total;
      for (const o of r.orders) {
        const n = lastEntry(o, node);
        if (!n) continue;
        for (const x of group) {
          if (x.c.products.length && !x.c.products.includes(o.product.product_id)) continue;
          const k = `${o.id}:${node}`;
          const hit = items.get(k);
          if (hit) {
            if (!hit.matched.includes(x.id)) hit.matched.push(x.id);
          } else items.set(k, toItem(o, x.c, n, [x.id]));
        }
      }
    }
    return { items: [...items.values()].slice(0, limit), total };
  },

  async states(config, credential, externalIds) {
    const a = api(config, credential);
    const out: SourceState[] = [];
    for (const id of externalIds) {
      try {
        const o = await a.get<{ status_code: string }>(`/work-orders/${encodeURIComponent(id)}`);
        out.push({
          external_id: id,
          state:
            o.status_code === 'withdrawn'
              ? 'recalled'
              : o.status_code === 'finished'
                ? 'closed'
                : 'open',
        });
      } catch (e) {
        if (!/^404 /.test((e as Error).message)) throw e;
        out.push({ external_id: id, state: 'recalled' });
      }
    }
    return out;
  },
};

export default connector;
