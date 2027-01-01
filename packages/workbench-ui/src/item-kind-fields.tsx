// 一种事项的字段（docs/10 §8.5；图 PC-工单-一种事项的字段、PC-事项的字段-各种状态）：加、改、排、去掉、加回来。
// 和种类别的设置在同一个弹窗里，一起存成一版。
import {
  FIELD_NAME_MAX,
  FIELD_OPTION_MAX,
  fieldsOn,
  isChoice,
  ITEM_FIELD_TYPES,
  optionsOn,
  TRIAGE_FIELD_KEYS,
  type ItemField,
  type ItemFieldOption,
  type ItemFieldSaid,
  type ItemFieldType,
} from '@cloudcraft/core-protocol';
import {
  ChevronRightIcon,
  CloseIcon,
  LockIcon,
  Pick,
  PlusIcon,
  type Translate,
  useT,
} from '@cloudcraft/ui-kit';
import { useRef, useState } from 'react';
import { Field, Warn } from './item-kind-parts.tsx';

/** 新加的先用一个临时编号，存的时候去掉，由服务端编 */
const fresh = (kind: 'f' | 'o') => `${kind}_${crypto.randomUUID().replaceAll('-', '').slice(0, 8)}`;
const low = (x: string) => x.trim().toLowerCase();

const plain = (f: ItemField) => [
  f.key,
  f.name.trim(),
  f.type,
  f.required,
  f.options?.map((o) => [o.id, o.text, !!o.off]) ?? null,
  !!f.off,
];
export const sameFields = (a: readonly ItemField[], b: readonly ItemField[]) =>
  JSON.stringify(a.map(plain)) === JSON.stringify(b.map(plain));
/** 哪几个不一样：加的、改的、去掉的 */
export const changedFields = (a: readonly ItemField[], b: readonly ItemField[]) =>
  b.filter((f) => {
    const old = a.find((x) => x.key === f.key);
    return !old || !sameFields([old], [f]);
  });

/** 存的那一份：`known` 里没有的编号是这里临时编的 */
export const fieldsSaid = (
  all: readonly ItemField[],
  known: readonly ItemField[],
): ItemFieldSaid[] =>
  all.map(({ key, options, ...f }) => {
    const old = known.find((x) => x.key === key);
    return {
      ...f,
      name: f.name.trim(),
      ...(old ? { key } : {}),
      ...(options
        ? {
            options: options.map(({ id, ...o }) =>
              old?.options?.some((x) => x.id === id) ? { id, ...o } : o,
            ),
          }
        : {}),
    };
  });

/** 两边都改过：我动过的用我的，没动过的用对方的；对方新加的留着 */
function both<T>(
  theirs: readonly T[],
  was: readonly T[],
  mine: readonly T[],
  idOf: (x: T) => string,
  merge: (theirs: T, was: T, mine: T) => T,
): T[] {
  const of = (all: readonly T[], id: string) => all.find((x) => idOf(x) === id);
  return [
    ...mine.map((m) => {
      const [x, old] = [of(theirs, idOf(m)), of(was, idOf(m))];
      return x && old ? merge(x, old, m) : m;
    }),
    ...theirs.filter((x) => !of(was, idOf(x)) && !of(mine, idOf(x))),
  ];
}
export const mergedFields = (
  theirs: readonly ItemField[],
  was: readonly ItemField[],
  mine: readonly ItemField[],
) =>
  both(
    theirs,
    was,
    mine,
    (f) => f.key,
    (x, old, m) =>
      sameFields([old], [m])
        ? x
        : {
            ...m,
            ...(m.options
              ? {
                  options: both(
                    x.options ?? [],
                    old.options ?? [],
                    m.options,
                    (o) => o.id,
                    (a, b, c) => (b.text === c.text && !b.off === !c.off ? a : c),
                  ),
                }
              : {}),
          },
  );

type Wrong = 'empty' | 'twice' | 'builtin' | 'dropped' | 'options';
/** 这个字段现在哪里不对；对的是空的 */
function wrongOf(t: Translate, all: readonly ItemField[], f: ItemField): Wrong | null {
  const name = low(f.name);
  if (!name) return 'empty';
  const same = all.filter((x) => x.key !== f.key && low(x.name) === name);
  if (same.some((x) => !x.off)) return 'twice';
  if (TRIAGE_FIELD_KEYS.some((k) => low(t(`triage.field.${k}`)) === name)) return 'builtin';
  if (same.length) return 'dropped';
  return isChoice(f.type) && !optionsOn(f).length ? 'options' : null;
}
export const fieldsOk = (t: Translate, all: readonly ItemField[]) =>
  fieldsOn(all).every((f) => !wrongOf(t, all, f));

