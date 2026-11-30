// 「插件设置」 (docs/06 §12.2, contribution point 5): a plugin's own settings, described by the JSON
// Schema of `contributes.configuration` and kept in module_configs, one row per level — the
// workspace's, a project's, a person's. Each field says its level (`scope`); the workspace level
// needs core:plugins:manage, a project's core:projects:manage in it, a person's only that person.
// A `format: "secret"` field is sealed into secret_items like a connector's credential and never
// sent back; the row holds only its id. A plugin run gets them merged and opened (HostAccess.settings).
import {
  PLUGIN_SETTING_SCOPES,
  type PluginSettingField,
  type PluginSettingLevel,
  type PluginSettingScope,
  type PluginSettingsQuery,
  type PluginSettingsView,
  type SavePluginSettingsRequest,
} from '@cloudcraft/core-protocol';
import { and, eq, inArray, isNull } from 'drizzle-orm';
import { readAs, type ActorCtx, type Db, type Tx } from '../db/client.ts';
import { moduleConfigs, projects, secretItems } from '../db/schema/index.ts';
import { insertRow, softDelete, updateRow } from '../db/write.ts';
import { ApiFailure } from './errors.ts';
import { gate, inWorkspace, permissionsOf } from './iam-service.ts';
import { manifestOf, moduleRows, type ModuleEntity } from './module-keys.ts';
import { purgeSecret } from './oplog-service.ts';
import type { ModuleManifests } from './plugins.ts';
import { openSecret, sealSecret } from './secrets.ts';

type Scalar = string | number | boolean;
type Stored = Record<string, Scalar | { $secret: string }>;

interface SchemaField {
  type?: string;
  title?: string;
  description?: string;
  format?: string;
  enum?: unknown[];
  scope?: string;
}

const isScope = (x: unknown): x is PluginSettingScope =>
  PLUGIN_SETTING_SCOPES.includes(x as PluginSettingScope);

/**
 * The fields the drawer draws: plain strings, numbers and switches; anything else is left out. In
 * the order the plugin wrote them: the loaded manifest's, as the stored copy (jsonb) sorts its keys.
 */
export function settingFields(m: ModuleEntity, loaded?: ModuleManifests): PluginSettingField[] {
  const own = loaded?.get(m.moduleId);
  const man = own && own.version === manifestOf(m).version ? own : manifestOf(m);
  const props = ((man.contributes?.configuration as { properties?: unknown } | undefined)
    ?.properties ?? {}) as Record<string, SchemaField>;
  const out: PluginSettingField[] = [];
  for (const [key, f] of Object.entries(props)) {
    const type =
      f.type === 'integer' ? 'number' : f.type === 'string' || f.type === 'number' ? f.type : null;
    const t = f.type === 'boolean' ? 'boolean' : type;
    if (!t) continue;
    const choices = Array.isArray(f.enum) && f.enum.every((x) => typeof x === 'string');
    out.push({
      key,
      title: f.title ?? key,
      description: f.description ?? '',
      type: t,
      enum: t === 'string' && choices ? (f.enum as string[]) : null,
      secret: t === 'string' && f.format === 'secret',
      scope: isScope(f.scope) ? f.scope : 'workspace',
    });
  }
  return out;
}

const isRef = (v: unknown): v is { $secret: string } =>
  !!v && typeof v === 'object' && typeof (v as { $secret?: unknown }).$secret === 'string';

async function rowOf(tx: Tx, moduleId: string, scope: PluginSettingScope, scopeId: string | null) {
  const [r] = await tx
    .select()
    .from(moduleConfigs)
    .where(
      and(
        eq(moduleConfigs.moduleId, moduleId),
        eq(moduleConfigs.scope, scope),
        scopeId ? eq(moduleConfigs.scopeId, scopeId) : isNull(moduleConfigs.scopeId),
        isNull(moduleConfigs.deletedAt),
      ),
    );
  return r ?? null;
}

async function moduleOf(tx: Tx, moduleId: string) {
  const m = (await moduleRows(tx)).find((x) => x.moduleId === moduleId);
  if (!m || m.status === 'uninstalled') throw new ApiFailure(404, 'module.not_installed');
  return m;
}

async function projectOf(tx: Tx, id: string) {
  const [p] = await tx
    .select({ id: projects.id })
    .from(projects)
    .where(and(eq(projects.id, id), isNull(projects.deletedAt)));
  if (!p) throw new ApiFailure(404, 'project.not_found');
}

