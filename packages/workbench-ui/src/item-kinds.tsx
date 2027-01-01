// 事项的种类（docs/10 §8.7、§8.9；图 PC-工单-筛选里选种类、PC-工单-改一种事项、PC-事项的种类-各种状态）：在列表的
// 筛选里选，能管理空间的人在那里加、改、停用、删。
import {
  fieldsOn,
  isBuiltinKind,
  ITEM_KIND_FIELDS,
  KIND_HINT_MAX,
  KIND_NAME_MAX,
  RESERVED_PREFIXES,
  type AddItemKind,
  type DidList,
  type ItemField,
  type ItemFieldsUsed,
  type ItemKind,
  type ItemKindChanged,
  type ItemKindField,
  type ItemKindList,
  type ItemKindOpen,
  type ItemKindSpec,
  type ItemKindStale,
  type ItemKindVersion,
  type ItemKindVersions,
  type SaveItemKind,
} from '@cloudcraft/core-protocol';
import {
  CheckIcon,
  ChevronRightIcon,
  Pick,
  ScrollArea,
  Seg,
  SparkleIcon,
  type Translate,
  useT,
} from '@cloudcraft/ui-kit';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import {
  changedFields,
  fieldsOk,
  fieldsSaid,
  KindFields,
  mergedFields,
  sameFields,
} from './item-kind-fields.tsx';
import { Field, Warn } from './item-kind-parts.tsx';
import { errText } from './onboarding-parts.tsx';
import { Dialog } from './review-dialogs.tsx';
import { shortTime } from './ticket-map.ts';

export interface ItemKindCalls {
  list(): Promise<ItemKindList>;
  versions(kind: string, cursor?: string): Promise<ItemKindVersions>;
  open(kind: string): Promise<ItemKindOpen>;
  /** 每个字段几张单填过 */
  fieldsUsed(kind: string): Promise<ItemFieldsUsed>;
  add(body: AddItemKind): Promise<ItemKindChanged>;
  save(kind: string, body: SaveItemKind): Promise<ItemKindChanged>;
  turn(kind: string, on: boolean): Promise<ItemKindChanged>;
  remove(kind: string): Promise<ItemKindChanged>;
  revert(kind: string, versionNo: number): Promise<ItemKindChanged>;
  undoRuns(runs: string[]): Promise<DidList>;
}

export interface ItemKinds {
  list: ItemKindList | null;
  /** 没有读到、看不见的，照编号写 */
  name: (kind: string) => string;
  reload: () => void;
  /** 改哪一种；空的是加一种 */
  edit: (kind: string | null) => void;
  dialogs: ReactNode;
}

/** 做完的那一句留多久：够看清、点「撤回」 */
const SAID_MS = 8000;
const EMPTY: ItemKindSpec = {
  name: '',
  prefix: '',
  hint: '',
  create_roles: [],
  edit_roles: [],
  item_fields: [],
};

const specOf = (k: ItemKindSpec): ItemKindSpec => ({
  name: k.name,
  prefix: k.prefix,
  hint: k.hint,
  create_roles: k.create_roles,
  edit_roles: k.edit_roles,
  item_fields: k.item_fields,
});
const sameValue = (f: ItemKindField, a: ItemKindSpec, b: ItemKindSpec) => {
  if (f === 'item_fields') return sameFields(a[f], b[f]);
  const of = (v: string | string[]) => JSON.stringify(Array.isArray(v) ? [...v].sort() : v);
  return of(a[f]) === of(b[f]);
};
const changedOf = (a: ItemKindSpec, b: ItemKindSpec) =>
  ITEM_KIND_FIELDS.filter((f) => !sameValue(f, a, b));
/** 从 `from` 改到 `to` 的那几项，盖到 `on` 上；字段一个个合，对方加的、改的别的字段都留着 */
const laid = (on: ItemKindSpec, from: ItemKindSpec, to: ItemKindSpec): ItemKindSpec => ({
  ...on,
  ...Object.fromEntries(changedOf(from, to).map((f) => [f, to[f]])),
  item_fields: mergedFields(on.item_fields, from.item_fields, to.item_fields),
});

