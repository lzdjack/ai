// 每份 view 一个只读快照。保存点隔离 SQL 错误，失败也参与去重。
import { LAYOUT_QUERIES, type UiSpec } from '@cloudcraft/core-protocol';
import { type LayoutBinding, type LayoutProps } from '@cloudcraft/ui-spec';
import { fieldValuesOf } from './source-field-service.ts';
import { teamValuesOf } from './item-field-service.ts';
import { itemFields, itemImages, itemReport, type ItemRow } from './layout-item.ts';
import { Value } from 'typebox/value';
import type { Tx } from '../db/client.ts';
import { timed } from '../repo/layout-repo.ts';
import { LOOKUPS, type LookupCtx, type LookupData } from './assistant-tools.ts';
import { ApiFailure, pgCode } from './errors.ts';
import { tr, hasText } from './i18n.ts';

import { pluginData } from './layout-plugins.ts';
export interface LayoutContext extends LookupCtx {
  intersectWith?: string;
  timeoutMs?: number;
  viewTimeoutMs?: number;
  maxTickets?: number;
}
/** 这张单那个字段填的是什么：团队自己加的和原单带来的，名字对得上的都算 */
const sameValuesOf = async (tx: Tx, t: ItemRow, name: string) => [
  ...(await teamValuesOf(tx, t, name)),
  ...(await fieldValuesOf(tx, t, name)),
];
type Row = Record<string, unknown>;
type Context = { t: ItemRow; no: string | null; project: string };
/** 这张单没填那个字段：没有可比的，卡上说清楚 */
class NoValue extends Error {}
function display(row: Row, field: string) {
  const v = row[field];
  if (v == null) return '';
  if (field === 'updated_at') {
    const hours = Math.floor((Date.now() - Date.parse(String(v))) / 3600000);
    return hours < 1
      ? tr('ly.recent')
      : hours < 24
        ? tr('ly.hours', { count: hours })
        : tr('ly.days', { count: Math.floor(hours / 24) });
  }
  const key = (field === 'phase' ? '' : 'ly.') + field + '.' + String(v);
  if (hasText(key)) return tr(key);
  return String(v);
}
function rowsOf(d: LookupData): Row[] {
  return (
    d.tickets ??
    d.groups ??
    d.releases?.map((x) => ({
      ...x,
      ref: 'ticket:' + String(x.ticket),
      env: x.environment,
      updated_at: x.at,
    })) ??
    []
  );
}
export async function resolveLayout(
  tx: Tx,
  c: LayoutContext,
  source: UiSpec,
  ticket?: Context,
  within?: string[],
) {
  const deadline = performance.now() + (c.viewTimeoutMs ?? 5000);
  const spec = structuredClone(source);
  const cache = new Map<string, LookupData | null>();
  async function read(b: LayoutBinding) {
    const remaining = Math.floor(deadline - performance.now());
    if (remaining <= 0) throw new Error('timeout');
    const ms = Math.min(c.timeoutMs ?? 3000, remaining);
    const { value, ...given } = b.args;
    const same = value === '$ticket.value';
    const values =
      same && ticket ? await sameValuesOf(tx, ticket.t, String(b.args.field)) : undefined;
    if (same && !values?.length) throw new NoValue(String(b.args.field));
    const args = Object.fromEntries(
      Object.entries(same ? given : b.args)
        .sort(([a], [z]) => a.localeCompare(z))
        .map(([k, v]) => [
          k,
          v === '$ticket.ref' ? ticket?.no : v === '$ticket.project' ? ticket?.project : v,
        ]),
    );
    const key = JSON.stringify([b.query, args, values]);
    if (!cache.has(key)) {
      try {
        const q = LAYOUT_QUERIES.find((x) => x.name === b.query);
        if (!q) {
          const result = await timed(tx, ms, (sub) =>
            pluginData(sub, c, b.query, args, Math.min(deadline, performance.now() + ms)),
          );
          cache.set(key, result);
          return result;
        }
        const lookup = LOOKUPS.find((x) => x.name === b.query);
        if (!lookup?.data || !Value.Check(q.parameters, args))
          throw new ApiFailure(422, 'layout.check_failed');
        const data = lookup.data;
        const result = await timed(tx, ms, (sub) =>
          data(c, args as never, { tx: sub, within, values }),
        );
        cache.set(key, result);
      } catch (e) {
        console.warn('layout', {
          query: b.query,
          code: e instanceof ApiFailure ? e.code : (pgCode(e) ?? 'failed'),
        });
        cache.set(key, null);
      }
    }
    const result = cache.get(key);
    if (!result) throw new Error('failed');
    return result;
  }
  for (const card of Object.values(spec.elements)) {
    if (card.type !== 'card') continue;
    let empty = false,
      failed = false;
    for (const id of card.children ?? []) {
      const el = spec.elements[id];
      if (!el) continue;
      const p = el.props;
      if (!['stats', 'list', 'table', 'fields', 'image', 'longtext'].includes(el.type)) continue;
      if (el.type === 'longtext' && p.text) continue;
      el.props = {};
      try {
        if (el.type === 'fields' || el.type === 'image' || el.type === 'longtext') {
          if (!ticket) {
            empty = true;
          } else if (el.type === 'fields') {
            el.props = await itemFields(tx, c, ticket.t, p as LayoutProps<'fields'>);
          } else if (el.type === 'image') {
            const items = await itemImages(tx, ticket.t, (p as LayoutProps<'image'>).from);
            empty ||= !items.length;
            el.props = { items };
          } else {
            const text = itemReport(ticket.t);
            empty ||= !text;
            el.props = { text };
          }
        } else if (el.type === 'stats') {
          const items = [];
          for (const { label, tone, bind } of (p as LayoutProps<'stats'>).items) {
            const value = (await read(bind)).total;
            if (typeof value !== 'number') throw new Error('count');
            items.push({ label, tone, value });
          }
          el.props = { items };
        } else if (el.type === 'list') {
          const l = p as LayoutProps<'list'>;
          const rows = rowsOf(await read(l.bind)).slice(0, l.limit);
          empty ||= !rows.length;
          el.props = {
            title: l.title,
            button: l.button,
            items: rows.map((r) => ({
              ref: r.ref,
              title: l.title_fields
                .map((k) => display(r, k))
                .filter(Boolean)
                .join(' '),
              sub: l.sub_fields
                .map((k) => display(r, k))
                .filter(Boolean)
                .join(' · '),
            })),
          };
        } else {
          const t = p as LayoutProps<'table'>;
          const rows = rowsOf(await read(t.bind)).slice(0, t.limit);
          empty ||= !rows.length;
          el.props = {
            columns: t.columns.map((x) => x.label),
            rows: rows.map((r) => t.columns.map((x) => display(r, x.field))),
          };
        }
      } catch (e) {
        if (e instanceof NoValue) {
          empty = true;
          card.props.empty = tr('ly.item_no_value', { field: e.message });
        } else failed = true;
      }
    }
    card.props.state = failed ? 'failed' : empty ? 'empty' : 'ok';
  }
  return spec;
}
