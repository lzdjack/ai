// The ticket list's filter (06 §4.8 item 11; 01 §10.19; design PC-工单-原单字段和筛选): one button with
// how many are on, a chip per one that takes it off, and the pop-over beside the list — kind and label
// (one each) and the fields brought from the platforms (several values: any of them).
import {
  ITEM_PHASES,
  type ItemPhase,
  type TicketFieldFilters,
  type TicketKind,
} from '@cloudcraft/core-protocol';
import {
  CheckIcon,
  ChevronRightIcon,
  CloseIcon,
  FilterIcon,
  PencilIcon,
  PlusIcon,
  ScrollArea,
  useT,
} from '@cloudcraft/ui-kit';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { isFull, Warn, type ItemKinds } from './item-kinds.tsx';
import { valueText } from './source-fields.tsx';

type FieldFilterRow = TicketFieldFilters['items'][number];
/** The values asked for in one field; the names are kept so the chip can be read before the list is. */
export type FieldChoice = Pick<FieldFilterRow, 'connector_id' | 'key' | 'name'> & {
  values: { id: string; text: string }[];
};
/** the `field` parameters of the ticket list */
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

export function TicketFilter(p: {
  value: TicketFilterValue;
  onChange: (v: TicketFilterValue) => void;
  labels: string[];
  /** 有哪几种；能管理的人在这里加、改 */
  kinds: ItemKinds;
  /** read each time it opens: the counts move */
  loadFields: () => Promise<FieldFilterRow[]>;
}) {
  const t = useT();
  const { value, loadFields, kinds } = p;
  const box = useRef<HTMLDivElement>(null);
  const [at, setAt] = useState<{ left: number; top: number } | null>(null);
  const [fields, setFields] = useState<FieldFilterRow[]>([]);
  const [open, setOpen] = useState<Record<string, boolean>>({});

  const show = () => {
    const list = box.current!.closest('.wb-list')!.getBoundingClientRect();
    setAt({ left: list.right + 12, top: box.current!.getBoundingClientRect().bottom + 6 });
    kinds.reload();
    // the kinds and what is on stand open
    const on: Record<string, boolean> = {
      kind: true,
      phase: !!value.phase,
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

  const chips: { key: string; text: string; off: TicketFilterValue }[] = [
    ...(value.kind
      ? [
          {
            key: 'kind',
            text: t('wb.filter.chip', {
              name: t('wb.filter.kind'),
              value: kinds.name(value.kind),
            }),
            off: { ...value, kind: '' as const },
          },
        ]
      : []),
    ...(value.phase
      ? [
          {
            key: 'phase',
            text: t('wb.filter.chip', {
              name: t('wb.filter.phase'),
              value: t(`phase.${value.phase}`),
            }),
            off: { ...value, phase: '' as const },
          },
        ]
      : []),
    ...(value.label
      ? [
          {
            key: 'label',
            text: t('wb.filter.chip', { name: t('wb.filter.label'), value: value.label }),
            off: { ...value, label: '' },
          },
        ]
      : []),
    ...value.fields.map((c) => ({
      key: idOf(c),
      text: t('wb.filter.chip', { name: c.name, value: namesOf(c.values) }),
      off: { ...value, fields: value.fields.filter((x) => x !== c) },
    })),
  ];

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
  const manage = !!kinds.list?.can_manage;
  const full = !!kinds.list && isFull(kinds.list);
  const toKind = (kind: string | null) => {
    close();
    kinds.edit(kind);
  };
  const kindRows = (
    <>
      {kinds.list?.items
        .filter((k) => !k.deleted || k.kind === value.kind)
        .map((k) => (
          <div key={k.kind} className="kd-line">
            <button
              type="button"
              role="radio"
              aria-checked={value.kind === k.kind}
              className={`cc-menu-item${value.kind === k.kind ? ' is-selected' : ''}`}
              onClick={() => p.onChange({ ...value, kind: value.kind === k.kind ? '' : k.kind })}
            >
              <span className="cc-mi-ck">
                {value.kind === k.kind ? <CheckIcon width={12} height={12} /> : null}
              </span>
              <span className="cc-mi-main ell">{k.name}</span>
              {k.off ? (
                <span className="cc-tag cc-tag-n">{t('kinds.off')}</span>
              ) : (
                <span className="kd-no">{k.prefix}</span>
              )}
            </button>
            {manage && !k.deleted ? (
              <button
                type="button"
                className="kd-pen"
                aria-label={t('kinds.edit_one', { name: k.name })}
                onClick={() => toKind(k.kind)}
              >
                <PencilIcon width={13} height={13} />
              </button>
            ) : null}
          </div>
        ))}
      {manage ? (
        <button
          type="button"
          disabled={full}
          className={`cc-menu-item kd-add${full ? ' is-disabled' : ''}`}
          onClick={() => toKind(null)}
        >
          <span className="cc-mi-ck">
            <PlusIcon width={12} height={12} />
          </span>
          <span className="cc-mi-main">{t('kinds.add')}</span>
        </button>
      ) : null}
      {manage && full ? (
        <div className="kd-full">
          <Warn>{t('error.item_kind.full', { max: kinds.list!.max })}</Warn>
        </div>
      ) : null}
    </>
  );
  const divider = (key: string) => <div key={key} className="cc-menu-divider" />;

  return (
    <div className="wb-list-filter" ref={box}>
      <button
        type="button"
        className="cc-btn cc-btn-xs cc-btn-glass"
        aria-expanded={!!at}
        onClick={() => (at ? close() : show())}
      >
        <FilterIcon />
        {chips.length ? t('wb.filter.n', { n: chips.length }) : t('wb.filter')}
      </button>
      {chips.map((c) => (
        <span key={c.key} className="ik-mchip" title={c.text}>
          <span className="ell">{c.text}</span>
          <button
            type="button"
            aria-label={t('wb.filter.off', { what: c.text })}
            onClick={() => p.onChange(c.off)}
          >
            <CloseIcon width={10} height={10} />
          </button>
        </span>
      ))}
      {at
        ? createPortal(
            <>
              <div className="ik-popscrim" onClick={close} />
              <div
                className="cc-menu wb-fpop"
                role="dialog"
                aria-label={t('wb.filter')}
                style={{ left: at.left, top: at.top, maxHeight: `calc(100vh - ${at.top + 16}px)` }}
              >
                <div className="row g8" style={{ padding: '6px 10px 8px' }}>
                  <span className="f13 w7 grow">{t('wb.filter')}</span>
                  {chips.length ? (
                    <button
                      type="button"
                      className="ob-lnk f12"
                      onClick={() => p.onChange(NO_FILTER)}
                    >
                      {t('wb.filter.clear')}
                    </button>
                  ) : null}
                </div>
                <ScrollArea className="wb-fpop-bd">
                  <div className="col g2">
                    {group(
                      'kind',
                      t('wb.filter.kind'),
                      value.kind && kinds.name(value.kind),
                      '',
                      kindRows,
                    )}
                    {divider('phase-line')}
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