async function hintsOf(tx: Tx, ids: string[]) {
  if (!ids.length) return new Map<string, string>();
  const rows = await tx
    .select({ id: secretItems.id, hint: secretItems.hint, ciphertext: secretItems.ciphertext })
    .from(secretItems)
    .where(inArray(secretItems.id, ids));
  return new Map(rows.filter((r) => r.ciphertext).map((r) => [r.id, r.hint]));
}

async function levelOf(
  tx: Tx,
  fields: PluginSettingField[],
  row: typeof moduleConfigs.$inferSelect | null,
  scope: PluginSettingScope,
  editable: boolean,
): Promise<PluginSettingLevel> {
  const stored = (row?.configJson ?? {}) as Stored;
  const mine = fields.filter((f) => f.scope === scope);
  const hints = await hintsOf(
    tx,
    mine.flatMap((f) =>
      isRef(stored[f.key]) ? [(stored[f.key] as { $secret: string }).$secret] : [],
    ),
  );
  const values: Record<string, Scalar> = {};
  const secrets: Record<string, string> = {};
  for (const f of mine) {
    const v = stored[f.key];
    if (f.secret) {
      const hint = isRef(v) ? hints.get(v.$secret) : undefined;
      if (hint !== undefined) secrets[f.key] = hint;
    } else if (v !== undefined && !isRef(v)) values[f.key] = v;
  }
  return { values, secrets, editable };
}

const MANAGE_PLUGINS = 'core:plugins:manage';
const MANAGE_PROJECT = 'core:projects:manage';

/** The caller's view of a plugin's settings: every level they can see, and which they may change. */
export function getPluginSettings(
  db: Db,
  loaded: ModuleManifests | undefined,
  userId: string,
  ws: string,
  moduleId: string,
  q: PluginSettingsQuery,
): Promise<PluginSettingsView> {
  return inWorkspace(db, userId, ws, async (tx) => {
    const m = await moduleOf(tx, moduleId);
    const fields = settingFields(m, loaded);
    if (q.project_id) await projectOf(tx, q.project_id);
    const perms = await permissionsOf(tx, userId, q.project_id);
    const enabled = m.status === 'enabled';
    return {
      module_id: moduleId,
      module_name: manifestOf(m).name,
      fields,
      workspace: await levelOf(
        tx,
        fields,
        await rowOf(tx, moduleId, 'workspace', null),
        'workspace',
        enabled && gate(perms, MANAGE_PLUGINS).allowed,
      ),
      project: q.project_id
        ? await levelOf(
            tx,
            fields,
            await rowOf(tx, moduleId, 'project', q.project_id),
            'project',
            enabled && gate(perms, MANAGE_PROJECT).allowed,
          )
        : null,
      user: await levelOf(tx, fields, await rowOf(tx, moduleId, 'user', userId), 'user', enabled),
    };
  });
}

/** The value as the field takes it, or 400. */
function valueOf(f: PluginSettingField, v: unknown): Scalar {
  const ok =
    f.type === 'boolean'
      ? typeof v === 'boolean'
      : f.type === 'number'
        ? typeof v === 'number' && Number.isFinite(v)
        : typeof v === 'string' && v.length <= 2000 && (!f.enum || f.enum.includes(v));
  if (!ok) throw new ApiFailure(400, 'plugin_settings.invalid', { key: f.key });
  return v as Scalar;
}

/** Writes one level; a level left with nothing goes to the recycle bin. */
export function savePluginSettings(
  db: Db,
  loaded: ModuleManifests | undefined,
  masterKey: Buffer,
  userId: string,
  ws: string,
  moduleId: string,
  req: SavePluginSettingsRequest,
): Promise<PluginSettingsView> {
  return inWorkspace(db, userId, ws, (tx, ctx) =>
    saveSettingsIn(tx, ctx, masterKey, userId, moduleId, req),
  ).then(() => getPluginSettings(db, loaded, userId, ws, moduleId, { project_id: req.project_id }));
}

