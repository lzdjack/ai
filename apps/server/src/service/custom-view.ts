// The buttons a workspace's own plugin has on a ticket (docs/06 §12.1): drawn by the core from the
// capabilities the viewer may use, with what each asks for first and, when it changes something, the
// question whether to.
import {
  extKey,
  fieldsOfSchema,
  type PluginActionField,
  type PluginViewAction,
  type RenderViewResult,
} from '@cloudcraft/core-protocol';
import { and, asc, eq, isNull } from 'drizzle-orm';
import type { Tx } from '../db/client.ts';
import { environments } from '../db/schema/index.ts';
import type { Target } from './custom-plugins.ts';
import { tr } from './i18n.ts';
import { permissionsOf } from './iam-service.ts';
import { keyGate, manifestOf, type ModuleEntity } from './module-keys.ts';
import { projectRepoGraph } from './source-service.ts';

type Own = Exclude<Target, { kind: 'thread' | 'served' }>;

/** A file's two values are picked from what the project has; a single one is not asked for. */
async function yamlFields(tx: Tx, vars: readonly string[], projectId: string) {
  const fields: PluginActionField[] = [];
  const args: Record<string, unknown> = {};
  const put = (name: 'app' | 'env', values: string[]) => {
    if (values.length === 1) args[name] = values[0];
    else
      fields.push({
        name,
        title: tr(`yp.${name}`),
        type: 'string',
        required: true,
        options: values,
      });
  };
  const { specs } = await projectRepoGraph(tx, projectId);
  put(
    'app',
    specs.map((r) => r.name),
  );
  if (vars.includes('env')) {
    const envs = await tx
      .select({ code: environments.envCode })
      .from(environments)
      .where(and(eq(environments.projectId, projectId), isNull(environments.deletedAt)))
      .orderBy(asc(environments.sortOrder));
    put(
      'env',
      envs.map((e) => e.code),
    );
  }
  return { fields, args };
}

export async function customView(
  tx: Tx,
  m: ModuleEntity,
  target: Own,
  userId: string,
  projectId: string | null,
): Promise<RenderViewResult['content']> {
  if (!projectId) return null;
  const perms = await permissionsOf(tx, userId, projectId);
  const actions: PluginViewAction[] = [];
  for (const c of manifestOf(m).contributes?.capabilities ?? []) {
    // a tool only for the interfaces makes no button (MCP Apps visibility)
    if (c.app_only) continue;
    const key = c.required_permission ? extKey(m.moduleId, c.required_permission) : null;
    if (key && !keyGate('enabled', m, key, perms).allowed) continue;
    const title = c.title ?? c.name;
    const { fields, args } =
      target.kind === 'yaml'
        ? await yamlFields(tx, target.spec.vars, projectId)
        : { fields: fieldsOfSchema(c.input_schema).slice(0, 20), args: {} };
    const confirm = c.read_only
      ? null
      : tr(target.kind === 'yaml' ? 'yp.confirm' : 'mcp.confirm', {
          title,
          n: target.kind === 'yaml' ? target.spec.steps.length : 1,
        });
    actions.push({
      label: title.slice(0, 20),
      tool: c.name,
      ...(Object.keys(args).length ? { arguments: args } : {}),
      ...(fields.length ? { fields } : {}),
      ...(confirm ? { confirm } : {}),
    });
  }
  return actions.length ? { actions } : null;
}
