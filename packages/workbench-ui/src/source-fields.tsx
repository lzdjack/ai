// 自定义字段 of a ticket source (06 §4.8; 01 §10.19; designs PC-连接器-自定义字段, PC-连接器-添加字段,
// PC-自定义字段-各种状态): section 3 of the connector drawer — the platform's fields brought with its
// reports —, the dialog that picks them, and the field conditions of a rule. Adding and removing take
// effect at once (a removal can be undone for ten seconds); what happens to reports no rule takes is
// saved with the drawer's button.
import {
  FIELD_UNMATCHED,
  SOURCE_FIELD_LIMITS,
  type ConnectorRow,
  type FieldCondition,
  type FieldUnmatched,
  type SourceFieldDef,
  type TicketField,
} from '@cloudcraft/core-protocol';
import {
  WarnIcon,
  CheckIcon,
  CloseIcon,
  LockIcon,
  PackageIcon,
  Pick,
  PlusIcon,
  RefreshIcon,
  ScrollArea,
  SearchIcon,
  useT,
} from '@cloudcraft/ui-kit';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { errText, type OnboardingCalls } from './onboarding-parts.tsx';
import { UndoBar } from './oplog.tsx';

type Translate = ReturnType<typeof useT>;

/** 「没填」 is the value with an empty id */
export const valueText = (t: Translate, v: { id: string; text: string }) =>
  v.id === '' ? t('sf.not_filled') : v.text || v.id;
/** 「收银」「会员」 */
const quoted = (t: Translate, names: string[]) => names.map((v) => t('ik.quote', { v })).join('');
const codeOf = (e: unknown) => (e as { code?: string }).code;

/** 支付、订单、会员 等 6 个 */
const optionsText = (t: Translate, f: SourceFieldDef, max: number) => {
  if (!f.options) return t('sf.options.free');
  if (!f.options.length) return t('sf.options.none');
  const names = f.options
    .slice(0, max)
    .map((o) => o.text || o.id)
    .join(t('ik.sep'));
  return f.options.length > max ? t('sf.options.more', { names, n: f.options.length }) : names;
};

/** what a condition can be on */
const usable = (f: TicketField) => !f.missing && f.options !== null;

type FieldsList =
  | { state: 'loading' | 'unsupported' }
  | { state: 'ok'; items: SourceFieldDef[] }
  | { state: 'failed'; error: string };

/** The fields picked on the connector being edited, and what the platform offers. */
export function useSourceFields(p: {
  calls: OnboardingCalls;
  /** absent: not a ticket source being edited, and the hook stays idle */
  connector: ConnectorRow | undefined;
}) {
  const { calls, connector } = p;
  const id = connector?.id;
  const [picked, setPicked] = useState<TicketField[]>(connector?.ticket_fields ?? []);
  const [unmatched, setUnmatched] = useState<FieldUnmatched>(connector?.field_unmatched ?? 'queue');
  const [saved, setSaved] = useState(unmatched);
  const [may, setMay] = useState<boolean | null>(null);
  const [list, setList] = useState<FieldsList>({ state: 'loading' });
  // a change here moves the connector's `rev`: its row is read again, for the drawer's own save
  const latest = useRef<Promise<ConnectorRow | undefined> | null>(null);
  const reread = useCallback(() => {
    latest.current = calls.connectors().then((cs) => cs.find((c) => c.id === id));
    latest.current.catch(() => {}); // whoever needs the row sees the failure
    return latest.current;
  }, [calls, id]);

  // the names and options as the platform has them now; whether a field is gone is the pulls' to say
  const ask = useCallback(async () => {
    if (!id) return;
    setList({ state: 'loading' });
    try {
      const { items } = await calls.sourceFields(id);
      setList({ state: 'ok', items });
      setPicked((fs) =>
        fs.map((f) => {
          const d = items.find((x) => x.key === f.key);
          return d ? { ...d, missing: f.missing } : f;
        }),
      );
      void reread();
    } catch (e) {
      setList(
        codeOf(e) === 'connector.fields_unsupported'
          ? { state: 'unsupported' }
          : { state: 'failed', error: errText(e) },
      );
    }
  }, [calls, id, reread]);
  useEffect(() => {
    if (!id) return;
    calls.mayManageConnectors().then(
      (yes) => {
        setMay(yes);
        if (yes) void ask();
      },
      () => setMay(false),
    );
  }, [calls, id, ask]);

  /** Saves the picked fields; the change's event id is what an undo needs. */
  const put = async (keys: string[], fieldUnmatched = saved) => {
    const r = await calls.saveTicketFields(id!, {
      keys,
      field_unmatched: fieldUnmatched,
      was: { keys: picked.map((f) => f.key), field_unmatched: saved },
    });
    setPicked(r.ticket_fields);
    setSaved(r.field_unmatched);
    void reread();
    return r.event_id;
  };
  /** after an undo: what the connector has now */
  const reload = async () => {
    const c = await reread();
    if (c) setPicked(c.ticket_fields);
  };
  const save = async () => {
    if (id && unmatched !== saved)
      await put(
        picked.map((f) => f.key),
        unmatched,
      );
  };
  /** the connector as it is after the changes made here; undefined: none was made */
  const row = async () => (await latest.current) ?? undefined;
  return { picked, unmatched, setUnmatched, may, list, ask, put, reload, save, row };
}
export type SourceFields = ReturnType<typeof useSourceFields>;

