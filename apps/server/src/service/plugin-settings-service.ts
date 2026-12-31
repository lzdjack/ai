// 「插件设置」 (docs/06 §12.2, contribution point 5): a plugin's own settings, described by the JSON
// Schema of `contributes.configuration` and kept in module_configs, one row per level — the
// workspace's, a project's, a person's. Each field says its level (`scope`); the workspace level
// needs core:plugins:manage, a project's core:projects:manage in it, a person's only that person.
// A `format: "secret"` field is sealed into secret_items like a connector's credential and never
// sent back; the row holds only its id and the address of the service it was given for: once the service
// is elsewhere it is not sent, and is filled in again (06 §12.7 第 8 条). A plugin run gets them merged
// and opened (HostAccess.settings).
import {
  configFields,
  isSealed,
  SEALED_PICK,
  settingFilled,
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
import { installedRow, mcpOf } from './custom-plugins.ts';
import { manifestOf, moduleRows, type ModuleEntity } from './module-keys.ts';
import { purgeSecret } from './oplog-service.ts';
import { credentialOf, type SecretColumns, type StoredSecret } from './secrets.ts';

type Scalar = string | number | boolean;
/** `url`: the service's address when the secret was stored; missing: stored before secrets were bound */
type Ref = { $secret: string; url?: string };
type Stored = Record<string, Scalar | Ref>;

/** The fields the drawer draws (configFields), in the order the plugin wrote them. */
export function settingFields(m: ModuleEntity): PluginSettingField[] {
  return configFields(manifestOf(m).contributes?.configuration);
}

const isRef = (v: unknown): v is Ref =>
  !!v && typeof v === 'object' && typeof (v as { $secret?: unknown }).$secret === 'string';

/** Where a remote plugin's calls go here now; null: no service of its own (a loaded plugin). */
async function addressOf(tx: Tx, moduleId: string): Promise<string | null> {
  const r = await installedRow(tx, moduleId);
  return r?.kind === 'mcp' ? mcpOf(r).url : null;
}

/** A secret kept for an address the service is no longer at. */
const staleAt = (v: Ref, address: () => Promise<string | null>) =>
  v.url !== undefined ? address().then((a) => a !== null && a !== v.url) : Promise.resolve(false);

/** The address, read once and only when a bound secret asks for it. */
const lazy = (tx: Tx, moduleId: string) => {
  let p: Promise<string | null> | null = null;
  return () => (p ??= addressOf(tx, moduleId));
};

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
  address: () => Promise<string | null>,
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
  const stale: string[] = [];
  for (const f of mine) {
    const v = stored[f.key];
    if (f.secret) {
      const hint = isRef(v) ? hints.get(v.$secret) : undefined;
      if (hint === undefined) continue;
      if (await staleAt(v as Ref, address)) stale.push(f.key);
      else secrets[f.key] = hint;
    } else if (v !== undefined && !isRef(v)) values[f.key] = v;
  }
  return { values, secrets, stale, editable };
}

const MANAGE_PLUGINS = 'core:plugins:manage';
const MANAGE_PROJECT = 'core:projects:manage';

