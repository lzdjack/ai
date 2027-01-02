// 「全部任务」里按钮以外的筛选（06 §4.8 item 11；docs/10 §17.16 第 36 条）：事项到了哪个阶段、标签，和原单带来的字段（一个字段能选几个值，
// 是「或」）。项目、来源、状态、谁在修、类型各有自己的按钮。
import {
  ITEM_PHASES,
  type ItemPhase,
  type TicketFieldFilters,
  type TicketKind,
} from '@cloudcraft/core-protocol';
import { CheckIcon, ChevronRightIcon, FilterIcon, ScrollArea, useT } from '@cloudcraft/ui-kit';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { valueText } from './source-fields.tsx';

export type FieldFilterRow = TicketFieldFilters['items'][number];
/** The values asked for in one field; the names are kept so the chip can be read before the list is. */
export type FieldChoice = Pick<FieldFilterRow, 'connector_id' | 'key' | 'name'> & {
  values: { id: string; text: string }[];
};
/** the `field` parameters of the work list */
export const fieldParams = (cs: FieldChoice[]) =>
  cs.flatMap((c) =>
    c.values.map((v) => [c.connector_id, c.key, v.id].map(encodeURIComponent).join(':')),
  );

export interface TicketFilterValue {
  kind: TicketKind | '';
  phase: ItemPhase | '';
  label: string;
  fields: FieldChoice[];
}
export const NO_FILTER: TicketFilterValue = { kind: '', phase: '', label: '', fields: [] };

const same = (a: { connector_id: string; key: string }, b: { connector_id: string; key: string }) =>
  a.connector_id === b.connector_id && a.key === b.key;
const idOf = (f: { connector_id: string; key: string }) => `${f.connector_id}:${f.key}`;