export const kindFields = (t: Translate, fields: readonly ItemKindField[]) =>
  fields.map((f) => t(`item_kind.f.${f}`)).join(t('ob.list_sep'));

const failed = (e: unknown) => e as { code?: string; data?: unknown };

export function useItemKinds(p: {
  calls: ItemKindCalls;
  /** 别人改了种类就再读一遍 */
  follow: (read: () => Promise<unknown>) => () => void;
  /** 「看这几张」：列表只看这一种 */
  onSee: (kind: string) => void;
  onAskAi: (text: string) => void;
}): ItemKinds {
  const t = useT();
  const { calls, follow } = p;
  const [list, setList] = useState<ItemKindList | null>(null);
  const [at, setAt] = useState<{ kind: string | null } | null>(null);
  const [said, setSaid] = useState<{ text: string; run?: string } | null>(null);
  const read = useCallback(() => calls.list().then(setList), [calls]);
  const reload = useCallback(() => void read().catch(() => {}), [read]);
  useEffect(() => {
    setList(null);
    reload();
    return follow(read);
  }, [read, reload, follow]);
  useEffect(() => {
    if (!said) return;
    const timer = setTimeout(() => setSaid(null), SAID_MS);
    return () => clearTimeout(timer);
  }, [said]);

  const names = useMemo(() => new Map(list?.items.map((k) => [k.kind, k.name])), [list]);
  const one = at?.kind ? list?.items.find((k) => k.kind === at.kind && !k.deleted) : undefined;
  const done = (text: string, run: string) => {
    setAt(null);
    setSaid({ text, run });
    reload();
  };
  const undo = async (run: string) => {
    try {
      const x = (await calls.undoRuns([run])).items[0];
      setSaid({ text: x?.state === 'undone' ? t('kinds.undone') : (x?.why ?? '') });
    } catch (e) {
      setSaid({ text: errText(e) });
    }
    reload();
  };

  return {
    list,
    name: useCallback((kind) => names.get(kind) ?? kind, [names]),
    reload,
    edit: useCallback((kind) => setAt({ kind }), []),
    dialogs: (
      <>
        {list && at && (one || at.kind === null) ? (
          <KindDialog
            key={at.kind}
            list={list}
            kind={one ?? null}
            calls={calls}
            onClose={() => setAt(null)}
            onDone={done}
            onAskAi={(text) => {
              setAt(null);
              p.onAskAi(text);
            }}
            onSee={(kind) => {
              setAt(null);
              p.onSee(kind);
            }}
          />
        ) : null}
        {said
          ? createPortal(
              <div className="wb-said">
                <div className="cc-toast is-open" role="status">
                  <CheckIcon width={14} height={14} />
                  <span>{said.text}</span>
                  {said.run ? (
                    <button
                      type="button"
                      className="cc-btn cc-btn-xs cc-btn-sec"
                      onClick={() => void undo(said.run!)}
                    >
                      {t('kinds.undo')}
                    </button>
                  ) : null}
                </div>
              </div>,
              document.body,
            )
          : null}
      </>
    ),
  };
}

type View =
  | { at: 'form' }
  | { at: 'versions' }
  | { at: 'delete' }
  | { at: 'open'; open: ItemKindOpen }
  | { at: 'stale'; stale: ItemKindStale };

/** 种类到上限了，不能再加 */
export const isFull = (list: ItemKindList) =>
  list.items.filter((x) => !x.deleted).length >= list.max;

