// Jira ticket-source connector (docs/06 §4.1, §4.2): Jira REST v2 with a read-only personal access
// token. Only the base URL tells a real Jira from the simulator (07 §5.2).
//   collect: every structured condition of this connector in one JQL (OR), matched back to its
//            condition locally; a hand-written JQL runs on its own. delivery_key is the id of the
//            change that last moved the issue into the target status (06 §4.2).
//   states:  one GET per issue the core still works on; gone (404) is withdrawn, a status in Jira's
//            done category is closed (M2k-1).
//   errors start with the HTTP status ("401 …"), which the core reads to tell a dead credential.
// Assumption (06 §15 item 3, not tried on the company's Jira): PAT as Bearer; status, issue type
// and priority values are configuration, never written into the core.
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
  key?: string;
  accountId?: string;
  name?: string;
  displayName?: string;
}
interface Issue {
  id: string;
  key: string;
  fields: {
    summary: string;
    description: string | null;
    issuetype: { name: string };
    status: { name: string };
    priority: { name: string } | null;
    assignee: Person | null;
    reporter: Person | null;
    environment: string | null;
    versions?: { name: string }[];
    project: { key: string };
    comment?: { comments: { author: Person | null; body: string; created: string }[] };
    attachment?: { filename: string; content: string; size: number }[];
    created: string;
  };
  changelog?: {
    histories: {
      id: string;
      created: string;
      items: { field: string; toString: string | null }[];
    }[];
  };
}

interface Cond {
  projects: string[];
  status: string;
  issue_type: string;
  jql: string;
  fixer_field: 'assignee' | 'reporter';
  tester_field: 'assignee' | 'reporter';
}

const FIELDS =
  'summary,description,issuetype,status,priority,assignee,reporter,environment,versions,project,comment,attachment,created';

function api(config: Record<string, unknown>, credential: Record<string, unknown>) {
  const base = String(config.base_url).replace(/\/$/, '');
  const token = String(credential.token);
  const get = async <T>(path: string): Promise<T> => {
    const res = await fetch(`${base}/rest/api/2${path}`, {
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
      signal: AbortSignal.timeout(15_000),
    });
    const text = await res.text();
    if (!res.ok) {
      let msg = text.slice(0, 300);
      try {
        msg = (JSON.parse(text) as { errorMessages?: string[] }).errorMessages?.join('; ') ?? msg;
      } catch {
        // not JSON: keep the raw text
      }
      throw new Error(`${res.status} ${msg}`);
    }
    return JSON.parse(text) as T;
  };
  return { base, get };
}

const q = (s: string) => `"${s.replace(/(["\\])/g, '\\$1')}"`;

function cond(c: Record<string, unknown>): Cond {
  return {
    projects: Array.isArray(c.projects) ? c.projects.map(String) : [],
    status: String(c.status ?? ''),
    issue_type: String(c.issue_type ?? ''),
    jql: String(c.jql ?? '').trim(),
    fixer_field: c.fixer_field === 'reporter' ? 'reporter' : 'assignee',
    tester_field: c.tester_field === 'assignee' ? 'assignee' : 'reporter',
  };
}

/** the part of a structured condition that does not depend on the status */
function scope(c: Cond) {
  const parts: string[] = [];
  if (c.projects.length) parts.push(`project in (${c.projects.map(q).join(', ')})`);
  if (c.issue_type) parts.push(`issuetype = ${q(c.issue_type)}`);
  return parts;
}

function queryText(raw: Record<string, unknown>): string {
  const c = cond(raw);
  if (c.jql) return c.jql;
  return [...scope(c), ...(c.status ? [`status = ${q(c.status)}`] : [])].join(' AND ');
}