const Note = (p: { children: ReactNode; action?: ReactNode }) => (
  <div className="row g8 f12 sf-warn">
    <WarnIcon width={13} height={13} strokeWidth={2.2} />
    <span className="grow">{p.children}</span>
    {p.action}
  </div>
);
export { Note as FieldNote, Modal as FieldModal };

/** Section 3 of the drawer. */
export function SourceFieldsSection(p: {
  calls: OnboardingCalls;
  connector: ConnectorRow;
  /** the platform's name (Jira) */
  platform: string;
  src: SourceFields;
  /** the projects whose rules, as edited here, have a condition on this field */
  usedBy: (key: string) => string[];
  /** a rule was changed here and not saved yet */
  unsavedRules: boolean;
  /** opens the first rule with a condition on this field */
  onEditRule: (key: string) => void;
  adding: boolean;
  onAdding: (open: boolean) => void;
  /** the plugin market, where a newer version is */
  onMarket?: () => void;
  sectionRef: React.Ref<HTMLDivElement>;
}) {
  const t = useT();
  const { calls, src, platform } = p;
  const { picked, may, list } = src;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [undo, setUndo] = useState<{ eventId: string; name: string } | null>(null);
  const [inUse, setInUse] = useState<{ field: TicketField; text: string; edit: boolean } | null>(
    null,
  );
  const [upgradable, setUpgradable] = useState(false);
  const unsupported = list.state === 'unsupported';
  const locked = may === false;

  useEffect(() => {
    if (!unsupported) return;
    calls.modules().then(
      (ms) =>
        setUpgradable(
          ms.some(
            (m) =>
              m.upgradable &&
              (m.contributes.connectors ?? []).some((c) => c.id === p.connector.plugin_id),
          ),
        ),
      () => {},
    );
  }, [calls, unsupported, p.connector.plugin_id]);

  const remove = async (f: TicketField) => {
    const rules = p.usedBy(f.key);
    if (rules.length) {
      setInUse({
        field: f,
        text: t('sf.inuse.body', { rules: quoted(t, rules), n: rules.length }),
        edit: true,
      });
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const eventId = await src.put(picked.filter((x) => x.key !== f.key).map((x) => x.key));
      setUndo(eventId ? { eventId, name: f.name } : null);
    } catch (e) {
      if (codeOf(e) === 'connector.field_in_use')
        setInUse({
          field: f,
          // the rules as saved: one changed here only counts once it is saved
          text: errText(e) + (p.unsavedRules ? t('sf.inuse.unsaved') : ''),
          edit: false,
        });
      else setError(errText(e));
    } finally {
      setBusy(false);
    }
  };

  const add = (
    <button
      type="button"
      className={`cc-btn cc-btn-xs cc-btn-glass${locked ? ' cc-btn-locked' : ''}`}
      disabled={locked}
      onClick={() => p.onAdding(true)}
    >
      {locked ? (
        <LockIcon width={11} height={11} />
      ) : (
        <PlusIcon width={12} height={12} strokeWidth={2.4} />
      )}
      {t('sf.add')}
    </button>
  );
  const row = (f: TicketField) => (
    <div key={f.key} className="sf-row">
      <span className="w6" title={f.name}>
        {f.name}
      </span>
      <span className="t2">{f.type_label}</span>
      <span className="t3">{optionsText(t, f, 3)}</span>
      {f.missing ? (
        <span className="cc-tag cc-tag-o sf-gone">{t('sf.gone')}</span>
      ) : locked ? (
        <span />
      ) : (
        <button
          type="button"
          className="ob-lnk ik-lnk is-mute sf-rm"
          disabled={busy}
          onClick={() => void remove(f)}
        >
          {t('sf.remove')}
        </button>
      )}
    </div>
  );
  const gone = (f: TicketField) => {
    const rules = p.usedBy(f.key);
    const link = (label: string, onClick: () => void) =>
      locked ? null : (
        <button
          type="button"
          className="ob-lnk ik-lnk is-12 sf-act"
          disabled={busy}
          onClick={onClick}
        >
          {label}
        </button>
      );
    return (
      <Note
        key={f.key}
        action={
          rules.length
            ? link(t('sf.gone.replace'), () => p.onAdding(true))
            : link(t('sf.remove'), () => void remove(f))
        }
      >
        {rules.length
          ? t(src.unmatched === 'skip' ? 'sf.gone.used_skip' : 'sf.gone.used', {
              platform,
              field: f.name,
              rules: quoted(t, rules),
              n: rules.length,
            })
          : t('sf.gone.unused', { platform, field: f.name })}
      </Note>
    );
  };

  return (
    <>
      <div className="ik-sec" ref={p.sectionRef}>
        <div className="ik-sec-h">
          <span style={{ flex: 'none' }}>{t('sf.title')}</span>
          <span className="f11 t3 ell" style={{ fontWeight: 400 }}>
            {t('sf.sub')}
          </span>
          <span className="grow" />
          {unsupported || (!picked.length && !locked) ? null : add}
        </div>
        {unsupported ? (
          <div className="row g8 f13 t2" style={{ lineHeight: 1.6 }}>
            <PackageIcon width={15} height={15} style={{ flex: 'none' }} />
            <span className="grow">{t('sf.unsupported')}</span>
            {upgradable && p.onMarket ? (
              <button type="button" className="ob-lnk ik-lnk is-12 sf-act" onClick={p.onMarket}>
                {t('sf.unsupported.go')}
              </button>
            ) : null}
          </div>
        ) : null}
        {picked.length ? (
          <>
            <div className="sf-table">
              <div className="sf-row is-head">
                <span>{t('sf.c.name')}</span>
                <span>{t('sf.c.type')}</span>
                <span>{t('sf.c.options')}</span>
                <span />
              </div>
              {picked.map(row)}
            </div>
            {picked.filter((f) => f.missing).map(gone)}
            <div className="row g10">
              <span className="f12 t2" style={{ flex: 'none' }}>
                {t('sf.unmatched')}
              </span>
              <Pick
                style={{ width: 226 }}
                value={src.unmatched}
                label={t('sf.unmatched')}
                disabled={locked}
                options={FIELD_UNMATCHED.map((k) => [k, t(`sf.unmatched.${k}`)] as const)}
                onChange={src.setUnmatched}
              />
            </div>
          </>
        ) : unsupported ? null : locked ? (
          <div className="f12 t3">{t('sf.empty.title')}</div>
        ) : (
          <div className="cc-empty cc-empty-dashed sf-empty">
            <span className="f13 w6">{t('sf.empty.title')}</span>
            <span className="f12 t3" style={{ lineHeight: 1.6 }}>
              {t('sf.empty.sub', { platform })}
            </span>
            <button
              type="button"
              className="cc-btn cc-btn-sm cc-btn-pri"
              style={{ marginTop: 4 }}
              onClick={() => p.onAdding(true)}
            >
              <PlusIcon width={12} height={12} strokeWidth={2.4} />
              {t('sf.add')}
            </button>
          </div>
        )}
        {undo ? (
          <div className="sf-undo">
            <UndoBar
              key={undo.eventId}
              calls={calls}
              eventId={undo.eventId}
              pre={t('sf.undo.pre')}
              what={t('ik.quote', { v: undo.name })}
              post={t('sf.undo.post')}
              seconds={10}
              onDone={(undone) => {
                setUndo(null);
                if (undone) void src.reload();
              }}
            />
          </div>
        ) : null}
        {error ? <div className="ob-err">{error}</div> : null}
      </div>
      {locked ? (
        <div className="row g8 f12 t3" style={{ padding: '0 4px' }}>
          <LockIcon width={12} height={12} />
          <span>{t('sf.locked')}</span>
        </div>
      ) : null}
      {p.adding && !locked ? (
        <AddFieldsDialog source={p.connector.name} src={src} onClose={() => p.onAdding(false)} />
      ) : null}
      {inUse ? (
        <Modal
          title={t('sf.inuse.title', { field: inUse.field.name })}
          onClose={() => setInUse(null)}
          className="wb-dlg sf-inuse"
        >
          <div className="f13 t2" style={{ lineHeight: 1.65 }}>
            {inUse.text}
          </div>
          <div className="row g10">
            <span className="grow" />
            <button type="button" className="cc-btn cc-btn-sec" onClick={() => setInUse(null)}>
              {t('sf.inuse.ok')}
            </button>
            {inUse.edit ? (
              <button
                type="button"
                className="cc-btn cc-btn-pri"
                onClick={() => {
                  p.onEditRule(inUse.field.key);
                  setInUse(null);
                }}
              >
                {t('sf.inuse.go')}
              </button>
            ) : null}
          </div>
        </Modal>
      ) : null}
    </>
  );
}

