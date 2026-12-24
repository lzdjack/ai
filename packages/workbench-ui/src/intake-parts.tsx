// Shared by the intake views (06 §4; 01 §10.6, §10.7, §10.16): the calls the app passes in, the
// trigger-schema reading the connector drawer and the rule summaries share, and small marks.
import {
  BUILTIN_ROLES,
  TRIGGER_WIDGET,
  grants,
  type CollectStatus,
  type ConnectorRow,
  type IdentityIssueRow,
  type IdentityRow,
  type RecentIntake,
  type ResolveIdentityIssueRequest,
  type RequestView,
  type TriggerWidget,
} from '@cloudcraft/core-protocol';
import type { StatusPillProps, Translate } from '@cloudcraft/ui-kit';

export interface Person {
  id: string;
  name: string;
  email: string;
  roles: string[];
}

export interface IntakeCalls {
  sources(): Promise<CollectStatus[]>;
  recent(): Promise<RecentIntake[]>;
  /** the reports that wait to be told where their code is */
  waiting(): Promise<RequestView[]>;
  answer(r: RequestView, projectId: string): Promise<RequestView>;
  drop(r: RequestView): Promise<unknown>;
  collect(connectorId: string): Promise<unknown>;
  identities(): Promise<IdentityRow[]>;
  unbind(id: string): Promise<unknown>;
  issues(): Promise<IdentityIssueRow[]>;
  resolveIssue(id: string, body: ResolveIdentityIssueRequest): Promise<unknown>;
  /** members with their login email and workspace roles; empty when the caller may not list them */
  people(): Promise<Person[]>;
}

// ---------- trigger schema ----------

export interface TriggerField {
  key: string;
  kind: 'remote' | 'query' | 'select' | 'text';
  required: boolean;
  /** select: the literal values */
  options: string[];
  default: unknown;
}

interface PropSchema {
  type?: string;
  anyOf?: { const?: unknown }[];
  default?: unknown;
  [TRIGGER_WIDGET]?: TriggerWidget;
}

/** The fields of a plugin's triggerSchema in declaration order (see TRIGGER_WIDGET). */
export function triggerFields(schema: unknown): TriggerField[] {
  const s = (schema ?? {}) as { properties?: Record<string, PropSchema>; required?: string[] };
  return Object.entries(s.properties ?? {}).map(([key, f]) => {
    const widget = f[TRIGGER_WIDGET];
    const options = (f.anyOf ?? []).map((x) => x.const).filter((x) => typeof x === 'string');
    return {
      key,
      kind:
        widget === 'remote-projects'
          ? 'remote'
          : widget === 'query'
            ? 'query'
            : options.length
              ? 'select'
              : 'text',
      required: (s.required ?? []).includes(key),
      options: options as string[],
      default: f.default,
    };
  });
}

/** A condition with every field present: the schema's defaults where nothing is set yet. */
export function withDefaults(fields: TriggerField[], c: Record<string, unknown>) {
  const out: Record<string, unknown> = { ...c };
  for (const f of fields)
    if (out[f.key] === undefined)
      out[f.key] =
        f.default ?? (f.kind === 'remote' ? [] : f.kind === 'select' ? f.options[0] : '');
  return out;
}

/** A required field still empty, or null. An empty query field means「use the generated one」. */
export function missingField(fields: TriggerField[], c: Record<string, unknown>) {
  return (
    fields.find((f) => {
      if (!f.required || f.kind === 'query') return false;
      const v = c[f.key];
      return Array.isArray(v) ? v.length === 0 : !String(v ?? '').trim();
    }) ?? null
  );
}

/** plugin.<id>.<key>, or the fallback when the plugin has no text for it. */
export function pluginText(t: Translate, pluginId: string, key: string, fallback = key) {
  const k = `plugin.${pluginId}.${key}`;
  const v = t(k);
  return v === k ? fallback : v;
}

/**
 * One rule as a short line (01 §10.6 right rail): the watched remote projects and the required text
 * values in 「」, e.g. OKR「AI修复」. Optional fields and dropdowns are left out.
 */
