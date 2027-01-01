// 跟着一件事走的三种内容（docs/10 §8.2）：填字段、图片、长文字。数由服务端按看的人现查；保存和取图交给用的地方。
import { AlertIcon, CloseIcon, useT } from '@cloudcraft/ui-kit';
import { useEffect, useState } from 'react';

export interface UiItemWorld {
  /** 存一项；不行的抛出一句说明，写在那一项下面 */
  save: (to: {
    ticket_id: string;
    result_id: string | null;
    key: string;
    value: string | string[] | null;
    /** 团队自己加的字段：填之前是什么，别人刚改过就不盖掉 */
    was?: string | number | string[] | null;
  }) => Promise<void>;
  image: (id: string) => Promise<string>;
  /** 点开一张图 */
  open?: (x: { id: string; name: string }) => void;
}
export interface UiItemField {
  key: string;
  name: string;
  many: boolean;
  value: string | string[] | null;
  text: string;
  options: { value: string; text: string }[];
  /** 团队自己加的字段是哪一种；自带的没有 */
  type?: string;
  required?: boolean;
  can_change: boolean;
  why?: string;
}
type Value = UiItemField['value'];
const without = <T,>(all: Record<string, T>, key: string): Record<string, T> =>
  Object.fromEntries(Object.entries(all).filter(([k]) => k !== key));
/** 要自己写的那几种 */
const TYPED: Record<string, string> = { text: 'text', number: 'text', date: 'date', link: 'url' };
const same = (a: Value, b: Value) => JSON.stringify(a ?? '') === JSON.stringify(b ?? '');

export function FieldsPart(p: {
  data: { result_id: string | null; ticket_id: string; items: UiItemField[] };
  world?: UiItemWorld;
  onSaved?: () => void;
}) {
  const t = useT();
  const { items, result_id, ticket_id } = p.data;
  const [draft, setDraft] = useState<Record<string, Value>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  // 存好了、还没重新读到的
  const [saved, setSaved] = useState<Record<string, Value>>({});
  const [busy, setBusy] = useState(false);
  useEffect(() => setSaved({}), [items]);
  const was = (f: UiItemField) => (f.key in saved ? saved[f.key]! : f.value);
  const now = (f: UiItemField) => (f.key in draft ? draft[f.key]! : was(f));
  const changed = items.filter((f) => f.can_change && !same(now(f), was(f)));
  const drop = () => {
    setDraft({});
    setErrors({});
  };
  const save = async () => {
    if (!p.world) return;
    setBusy(true);
    const failed: Record<string, string> = {};
    let done = 0;
    for (const f of changed) {
      const value = now(f);
      // 自带的不能清空，也要跟着分诊结果走
      if (!f.type && (value === null || !result_id)) continue;
      try {
        const old = was(f);
        await p.world.save({
          ticket_id,
          result_id,
          key: f.key,
          value: value?.length ? value : null,
          ...(f.type ? { was: f.type === 'number' && old ? Number(old) : (old ?? null) } : {}),
        });
        done++;
        setSaved((x) => ({ ...x, [f.key]: value }));
        setDraft((x) => without(x, f.key));
      } catch (e) {
        failed[f.key] = e instanceof Error ? e.message : String(e);
      }
    }
    setErrors(failed);
    setBusy(false);
    if (done) p.onSaved?.();
  };
  const put = (f: UiItemField, v: Value) => {
    setDraft((x) => ({ ...x, [f.key]: v }));
    setErrors((x) => without(x, f.key));
  };
  const why = [...new Set(items.flatMap((f) => (f.why ? [f.why] : [])))];
  const control = (f: UiItemField) => {
    if (!f.can_change) return <span className="f13">{f.text || t('uis.none')}</span>;
    const v = now(f);
    const typed = f.type && TYPED[f.type];
    if (typed)
      return (
        <input
          className={`cc-input cc-input-sm${errors[f.key] ? ' is-error' : ''}`}
          type={typed}
          inputMode={f.type === 'number' ? 'decimal' : undefined}
          aria-label={f.name}
          value={String(v ?? '')}
          disabled={busy || !p.world}
          onChange={(e) => put(f, e.target.value || null)}
        />
      );
    if (!f.many)
      return (
        <select
          className="cc-select cc-select-sm"
          aria-label={f.name}
          value={String(v ?? '')}
          disabled={busy || !p.world}
          onChange={(e) => put(f, e.target.value || null)}
        >
          {v === null || v === '' || (f.type && !f.required) ? (
            <option value="">{t('uis.none')}</option>
          ) : null}
          {typeof v === 'string' && v && !f.options.some((o) => o.value === v) ? (
            <option value={v}>{f.text || v}</option>
          ) : null}
          {f.options.map((o) => (
            <option key={o.value} value={o.value}>
              {o.text}
            </option>
          ))}
        </select>
      );
    const picked = Array.isArray(v) ? v : [];
    const left = f.options.filter((o) => !picked.includes(o.value));
    return (
      <span className="row g6" style={{ flexWrap: 'wrap' }}>
        {picked.map((x) => {
          const text = f.options.find((o) => o.value === x)?.text ?? x;
          return (
            <span key={x} className="cc-tag cc-tag-n row g4">
              {text}
              <button
                type="button"
                className="cc-ip-x"
                style={{ padding: 0 }}
                aria-label={t('uis.take_off', { name: text })}
                disabled={busy || !p.world}
                onClick={() =>
                  put(
                    f,
                    picked.filter((y) => y !== x),
                  )
                }
              >
                <CloseIcon width={10} height={10} />
              </button>
            </span>
          );
        })}
        {left.length ? (
          <select
            className="cc-select cc-select-sm"
            style={{ width: 'auto' }}
            aria-label={t('uis.add_to', { name: f.name })}
            value=""
            disabled={busy || !p.world}
            onChange={(e) => e.target.value && put(f, [...picked, e.target.value])}
          >
            <option value="">+ {t('uis.add')}</option>
            {left.map((o) => (
              <option key={o.value} value={o.value}>
                {o.text}
              </option>
            ))}
          </select>
        ) : null}
      </span>
    );
  };
  return (
    <div className="col">
      {items.map((f) => (
        <div key={f.key} className="cc-ip-field">
          <span className="cc-uis-fk">{f.name}</span>
          {control(f)}
          {errors[f.key] ? (
            <span className="f11" role="alert" style={{ gridColumn: 2, color: 'var(--ink-red)' }}>
              {errors[f.key]}
            </span>
          ) : null}
        </div>
      ))}
      {why.map((x) => (
        <div key={x} className="f12 t3" style={{ paddingTop: 4 }}>
          {x}
        </div>
      ))}
      {changed.length ? (
        <div className="row g8" style={{ paddingTop: 6 }}>
          <span className="f12 t3 grow">{t('uis.changed_n', { n: changed.length })}</span>
          <button
            type="button"
            className="cc-btn cc-btn-xs cc-btn-sec"
            disabled={busy}
            onClick={drop}
          >
            {t('uis.drop_changes')}
          </button>
          <button
            type="button"
            className="cc-btn cc-btn-xs cc-btn-pri"
            disabled={busy}
            onClick={() => void save()}
          >
            {t('ly.save')}
          </button>
        </div>
      ) : null}
    </div>
  );
}