export function FieldFilter(p: {
  value: TicketFilterValue;
  onChange: (v: Omit<TicketFilterValue, 'kind'>) => void;
  labels: string[];
  /** read each time it opens: the counts move */
  loadFields: () => Promise<FieldFilterRow[]>;
}) {
  const t = useT();
  const { value, loadFields } = p;
  const box = useRef<HTMLDivElement>(null);
  const [at, setAt] = useState<{ right: number; top: number } | null>(null);
  const [fields, setFields] = useState<FieldFilterRow[]>([]);
  const [open, setOpen] = useState<Record<string, boolean>>({});

  const show = () => {
    const r = box.current!.getBoundingClientRect();
    setAt({ right: window.innerWidth - r.right, top: r.bottom + 6 });
    // what is on stands open
    const on: Record<string, boolean> = {
      phase: true,
      label: !!value.label,
      ...Object.fromEntries(value.fields.map((c) => [idOf(c), true])),
    };
    setOpen(on);
    loadFields().then(setFields, () => {});
  };
  const close = () => setAt(null);
  useEffect(() => {
    if (!at) return;
    const key = (e: KeyboardEvent) => e.key === 'Escape' && setAt(null);
    window.addEventListener('keydown', key);
    window.addEventListener('resize', close);
    return () => {
      window.removeEventListener('keydown', key);
      window.removeEventListener('resize', close);
    };
  }, [at]);

  const chosen = (f: FieldFilterRow) => value.fields.find((c) => same(c, f))?.values ?? [];
  const namesOf = (vs: { id: string; text: string }[]) =>
    vs.map((v) => valueText(t, v)).join(t('ik.sep'));
  const toggle = (f: FieldFilterRow, o: { id: string; text: string }) => {
    const had = chosen(f);
    const values = had.some((v) => v.id === o.id)
      ? had.filter((v) => v.id !== o.id)
      : [...had, { id: o.id, text: o.text }];
    const next = { connector_id: f.connector_id, key: f.key, name: f.name, values };
    p.onChange({
      ...value,
      fields: (value.fields.some((c) => same(c, f))
        ? value.fields.map((c) => (same(c, f) ? next : c))
        : [...value.fields, next]
      ).filter((c) => c.values.length),
    });
  };

  const n = (value.phase ? 1 : 0) + (value.label ? 1 : 0) + value.fields.length;

  /** a dimension: closed it is one line with what is chosen, open its values */
  const group = (key: string, name: string, now: string, sub: string, body: ReactNode) => {
    const flip = () => setOpen((o) => ({ ...o, [key]: !o[key] }));
    return open[key] ? (
      <div key={key} className="col g2">
        <button type="button" className="wb-fpop-h" aria-expanded onClick={flip}>
          <span className="grow ell">{name}</span>
          <span className="ell">{sub}</span>
        </button>
        {body}
      </div>
    ) : (
      <button key={key} type="button" className="cc-menu-item" aria-expanded={false} onClick={flip}>
        <span className="cc-mi-main">{name}</span>
        <span className="f12 t3 ell wb-fpop-now">{now || t('wb.filter.any')}</span>
        <ChevronRightIcon width={12} height={12} />
      </button>
    );
  };
  const option = (
    key: string,
    on: boolean,
    name: string,
    onClick: () => void,
    count?: number,
    one = false,
  ) => (
    <button
      key={key}
      type="button"
      role={one ? 'radio' : 'checkbox'}
      aria-checked={on}
      className={`cc-menu-item${one && on ? ' is-selected' : ''}`}
      onClick={onClick}
    >
      {one ? (
        <span className="cc-mi-ck">{on ? <CheckIcon width={12} height={12} /> : null}</span>
      ) : (
        <span className={`cc-checkbox${on ? ' is-checked' : ''}`}>
          {on ? <CheckIcon width={11} height={11} strokeWidth={3} /> : null}
        </span>
      )}
      <span className="cc-mi-main">{name}</span>
      {count === undefined ? null : <span className="f12 t3">{count}</span>}
    </button>
  );
  const divider = (key: string) => <div key={key} className="cc-menu-divider" />;

  return (
    <div className="wb-field-filter" ref={box}>
      <button
        type="button"
        className="cc-btn cc-btn-sm cc-btn-sec"
        aria-expanded={!!at}
        onClick={() => (at ? close() : show())}
      >
        <FilterIcon />
        {n ? t('wb.filter.n', { n }) : t('wb.filter')}
      </button>
      {at
        ? createPortal(
            <>
              <div className="ik-popscrim" onClick={close} />
              <div
                className="cc-menu wb-fpop"
                role="dialog"
                aria-label={t('wb.filter')}
                style={{
                  right: at.right,
                  top: at.top,
                  maxHeight: `calc(100vh - ${at.top + 16}px)`,
                }}
              >
                <div className="row g8" style={{ padding: '6px 10px 8px' }}>
                  <span className="f13 w7 grow">{t('wb.filter')}</span>
                  {n ? (
                    <button
                      type="button"
                      className="ob-lnk f12"
                      onClick={() => p.onChange({ phase: '', label: '', fields: [] })}
                    >
                      {t('wb.filter.clear')}
                    </button>
                  ) : null}
                </div>
                <ScrollArea className="wb-fpop-bd">
                  <div className="col g2">
                    {group(
                      'phase',
                      t('wb.filter.phase'),
                      value.phase && t(`phase.${value.phase}`),
                      '',
                      ITEM_PHASES.map((k) =>
                        option(
                          k,
                          value.phase === k,
                          t(`phase.${k}`),
                          () => p.onChange({ ...value, phase: value.phase === k ? '' : k }),
                          undefined,
                          true,
                        ),
                      ),
                    )}
                    {p.labels.length || value.label
                      ? group(
                          'label',
                          t('wb.filter.label'),
                          value.label,
                          '',
                          [...new Set([...p.labels, ...(value.label ? [value.label] : [])])].map(
                            (l) =>
                              option(
                                l,
                                value.label === l,
                                l,
                                () => p.onChange({ ...value, label: value.label === l ? '' : l }),
                                undefined,
                                true,
                              ),
                          ),
                        )
                      : null}
                    {fields.map((f) => [
                      divider(`${idOf(f)}-line`),
                      group(
                        idOf(f),
                        f.name,
                        namesOf(chosen(f)),
                        f.connector_name,
                        f.options.map((o) =>
                          option(
                            o.id,
                            chosen(f).some((v) => v.id === o.id),
                            valueText(t, o),
                            () => toggle(f, o),
                            o.count,
                          ),
                        ),
                      ),
                    ])}
                  </div>
                </ScrollArea>
              </div>
            </>,
            document.body,
          )
        : null}
    </div>
  );
}
