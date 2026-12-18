// §12.2：沿用插件工具的启用范围、只读复核、项目权限、调用配额和凭据宿主。
import { extKey, type LayoutCatalog } from '@cloudcraft/core-protocol';
import { Value } from 'typebox/value';
import type { Tx } from '../db/client.ts';
import { inRead, type LookupData } from './assistant-tools.ts';
import { targetsOf } from './custom-plugins.ts';
import { ApiFailure } from './errors.ts';
import { permissionsOf } from './iam-service.ts';
import { assertOn } from './install-policy.ts';
import type { LayoutContext } from './layout-resolve.ts';
import { moduleRows, manifestOf, keyGate } from './module-keys.ts';
import { assistantCatalog } from './plugin-call-service.ts';

export async function pluginSlot(tx: Tx, c: Pick<LayoutContext, 'userId'>, slot: string) {
  const [prefix, id, name, ...extra] = slot.split(':');
  if (prefix !== 'ext' || !id || !name || extra.length)
    throw new ApiFailure(404, 'layout.unknown_slot');
  const m = (await moduleRows(tx)).find((x) => x.moduleId === id && x.status === 'enabled');
  const s = m && manifestOf(m).contributes?.layout_slots?.find((x) => x.name === name);
  if (!m || !s || !(await targetsOf(tx))(id)) throw new ApiFailure(404, 'layout.unknown_slot');
  await assertOn(tx, c.userId, m);
  if (
    !keyGate('enabled', m, extKey(id, s.required_permission), await permissionsOf(tx, c.userId))
      .allowed
  )
    throw new ApiFailure(403, 'auth.forbidden');
}

async function allowed(tx: Tx, c: LayoutContext) {
  if (!c.plugins) return [];
  return (await assistantCatalog(tx, c.userId)).filter(
    (x) => x.direct && x.kind === 'read' && x.c.read_only && x.c.layout_output && x.c.title,
  );
}
export async function pluginQueries(tx: Tx, c: LayoutContext): Promise<LayoutCatalog['queries']> {
  return (await allowed(tx, c)).map((x) => {
    const output = x.c.layout_output!;
    return {
      name: x.id,
      source: manifestOf(x.m).name,
      title: x.c.title!,
      parameters: x.c.input_schema ?? { type: 'object' },
      shapes: [output.shape],
      fields: output.fields ?? {},
      ref: output.ref,
    };
  });
}

type Row = Record<string, unknown>;
function cleanRow(row: unknown, fields: string[], ref?: string): Row {
  if (!row || typeof row !== 'object' || Array.isArray(row)) throw new Error('row');
  const r = row as Row;
  const result: Row = {};
  for (const field of fields) {
    const value = r[field];
    if (value != null && !['string', 'number', 'boolean'].includes(typeof value))
      throw new Error('field');
    if (field !== 'ref') result[field] = value;
  }
  if (ref) {
    const id = r[ref];
    if (typeof id !== 'string' || !id || id.length > 200) throw new Error('ref');
    result.ref = id;
  }
  return result;
}

export async function pluginData(
  tx: Tx,
  c: LayoutContext,
  name: string,
  args: Row,
): Promise<LookupData> {
  const tool = (await allowed(tx, c)).find((x) => x.id === name);
  if (
    !tool ||
    !Value.Check(
      { ...(tool.c.input_schema ?? { type: 'object' }), additionalProperties: false },
      args,
    )
  )
    throw new ApiFailure(422, 'layout.check_failed');
  const output = tool.c.layout_output!;
  const other = c.intersectWith ? { ...c, userId: c.intersectWith } : null;
  // 聚合值或缺少逐行引用时无法证明交集。只留下按本人凭据也能读到的行。
  if (other && !output.ref) throw new ApiFailure(403, 'auth.forbidden');
  const common = other
    ? await inRead(
        other,
        async (sub) => (await allowed(sub, other)).find((x) => x.id === name)?.projects,
      )
    : undefined;
  const projects = tool.projects.filter((p) => !other || common?.some((q) => q.id === p.id));
  if (!projects.length) throw new ApiFailure(403, 'auth.forbidden');
  const deadline = performance.now() + (c.timeoutMs ?? 3000);
  const run = async (userId: string, project_id: string) => {
    const timeoutMs = Math.floor(deadline - performance.now());
    if (timeoutMs <= 0) throw new Error('timeout');
    const out = await c.vault.pluginCall({
      ws: c.ws,
      userId,
      target: { moduleId: tool.m.moduleId, tool: tool.c.name },
      request: { project_id, arguments: args },
      direct: true,
      timeoutMs,
    });
    const data = out.result?.structuredContent;
    if (!data || out.result?.isError) throw new Error('failed');
    return data;
  };
  function rows(data: Row) {
    if (!Array.isArray(data.rows)) throw new Error('rows');
    return data.rows.map((r) => cleanRow(r, Object.keys(output.fields ?? {}), output.ref));
  }
  let total = 0;
  const items: Row[] = [];
  for (const p of projects) {
    const data = await run(c.userId, p.id);
    if (output.shape === 'count') {
      if (typeof data.count !== 'number' || !Number.isSafeInteger(data.count) || data.count < 0)
        throw new Error('count');
      total += data.count;
    } else {
      const list = rows(data);
      if (other) {
        const own = await inRead(other, async () => rows(await run(other.userId, p.id)));
        const refs = new Set(list.map((x) => x.ref));
        items.push(...own.filter((x) => refs.has(x.ref)));
      } else items.push(...list);
    }
  }
  return output.shape === 'count' ? { total } : { tickets: items };
}