export function KindFields(p: {
  value: ItemField[];
  /** 打开时的那一份 */
  was: readonly ItemField[];
  /** 每个字段几张单填过；还没读到是空的 */
  used: Map<string, number>;
  max: number;
  maxOptions: number;
  onChange: (v: ItemField[]) => void;
}) {
  const t = useT();
  const { value } = p;
  const [open, setOpen] = useState<string | null>(null);
  const [over, setOver] = useState<string | null>(null);
  const on = fieldsOn(value);
  const gone = value.filter((f) => f.off);
  const full = on.length >= p.max;
  const isOld = (f: ItemField) => p.was.some((x) => x.key === f.key);
  const put = (key: string, next: Partial<ItemField>) =>
    p.onChange(value.map((f) => (f.key === key ? { ...f, ...next } : f)));
  const usedText = (key: string) => t('item_field.used', { n: p.used.get(key) ?? 0 });

  const add = () => {
    const key = fresh('f');
    p.onChange([...value, { key, name: '', type: 'text', required: false }]);
    setOpen(key);
  };
  /** 新加的直接没了；本来就有的只是标一下 */
  const drop = (f: ItemField) => {
    if (isOld(f)) put(f.key, { off: true });
    else p.onChange(value.filter((x) => x.key !== f.key));
    setOpen(null);
  };
  const back = (f: ItemField): ItemField => {
    const next = { ...f };
    delete next.off;
    return next;
  };
  const bring = (key: string) => p.onChange(value.map((f) => (f.key === key ? back(f) : f)));
  /** 和去掉的同名：用回原来的那个。新加的这一行换成它，改名字的退回原来的名字 */
  const bringInstead = (f: ItemField) => {
    const old = gone.find((x) => low(x.name) === low(f.name));
    if (!old) return;
    const before = p.was.find((x) => x.key === f.key);
    p.onChange(
      value.flatMap((x) => {
        if (x.key === f.key) return before ? [{ ...f, name: before.name }] : [back(old)];
        if (x.key === old.key) return before ? [back(old)] : [];
        return [x];
      }),
    );
    setOpen(old.key);
  };
  const move = (key: string, to: number) => {
    const from = on.find((f) => f.key === key);
    if (!from || to < 0 || to >= on.length) return;
    const rest = on.filter((f) => f.key !== key);
    p.onChange([...rest.slice(0, to), from, ...rest.slice(to), ...gone]);
  };
  const justDropped = gone.filter((f) => !p.was.find((x) => x.key === f.key)?.off);

  return (
    <div className="col g10">
      {on.length ? (
        <div className="kd-fields">
          {on.map((f, i) =>
            open === f.key ? (
              <FieldForm
                key={f.key}
                f={f}
                wrong={wrongOf(t, value, f)}
                old={p.was.find((x) => x.key === f.key)}
                maxOptions={p.maxOptions}
                goneUsed={p.used.get(gone.find((x) => low(x.name) === low(f.name))?.key ?? '')}
                mayBring={!full || !isOld(f)}
                onPut={(next) => put(f.key, next)}
                onDrop={() => drop(f)}
                onBring={() => bringInstead(f)}
                onClose={() => setOpen(null)}
              />
            ) : (
              <div
                key={f.key}
                className={`kd-field${over === f.key ? ' is-over' : ''}`}
                draggable
                onDragStart={(e) => {
                  e.dataTransfer.setData('text/plain', f.key);
                  e.dataTransfer.effectAllowed = 'move';
                }}
                onDragOver={(e) => {
                  e.preventDefault();
                  setOver(f.key);
                }}
                onDragLeave={() => setOver(null)}
                onDragEnd={() => setOver(null)}
                onDrop={(e) => {
                  e.preventDefault();
                  setOver(null);
                  move(e.dataTransfer.getData('text/plain'), i);
                }}
              >
                <button
                  type="button"
                  className="cc-ip-grip rv-plain"
                  aria-label={t('ip.move', { name: f.name })}
                  title={t('ip.move_hint')}
                  onKeyDown={(e) => {
                    const by = e.key === 'ArrowUp' ? -1 : e.key === 'ArrowDown' ? 1 : 0;
                    if (!by) return;
                    e.preventDefault();
                    move(f.key, i + by);
                  }}
                >
                  ⋮⋮
                </button>
                <button
                  type="button"
                  className="rv-plain row g10 grow kd-field-open"
                  aria-expanded={false}
                  onClick={() => setOpen(f.key)}
                >
                  <span className={`w6 ell${f.name.trim() ? '' : ' t3'}`}>
                    {f.name.trim() || t('kinds.field.no_name')}
                  </span>
                  {f.required ? (
                    <span className="cc-tag cc-tag-b">{t('item_field.required')}</span>
                  ) : null}
                  <span className="grow" />
                  {wrongOf(t, value, f) ? (
                    <span className="f12 kd-del">{t('kinds.field.unfinished')}</span>
                  ) : null}
                  <span className="f12 t3">{t(`item_field.type.${f.type}`)}</span>
                  <ChevronRightIcon width={12} height={12} />
                </button>
              </div>
            ),
          )}
        </div>
      ) : (
        <div className="f13 t3">{t('kinds.field.none')}</div>
      )}
      <button
        type="button"
        className="ob-lnk row g6 f13 w6 kd-field-add"
        disabled={full}
        onClick={add}
      >
        <PlusIcon width={13} height={13} />
        {t('kinds.field.add')}
      </button>
      {full ? <Warn>{t('kinds.field.full', { max: p.max })}</Warn> : null}
      {gone.length ? (
        <div className="col g6">
          <div className="f12 t3">{t('kinds.field.gone')}</div>
          <div className="kd-fields">
            {gone.map((f) => (
              <div key={f.key} className="kd-field">
                <span className="t2 ell grow">{f.name}</span>
                <span className="f12 t3">
                  {t(`item_field.type.${f.type}`)} · {usedText(f.key)}
                </span>
                <button
                  type="button"
                  className="ob-lnk f12 w6"
                  disabled={full}
                  aria-label={t('kinds.field.bring_one', { name: f.name })}
                  onClick={() => bring(f.key)}
                >
                  {t('kinds.field.bring')}
                </button>
              </div>
            ))}
          </div>
          {justDropped.map((f) => (
            <div key={f.key} className="f12 t3 kd-note">
              {t('kinds.field.after_drop', { name: f.name, n: p.used.get(f.key) ?? 0 })}
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}

function FieldForm(p: {
  f: ItemField;
  wrong: Wrong | null;
  /** 存过的那一份；新加的是空的 */
  old: ItemField | undefined;
  maxOptions: number;
  /** 去掉的那个同名字段几张单填过 */
  goneUsed: number | undefined;
  mayBring: boolean;
  onPut: (next: Partial<ItemField>) => void;
  onDrop: () => void;
  onBring: () => void;
  onClose: () => void;
}) {
  const t = useT();
  const { f, wrong, old } = p;
  const name = useRef<HTMLInputElement>(null);
  const said = wrong && wrong !== 'empty' && wrong !== 'options' ? wrong : null;
  return (
    <div className="kd-field-form">
      <div className="row kd-two">
        <Field
          className="grow"
          name={t('item_kind.f.name')}
          error={said ? t(`kinds.field.name.${said}`, { name: f.name.trim() }) : null}
        >
          <span className={`cc-input${said ? ' is-error' : ''}`}>
            <input
              ref={name}
              autoFocus={!old}
              aria-label={t('kinds.field.name')}
              value={f.name}
              maxLength={FIELD_NAME_MAX}
              placeholder={t(`kinds.field.eg.${f.type}`)}
              onChange={(e) => p.onPut({ name: e.target.value })}
            />
          </span>
        </Field>
        <Field className="kd-type" name={t('kinds.field.type')}>
          {old ? (
            <span className="cc-select cc-select-md is-disabled" title={t('kinds.field.type_note')}>
              <span className="cc-sel-val">{t(`item_field.type.${f.type}`)}</span>
              <span className="cc-sel-sp" />
              <LockIcon width={13} height={13} />
            </span>
          ) : (
            <Pick<ItemFieldType>
              className="cc-select-md"
              label={t('kinds.field.type')}
              value={f.type}
              face={<span className="cc-sel-val">{t(`item_field.type.${f.type}`)}</span>}
              options={ITEM_FIELD_TYPES.map((x) => [
                x,
                <span key={x} className="row g10 grow">
                  <span className="grow kd-type-name">{t(`item_field.type.${x}`)}</span>
                  <span className="f12 t3">{t(`kinds.field.eg.${x}`)}</span>
                </span>,
              ])}
              onChange={(type) =>
                p.onPut({ type, options: isChoice(type) ? (f.options ?? []) : undefined })
              }
            />
          )}
        </Field>
      </div>
      {said === 'dropped' ? (
        <div className="row g10">
          <span className="f12 t3 grow">{t('kinds.field.same_note', { n: p.goneUsed ?? 0 })}</span>
          <button
            type="button"
            className="cc-btn cc-btn-sm cc-btn-sec"
            onClick={() => {
              p.onPut({ name: old?.name ?? '' });
              name.current?.focus();
            }}
          >
            {t('kinds.field.other_name')}
          </button>
          <button
            type="button"
            className="cc-btn cc-btn-sm cc-btn-pri"
            disabled={!p.mayBring}
            onClick={p.onBring}
          >
            {t('kinds.field.bring_old')}
          </button>
        </div>
      ) : null}
      {isChoice(f.type) ? (
        <Field name={t('kinds.field.options')}>
          <Options
            value={f.options ?? []}
            was={old?.options ?? []}
            max={p.maxOptions}
            onChange={(options) => p.onPut({ options })}
          />
        </Field>
      ) : null}
      <div className="row g10 f13">
        <button
          type="button"
          role="switch"
          aria-checked={f.required}
          aria-label={t('item_field.required')}
          className={`cc-switch${f.required ? ' on' : ''}`}
          onClick={() => p.onPut({ required: !f.required })}
        />
        <span>{t('item_field.required')}</span>
        <span className="f12 t3">{t('kinds.field.required_note')}</span>
      </div>
      {old ? null : <div className="f12 t3">{t('kinds.field.type_note')}</div>}
      <div className="row g10">
        <button type="button" className="ob-lnk f12 w6 kd-del" onClick={p.onDrop}>
          {t(old ? 'kinds.field.drop' : 'kinds.field.cancel_add')}
        </button>
        <span className="grow" />
        <button type="button" className="ob-lnk f12 w6" onClick={p.onClose}>
          {t('kinds.field.fold')}
        </button>
      </div>
    </div>
  );
}

/** 能选哪些：点字改名，去掉的半透明、能加回来 */
function Options(p: {
  value: ItemFieldOption[];
  was: readonly ItemFieldOption[];
  max: number;
  onChange: (v: ItemFieldOption[]) => void;
}) {
  const t = useT();
  const { value } = p;
  /** 正在写哪一个；`''` 是新加的 */
  const [at, setAt] = useState<string | null>(null);
  const full = optionsOn({ options: value }).length >= p.max;
  const back = (id: string) =>
    p.onChange(value.map((o) => (o.id === id ? { id: o.id, text: o.text } : o)));
  const take = (id: string, raw: string): boolean => {
    const text = raw.trim();
    const same = value.find((o) => o.id !== id && low(o.text) === low(text));
    if (!text) return false;
    if (same) {
      // 写的是去掉过的那个：加回来
      if (!id && same.off) back(same.id);
      return false;
    }
    p.onChange(
      id
        ? value.map((o) => (o.id === id ? { ...o, text } : o))
        : [...value, { id: fresh('o'), text }],
    );
    return true;
  };
  const input = (id: string, text: string) => (
    <input
      key={id || 'new'}
      className="cc-input cc-input-sm kd-opt-in"
      autoFocus
      maxLength={FIELD_OPTION_MAX}
      aria-label={t('kinds.field.option')}
      defaultValue={text}
      onBlur={(e) => {
        take(id, e.target.value);
        setAt(null);
      }}
      onKeyDown={(e) => {
        if (e.nativeEvent.isComposing) return;
        if (e.key === 'Escape') {
          e.stopPropagation();
          e.currentTarget.value = text;
          setAt(null);
        }
        if (e.key !== 'Enter') return;
        e.preventDefault();
        // 新加的写完一个接着写下一个
        if (!id && take('', e.currentTarget.value)) e.currentTarget.value = '';
        else e.currentTarget.blur();
      }}
    />
  );
  return (
    <div className="col g6">
      <div className="row g6 kd-opts">
        {value.map((o) =>
          at === o.id ? (
            input(o.id, o.text)
          ) : (
            <span key={o.id} className={`kd-opt${o.off ? ' is-off' : ''}`}>
              {o.off ? (
                <>
                  {o.text}
                  <button
                    type="button"
                    className="ob-lnk f12"
                    disabled={full}
                    aria-label={t('kinds.field.bring_one', { name: o.text })}
                    onClick={() => back(o.id)}
                  >
                    {t('kinds.field.bring')}
                  </button>
                </>
              ) : (
                <>
                  <button
                    type="button"
                    className="rv-plain"
                    title={t('ip.rename_hint')}
                    onClick={() => setAt(o.id)}
                  >
                    {o.text}
                  </button>
                  <button
                    type="button"
                    className="cc-ip-x kd-opt-x"
                    aria-label={t('uis.take_off', { name: o.text })}
                    onClick={() =>
                      p.onChange(
                        p.was.some((x) => x.id === o.id)
                          ? value.map((x) => (x.id === o.id ? { ...x, off: true } : x))
                          : value.filter((x) => x.id !== o.id),
                      )
                    }
                  >
                    <CloseIcon width={11} height={11} />
                  </button>
                </>
              )}
            </span>
          ),
        )}
        {at === '' ? (
          input('', '')
        ) : (
          <button type="button" className="kd-opt is-add" disabled={full} onClick={() => setAt('')}>
            <PlusIcon width={11} height={11} />
            {t('kinds.field.option_add')}
          </button>
        )}
      </div>
      {full ? <Warn>{t('kinds.field.options_full', { max: p.max })}</Warn> : null}
    </div>
  );
}