/** Over the drawer, on the page body: inside the drawer it would be laid out in and clipped by it. */
function Modal(p: {
  title: string;
  sub?: string;
  className: string;
  onClose: () => void;
  children: ReactNode;
}) {
  const t = useT();
  return createPortal(
    <>
      <div className="cc-scrim" style={{ zIndex: 'var(--z-dialog)' }} onClick={p.onClose} />
      <div
        className={`cc-dialog ${p.className}`}
        role="dialog"
        aria-modal="true"
        aria-label={p.title}
      >
        <div className="row g10 sf-dlg-hd">
          <div className="col grow" style={{ minWidth: 0 }}>
            <span className="w7 sf-dlg-t">{p.title}</span>
            {p.sub ? <span className="f12 t3 ell">{p.sub}</span> : null}
          </div>
          <button type="button" className="cc-close" aria-label={t('ob.close')} onClick={p.onClose}>
            <CloseIcon />
          </button>
        </div>
        {p.children}
      </div>
    </>,
    document.body,
  );
}

/** 添加字段: what the platform has now, by name; those already added are greyed out. */
function AddFieldsDialog(p: { source: string; src: SourceFields; onClose: () => void }) {
  const t = useT();
  const { src } = p;
  const { list, picked } = src;
  const [q, setQ] = useState('');
  const [on, setOn] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const items = list.state === 'ok' ? list.items : [];
  const shown = items.filter((f) => f.name.toLowerCase().includes(q.trim().toLowerCase()));
  const room = SOURCE_FIELD_LIMITS.fields - picked.length;
  const add = async () => {
    setBusy(true);
    setError(null);
    try {
      await src.put([...picked.map((f) => f.key), ...on]);
      p.onClose();
    } catch (e) {
      setError(errText(e));
      setBusy(false);
    }
  };
  const row = (f: SourceFieldDef) => {
    const had = picked.some((x) => x.key === f.key);
    const chosen = on.includes(f.key);
    return (
      <button
        key={f.key}
        type="button"
        role="checkbox"
        aria-checked={had || chosen}
        disabled={had || (!chosen && on.length >= room)}
        className={`sf-pick${chosen ? ' is-on' : ''}${had ? ' is-off' : ''}`}
        onClick={() => setOn(chosen ? on.filter((k) => k !== f.key) : [...on, f.key])}
      >
        <span className={`cc-checkbox${had || chosen ? ' is-checked' : ''}`}>
          {had || chosen ? <CheckIcon width={11} height={11} strokeWidth={3} /> : null}
        </span>
        <span className="f13 w6 ell" title={f.name}>
          {f.name}
        </span>
        <span className="f12 t2 ell">{f.type_label}</span>
        <span className="f12 t3 ell">{had ? t('sf.dlg.had') : optionsText(t, f, 12)}</span>
      </button>
    );
  };
  return (
    <Modal
      title={t('sf.add')}
      sub={t('sf.dlg.sub', { source: p.source })}
      className="cc-dialog-lg sf-dlg"
      onClose={p.onClose}
    >
      {list.state === 'loading' ? (
        <div className="sf-dlg-bd">
          <div className="sf-card">
            <div className="row g8" style={{ marginBottom: 12 }}>
              <span className="cc-spinner cc-spinner-sm" />
              <span className="f13 w6">{t('sf.dlg.loading', { source: p.source })}</span>
            </div>
            <div className="col g10">
              {[82, 64, 74].map((w) => (
                <div key={w} className="cc-skeleton" style={{ height: 14, width: `${w}%` }} />
              ))}
            </div>
          </div>
        </div>
      ) : list.state === 'ok' ? (
        <div className="sf-dlg-bd">
          <label className="cc-search">
            <SearchIcon width={14} height={14} />
            <input
              value={q}
              placeholder={t('sf.dlg.search')}
              onChange={(e) => setQ(e.target.value)}
            />
            <span className="f12 t3">{t('sf.dlg.total', { n: items.length })}</span>
          </label>
          <ScrollArea className="sf-list">
            <div className="col g2">
              {shown.length ? (
                shown.map(row)
              ) : (
                <div className="f12 t3 ik-pop-note">{t('sf.dlg.nothing')}</div>
              )}
            </div>
          </ScrollArea>
          <div className="f12 t3" style={{ lineHeight: 1.6 }}>
            {t('sf.dlg.note')}
          </div>
          {error ? <div className="ob-err">{error}</div> : null}
        </div>
      ) : (
        <div className="sf-dlg-bd">
          <div className="sf-card">
            <div className="f13 w6" style={{ color: 'var(--ink-red)' }}>
              {t('sf.dlg.failed')}
            </div>
            <div className="f12 t2" style={{ margin: '5px 0 10px', lineHeight: 1.6 }}>
              {list.state === 'failed' ? list.error : t('sf.unsupported')}
              <br />
              {t('sf.dlg.failed.note')}
            </div>
            <button
              type="button"
              className="cc-btn cc-btn-xs cc-btn-sec"
              onClick={() => void src.ask()}
            >
              <RefreshIcon width={12} height={12} strokeWidth={2.2} />
              {t('sf.dlg.retry')}
            </button>
          </div>
        </div>
      )}
      <div className="cc-drawer-ft">
        <span className="f12 t2">
          {list.state !== 'ok'
            ? null
            : picked.length
              ? t('sf.dlg.count.more', { n: on.length, max: room })
              : t('sf.dlg.count', { n: on.length, max: room })}
        </span>
        <span className="grow" />
        <button type="button" className="cc-btn cc-btn-sec" onClick={p.onClose}>
          {t('ob.cancel')}
        </button>
        <button
          type="button"
          className="cc-btn cc-btn-pri"
          disabled={!on.length || busy}
          onClick={() => void add()}
        >
          {on.length ? t('sf.dlg.add', { n: on.length }) : t('sf.add')}
        </button>
      </div>
    </Modal>
  );
}