function Picture(p: { x: { id: string; name: string }; world?: UiItemWorld }) {
  const t = useT();
  const read = p.world?.image;
  const [url, setUrl] = useState('');
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!read) return;
    let live = true;
    setFailed(false);
    read(p.x.id).then(
      (u) => live && setUrl(u),
      () => live && setFailed(true),
    );
    return () => {
      live = false;
    };
  }, [read, p.x.id]);
  return (
    <div className="col g4" style={{ minWidth: 0 }}>
      <button
        type="button"
        className="shot wb-shot is-link rv-plain"
        style={{ width: '100%' }}
        aria-label={p.x.name}
        title={p.x.name}
        disabled={!p.world?.open}
        onClick={() => p.world?.open?.(p.x)}
      >
        {url ? <img src={url} alt="" /> : null}
        {failed ? (
          <span className="row g4 f12 t3" style={{ justifyContent: 'center', height: '100%' }}>
            <AlertIcon width={13} height={13} />
            {t('uis.image_failed')}
          </span>
        ) : null}
      </button>
      <span className="f11 t3 ell">{p.x.name}</span>
    </div>
  );
}
export const ImagePart = (p: { items: { id: string; name: string }[]; world?: UiItemWorld }) => (
  <div
    style={{
      display: 'grid',
      gap: 10,
      gridTemplateColumns: `repeat(${Math.min(2, p.items.length)},minmax(0,1fr))`,
    }}
  >
    {p.items.map((x) => (
      <Picture key={x.id} x={x} {...(p.world ? { world: p.world } : {})} />
    ))}
  </div>
);

/** 长的先收起来，点「展开全部」 */
export function LongText({ text }: { text: string }) {
  const t = useT();
  const [all, setAll] = useState(false);
  const long = text.length > 400 || text.split('\n').length > 8;
  return (
    <>
      <div
        className="cc-uis-text"
        style={{
          whiteSpace: 'pre-wrap',
          overflowWrap: 'anywhere',
          ...(long && !all
            ? {
                display: '-webkit-box',
                WebkitLineClamp: 8,
                WebkitBoxOrient: 'vertical',
                overflow: 'hidden',
              }
            : {}),
        }}
      >
        {text}
      </div>
      {long ? (
        <button type="button" className="cc-uis-link" onClick={() => setAll(!all)}>
          {t(all ? 'uis.less' : 'uis.all')}
        </button>
      ) : null}
    </>
  );
}
