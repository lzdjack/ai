// 列表按一种事项自己的字段筛（docs/10 §8.5；图 PC-工单-填字段和按字段筛、PC-事项的字段-各种状态 第 9 格）：
// 选出来的和人按值，数字、日期按范围，文字、链接按包含的字；都能只看没填的。
import {
  FIELD_FILTERS_MAX,
  isPickable,
  type FieldFilterOp,
  type ItemFieldFilters,
  type ItemFilterAt,
} from '@cloudcraft/core-protocol';
import { type Translate, useT } from '@cloudcraft/ui-kit';
import { useEffect, useState } from 'react';
import { Warn } from './item-kind-parts.tsx';

export type ItemFieldRow = ItemFieldFilters['items'][number];
/** 一个条件；名字和文字留着，还没读到有哪些字段时也写得出 */
export type ItemFieldCond = NonNullable<ItemFilterAt['item_fields']>[number];

const isNumber = (x: string) => /^-?\d{1,15}(\.\d{1,6})?$/.test(x);

/** 一个字段的几个条件写成一句 */
function condText(t: Translate, all: readonly ItemFieldCond[]): string {
  const of = (op: FieldFilterOp) => all.find((c) => c.op === op)?.value;
  const [from, to] = [of('from'), of('to')];
  const range =
    from && to
      ? t('wb.filter.from_to', { from, to })
      : from
        ? t('item_field.range_from', { value: from })
        : to
          ? t('item_field.range_to', { value: to })
          : '';
  return [
    ...all.filter((c) => c.op === 'is').map((c) => c.text),
    range,
    ...all.filter((c) => c.op === 'has').map((c) => t('wb.filter.has_text', { text: c.value })),
    all.some((c) => c.op === 'none') ? t('item_field.not_filled') : '',
  ]
    .filter(Boolean)
    .join(t('ik.sep'));
}
/** 在筛的每个字段一句，按先后 */
export const condGroups = (t: Translate, all: readonly ItemFieldCond[]) =>
  [...new Set(all.map((c) => c.key))].map((key) => {
    const mine = all.filter((c) => c.key === key);
    return { key, name: mine[0]!.name, text: condText(t, mine) };
  });

/** 一个字段里能怎么筛；能选的那些行由外面画 */
export function useFieldConds(
  value: readonly ItemFieldCond[],
  onChange: (v: ItemFieldCond[]) => void,
) {
  const t = useT();
  const has = (f: ItemFieldRow, op: FieldFilterOp, v = '') =>
    value.some((c) => c.key === f.key && c.op === op && c.value === v);
  /** 已经按满了几个字段，不能再加别的 */
  const blocked = (f: ItemFieldRow) =>
    !value.some((c) => c.key === f.key) &&
    new Set(value.map((c) => c.key)).size >= FIELD_FILTERS_MAX;
  const flip = (f: ItemFieldRow, op: FieldFilterOp, v: string, text: string) =>
    onChange(
      has(f, op, v)
        ? value.filter((c) => !(c.key === f.key && c.op === op && c.value === v))
        : [...value, { key: f.key, op, value: v, name: f.name, text }],
    );
  /** 一个字段里只有一个的：范围的一头、包含的字 */
  const put = (f: ItemFieldRow, op: FieldFilterOp, v: string) => {
    const rest = value.filter((c) => !(c.key === f.key && c.op === op));
    onChange(v ? [...rest, { key: f.key, op, value: v, name: f.name, text: v }] : rest);
  };
  const of = (f: ItemFieldRow, op: FieldFilterOp) =>
    value.find((c) => c.key === f.key && c.op === op)?.value ?? '';
  /** 能勾的：每个值几张，最后是「没填」 */
  const rows = (f: ItemFieldRow) => [
    ...(isPickable(f.type) ? f.options : []).map((o) => ({
      key: o.id,
      on: has(f, 'is', o.id),
      name: o.text,
      count: o.count,
      flip: () => flip(f, 'is', o.id, o.text),
    })),
    {
      key: 'none',
      on: has(f, 'none'),
      name: t('item_field.not_filled'),
      count: f.none,
      flip: () => flip(f, 'none', '', t('item_field.not_filled')),
    },
  ];
  /** 要写的：数字、日期两头，文字、链接写几个字 */
  const inputs = (f: ItemFieldRow) =>
    f.type === 'number' || f.type === 'date' ? (
      <div className="row g8 wb-fpop-in">
        <Typed
          f={f}
          label={t('item_field.range_from', { value: '' }).trim()}
          value={of(f, 'from')}
          onDone={(v) => put(f, 'from', v)}
        />
        <span className="f12 t3">{t('wb.filter.to')}</span>
        <Typed
          f={f}
          label={t('wb.filter.to')}
          value={of(f, 'to')}
          onDone={(v) => put(f, 'to', v)}
        />
      </div>
    ) : isPickable(f.type) ? null : (
      <div className="row g8 wb-fpop-in">
        <Typed
          f={f}
          label={t('wb.filter.has')}
          value={of(f, 'has')}
          onDone={(v) => put(f, 'has', v)}
        />
      </div>
    );
  const full = <Warn>{t('wb.filter.fields_full', { n: FIELD_FILTERS_MAX })}</Warn>;
  return { rows, inputs, blocked, full };
}

/** 写完（离开、回车）才去查；写得不对的不查 */
function Typed(p: { f: ItemFieldRow; label: string; value: string; onDone: (v: string) => void }) {
  const t = useT();
  const { type } = p.f;
  const [text, setText] = useState(p.value);
  useEffect(() => setText(p.value), [p.value]);
  const said = text.trim();
  const bad = type === 'number' && !!said && !isNumber(said);
  const done = () => {
    if (!bad && said !== p.value) p.onDone(said);
  };
  const words = type !== 'number' && type !== 'date';
  return (
    <input
      className={`cc-input cc-input-sm grow${bad ? ' is-error' : ''}`}
      type={type === 'date' ? 'date' : 'text'}
      inputMode={type === 'number' ? 'decimal' : undefined}
      maxLength={words ? 100 : 30}
      aria-label={`${p.f.name} ${p.label}`}
      aria-invalid={bad || undefined}
      title={bad ? t('ifd.number') : undefined}
      placeholder={words ? p.label : t('wb.filter.from_ph')}
      value={text}
      onChange={(e) => setText(e.target.value)}
      onBlur={done}
      onKeyDown={(e) => {
        if (e.key === 'Enter' && !e.nativeEvent.isComposing) done();
      }}
    />
  );
}