/** JQL time, minute resolution, UTC (the simulator reads it so; see the assumption above) */
function jqlTime(iso: string) {
  const d = new Date(iso);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}/${p(d.getUTCMonth() + 1)}/${p(d.getUTCDate())} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}`;
}

const person = (p: Person | null): ExternalPerson[] => {
  const id = p?.key ?? p?.accountId ?? p?.name;
  return id ? [{ external_id: id, display: p?.displayName ?? id }] : [];
};

/** the last change into `status`, or the creation when the issue was created in it */
function entered(i: Issue, status: string) {
  const h = [...(i.changelog?.histories ?? [])]
    .reverse()
    .find((x) => x.items.some((it) => it.field === 'status' && it.toString === status));
  return h
    ? { key: h.id, at: new Date(h.created).toISOString() }
    : { key: `created:${i.id}`, at: new Date(i.fields.created).toISOString() };
}

function enteredAfter(i: Issue, status: string, since: string) {
  return (i.changelog?.histories ?? []).some(
    (x) =>
      Date.parse(x.created) > Date.parse(since) - 60_000 &&
      x.items.some((it) => it.field === 'status' && it.toString === status),
  );
}

function toItem(base: string, i: Issue, c: Cond, target: string, matched: string[]): IntakeItem {
  const e = entered(i, target);
  const f = i.fields;
  const pick = (field: Cond['fixer_field']) =>
    person(field === 'assignee' ? f.assignee : f.reporter);
  return {
    external_id: i.id,
    key: i.key,
    url: `${base}/browse/${i.key}`,
    title: f.summary,
    delivery_key: e.key,
    entered_at: e.at,
    still_in_target: f.status.name === target,
    priority_raw: f.priority?.name ?? null,
    env_raw: f.environment ?? null,
    fixers: pick(c.fixer_field),
    testers: pick(c.tester_field),
    snapshot: {
      body: f.description ?? '',
      reporter: f.reporter?.displayName ?? f.reporter?.name ?? null,
      environment: f.environment ?? null,
      affected_version: f.versions?.map((v) => v.name).join(', ') || null,
      comments: (f.comment?.comments ?? []).map((x) => ({
        author: x.author?.displayName ?? '',
        body: x.body,
        at: x.created,
      })),
      attachments: (f.attachment ?? []).map((a) => ({
        name: a.filename,
        url: a.content,
        size: a.size ?? null,
      })),
    },
    matched,
  };
}

const inScope = (i: Issue, c: Cond) =>
  (!c.projects.length || c.projects.includes(i.fields.project.key)) &&
  (!c.issue_type || i.fields.issuetype.name === c.issue_type);

const connector: TicketSourceConnector = {
  manifest: {
    id: 'connector-jira',
    name: 'Jira',
    category: 'ticket_source',
    // a fixed ticket is closed on the platform by a person (06 §2.7)
    capabilities: { requires_external_confirm: true },
    icon: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="7" fill="#2684FF"/><path d="M16.9 7.5h7.6v7.6l-3.8-3.8-7.6 7.6-3.8-3.8 7.6-7.6z" fill="#fff"/><path d="M15.1 24.5H7.5v-7.6l3.8 3.8 7.6-7.6 3.8 3.8-7.6 7.6z" fill="#fff" opacity=".7"/></svg>',
    configSchema: Type.Object({ base_url: Type.String({ pattern: '^https?://', minLength: 8 }) }),
    authSchema: Type.Object({ token: Type.String({ minLength: 8 }) }),
    // status / issue type values are each company's own (06 §15 item 3): no defaults written here
    triggerSchema: Type.Object({
      projects: Type.Array(Type.String(), { minItems: 1, [TRIGGER_WIDGET]: 'remote-projects' }),
      status: Type.String({ minLength: 1 }),
      issue_type: Type.String({ default: '' }),
      jql: Type.String({ default: '', [TRIGGER_WIDGET]: 'query' }),
      fixer_field: Type.Union([Type.Literal('assignee'), Type.Literal('reporter')], {
        default: 'assignee',
      }),
      tester_field: Type.Union([Type.Literal('assignee'), Type.Literal('reporter')], {
        default: 'reporter',
      }),
    }),
  },

  async verify(config, credential): Promise<VerifyResult> {
    const t0 = Date.now();
    try {
      const a = api(config, credential);
      const me = await a.get<Person>('/myself');
      const projects = await a.get<unknown[]>('/project');
      return {
        ok: true,
        latency_ms: Date.now() - t0,
        identity: me.name ?? me.key ?? me.displayName ?? null,
        scopes: ['read'],
        has_merge_perm: null,
        visible_repo_count: projects.length,
      };
    } catch (e) {
      return {
        ok: false,
        latency_ms: Date.now() - t0,
        identity: null,
        scopes: [],
        has_merge_perm: null,
        visible_repo_count: null,
        error_raw: (e as Error).message,
      };
    }
  },

  async listRemoteProjects(config, credential) {
    const rows = await api(config, credential).get<{ key: string; name: string }[]>('/project');
    return rows.map((p) => ({ key: p.key, name: p.name }));
  },

  queryText,

  async collect(config, credential, { conditions, since, limit }) {
    const a = api(config, credential);
    const search = async (jql: string, max: number) => {
      const out: Issue[] = [];
      let total = 0;
      for (let start = 0; out.length < max;) {
        const page = await a.get<{ total: number; issues: Issue[] }>(
          `/search?jql=${encodeURIComponent(jql)}&startAt=${start}&maxResults=${Math.min(50, max - out.length)}&fields=${FIELDS}&expand=changelog`,
        );
        total = page.total;
        out.push(...page.issues);
        start += page.issues.length;
        if (!page.issues.length || start >= page.total) break;
      }
      return { issues: out, total };
    };
    const after = since ? jqlTime(since) : null;
    const items = new Map<string, IntakeItem>();
    let total = 0;
    const add = (i: Issue, c: Cond, target: string, id: string) => {
      const k = `${i.id}:${target}`;
      const hit = items.get(k);
      if (hit) {
        if (!hit.matched.includes(id)) hit.matched.push(id);
      } else items.set(k, toItem(a.base, i, c, target, [id]));
    };

    const structured = conditions.map((x) => ({ id: x.id, c: cond(x.condition) }));
    const raw = structured.filter((x) => x.c.jql);
    const plain = structured.filter((x) => !x.c.jql && x.c.status);

    if (plain.length) {
      // what is in a target status now (entered since the cursor, if any)
      const now = plain
        .map((x) => `(${[...scope(x.c), `status = ${q(x.c.status)}`].join(' AND ')})`)
        .join(' OR ');
      const r = await search(after ? `(${now}) AND updated >= ${q(after)}` : now, limit);
      total += r.total;
      for (const i of r.issues)
        for (const x of plain)
          if (inScope(i, x.c) && i.fields.status.name === x.c.status) add(i, x.c, x.c.status, x.id);
      // entered and left again while we were not looking (06 §4.1 skipped_transient)
      if (after) {
        const gone = plain
          .map(
            (x) =>
              `(${[...scope(x.c), `status CHANGED TO ${q(x.c.status)} AFTER ${q(after)}`, `status != ${q(x.c.status)}`].join(' AND ')})`,
          )
          .join(' OR ');
        for (const i of (await search(gone, limit)).issues)
          for (const x of plain)
            if (
              inScope(i, x.c) &&
              i.fields.status.name !== x.c.status &&
              enteredAfter(i, x.c.status, since!)
            )
              add(i, x.c, x.c.status, x.id);
      }
    }
    for (const x of raw) {
      const r = await search(after ? `(${x.c.jql}) AND updated >= ${q(after)}` : x.c.jql, limit);
      total += r.total;
      for (const i of r.issues) add(i, x.c, i.fields.status.name, x.id);
    }
    return { items: [...items.values()].slice(0, limit), total };
  },

  async states(config, credential, externalIds) {
    const a = api(config, credential);
    const out: SourceState[] = [];
    for (const id of externalIds) {
      try {
        const i = await a.get<{ fields: { status: { statusCategory?: { key?: string } } } }>(
          `/issue/${encodeURIComponent(id)}?fields=status`,
        );
        out.push({
          external_id: id,
          state: i.fields.status.statusCategory?.key === 'done' ? 'closed' : 'open',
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
