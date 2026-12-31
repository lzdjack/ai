import {
  UI_TONES,
  type UiElement,
  type UiAction,
  type LayoutBinding,
  type LayoutCatalog,
  type LayoutProps,
} from '@cloudcraft/core-protocol';
import { CloseIcon, Seg, useT } from '@cloudcraft/ui-kit';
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
/** where the words of a condition's choices are; the others' are under `ly.value.` */
const OPTION: Record<string, string> = {
  status: 'ly.status.',
  phase: 'phase.',
  group_by: 'ly.field.',
};
export function Properties({
  index,
  set,
  el,
  catalog,
  side,
  change,
}: {
  index: number;
  set: (i: number) => void;
  el: UiElement;
  catalog: LayoutCatalog;
  side: boolean;
  change: (p: UiElement['props']) => void;
}) {
  const t = useT();
  /** the condition being added or changed: '' while picking which one, null when closed */
  const [adding, setAdding] = useState<string | null>(null);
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
    <label className="ly-field">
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
      <label className="ly-field">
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
  /** 按钮里说的是哪张单 */
  const itemArg = (tool: string) => (tool === 'send_back' ? 'item' : 'ticket');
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
        list && (k === 'ticket' || k === 'item')
          ? '$item.id'
          : side && k === 'project'
            ? '$ticket.project'
            : side && (k === 'ticket' || k === 'item')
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
                const token = (OPTION[k] ?? 'ly.value.') + v;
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
  /**
   * Filters of a bound query as chips 「状态 是 等审核 ×」 plus 「+ 条件」 (design PC-可搭界面-编辑页).
   * Absolute dates are left out: a board is read again every time, so 「最近 N 天」 is what stays right.
   */
  function filters(
    args: Record<string, unknown>,
    schema: Record<string, Schema>,
    required: string[],
    apply: (x: Record<string, unknown>) => void,
  ) {
    const usable = Object.entries(schema).filter(([, s]) => s.format !== 'date-time');
    const labelOf = (k: string, s: Schema) => {
      const key = 'ly.condition.' + k;
      return t(key) === key ? (s.title ?? k) : t(key);
    };
    const optsOf = (s: Schema) =>
      s.enum ?? s.anyOf?.map((o) => o.const) ?? s.items?.anyOf?.map((o) => o.const);
    const context = (k: string) =>
      !side
        ? null
        : k === 'project'
          ? '$ticket.project'
          : k === 'ticket'
            ? '$ticket.ref'
            : // 「和这张单一样」：同一个客户的反馈就是这样查出来的
              k === 'value' && args.field
              ? '$ticket.value'
              : null;
    const valueText = (k: string, s: Schema, v: unknown) => {
      const x = Array.isArray(v) ? v[0] : v;
      if (x === context(k))
        return t(
          k === 'project' ? 'ly.project_here' : k === 'value' ? 'ly.value_here' : 'ly.ticket_here',
        );
      if (k.endsWith('within_days')) return t('ly.days', { n: Number(x) });
      if (optsOf(s)) {
        const token = (OPTION[k] ?? 'ly.value.') + x;
        return t(token) === token ? String(x) : t(token);
      }
      return String(x);
    };
    const put = (k: string, s: Schema, v: unknown) => {
      const a = { ...args };
      if (v === '' || v === undefined) delete a[k];
      else a[k] = s.type === 'array' && !Array.isArray(v) ? [v] : v;
      // 字段和它的值一起说
      if (k === 'field') {
        if (!a.field) delete a.value;
        else if (side && a.value === undefined) a.value = '$ticket.value';
      }
      apply(a);
    };
    function control(k: string, s: Schema) {
      const v = Array.isArray(args[k]) ? (args[k] as unknown[])[0] : args[k];
      const label = labelOf(k, s);
      const done = (x: unknown) => {
        put(k, s, x);
        setAdding(null);
      };
      const ctx = context(k);
      if (s.type === 'boolean') {
        return select(
          label,
          v === true ? 'yes' : '',
          ['', 'yes'],
          (x) => done(x ? true : ''),
          () => t('ly.yes'),
        );
      }
      if (k.endsWith('within_days'))
        return select(
          label,
          v,
          [...(required.includes(k) ? [] : ['']), '1', '7', '30', '90'],
          (x) => done(x ? Number(x) : ''),
          (x) => t('ly.days', { n: Number(x) }),
        );
      const opts =
        k === 'project'
          ? [...(ctx ? [ctx] : []), ...catalog.projects]
          : k === 'field'
            ? catalog.source_fields
            : k === 'ticket' && ctx
              ? [ctx]
              : optsOf(s);
      if (opts)
        return select(label, v, [...(required.includes(k) ? [] : ['']), ...opts], done, (x) =>
          valueText(k, s, x),
        );
      return (
        <div className="row g6">
          <div className="grow col g4">
            {ctx && v !== ctx ? (
              <button className="cc-uis-link f12" onClick={() => done(ctx)}>
                {valueText(k, s, ctx)}
              </button>
            ) : null}
            {input(
              label,
              v === ctx ? '' : v,
              (x) => put(k, s, x && s.type === 'integer' ? Number(x) : x),
              s.type === 'integer' ? 'number' : 'text',
            )}
          </div>
          <button className="cc-uis-link f12" onClick={() => setAdding(null)}>
            {t('ly.done')}
          </button>
        </div>
      );
    }
    const set = usable.filter(([k]) => args[k] !== undefined);
    const unset = usable.filter(
      ([k]) =>
        args[k] === undefined &&
        (k !== 'value' || args.field) &&
        (k !== 'field' || catalog.source_fields.length),
    );
    if (!usable.length) return null;
    return (
      <div className="ly-field">
        <span>{t('ly.filter')}</span>
        <div className="col g6">
          <div className="row g6 ly-wrap">
            {set.map(([k, s]) => (
              <span key={k} className={'cc-chip ly-cond' + (adding === k ? ' is-selected' : '')}>
                <button className="ly-cond-text" onClick={() => setAdding(adding === k ? null : k)}>
                  {s.type === 'boolean'
                    ? labelOf(k, s)
                    : t('ly.cond_is', { label: labelOf(k, s), value: valueText(k, s, args[k]) })}
                </button>
                {!required.includes(k) && (
                  <button
                    className="ly-cond-x"
                    aria-label={t('ly.remove_item')}
                    onClick={() => {
                      put(k, s, undefined);
                      setAdding(null);
                    }}
                  >
                    <CloseIcon width={10} height={10} />
                  </button>
                )}
              </span>
            ))}
            {unset.length > 0 && adding === null && (
              <button className="cc-uis-link f12" onClick={() => setAdding('')}>
                + {t('ly.filter')}
              </button>
            )}
          </div>
          {adding === '' &&
            select(
              t('ly.filter_pick'),
              '',
              ['', ...unset.map(([k]) => k)],
              (k) => setAdding(k || null),
              (k) => labelOf(k, schema[k]!),
            )}
          {adding && schema[adding] && control(adding, schema[adding]!)}
        </div>
      </div>
    );
  }
  function binding(b: LayoutBinding, apply: (b: LayoutBinding) => void) {
    const q = queries.find((x) => x.name === b.query);
    const schema = (q?.parameters.properties ?? {}) as Record<string, Schema>;
    const required = (q?.parameters.required ?? []) as string[];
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
        {filters(b.args, schema, required, (args) => apply({ ...b, args }))}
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
                        ? { [itemArg(tool)]: '$item.id' }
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
                [itemArg(a.tool)]: {},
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
              <div className="col g8 ly-stack cc-card" key={i}>
                <button className="ly-item row g6" onClick={() => set(i)}>
                  <span className="t3">{t('ly.cell', { n: i + 1 })}</span>
                  <b className="grow ly-ellipsis">{item.label}</b>
                  <span className="t3 ly-nowrap">{query && nameOf(t, query)} ›</span>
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
    if (el.type === 'fields') {
      const picked = (p as LayoutProps<'fields'>).fields;
      const nameOfField = (k: string) => catalog.item_fields.find((x) => x.key === k)?.name ?? k;
      const left = catalog.item_fields.filter((x) => !picked.some((f) => f.key === x.key));
      const put = (fields: typeof picked) => update({ fields });
      return (
        <>
          {picked.map((f, i) => (
            <div key={f.key} className="col g4">
              {select(
                t('ly.field_n', { n: i + 1 }),
                f.key,
                [f.key, ...left.map((x) => x.key)],
                (key) => put(picked.map((x, j) => (j === i ? { key } : x))),
                nameOfField,
              )}
              {input(t('ly.caption'), f.name ?? nameOfField(f.key), (name) =>
                put(
                  picked.map((x, j) =>
                    j !== i
                      ? x
                      : name && name !== nameOfField(f.key)
                        ? { key: x.key, name }
                        : { key: x.key },
                  ),
                ),
              )}
              {picked.length > 1 && (
                <button
                  className="cc-uis-link"
                  onClick={() => put(picked.filter((_, j) => j !== i))}
                >
                  {t('ly.remove_item')}
                </button>
              )}
            </div>
          ))}
          {left[0] && (
            <button className="cc-uis-link" onClick={() => put([...picked, { key: left[0]!.key }])}>
              + {t('ly.add_field')}
            </button>
          )}
          <span className="f12 t3">{t('ly.fields_note')}</span>
        </>
      );
    }
    if (el.type === 'image')
      return select(
        t('ly.image_from'),
        p.from,
        ['report', 'evidence'],
        (from) => change({ from }),
        (k) => t('ly.image_from.' + k),
      );
    if (el.type === 'longtext') {
      const own = p.from !== 'report';
      return (
        <>
          <Seg
            size="xs"
            value={own ? 'own' : 'report'}
            items={['report', 'own'].map((key) => ({ key, label: t('ly.long_from.' + key) }))}
            onChange={(k) =>
              change(k === 'own' ? { text: t('ly.default_text') } : { from: 'report' })
            }
          />
          {own && (
            <textarea
              className="cc-textarea"
              rows={8}
              aria-label={t('ly.part.longtext')}
              value={String(p.text ?? '')}
              onChange={(e) => change({ text: e.target.value })}
            />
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
                        i ? '' : t('ly.' + k),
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
