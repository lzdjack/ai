import {
  UI_TONES,
  type UiElement,
  type UiAction,
  type LayoutBinding,
  type LayoutCatalog,
  type LayoutProps,
} from '@cloudcraft/core-protocol';
import { Seg, useT } from '@cloudcraft/ui-kit';
import { useState } from 'react';
import { nameOf } from './layout-editor-parts.ts';

type Schema = {
  type?: string;
  items?: Schema;
  enum?: string[];
  anyOf?: { const: string }[];
  format?: string;
  title?: string;
};
export function Properties({
  el,
  catalog,
  side,
  change,
}: {
  el: UiElement;
  catalog: LayoutCatalog;
  side: boolean;
  change: (p: UiElement['props']) => void;
}) {
  const t = useT();
  const [index, set] = useState(0);
  const p = el.props;
  const update = (patch: UiElement['props']) => change({ ...p, ...patch });
  const queries = catalog.queries.filter((q) =>
    q.shapes.some((x) =>
      el.type === 'stats'
        ? x === 'count'
        : el.type === 'table'
          ? x === 'groups' || x === 'rows'
          : x === 'rows',
    ),
  );
  const input = (label: string, v: unknown, on: (s: string) => void, kind = 'text') => (
    <label className="cc-uis-layout-field">
      <span>{label}</span>
      <input
        type={kind}
        className="cc-input cc-input-sm"
        value={String(v ?? '')}
        onChange={(e) => on(e.target.value)}
      />
    </label>
  );
  function select(
    label: string,
    v: unknown,
    options: string[],
    on: (k: string) => void,
    text: (k: string) => string,
  ) {
    return (
      <label className="cc-uis-layout-field">
        <span>{label}</span>
        <select
          className="cc-select cc-select-sm"
          value={String(v ?? '')}
          onChange={(e) => on(e.target.value)}
        >
          {options.map((k) => (
            <option key={k} value={k}>
              {k ? text(k) : t('ly.none')}
            </option>
          ))}
        </select>
      </label>
    );
  }
  function conditions(
    args: Record<string, unknown>,
    schema: Record<string, Schema>,
    apply: (x: Record<string, unknown>) => void,
    list = false,
  ) {
    return Object.entries(schema).map(([k, s]) => {
      const key = 'ly.condition.' + k;
      const label = t(key) === key ? (s.title ?? t('ly.filter')) : t(key);
      const value = args[k];
      const put = (v: unknown) => {
        const a = { ...args };
        if (v === '' || v === undefined) delete a[k];
        else a[k] = v;
        apply(a);
      };
      const opts = s.enum ?? s.anyOf?.map((o) => o.const) ?? s.items?.anyOf?.map((o) => o.const);
      const context =
        list && k === 'ticket'
          ? '$item.id'
          : side && k === 'project'
            ? '$ticket.project'
            : side && k === 'ticket'
              ? '$ticket.ref'
              : null;
      return (
        <div key={k} className="col g4">
          {s.type === 'boolean' ? (
            <label className="row g6">
              <input
                type="checkbox"
                checked={value === true}
                onChange={(e) => put(e.target.checked || undefined)}
              />
              {label}
            </label>
          ) : opts ? (
            select(
              label,
              Array.isArray(value) ? value[0] : value,
              ['', ...opts],
              (v) => put(s.type === 'array' && v ? [v] : v),
              (v) => {
                const token =
                  (k === 'status' ? 'ly.status.' : k === 'group_by' ? 'ly.field.' : 'ly.value.') +
                  v;
                return t(token) === token ? v : t(token);
              },
            )
          ) : context && value === context ? (
            <button className="cc-btn cc-btn-xs cc-btn-sec" onClick={() => put('')}>
              {label} ·{' '}
              {t(list ? 'ly.item_here' : k === 'project' ? 'ly.project_here' : 'ly.ticket_here')} ×
            </button>
          ) : (
            input(
              label,
              s.format === 'date-time' && value ? String(value).slice(0, 16) : value,
              (v) =>
                put(
                  v && s.type === 'integer'
                    ? Number(v)
                    : v && s.format === 'date-time'
                      ? new Date(v).toISOString()
                      : v,
                ),
              s.type === 'integer'
                ? 'number'
                : s.format === 'date-time'
                  ? 'datetime-local'
                  : 'text',
            )
          )}
          {context && value !== context && (
            <button className="cc-uis-link" onClick={() => put(context)}>
              {t(list ? 'ly.item_here' : k === 'project' ? 'ly.project_here' : 'ly.ticket_here')}
            </button>
          )}
        </div>
      );
    });
  }
  function binding(b: LayoutBinding, apply: (b: LayoutBinding) => void) {
    const q = queries.find((x) => x.name === b.query);
    const schema = (q?.parameters.properties ?? {}) as Record<string, Schema>;
    return (
      <>
        {select(
          t('ly.where'),
          b.query,
          queries.map((x) => x.name),
          (query) =>
            apply({
              query,
              args: query === 'ticket_stats' ? { group_by: 'project', within_days: 7 } : {},
            }),
          (k) =>
            nameOf(
              t,
              queries.find((x) => x.name === k)!,
            ),
        )}
        <details>
          <summary>
            {t('ly.filter')} · {Object.keys(b.args).length}
          </summary>
          <div className="col g8">
            {conditions(b.args, schema, (args) => apply({ ...b, args }))}
          </div>
        </details>
      </>
    );
  }
  function action(a: UiAction | undefined, list: boolean) {
    const apply = (x?: UiAction) => {
      if (list) {
        const next = { ...p };
        if (x) next.button = x;
        else delete next.button;
        change(next);
      } else if (x) change(x);
    };
    const schema = catalog.queries.find((q) => q.name === a?.tool)?.parameters.properties as
      Record<string, Schema> | undefined;
    return (
      <>
        {select(
          t('ly.action'),
          a?.tool,
          [...(list ? [''] : []), ...catalog.tools],
          (tool) =>
            apply(
              tool
                ? {
                    label: t('ly.query.' + tool),
                    tool,
                    args:
                      list && ['tell_bot', 'send_back', 'read_ticket'].includes(tool)
                        ? { ticket: '$item.id' }
                        : {},
                  }
                : undefined,
            ),
          (k) => t('ly.query.' + k),
        )}
        {a && (
          <>
            {input(t('ly.caption'), a.label, (label) => apply({ ...a, label }))}
            {conditions(
              a.args,
              schema ?? {
                ticket: {},
                ...(a.tool === 'read_ticket'
                  ? {}
                  : {
                      round: { type: 'integer' },
                      [a.tool === 'tell_bot' ? 'instruction' : 'comment']: {},
                    }),
              },
              (args) => apply({ ...a, args: args as UiAction['args'] }),
              list,
            )}
          </>
        )}
      </>
    );
  }
  function fields() {
    if (el.type === 'stats') {
      const items = (p as LayoutProps<'stats'>).items;
      return (
        <>
          {items.map((item, i) => {
            const setItem = (patch: Record<string, unknown>) =>
              update({ items: items.map((x, j) => (j === i ? { ...x, ...patch } : x)) });
            const query = queries.find((q) => q.name === item.bind.query);
            return (
              <div className="col g8 cc-uis-layout-stack cc-card" key={i}>
                <button className="cc-uis-layout-item row g6" onClick={() => set(i)}>
                  <span className="t3">{t('ly.cell', { n: i + 1 })}</span>
                  <b className="grow">{item.label}</b>
                  <span className="t3">{query && nameOf(t, query)} ›</span>
                </button>
                {index === i && (
                  <>
                    {input(t('ly.caption'), item.label, (label) => setItem({ label }))}
                    {binding(item.bind, (bind) => setItem({ bind }))}
                    <div className="row g8">
                      {t('ly.show')}
                      <b>{t('ly.total')}</b>
                    </div>
                    <Seg
                      size="xs"
                      value={item.tone ?? 'default'}
                      items={UI_TONES.map((key) => ({ key, label: t('ly.tone.' + key) }))}
                      onChange={(tone) => setItem({ tone })}
                    />
                    {items.length > 2 && (
                      <button
                        className="cc-btn cc-btn-xs cc-btn-red"
                        onClick={() => {
                          set(0);
                          update({ items: items.filter((_, j) => i !== j) });
                        }}
                      >
                        {t('ly.remove_cell')}
                      </button>
                    )}
                  </>
                )}
              </div>
            );
          })}
          {items.length < 4 && (
            <button
              className="cc-uis-link"
              onClick={() => {
                set(items.length);
                update({
                  items: [
                    ...items,
                    { label: t('ly.total'), bind: { query: 'find_tickets', args: {} } },
                  ],
                });
              }}
            >
              + {t('ly.add_cell')}
            </button>
          )}
        </>
      );
    }
    if (el.type === 'button') return action(p as UiAction, false);
    if (el.type === 'text')
      return (
        <>
          {input(t('ly.part.text'), p.text, (text) => update({ text }))}
          <Seg
            size="xs"
            value={String(p.tone ?? 'default')}
            items={UI_TONES.map((key) => ({ key, label: t('ly.tone.' + key) }))}
            onChange={(tone) => update({ tone })}
          />
        </>
      );
    if (el.type === 'list' || el.type === 'table') {
      const l = p as LayoutProps<'list'>;
      const cols = (p as LayoutProps<'table'>).columns;
      const bound = queries.find((x) => x.name === l.bind.query);
      const names = bound?.fields ?? {};
      const keys = Object.keys(names);
      const field = (k: string) =>
        queries.find((x) => x.name === l.bind.query)?.title ? names[k]! : t(names[k]!);
      return (
        <>
          {binding(l.bind, (bind) => {
            const first = Object.keys(queries.find((q) => q.name === bind.query)?.fields ?? {})[0];
            update(
              l.bind.query === bind.query || !first
                ? { bind }
                : {
                    bind,
                    ...(cols
                      ? {
                          columns: [
                            {
                              label: queries.find((q) => q.name === bind.query)?.title
                                ? queries.find((q) => q.name === bind.query)!.fields[first]!
                                : t(queries.find((q) => q.name === bind.query)!.fields[first]!),
                              field: first,
                            },
                          ],
                        }
                      : { title_fields: [first], sub_fields: [], button: undefined }),
                  },
            );
          })}
          {input(t('ly.limit'), l.limit, (v) => update({ limit: Number(v) }), 'number')}
          {cols ? (
            <>
              {cols.map((col, i) => (
                <div key={i} className="col g4">
                  {select(
                    t('ly.column', { n: i + 1 }),
                    col.field,
                    keys,
                    (k) =>
                      update({
                        columns: cols.map((x, j) => (j === i ? { field: k, label: field(k) } : x)),
                      }),
                    field,
                  )}
                  {input(t('ly.caption'), col.label, (label) =>
                    update({ columns: cols.map((x, j) => (i === j ? { ...x, label } : x)) }),
                  )}
                  {cols.length > 1 && (
                    <button
                      className="cc-uis-link"
                      onClick={() => update({ columns: cols.filter((_, j) => i !== j) })}
                    >
                      {t('ly.remove_item')}
                    </button>
                  )}
                </div>
              ))}
              <button
                className="cc-uis-link"
                onClick={() => update({ columns: [...cols, { ...cols[0] }] })}
              >
                + {t('ly.add_column')}
              </button>
            </>
          ) : (
            <>
              {input(t('ly.caption'), p.title, (title) => update({ title: title || undefined }))}
              {(['title_fields', 'sub_fields'] as const).map((k) => (
                <div className="col g4" key={k}>
                  {[0, 1].map((i) => (
                    <div key={i}>
                      {select(
                        t('ly.' + k),
                        l[k][i],
                        k === 'title_fields' && !i ? keys : ['', ...keys],
                        (v) => {
                          const a = l[k].slice();
                          a[i] = v;
                          update({ [k]: a.filter(Boolean) });
                        },
                        field,
                      )}
                    </div>
                  ))}
                </div>
              ))}
              {(!bound?.title || bound.ref || l.button) && action(l.button, true)}
            </>
          )}
        </>
      );
    }
    if (['cols', 'tabs', 'page'].includes(el.type)) return null;
    const key = el.type === 'tab' || el.type === 'link' ? 'label' : 'title';
    return (
      <>
        {input(t('ly.caption'), p[key], (v) => update({ [key]: v || undefined }))}
        {el.type === 'link' && input(t('ly.address'), p.href, (href) => update({ href }))}
        {el.type === 'card' && (
          <>
            {input(t('ly.note'), p.note, (note) => update({ note: note || undefined }))}
            {input(t('ly.empty_text'), p.empty, (empty) => update({ empty: empty || undefined }))}
          </>
        )}
      </>
    );
  }
  return <div className="col g10">{fields()}</div>;
}