function KindDialog(p: {
  list: ItemKindList;
  kind: ItemKind | null;
  calls: ItemKindCalls;
  onClose: () => void;
  onDone: (text: string, run: string) => void;
  onAskAi: (text: string) => void;
  onSee: (kind: string) => void;
}) {
  const t = useT();
  const { list, calls } = p;
  // 打开时的那一份：后面别人又改了，存的时候才比得出来
  const k = useRef(p.kind).current;
  const [was, setWas] = useState<ItemKindSpec>(() => (k ? specOf(k) : EMPTY));
  const [base, setBase] = useState(k?.version_no ?? 0);
  const [spec, setSpec] = useState(was);
  const [view, setView] = useState<View>({ at: 'form' });
  const [part, setPart] = useState<'basic' | 'fields'>('basic');
  const [used, setUsed] = useState(() => new Map<string, number>());
  useEffect(() => {
    if (k)
      calls.fieldsUsed(k.kind).then(
        (r) => setUsed(new Map(r.items.map((x) => [x.key, x.used]))),
        () => {},
      );
  }, [k, calls]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const set = <F extends ItemKindField>(f: F, v: ItemKindSpec[F]) =>
    setSpec((s) => ({ ...s, [f]: v }));

  useEffect(() => {
    const esc = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || busy) return;
      if (view.at === 'form') p.onClose();
      else setView({ at: 'form' });
    };
    document.addEventListener('keydown', esc);
    return () => document.removeEventListener('keydown', esc);
  }, [busy, view.at, p.onClose]);

  const others = list.items.filter((x) => !x.deleted && x.kind !== k?.kind);
  const letters = spec.prefix.trim().toUpperCase();
  const name = spec.name.trim();
  const nameTaken = others.some((x) => x.name.toLowerCase() === name.toLowerCase());
  const taken = others.find((x) => x.prefix === letters);
  const fixed = !!k && isBuiltinKind(k.kind);
  const badLetters = !fixed && !!letters && !/^[A-Z]{1,4}$/.test(letters);
  const reserved = !fixed && (taken?.builtin || RESERVED_PREFIXES.includes(letters));
  const letterError = badLetters
    ? t('kinds.prefix.bad')
    : reserved
      ? t('kinds.prefix.reserved')
      : !fixed && taken
        ? t('kinds.prefix.taken', { name: taken.name, prefix: letters })
        : null;
  const now: ItemKindSpec = { ...spec, name, prefix: letters, hint: spec.hint.trim() };
  const ok =
    !!name &&
    !!letters &&
    !!now.hint &&
    !nameTaken &&
    !letterError &&
    fieldsOk(t, now.item_fields) &&
    (!k || changedOf(was, now).length > 0);

  const run = async (act: () => Promise<ItemKindChanged>, said: string) => {
    setBusy(true);
    setError(null);
    try {
      p.onDone(said, (await act()).run_id);
    } catch (e) {
      const { code, data } = failed(e);
      if (code === 'item_kind.stale') setView({ at: 'stale', stale: data as ItemKindStale });
      else if (code === 'item_kind.has_open') setView({ at: 'open', open: data as ItemKindOpen });
      else setError(errText(e));
      setBusy(false);
    }
  };
  const save = (spec: ItemKindSpec, on: number, known: readonly ItemField[]) => {
    const body = { ...spec, item_fields: fieldsSaid(spec.item_fields, known) };
    return k
      ? run(
          () => calls.save(k.kind, { ...body, base_version_no: on }),
          t('kinds.saved', { name: body.name }),
        )
      : run(() => calls.add(body), t('kinds.added', { name: body.name }));
  };
  const turn = (on: boolean) =>
    run(
      () => calls.turn(k!.kind, on),
      on
        ? t('kinds.started', { name: k!.name })
        : k!.open
          ? t('kinds.stopped.open', { name: k!.name, n: k!.open })
          : t('kinds.stopped', { name: k!.name }),
    );
  /** 有没做完的先说是哪几张；没有的问一句再删 */
  const askDelete = async () => {
    setBusy(true);
    setError(null);
    try {
      const open = await calls.open(k!.kind);
      setView(open.n || open.binned ? { at: 'open', open } : { at: 'delete' });
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy(false);
    }
  };

  const err = error ? (
    <div className="wb-err" role="alert">
      {error}
    </div>
  ) : null;
  const back = (
    <button
      type="button"
      className="cc-btn cc-btn-sec"
      disabled={busy}
      onClick={() => setView({ at: 'form' })}
    >
      {t('kinds.cancel')}
    </button>
  );

  if (k && view.at === 'versions')
    return (
      <Versions
        kind={k}
        calls={calls}
        busy={busy}
        error={err}
        onBack={() => setView({ at: 'form' })}
        onClose={p.onClose}
        onUse={(n) => void run(() => calls.revert(k.kind, n), t('kinds.saved', { name: k.name }))}
      />
    );
  if (k && view.at === 'delete')
    return (
      <Dialog
        width={460}
        title={t('kinds.del.title', { name: k.name })}
        sub=""
        onClose={p.onClose}
        footer={
          <>
            <span className="grow" />
            {back}
            <button
              type="button"
              className="cc-btn cc-btn-red"
              disabled={busy}
              onClick={() =>
                void run(() => calls.remove(k.kind), t('kinds.deleted', { name: k.name }))
              }
            >
              {t('kinds.delete')}
            </button>
          </>
        }
      >
        <div className="f13 t2 kd-text">
          {k.used ? t('kinds.del.text', { n: k.used }) : t('kinds.del.unused')}
        </div>
        {err}
      </Dialog>
    );
  if (k && view.at === 'open')
    return (
      <Dialog
        width={460}
        title={t('kinds.nodel.title', { name: k.name })}
        sub=""
        onClose={p.onClose}
        footer={
          <>
            <span className="grow" />
            {view.open.n ? (
              <button type="button" className="cc-btn cc-btn-sec" onClick={() => p.onSee(k.kind)}>
                {t('kinds.nodel.see', { n: view.open.n })}
              </button>
            ) : null}
            {k.off ? null : (
              <button
                type="button"
                className="cc-btn cc-btn-pri"
                disabled={busy}
                onClick={() => void turn(false)}
              >
                {t('kinds.nodel.stop')}
              </button>
            )}
          </>
        }
      >
        <div className="f13 t2 kd-text">
          {t('kinds.nodel.text', { text: view.open.text })}
          {view.open.binned ? <div>{t('kinds.nodel.binned')}</div> : null}
        </div>
        {err}
      </Dialog>
    );
  if (k && view.at === 'stale') {
    const { stale } = view;
    const line = (f: ItemKindField) =>
      f === 'item_fields'
        ? t('kinds.stale.fields', { names: fieldNames(t, was, stale.now) })
        : t('kinds.stale.change', {
            field: t(`item_kind.f.${f}`),
            from: valueText(t, list, f, was),
            to: valueText(t, list, f, stale.now),
          });
    return (
      <Dialog
        width={560}
        title={t('kinds.edit_one', { name: was.name })}
        sub=""
        onClose={p.onClose}
        footer={
          <>
            <span className="grow" />
            <button
              type="button"
              className="cc-btn cc-btn-sec"
              disabled={busy}
              onClick={() => {
                setWas(stale.now);
                setSpec(stale.now);
                setBase(stale.version_no);
                setView({ at: 'form' });
              }}
            >
              {t('kinds.stale.use_theirs')}
            </button>
            <button
              type="button"
              className="cc-btn cc-btn-pri"
              disabled={busy}
              onClick={() =>
                void save(laid(stale.now, was, now), stale.version_no, stale.now.item_fields)
              }
            >
              {t('kinds.stale.use_mine')}
            </button>
          </>
        }
      >
        <div className="col kd-form">
          <Warn>{t('kinds.stale', { by: stale.by, name: was.name })}</Warn>
          <div className="kd-info">
            <Row name={t('kinds.stale.theirs')}>
              {changedOf(was, stale.now).map((f) => (
                <span key={f}>{line(f)}</span>
              ))}
            </Row>
            <Row name={t('kinds.stale.mine')}>
              {changedOf(was, now).map((f) => (
                <span key={f}>
                  {f === 'item_fields'
                    ? t('kinds.stale.fields', { names: fieldNames(t, was, now) })
                    : t(`item_kind.f.${f}`)}
                </span>
              ))}
            </Row>
          </div>
          {err}
        </div>
      </Dialog>
    );
  }

  const full = !k && isFull(list);
  return (
    <Dialog
      width={650}
      title={k ? t('kinds.edit_one', { name: k.name }) : t('kinds.new.title')}
      sub={t(k ? (k.builtin ? 'kinds.edit.builtin' : 'kinds.edit.sub') : 'kinds.new.sub')}
      onClose={p.onClose}
      footer={
        <>
          {k ? (
            <>
              <button
                type="button"
                className="cc-btn cc-btn-ghost"
                disabled={busy}
                onClick={() => void turn(k.off)}
              >
                {t(k.off ? 'kinds.start' : 'kinds.stop')}
              </button>
              {!k.builtin ? (
                <button
                  type="button"
                  className="cc-btn cc-btn-ghost kd-del"
                  disabled={busy}
                  onClick={() => void askDelete()}
                >
                  {t('kinds.delete')}
                </button>
              ) : k.version_no ? (
                <button
                  type="button"
                  className="cc-btn cc-btn-ghost"
                  disabled={busy}
                  onClick={() =>
                    void run(() => calls.revert(k.kind, 0), t('kinds.saved', { name: k.name }))
                  }
                >
                  {t('kinds.default')}
                </button>
              ) : null}
            </>
          ) : (
            <button
              type="button"
              className="ob-lnk row g6 f12"
              onClick={() => p.onAskAi(t('kinds.new.ai_ask'))}
            >
              <SparkleIcon width={13} height={13} />
              {t('kinds.new.ai')}
            </button>
          )}
          <span className="grow" />
          <button type="button" className="cc-btn cc-btn-sec" disabled={busy} onClick={p.onClose}>
            {t('kinds.cancel')}
          </button>
          <button
            type="button"
            className="cc-btn cc-btn-pri"
            disabled={busy || !ok || full}
            onClick={() => void save(now, base, was.item_fields)}
          >
            {t(k ? 'kinds.save' : 'kinds.new.ok')}
          </button>
        </>
      }
    >
      <div className="col kd-form">
        {full ? <Warn>{t('error.item_kind.full', { max: list.max })}</Warn> : null}
        <Seg
          size="sm"
          value={part}
          onChange={setPart}
          items={[
            { key: 'basic', label: t('kinds.part.basic') },
            {
              key: 'fields',
              label: [t('item_kind.f.item_fields'), fieldsOn(spec.item_fields).length || '']
                .join(' ')
                .trim(),
            },
          ]}
        />
        {part === 'fields' ? (
          <KindFields
            value={spec.item_fields}
            was={was.item_fields}
            used={used}
            max={list.max_fields}
            maxOptions={list.max_options}
            onChange={(v) => set('item_fields', v)}
          />
        ) : (
          <>
            <div className="row kd-two">
              <Field
                className="grow"
                name={t('item_kind.f.name')}
                help={t('kinds.name.help')}
                error={nameTaken ? t('kinds.name.taken') : null}
              >
                <span className={`cc-input${nameTaken ? ' is-error' : ''}`}>
                  <input
                    aria-label={t('item_kind.f.name')}
                    value={spec.name}
                    maxLength={KIND_NAME_MAX}
                    placeholder={t('kinds.name.ph')}
                    onChange={(e) => set('name', e.target.value)}
                  />
                </span>
              </Field>
              <Field
                className="kd-letters"
                name={t('item_kind.f.prefix')}
                help={
                  fixed
                    ? t('kinds.prefix.fixed')
                    : k
                      ? t('kinds.prefix.edit')
                      : letters
                        ? t('kinds.prefix.next', { no: `${letters}-${list.next_no}` })
                        : t('kinds.prefix.next_none')
                }
                error={letterError}
              >
                <span
                  className={`cc-input${letterError ? ' is-error' : ''}${fixed ? ' is-disabled' : ''}`}
                >
                  <input
                    aria-label={t('item_kind.f.prefix')}
                    value={spec.prefix}
                    maxLength={4}
                    disabled={fixed}
                    placeholder={t('kinds.prefix.ph')}
                    onChange={(e) => set('prefix', e.target.value.toUpperCase())}
                  />
                </span>
              </Field>
            </div>
            <Field name={t('item_kind.f.hint')} help={t('kinds.hint.help')}>
              <textarea
                className="cc-textarea kd-hint"
                aria-label={t('item_kind.f.hint')}
                value={spec.hint}
                maxLength={KIND_HINT_MAX}
                placeholder={t('kinds.hint.ph')}
                onChange={(e) => set('hint', e.target.value)}
              />
            </Field>
            <div className="col g6">
              <div className="row kd-two">
                {(['create_roles', 'edit_roles'] as const).map((f) => (
                  <Field key={f} className="grow" name={t(`item_kind.f.${f}`)}>
                    <RolesPick
                      field={f}
                      value={spec[f]}
                      was={was[f]}
                      list={list}
                      onChange={(v) => set(f, v)}
                    />
                  </Field>
                ))}
              </div>
              {(['create_roles', 'edit_roles'] as const).map((f) =>
                onlyGone(list, spec[f]) ? <Warn key={f}>{t(`kinds.gone.${f}`)}</Warn> : null,
              )}
              <div className="cc-field-help">{t('kinds.roles.help')}</div>
            </div>
            {k ? (
              <div className="kd-info">
                <Row name={t('kinds.flow')}>{t('kinds.flow.same')}</Row>
                <Row name={t('kinds.used')}>
                  {t('item_kind.used', { used: k.used ?? 0, open: k.open ?? 0 })}
                </Row>
                <Row
                  name={t('kinds.changed')}
                  end={
                    k.changed ? (
                      <button
                        type="button"
                        className="ob-lnk row g4 f12"
                        onClick={() => setView({ at: 'versions' })}
                      >
                        {t('kinds.versions')}
                        <ChevronRightIcon width={11} height={11} />
                      </button>
                    ) : null
                  }
                >
                  {!k.changed
                    ? t('kinds.changed.none')
                    : k.changed.fields.length
                      ? t('kinds.changed.by', {
                          by: k.changed.by,
                          at: shortTime(k.changed.at, t),
                          what: kindFields(t, k.changed.fields),
                        })
                      : t('kinds.added.by', { by: k.changed.by, at: shortTime(k.changed.at, t) })}
                </Row>
              </div>
            ) : null}
          </>
        )}
        {err}
      </div>
    </Dialog>
  );
}