/** The same in the caller's transaction. */
export async function saveSettingsIn(
  tx: Tx,
  ctx: ActorCtx,
  masterKey: Buffer,
  userId: string,
  moduleId: string,
  req: SavePluginSettingsRequest,
): Promise<void> {
  const m = await moduleOf(tx, moduleId);
  if (m.status !== 'enabled') throw new ApiFailure(403, 'module.disabled');
  if ((req.scope === 'project') !== !!req.project_id)
    throw new ApiFailure(400, 'plugin_settings.level_invalid');
  if (req.project_id) await projectOf(tx, req.project_id);
  if (req.scope !== 'user') {
    const key = req.scope === 'project' ? MANAGE_PROJECT : MANAGE_PLUGINS;
    if (!gate(await permissionsOf(tx, userId, req.project_id), key).allowed)
      throw new ApiFailure(403, 'auth.forbidden', { permission: key });
  }
  const fields = new Map(
    settingFields(m)
      .filter((f) => f.scope === req.scope)
      .map((f) => [f.key, f]),
  );
  for (const k of Object.keys(req.values))
    if (!fields.has(k)) throw new ApiFailure(400, 'plugin_settings.unknown_field', { key: k });

  const scopeId = req.scope === 'workspace' ? null : (req.project_id ?? userId);
  const row = await rowOf(tx, moduleId, req.scope, scopeId);
  const next: Stored = { ...((row?.configJson ?? {}) as Stored) };
  for (const [k, v] of Object.entries(req.values)) {
    const f = fields.get(k)!;
    const old = next[k];
    if (v === null || (v === '' && !f.secret)) {
      if (isRef(old)) await purgeSecret(tx, ctx, old.$secret);
      delete next[k];
      continue;
    }
    const value = valueOf(f, v);
    if (!f.secret) {
      next[k] = value;
      continue;
    }
    if (value === '') continue; // keeps the stored secret
    const sealed = sealSecret(masterKey, { value });
    if (isRef(old)) {
      const [cur] = await tx.select().from(secretItems).where(eq(secretItems.id, old.$secret));
      if (cur?.ciphertext) {
        await updateRow(tx, ctx, secretItems, cur.id, {
          ciphertext: sealed.ciphertext,
          wrappedDek: sealed.wrappedDek,
          hint: sealed.hint,
          keyEpoch: cur.keyEpoch + 1,
        } as never);
        continue;
      }
    }
    const secret = await insertRow(tx, ctx, secretItems, {
      credentialClass: req.scope === 'user' ? 'personal_exec' : 'workspace_secret',
      ownerUserId: req.scope === 'user' ? userId : null,
      ciphertext: sealed.ciphertext,
      wrappedDek: sealed.wrappedDek,
      hint: sealed.hint,
    });
    next[k] = { $secret: secret.id };
  }
  const secretIds = Object.values(next).flatMap((v) => (isRef(v) ? [v.$secret] : []));
  if (!Object.keys(next).length) {
    if (row) await softDelete(tx, ctx, moduleConfigs, row.id);
  } else if (row)
    await updateRow(tx, ctx, moduleConfigs, row.id, {
      configJson: next,
      secretIds,
    } as never);
  else
    await insertRow(tx, ctx, moduleConfigs, {
      moduleId,
      scope: req.scope,
      scopeId,
      configJson: next,
      secretIds,
    } as never);
}

/**
 * What a run of the plugin gets: the workspace level, overridden by the project's, then by the
 * person's own; secrets opened. Levels the transaction cannot see are left out.
 */
export async function settingsFor(
  tx: Tx,
  masterKey: Buffer,
  m: ModuleEntity,
  projectId: string | null,
  userId: string | null,
): Promise<Record<string, unknown>> {
  const fields = settingFields(m);
  if (!fields.length) return {};
  const out: Record<string, unknown> = {};
  const levels: [PluginSettingScope, string | null][] = [['workspace', null]];
  if (projectId) levels.push(['project', projectId]);
  if (userId) levels.push(['user', userId]);
  for (const [scope, id] of levels) {
    const own = () => rowOf(tx, m.moduleId, scope, id);
    const row = await (scope === 'user' ? readAs(tx, id!, own) : own());
    const stored = (row?.configJson ?? {}) as Stored;
    for (const f of fields) {
      if (f.scope !== scope) continue;
      const v = stored[f.key];
      if (v === undefined) continue;
      if (!isRef(v)) {
        out[f.key] = v;
        continue;
      }
      const [s] = await tx.select().from(secretItems).where(eq(secretItems.id, v.$secret));
      if (s?.ciphertext && s.wrappedDek)
        out[f.key] = openSecret(masterKey, {
          ciphertext: s.ciphertext,
          wrappedDek: s.wrappedDek,
        }).value;
    }
  }
  return out;
}