/** The caller's view of a plugin's settings: every level they can see, and which they may change. */
export function getPluginSettings(
  db: Db,
  userId: string,
  ws: string,
  moduleId: string,
  q: PluginSettingsQuery,
): Promise<PluginSettingsView> {
  return inWorkspace(db, userId, ws, async (tx) => {
    const m = await moduleOf(tx, moduleId);
    const fields = settingFields(m);
    if (q.project_id) await projectOf(tx, q.project_id);
    const perms = await permissionsOf(tx, userId, q.project_id);
    const enabled = m.status === 'enabled';
    const address = lazy(tx, moduleId);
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
        address,
      ),
      project: q.project_id
        ? await levelOf(
            tx,
            fields,
            await rowOf(tx, moduleId, 'project', q.project_id),
            'project',
            enabled && gate(perms, MANAGE_PROJECT).allowed,
            address,
          )
        : null,
      user: await levelOf(
        tx,
        fields,
        await rowOf(tx, moduleId, 'user', userId),
        'user',
        enabled,
        address,
      ),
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

/** Secret fields as they are kept, by their key: sealed where the master key is (vault-settings.ts). */
export type SealedFields = Record<string, SecretColumns>;

/** Of the values given for these fields, the ones to be sealed first. */
export const toSeal = (
  fields: PluginSettingField[],
  values: Record<string, unknown> = {},
): Record<string, Record<string, unknown>> =>
  Object.fromEntries(
    fields.flatMap((f) => {
      const v = values[f.key];
      if (!f.secret || v === undefined || v === null || v === '') return [];
      // 数据加密 on: a secret field comes sealed on the client (`{ value }` to the workspace key)
      return [[f.key, isSealed(v) ? v : { value: valueOf(f, v) }]];
    }),
  );

/** 403 unless the caller may change the plugin's settings of the level; one's own always. */
export async function assertMaySet(
  tx: Tx,
  userId: string,
  { scope, project_id }: Pick<SavePluginSettingsRequest, 'scope' | 'project_id'>,
) {
  if (project_id) await projectOf(tx, project_id);
  if (scope === 'user') return;
  const key = scope === 'project' ? MANAGE_PROJECT : MANAGE_PLUGINS;
  if (!gate(await permissionsOf(tx, userId, project_id), key).allowed)
    throw new ApiFailure(403, 'auth.forbidden', { permission: key });
}

/** What the caller has set at one level now, without the secrets: only that there is one. */
export async function settingsAt(
  tx: Tx,
  userId: string,
  moduleId: string,
  { scope, project_id }: Pick<SavePluginSettingsRequest, 'scope' | 'project_id'>,
): Promise<Record<string, Scalar | { $secret: string }>> {
  const row = await rowOf(
    tx,
    moduleId,
    scope,
    scope === 'workspace' ? null : (project_id ?? userId),
  );
  return (row?.configJson ?? {}) as Stored;
}

/** Writes one level; a level left with nothing goes to the recycle bin. */
export async function saveSettingsIn(
  tx: Tx,
  ctx: ActorCtx,
  secrets: SealedFields,
  userId: string,
  moduleId: string,
  req: SavePluginSettingsRequest,
): Promise<void> {
  const m = await moduleOf(tx, moduleId);
  if (m.status !== 'enabled') throw new ApiFailure(403, 'module.disabled');
  if ((req.scope === 'project') !== !!req.project_id)
    throw new ApiFailure(400, 'plugin_settings.level_invalid');
  await assertMaySet(tx, userId, req);
  const fields = new Map(
    settingFields(m)
      .filter((f) => f.scope === req.scope)
      .map((f) => [f.key, f]),
  );
  for (const k of Object.keys(req.values))
    if (!fields.has(k)) throw new ApiFailure(400, 'plugin_settings.unknown_field', { key: k });

  const scopeId = req.scope === 'workspace' ? null : (req.project_id ?? userId);
  const row = await rowOf(tx, moduleId, req.scope, scopeId);
  const address = lazy(tx, moduleId);
  const next: Stored = { ...((row?.configJson ?? {}) as Stored) };
  for (const [k, v] of Object.entries(req.values)) {
    const f = fields.get(k)!;
    const old = next[k];
    if (v === null || (v === '' && !f.secret)) {
      if (isRef(old)) await purgeSecret(tx, ctx, old.$secret);
      delete next[k];
      continue;
    }
    if (!f.secret) {
      next[k] = valueOf(f, v);
      continue;
    }
    if (v === '') continue; // keeps the stored secret
    const sealed = secrets[k];
    if (!sealed) throw new Error(`plugin setting ${k} was not sealed`);
    // given for the service where it is now
    const url = (await address()) ?? undefined;
    if (isRef(old)) {
      const [cur] = await tx.select().from(secretItems).where(eq(secretItems.id, old.$secret));
      if (cur?.ciphertext) {
        await updateRow(tx, ctx, secretItems, cur.id, {
          ...sealed,
          keyEpoch: cur.keyEpoch + 1,
        } as never);
        next[k] = { $secret: cur.id, ...(url ? { url } : {}) };
        continue;
      }
    }
    const secret = await insertRow(tx, ctx, secretItems, {
      credentialClass: req.scope === 'user' ? 'personal_exec' : 'workspace_secret',
      ownerUserId: req.scope === 'user' ? userId : null,
      ...sealed,
    });
    next[k] = { $secret: secret.id, ...(url ? { url } : {}) };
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
  return merged(tx, m, projectId, userId, (s) => {
    const c = credentialOf(masterKey, s);
    // sealed (数据加密): opened by the executor the plugin runs on, as the field's value
    return c && (isSealed(c) ? { ...c, [SEALED_PICK]: 'value' } : c.value);
  });
}

/** The 本空间填 settings still to be filled in, without opening any secret. */
export async function unfilled(tx: Tx, m: ModuleEntity): Promise<PluginSettingField[]> {
  const now = await merged(tx, m, null, null, (s) => !!s.ciphertext || null);
  return settingFields(m).filter(
    (f) => f.scope === 'workspace' && f.required && !settingFilled(now[f.key]),
  );
}

async function merged(
  tx: Tx,
  m: ModuleEntity,
  projectId: string | null,
  userId: string | null,
  open: (s: StoredSecret) => unknown,
): Promise<Record<string, unknown>> {
  const fields = settingFields(m);
  if (!fields.length) return {};
  const out: Record<string, unknown> = {};
  const address = lazy(tx, m.moduleId);
  const levels: [PluginSettingScope, string | null][] = [['workspace', null]];
  if (projectId) levels.push(['project', projectId]);
  if (userId) levels.push(['user', userId]);
  for (const [scope, id] of levels) {
    const own = () => rowOf(tx, m.moduleId, scope, id);
    const row = await (scope === 'user' ? readAs(tx, id!, own) : own());
    const stored = (row?.configJson ?? {}) as Stored;
    for (const f of fields) {
      if (f.scope !== scope) continue;
      // a secret the manifest asks for, for a purpose, goes to the author's service only once this
      // workspace agreed to it (06 §12.7 第 8 条); its own one is the workspace's to give
      if (f.secret && f.purpose && m.runBy === 'author' && !m.approvedSecrets.includes(f.key))
        continue;
      const v = stored[f.key];
      if (v === undefined) continue;
      if (!isRef(v)) {
        out[f.key] = v;
        continue;
      }
      // given for an address the service is no longer at: never sent there (06 §12.7 第 8 条)
      if (await staleAt(v, address)) continue;
      const [s] = await tx.select().from(secretItems).where(eq(secretItems.id, v.$secret));
      const c = s ? open(s) : null;
      if (c !== null) out[f.key] = c;
    }
  }
  return out;
}

/**
 * The required fields a run still lacks (06 §12.6 第 3 条): the plugin is not called without them. A
 * person's own field counts only as that person filled it in, never another's.
 */
export function assertFilled(m: ModuleEntity, settings: Record<string, unknown>) {
  const missing = settingFields(m).filter((f) => f.required && !settingFilled(settings[f.key]));
  if (missing.length)
    throw new ApiFailure(409, 'plugin_settings.missing', {
      keys: missing.map((f) => f.key),
      names: missing.map((f) => f.title).join(', '),
      mine: missing.some((f) => f.scope === 'user'),
    });
}