/** 字段条件 of one rule: one line a condition, all of them have to hold. */
export function FieldConditions(p: {
  project: string;
  picked: TicketField[];
  value: FieldCondition[];
  onChange: (v: FieldCondition[]) => void;
  /** no field yet: to section 3 */
  onAddField: () => void;
}) {
  const t = useT();
  const { picked, value } = p;
  const [open, setOpen] = useState<string | null>(null);
  useEffect(() => {
    if (!open) return;
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(null);
    window.addEventListener('keydown', esc);
    return () => window.removeEventListener('keydown', esc);
  }, [open]);
  const fieldOf = (key: string) => picked.find((f) => f.key === key);
  const free = picked.filter((f) => usable(f) && !value.some((c) => c.key === f.key));
  const set = (i: number, c: FieldCondition) => p.onChange(value.map((x, j) => (j === i ? c : x)));

  const line = (c: FieldCondition, i: number) => {
    const f = fieldOf(c.key);
    const lost = !f || !usable(f);
    const options = [...(f?.options ?? []), { id: '', text: '' }];
    const toggle = (o: { id: string; text: string }) =>
      set(i, {
        ...c,
        values: c.values.some((v) => v.id === o.id)
          ? c.values.filter((v) => v.id !== o.id)
          : [...c.values, { id: o.id, text: o.text }],
      });
    return (
      <div key={c.key} className="row g8">
        <Pick
          className=""
          style={{ width: 150, flex: 'none' }}
          value={c.key}
          label={t('sf.cond')}
          options={[...(f ? [f] : []), ...free].map((x) => [x.key, x.name] as const)}
          onChange={(key) => set(i, { key, values: [] })}
        />
        <span className="f12 t3" style={{ flex: 'none' }}>
          {t('sf.cond.in')}
        </span>
        <div className="ik-mtags is-wrap grow">
          {c.values.map((v) => (
            <span key={v.id} className="ik-mchip">
              {valueText(t, f?.options?.find((o) => o.id === v.id) ?? v)}
              <button type="button" aria-label={t('ob.close')} onClick={() => toggle(v)}>
                <CloseIcon width={10} height={10} />
              </button>
            </span>
          ))}
          {lost ? <span className="cc-tag cc-tag-o">{t('sf.gone')}</span> : null}
          <span className="grow" />
          {lost ? null : (
            <span style={{ position: 'relative', flex: 'none' }}>
              <button
                type="button"
                className="ob-lnk ik-lnk"
                aria-expanded={open === c.key}
                onClick={() => setOpen(open === c.key ? null : c.key)}
              >
                {t('sf.cond.option')}
              </button>
              {open === c.key ? (
                <>
                  <div className="ik-popscrim" onClick={() => setOpen(null)} />
                  <div className="cc-menu ik-pop sf-opts" style={{ right: 0 }}>
                    {options.map((o) => {
                      const on = c.values.some((v) => v.id === o.id);
                      return (
                        <button
                          key={o.id}
                          type="button"
                          role="checkbox"
                          aria-checked={on}
                          className="cc-menu-item"
                          onClick={() => toggle(o)}
                        >
                          <span className={`cc-checkbox${on ? ' is-checked' : ''}`}>
                            {on ? <CheckIcon width={11} height={11} strokeWidth={3} /> : null}
                          </span>
                          <span className="cc-mi-main">{valueText(t, o)}</span>
                        </button>
                      );
                    })}
                  </div>
                </>
              ) : null}
            </span>
          )}
        </div>
        <button
          type="button"
          className="cc-close"
          aria-label={t('sf.cond.del')}
          onClick={() => p.onChange(value.filter((_, j) => j !== i))}
        >
          <CloseIcon width={13} height={13} />
        </button>
      </div>
    );
  };

  return (
    <div>
      <div className="ik-flab">
        {t('sf.cond')}
        <span>{t('sf.cond.sub', { project: p.project })}</span>
      </div>
      {value.length ? <div className="col g8">{value.map(line)}</div> : null}
      <div className="row g8" style={value.length ? { marginTop: 8 } : undefined}>
        {!picked.length ? (
          <button type="button" className="ob-lnk ik-lnk" onClick={p.onAddField}>
            {t('sf.cond.no_field')}
          </button>
        ) : free.length ? (
          <button
            type="button"
            className="ob-lnk ik-lnk"
            onClick={() => {
              p.onChange([...value, { key: free[0]!.key, values: [] }]);
              setOpen(free[0]!.key);
            }}
          >
            {t(value.length ? 'sf.cond.more' : 'sf.cond.add')}
          </button>
        ) : value.length ? null : (
          <span className="f11 t3">{t('sf.cond.no_options')}</span>
        )}
      </div>
    </div>
  );
}