/** 动过哪几个字段 */
const fieldNames = (t: Translate, a: ItemKindSpec, b: ItemKindSpec) => {
  const names = changedFields(a.item_fields, b.item_fields).map((f) => f.name.trim());
  return names.length
    ? names.map((name) => t('ly.quote', { name })).join(t('ob.list_sep'))
    : t('kinds.stale.order');
};

/** 一样东西现在写的是什么；角色写名字 */
function valueText(
  t: Translate,
  list: ItemKindList,
  f: Exclude<ItemKindField, 'item_fields'>,
  s: ItemKindSpec,
): string {
  if (f !== 'create_roles' && f !== 'edit_roles') return s[f];
  if (!s[f].length) return t(ANYONE[f]);
  return s[f]
    .map((id) => list.roles.find((r) => r.id === id)?.name ?? t('item_kind.role_gone'))
    .join(t('ob.list_sep'));
}
const ANYONE = {
  create_roles: 'item_kind.anyone_creates',
  edit_roles: 'item_kind.anyone_edits',
} as const;

const Row = (p: { name: string; end?: ReactNode; children: ReactNode }) => (
  <div>
    <span className="t2 kd-row-name">{p.name}</span>
    <span className="col grow">{p.children}</span>
    {p.end}
  </div>
);
/** 选的角色都删掉了：只剩能管理空间的人 */
const onlyGone = (list: ItemKindList, ids: string[]) =>
  ids.length > 0 && !ids.some((id) => list.roles.some((r) => r.id === id));