export function conditionSummary(t: Translate, fields: TriggerField[], c: Record<string, unknown>) {
  const parts: string[] = [];
  for (const f of fields) {
    const v = c[f.key];
    if (f.kind === 'remote' && Array.isArray(v) && v.length) parts.push(v.join(t('ik.sep')));
    else if (f.kind === 'text' && f.required && String(v ?? '').trim())
      parts.push(t('ik.quote', { v: String(v) }));
  }
  return parts.join('');
}

/** The first required text value (the state / node a report enters to be collected). */
export function enteredState(fields: TriggerField[], c: Record<string, unknown>) {
  const f = fields.find((x) => x.kind === 'text' && x.required);
  const v = f ? String(c[f.key] ?? '').trim() : '';
  return v || null;
}

// ---------- marks ----------

/**
 * The top bar's pill per ticket source (01 §10.6): 「Jira · 2 分钟前」 while it collects, orange
 * 「Tita 采集失败 · 重试中」 when the last run failed (自动重试 still scheduled), 「很久没收到」 when stale.
 * A source that never ran yet has no pill. A click opens 设置 → 来源采集.
 */
export function sourcePills(
  t: Translate,
  sources: CollectStatus[],
  onOpen: () => void,
): StatusPillProps[] {
  const out: StatusPillProps[] = [];
  for (const s of sources) {
    const of = { id: s.connector_id, onOpen };
    if (s.auth_failed || s.last_run?.ok === false)
      out.push({
        ...of,
        text: t(s.next_run_at ? 'shell.status.source_retrying' : 'shell.status.source_failed', {
          name: s.name,
        }),
        dot: 'var(--orange)',
        warn: true,
      });
    else if (s.stale)
      out.push({
        ...of,
        text: t('shell.status.source_stale', { name: s.name }),
        dot: 'var(--orange)',
        warn: true,
      });
    else if (s.last_ok_at)
      out.push({
        ...of,
        text: t('shell.status.source_ok', { name: s.name, ago: ago(t, s.last_ok_at) }),
        dot: 'var(--green)',
      });
  }
  return out;
}

/** Source pill of a connector: every second connector is drawn outlined, as in the designs. */
export function SourceTag(p: { connector: ConnectorRow | undefined; connectors: ConnectorRow[] }) {
  if (!p.connector) return null;
  const i = p.connectors.filter((c) => c.category === 'ticket_source').indexOf(p.connector);
  return <span className={`wb-src${i % 2 === 0 ? ' is-outline' : ''}`}>{p.connector.name}</span>;
}

/** The platform name of a connector's plugin (Jira), for sentences like「Jira 原单负责人」. */
export const platformOf = (c: ConnectorRow | undefined, plugins: { id: string; name: string }[]) =>
  plugins.find((x) => x.id === c?.plugin_id)?.name ?? c?.name ?? '';

/** 2 分钟前 */
export function ago(t: Translate, iso: string, now = Date.now()) {
  const min = Math.floor((now - new Date(iso).getTime()) / 60_000);
  if (min < 1) return t('ik.ago.just');
  if (min < 60) return t('ik.ago.min', { n: min });
  if (min < 24 * 60) return t('ik.ago.hour', { n: Math.floor(min / 60) });
  return t('ik.ago.day', { n: Math.floor(min / 1440) });
}

export const hm = (iso: string) => {
  const d = new Date(iso);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
};

/** 11-28 07:10 */
export const dayTime = (iso: string) => {
  const d = new Date(iso);
  return `${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')} ${hm(iso)}`;
};

/** Whether a member's workspace roles grant a permission; a role the client does not know is left
 * to the server to decide. */
export function mayDo(person: Person | undefined, permission: string) {
  if (!person) return true;
  return person.roles.some((r) => {
    const b = BUILTIN_ROLES.find((x) => x.key === r);
    return b ? grants(new Set(b.permissions), permission) : true;
  });
}

export const roleLabel = (t: Translate, key: string) => {
  const k = `ik.role.${key}`;
  const v = t(k);
  return v === k ? key : v;
};
