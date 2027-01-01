// 右栏「填的内容」（docs/10 §8.5；图 PC-工单-填字段和按字段筛、PC-事项的字段-各种状态 第 5～7 格）：这一种团队自己加的字段，
// 一行一个，点铅笔原位填；填得对不对、能不能填都由服务端查。
import {
  isPickable,
  optionsOn,
  type ItemField,
  type ItemFieldChanged,
  type ItemFieldGiven,
  type ItemFieldPeople,
  type ItemFieldShown,
  type SetItemField,
} from '@cloudcraft/core-protocol';
import { Card, PencilIcon, Pick, useT, WarnIcon } from '@cloudcraft/ui-kit';
import { useEffect, useState } from 'react';
import { Warn } from './item-kind-parts.tsx';
import { errText } from './onboarding-parts.tsx';

export interface ItemFieldCalls {
  people(ticket: string): Promise<ItemFieldPeople>;
  set(ticket: string, key: string, body: SetItemField): Promise<unknown>;
}
/** 网址不写前面那一段 */
const bare = (url: string) => url.replace(/^https?:\/\//, '').replace(/\/$/, '');

export function ItemFieldsCard(p: {
  ticket: string;
  items: ItemFieldShown[];
  /** 为什么不能填；能填是空的 */
  why: string | null;
  /** 这一种现在的字段，里面有能选哪些 */
  defs: readonly ItemField[];
  calls: ItemFieldCalls;
  /** 存好了，或者别人刚改过：再读一遍 */
  onChanged: () => void;
}) {
  const t = useT();
  const [at, setAt] = useState<string | null>(null);
  if (!p.items.length) return null;
  return (
    <Card style={{ padding: '12px 14px' }}>
      <div className="wb-mini">{t('ifd.title')}</div>
      {p.items.map((f) =>
        at === f.key ? (
          <FieldEdit
            key={f.key}
            ticket={p.ticket}
            f={f}
            def={p.defs.find((x) => x.key === f.key)}
            calls={p.calls}
            onClose={() => setAt(null)}
            onChanged={p.onChanged}
          />
        ) : (
          <div key={f.key} className="wb-kv ifd-row">
            <span className="t2 ell" title={f.name}>
              {f.name}
            </span>
            {f.required && !f.text ? (
              <span className="cc-tag cc-tag-b">{t('item_field.required')}</span>
            ) : null}
            <span
              className={`ell ifd-v${f.text ? '' : f.required ? ' is-late' : ' t3'}`}
              title={f.text || undefined}
            >
              {!f.text ? (
                t('ifd.not_filled')
              ) : f.type === 'link' ? (
                <a className="wb-link" href={f.text} target="_blank" rel="noreferrer">
                  {bare(f.text)}
                </a>
              ) : (
                f.text
              )}
            </span>
            {p.why ? null : (
              <button
                type="button"
                className="cc-ip-x ifd-pen"
                aria-label={t('ifd.edit', { name: f.name })}
                onClick={() => setAt(f.key)}
              >
                <PencilIcon width={12} height={12} />
              </button>
            )}
          </div>
        ),
      )}
      {p.why ? <div className="f12 t3 kd-note ifd-why">{p.why}</div> : null}
    </Card>
  );
}

/** 填着的样子：能选的是编号，别的是字 */
type Draft = string | string[];
const draftOf = (f: ItemFieldShown): Draft =>
  Array.isArray(f.value) ? f.value : f.value === null ? '' : String(f.value);

function FieldEdit(p: {
  ticket: string;
  f: ItemFieldShown;
  def: ItemField | undefined;
  calls: ItemFieldCalls;
  onClose: () => void;
  onChanged: () => void;
}) {
  const t = useT();
  const { f, calls, ticket } = p;
  const [draft, setDraft] = useState<Draft>(() => draftOf(f));
  // 打开时看到的：存的时候拿它比，别人刚改过就先问
  const [was, setWas] = useState<ItemFieldGiven>(f.value);
  const [error, setError] = useState('');
  const [theirs, setTheirs] = useState<ItemFieldChanged | null>(null);
  const [busy, setBusy] = useState(false);
  const person = f.type === 'person';
  const [people, setPeople] = useState<{ id: string; name: string }[] | null>(null);
  useEffect(() => {
    if (!person) return;
    let live = true;
    calls.people(ticket).then(
      (r) => live && setPeople(r.items),
      (e) => live && setError(errText(e)),
    );
    return () => {
      live = false;
    };
  }, [person, calls, ticket]);

  const save = async (over?: ItemFieldGiven) => {
    setBusy(true);
    setError('');
    const said = typeof draft === 'string' ? draft.trim() : draft;
    try {
      await calls.set(ticket, f.key, {
        value: said.length ? said : null,
        was: over === undefined ? was : over,
      });
      p.onChanged();
      p.onClose();
    } catch (e) {
      const x = e as { code?: string; data?: unknown };
      if (x.code === 'item_field.changed') setTheirs(x.data as ItemFieldChanged);
      else if (x.code === 'item_field.same') p.onClose();
      else setError(errText(e));
      setBusy(false);
    }
  };
  const put = (v: Draft) => {
    setDraft(v);
    setError('');
  };

  const choices: [string, string][] = person
    ? (people ?? []).map((x) => [x.id, x.name])
    : [...optionsOn(p.def ?? {}), ...(f.type === 'many' ? (f.gone ?? []) : [])].map((o) => [
        o.id,
        o.text,
      ]);
  const nameOf = (id: string) => choices.find(([x]) => x === id)?.[1];
  const picked = Array.isArray(draft) ? draft : [];
  const keys = {
    onKeyDown: (e: React.KeyboardEvent) => {
      if (e.nativeEvent.isComposing) return;
      if (e.key === 'Escape') p.onClose();
      if (e.key === 'Enter' && (f.type !== 'text' || e.metaKey || e.ctrlKey)) void save();
    },
  };

  const control = isPickable(f.type) ? (
    <Pick
      className="cc-select-sm"
      label={f.name}
      value={Array.isArray(draft) ? '' : draft}
      {...(f.type === 'many' ? { many: picked } : {})}
      disabled={busy || (person && !people)}
      face={
        <span className={`cc-sel-val ell${draft.length ? '' : ' cc-placeholder'}`}>
          {(Array.isArray(draft) ? draft : draft ? [draft] : [])
            // 选着的那个已经去掉了、人已经不在了：照样写得出
            .map((id) => nameOf(id) ?? f.text)
            .join(t('ob.list_sep')) || t('ifd.not_filled')}
        </span>
      }
      options={[
        ...(f.type !== 'many' && !f.required
          ? ([['', t('item_field.not_filled')]] as [string, string][])
          : []),
        ...choices,
      ]}
      onChange={(id) =>
        put(
          f.type !== 'many'
            ? id
            : picked.includes(id)
              ? picked.filter((x) => x !== id)
              : [...picked, id],
        )
      }
    />
  ) : f.type === 'text' ? (
    <textarea
      className={`cc-textarea ifd-text${error ? ' is-error' : ''}`}
      autoFocus
      rows={2}
      aria-label={f.name}
      value={draft as string}
      disabled={busy}
      onChange={(e) => put(e.target.value)}
      {...keys}
    />
  ) : (
    <input
      className={`cc-input cc-input-sm${error ? ' is-error' : ''}`}
      autoFocus
      type={f.type === 'date' ? 'date' : 'text'}
      inputMode={f.type === 'number' ? 'decimal' : undefined}
      aria-label={f.name}
      placeholder={f.type === 'link' ? 'https://' : undefined}
      value={draft as string}
      disabled={busy}
      onChange={(e) => put(e.target.value)}
      {...keys}
    />
  );
  return (
    <div className="ifd-edit">
      <span className="f12 t2">{f.name}</span>
      {control}
      {error ? (
        <div className="cc-field-err" role="alert">
          <WarnIcon width={12} height={12} />
          {error}
        </div>
      ) : null}
      {theirs ? (
        <>
          <Warn>
            {t(theirs.text ? 'ifd.changed' : 'ifd.changed_empty', {
              by: theirs.by,
              name: theirs.name,
              text: theirs.text,
            })}
          </Warn>
          <div className="row g6">
            <span className="grow" />
            <button
              type="button"
              className="cc-btn cc-btn-xs cc-btn-sec"
              disabled={busy}
              onClick={() => {
                p.onChanged();
                p.onClose();
              }}
            >
              {t('kinds.stale.use_theirs')}
            </button>
            <button
              type="button"
              className="cc-btn cc-btn-xs cc-btn-pri"
              disabled={busy}
              onClick={() => {
                const { value } = theirs;
                setWas(value);
                setTheirs(null);
                void save(value);
              }}
            >
              {t('kinds.stale.use_mine')}
            </button>
          </div>
        </>
      ) : (
        <div className="row g6">
          <span className="f11 t3 grow">{t(`item_field.type.${f.type}`)}</span>
          <button
            type="button"
            className="cc-btn cc-btn-xs cc-btn-sec"
            disabled={busy}
            onClick={p.onClose}
          >
            {t('kinds.cancel')}
          </button>
          <button
            type="button"
            className="cc-btn cc-btn-xs cc-btn-pri"
            disabled={busy}
            onClick={() => void save()}
          >
            {t('kinds.save')}
          </button>
        </div>
      )}
    </div>
  );
}