/** 谁能建、谁能改：一个都不选是不另外限制 */
function RolesPick(p: {
  field: 'create_roles' | 'edit_roles';
  value: string[];
  /** 原来选着的：角色后来删掉了也列出来，能去掉 */
  was: string[];
  list: ItemKindList;
  onChange: (v: string[]) => void;
}) {
  const t = useT();
  const gone = p.was.filter((id) => !p.list.roles.some((r) => r.id === id));
  const options = [
    ['', t(ANYONE[p.field])],
    ...p.list.roles.map((r) => [r.id, r.name]),
    ...gone.map((id) => [id, t('item_kind.role_gone')]),
  ] as [string, string][];
  return (
    <Pick
      value=""
      many={p.value.length ? p.value : ['']}
      className="cc-select-md"
      label={t(`item_kind.f.${p.field}`)}
      face={
        <span className="cc-sel-val ell">
          {valueText(t, p.list, p.field, { ...EMPTY, [p.field]: p.value })}
        </span>
      }
      options={options}
      onChange={(id) =>
        p.onChange(
          !id ? [] : p.value.includes(id) ? p.value.filter((x) => x !== id) : [...p.value, id],
        )
      }
    />
  );
}

function Versions(p: {
  kind: ItemKind;
  calls: ItemKindCalls;
  busy: boolean;
  error: ReactNode;
  onBack: () => void;
  onClose: () => void;
  onUse: (versionNo: number) => void;
}) {
  const t = useT();
  const { kind, calls } = p;
  const [items, setItems] = useState<ItemKindVersion[] | null>(null);
  const [next, setNext] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const read = useCallback(
    (cursor?: string) =>
      calls.versions(kind.kind, cursor).then(
        (x) => {
          setItems((had) => (cursor ? [...(had ?? []), ...x.items] : x.items));
          setNext(x.next_cursor);
        },
        (e) => setError(errText(e)),
      ),
    [calls, kind.kind],
  );
  useEffect(() => void read(), [read]);
  const whatOf = (v: ItemKindVersion) =>
    v.origin === 'default'
      ? t('kinds.version.default')
      : v.origin === 'revert'
        ? t('kinds.version.revert')
        : v.fields.length
          ? t('kinds.version.edit', { what: kindFields(t, v.fields) })
          : t('kinds.version.first');
  return (
    <Dialog
      width={560}
      title={t('kinds.versions')}
      sub={kind.name}
      onClose={p.onClose}
      footer={
        <>
          <span className="grow" />
          <button type="button" className="cc-btn cc-btn-sec" onClick={p.onBack}>
            {t('kinds.back')}
          </button>
        </>
      }
    >
      <ScrollArea className="kd-versions">
        <div className="kd-info">
          {items?.map((v) => (
            <Row
              key={v.version_no}
              name={t('kinds.version', { n: v.version_no })}
              end={
                v.version_no === kind.version_no ? (
                  <span className="cc-tag cc-tag-n">{t('kinds.version.now')}</span>
                ) : (
                  <button
                    type="button"
                    className="cc-btn cc-btn-xs cc-btn-sec"
                    disabled={p.busy}
                    onClick={() => p.onUse(v.version_no)}
                  >
                    {t('kinds.version.use')}
                  </button>
                )
              }
            >
              <span>{whatOf(v)}</span>
              <span className="f12 t3">
                {v.by} {shortTime(v.at, t)}
              </span>
            </Row>
          ))}
        </div>
        {next ? (
          <button type="button" className="ob-lnk f12" onClick={() => void read(next)}>
            {t('kinds.version.more')}
          </button>
        ) : null}
      </ScrollArea>
      {error ? (
        <div className="wb-err" role="alert">
          {error}
        </div>
      ) : (
        p.error
      )}
    </Dialog>
  );
}
