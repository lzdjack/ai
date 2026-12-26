// 设置 → 项目 → 服务器日志 (docs/06 §16.23.1; 01 §10.25; designs PC-设置-项目-服务器日志, -加一份, -各种状态):
// the logs the AI may look in while it fixes a ticket. A log is off until it is switched on here; the
// folders a computer lets be read are changed on that computer alone.
import type {
  DeleteResult,
  EnvironmentRow,
  LogCheck,
  LogLookup,
  LogLookupList,
  LogRunner,
  LogSettings,
  LogSourceList,
  LogSourceRow,
} from '@cloudcraft/core-protocol';
import {
  AlertIcon,
  CheckIcon,
  ChevronDownIcon,
  CloseIcon,
  LockIcon,
  TerminalIcon,
  useT,
} from '@cloudcraft/ui-kit';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import {
  NEW_LOG,
  changesOf,
  commandFor,
  draftOf,
  locationOf,
  sameLocation,
  type ListDraft,
  type LogDraft,
} from './log-draft.ts';
import { dayWord, foundShort, hourMinute, lastLookText, logTime } from './log-map.ts';
import { Drawer } from './onboarding-drawers.tsx';
import { errText } from './onboarding-parts.tsx';
import { UndoBar } from './oplog.tsx';
import type { SettingsCalls } from './release-config.tsx';

const NAME = /^[A-Za-z0-9_.-]{1,40}$/;
const FIXED = ['secret', 'phone', 'id_no', 'email'] as const;
const PREVIEW = 3;

interface Failure {
  code?: string;
  data?: { rev?: number; by_name?: string };
}
/** someone else saved in between: who, and the version to save over */
interface Conflict {
  by: string;
  rev: number;
}
const conflictOf = (e: unknown): Conflict | null => {
  const f = e as Failure;
  return f.code === 'log_source.changed' && typeof f.data?.rev === 'number'
    ? { by: f.data.by_name ?? '', rev: f.data.rev }
    : null;
};

function Note({ children, tone }: { children: ReactNode; tone?: 'blue' }) {
  return (
    <div className={`lg-note${tone ? ` is-${tone}` : ''}`}>
      <AlertIcon width={13} height={13} strokeWidth={2.2} />
      <span className="grow">{children}</span>
    </div>
  );
}

function Section(p: { title: string; sub?: string; act?: ReactNode; children: ReactNode }) {
  return (
    <div className="ob-tsec">
      <div className="ob-tsec-h">
        <span>{p.title}</span>
        <em className="set-em grow">{p.sub}</em>
        {p.act}
      </div>
      {p.children}
    </div>
  );
}

/** 王敏刚刚改过这里的设置，你的还没保存 */
function Changed(p: { by: string; busy: boolean; onTheirs: () => void; onMine: () => void }) {
  const t = useT();
  return (
    <div className="col g8">
      <Note>{t('logs.changed', { name: p.by || t('logs.someone') })}</Note>
      <div className="row g8" style={{ justifyContent: 'flex-end' }}>
        <button
          type="button"
          className="cc-btn cc-btn-sm cc-btn-sec"
          disabled={p.busy}
          onClick={p.onTheirs}
        >
          {t('logs.changed.theirs')}
        </button>
        <button
          type="button"
          className="cc-btn cc-btn-sm cc-btn-sec"
          disabled={p.busy}
          onClick={p.onMine}
        >
          {t('logs.changed.mine')}
        </button>
      </div>
    </div>
  );
}

const LogsIcon = () => (
  <span className="set-dic is-logs">
    <TerminalIcon width={17} height={17} />
  </span>
);
const Title = ({ children }: { children: ReactNode }) => (
  <span style={{ fontSize: 17, fontWeight: 800 }}>{children}</span>
);

export function ServerLogsDrawer(p: {
  calls: SettingsCalls;
  projectId: string;
  projectName: string;
  environments: EnvironmentRow[];
  /** what the page read already; read again as the drawer opens: a computer comes and goes */
  data: LogSourceList | null;
  onData: (d: LogSourceList) => void;
  onClose: () => void;
  onMarket?: (() => void) | undefined;
}) {
  const t = useT();
  const { calls, projectId, onData, data } = p;
  const [failed, setFailed] = useState(false);
  /** the log being added (null) or changed */
  const [form, setForm] = useState<{ row: LogSourceRow | null } | null>(null);
  const [draft, setDraft] = useState<ListDraft>({ on: {} });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [conflict, setConflict] = useState<Conflict | null>(null);
  const [undo, setUndo] = useState<{ eventId: string; label: string } | null>(null);
  const [recent, setRecent] = useState<LogLookupList | null>(null);
  const [all, setAll] = useState(false);

  const load = useCallback(async () => {
    setFailed(false);
    try {
      onData(await calls.logSources(projectId));
    } catch {
      setFailed(true);
    }
  }, [calls, projectId, onData]);
  useEffect(() => void load(), [load]);
  const canManage = !!data?.can_manage;
  useEffect(() => {
    if (!canManage) return;
    calls.logLookups(projectId).then(setRecent, () => setRecent(null));
  }, [calls, projectId, canManage]);

  if (form && data)
    return (
      <LogForm
        calls={calls}
        projectId={projectId}
        projectName={p.projectName}
        environments={p.environments}
        data={data}
        row={form.row}
        onClose={p.onClose}
        onBack={() => setForm(null)}
        onSaved={(d) => {
          onData(d);
          setForm(null);
        }}
        onTheirs={async () => {
          await load();
          setForm(null);
        }}
        onRemoved={(row, r) => {
          setForm(null);
          setUndo({
            eventId: r.event_id,
            label: t('logs.removed.what', { name: row.name, env: row.environment_name }),
          });
          void load();
        }}
        onMarket={p.onMarket}
      />
    );

  const save = async (rev: number) => {
    if (!data) return;
    setBusy(true);
    setError('');
    try {
      onData(await calls.saveLogSettings(projectId, changesOf(data, draft, rev)));
      p.onClose();
    } catch (e) {
      const c = conflictOf(e);
      setConflict(c);
      if (!c) setError(errText(e));
      setBusy(false);
    }
  };
  const settings = { ...data?.settings, ...draft.settings } as LogSettings;
  const set = (x: Partial<LogSettings>) =>
    setDraft((d) => ({ ...d, settings: { ...d.settings, ...x } }));
  const onOf = (r: LogSourceRow) => draft.on[r.id] ?? r.enabled;
  const dirty = !!data && (!!draft.settings || data.items.some((r) => onOf(r) !== r.enabled));
  const add = (kind: 'sec' | 'pri') => (
    <button
      type="button"
      className={`cc-btn cc-btn-sm cc-btn-${kind}`}
      onClick={() => setForm({ row: null })}
    >
      {t('logs.add')}
    </button>
  );
  const waits = data?.items.some((r) => r.enabled && !r.place.online);
  const newProd = data?.items.some(
    (r) => r.env_tier === 'production' && onOf(r) && !r.enabled && canManage,
  );
  const list = recent ? (all ? recent.items : recent.items.slice(0, PREVIEW)) : [];

  return (
    <Drawer
      width={620}
      gap={10}
      icon={<LogsIcon />}
      title={
        <div className="row g8">
          <Title>{t('logs.title')}</Title>
          <span className="cc-tag cc-tag-n">{t('set.optional')}</span>
        </div>
      }
      sub={<span className="ell">{t('logs.sub', { name: p.projectName })}</span>}
      onClose={p.onClose}
      footer={
        <>
          <span className="f12 t3 grow" style={{ lineHeight: 1.5 }}>
            {error ? <span className="lg-red">{error}</span> : t('logs.foot')}
          </span>
          <button type="button" className="cc-btn cc-btn-lg cc-btn-sec" onClick={p.onClose}>
            {t(canManage ? 'ob.cancel' : 'ob.close')}
          </button>
          {canManage ? (
            <button
              type="button"
              className="cc-btn cc-btn-lg cc-btn-pri"
              disabled={busy || !dirty || !!conflict}
              onClick={() => void save(data!.rev)}
            >
              <CheckIcon width={14} height={14} strokeWidth={2.6} />
              {t(busy ? 'rc.saving' : 'rc.save')}
            </button>
          ) : null}
        </>
      }
    >
      {failed ? (
        <div className="col g8">
          <Note>{t('logs.load_failed')}</Note>
          <div className="row" style={{ justifyContent: 'flex-end' }}>
            <button
              type="button"
              className="cc-btn cc-btn-sm cc-btn-sec"
              onClick={() => void load()}
            >
              {t('logs.again')}
            </button>
          </div>
        </div>
      ) : null}
      {!data && !failed ? (
        <div className="row" style={{ justifyContent: 'center', padding: 24 }}>
          <span className="cc-spinner" />
        </div>
      ) : null}
      {conflict ? (
        <Changed
          by={conflict.by}
          busy={busy}
          onTheirs={() => {
            setConflict(null);
            setDraft({ on: {} });
            void load();
          }}
          onMine={() => {
            setConflict(null);
            void save(conflict.rev);
          }}
        />
      ) : null}
      {undo ? (
        <div className="col g8 lg-undo">
          <UndoBar
            key={undo.eventId}
            calls={calls}
            eventId={undo.eventId}
            pre=""
            what={undo.label}
            post={t('logs.removed.post')}
            onDone={(undone) => {
              setUndo(null);
              if (undone) void load();
            }}
          />
          <div className="lg-small">{t('logs.removed.note')}</div>
        </div>
      ) : null}
      {data && !data.items.length ? (
        <div className="ob-tsec">
          <div className="col g8 lg-empty">
            <span className="set-dic is-logs is-lg">
              <TerminalIcon width={18} height={18} />
            </span>
            <span className="f14 w7">{t('logs.none_yet')}</span>
            <span className="f12 t3" style={{ lineHeight: 1.6 }}>
              {t('logs.none_yet.sub')}
            </span>
            {canManage ? add('pri') : null}
          </div>
          {canManage ? null : <Managers names={data.managers} />}
        </div>
      ) : null}
      {data?.items.length ? (
        <Section
          title={t('logs.which')}
          sub={t('logs.which.sub')}
          act={canManage ? add('sec') : null}
        >
          {data.items.map((r) => (
            <SourceRow
              key={r.id}
              r={r}
              on={onOf(r)}
              unfinished={
                !!recent?.items.some(
                  (x) => x.at === r.last_lookup?.at && x.source_name === r.name && x.truncated,
                )
              }
              canManage={canManage}
              onEdit={() => setForm({ row: r })}
              onSwitch={(v) => setDraft((d) => ({ ...d, on: { ...d.on, [r.id]: v } }))}
            />
          ))}
          {newProd ? <Note>{t('logs.prod_note')}</Note> : null}
          {waits ? <div className="lg-small">{t('logs.offline_note')}</div> : null}
          {canManage ? null : <Managers names={data.managers} />}
        </Section>
      ) : null}
      {data && canManage ? (
        <Section title={t('logs.raw')} sub={t('logs.raw.sub')}>
          <div className="row g10">
            <div className="cc-seg" style={{ flex: 'none' }}>
              {(['managers', 'ticket_viewers'] as const).map((v) => (
                <button
                  key={v}
                  type="button"
                  className={settings.raw_viewers === v ? 'on' : undefined}
                  onClick={() => set({ raw_viewers: v })}
                >
                  {t(`logs.raw.${v}`)}
                </button>
              ))}
            </div>
            <span className="f12 t3">{t('logs.raw.hint')}</span>
          </div>
        </Section>
      ) : null}
      {data && canManage ? (
        <Section title={t('logs.mask')} sub={t('logs.mask.sub')}>
          <div className="row g6" style={{ flexWrap: 'wrap' }}>
            {FIXED.map((k) => (
              <span key={k} className="lg-chip">
                {t(`logs.mask.${k}`)}
              </span>
            ))}
            {settings.mask_fields.map((f) => (
              <span key={f} className="lg-chip">
                <span className="mono">{f}</span>
                <button
                  type="button"
                  className="lg-x"
                  aria-label={t('logs.mask.remove', { name: f })}
                  onClick={() => set({ mask_fields: settings.mask_fields.filter((x) => x !== f) })}
                >
                  <CloseIcon width={11} height={11} strokeWidth={2.4} />
                </button>
              </span>
            ))}
            {settings.mask_fields.length < 30 ? (
              <AddField
                onAdd={(f) =>
                  settings.mask_fields.includes(f)
                    ? undefined
                    : set({ mask_fields: [...settings.mask_fields, f] })
                }
              />
            ) : null}
          </div>
        </Section>
      ) : null}
      {data && canManage && recent?.items.length ? (
        <Section
          title={t('logs.recent')}
          sub={t('logs.recent.sub', { n: data.recent_lookups })}
          act={
            !all && (recent.items.length > PREVIEW || recent.has_more) ? (
              <button type="button" className="ob-lnk lg-lnk" onClick={() => setAll(true)}>
                {t('logs.recent.all')}
              </button>
            ) : null
          }
        >
          <div>
            {list.map((x) => (
              <Asked key={x.id} x={x} />
            ))}
          </div>
          {all && recent.has_more ? (
            <button
              type="button"
              className="ob-lnk lg-lnk"
              style={{ alignSelf: 'flex-start' }}
              onClick={() =>
                void calls.logLookups(projectId, recent.next_cursor ?? undefined).then(
                  (n) => setRecent({ ...n, items: [...recent.items, ...n.items] }),
                  (e: unknown) => setError(errText(e)),
                )
              }
            >
              {t('logs.recent.more')}
            </button>
          ) : null}
        </Section>
      ) : null}
    </Drawer>
  );
}

function Managers({ names }: { names: string[] }) {
  const t = useT();
  return (
    <div className="lg-small">
      {names.length ? t('logs.ask', { names: names.join(t('ob.list_sep')) }) : t('er.view_only')}
    </div>
  );
}

function SourceRow(p: {
  r: LogSourceRow;
  on: boolean;
  /** its last look did not read all of it */
  unfinished: boolean;
  canManage: boolean;
  onEdit: () => void;
  onSwitch: (on: boolean) => void;
}) {
  const t = useT();
  const { r, on } = p;
  const [text, warn] =
    on !== r.enabled
      ? [t(on ? 'logs.st.turned_on' : 'logs.st.turned_off'), false]
      : !r.enabled
        ? [t('logs.st.off'), false]
        : !r.place.online
          ? [t(`logs.st.offline.${r.kind}`), true]
          : r.last_lookup
            ? [lastLookText(r.last_lookup, r.place.name, p.unfinished, t), false]
            : [t('logs.st.never'), false];
  return (
    <div className="lg-src">
      <div className="lg-src-text grow">
        <div className="row g6">
          <span className="f13 w7 ell">{r.name}</span>
          <span className={`cc-tag ${r.env_tier === 'production' ? 'cc-tag-o' : 'cc-tag-n'}`}>
            {r.environment_name}
          </span>
        </div>
        <span className="f12 t3 ell">
          {r.kind === 'files'
            ? t('logs.where.files', { name: r.place.name, n: r.place.paths })
            : t('logs.where.service', { name: r.place.name })}
        </span>
        <span className={`f12${warn ? ' lg-orange' : ' t3'}`}>{text}</span>
      </div>
      <span className="row g12 lg-src-act">
        {p.canManage ? (
          <button type="button" className="ob-lnk lg-lnk" onClick={p.onEdit}>
            {t('logs.edit')}
          </button>
        ) : null}
        <button
          type="button"
          role="switch"
          aria-checked={on}
          aria-label={`${r.name} ${r.environment_name}`}
          disabled={!p.canManage}
          className={`cc-switch${on ? ' on' : ''}`}
          onClick={() => p.onSwitch(!on)}
        />
      </span>
    </div>
  );
}

function Asked({ x }: { x: LogLookup }) {
  const t = useT();
  const at = new Date(x.at);
  const today = at.toDateString() === new Date().toDateString();
  return (
    <div className="row g8 f12 lg-asked">
      <span className="t3" title={logTime(x.at, t)}>
        {today ? hourMinute(at) : dayWord(at, t)}
      </span>
      <span className="mono ell" title={x.ticket_no}>
        {x.ticket_no}
      </span>
      <span className="t3 ell" title={x.environment_name}>
        {x.environment_name}
      </span>
      <span className="grow ell mono" title={x.query}>
        {x.query}
      </span>
      <span className={x.outcome === 'found' ? 't2' : 't3'}>{foundShort(x, t)}</span>
    </div>
  );
}

function AddField({ onAdd }: { onAdd: (name: string) => void }) {
  const t = useT();
  const [text, setText] = useState<string | null>(null);
  const done = (keep: boolean) => {
    const v = text?.trim() ?? '';
    if (v && NAME.test(v)) onAdd(v);
    setText(keep && v && !NAME.test(v) ? text : null);
  };
  if (text === null)
    return (
      <button
        type="button"
        className="ob-lnk lg-lnk"
        style={{ padding: '0 4px' }}
        onClick={() => setText('')}
      >
        {t('logs.mask.add')}
      </button>
    );
  const bad = !!text.trim() && !NAME.test(text.trim());
  return (
    <>
      <span className={`lg-chip${bad ? ' is-bad' : ''}`}>
        <input
          autoFocus
          value={text}
          aria-label={t('logs.mask.add')}
          onChange={(e) => setText(e.target.value)}
          onBlur={() => done(false)}
          onKeyDown={(e) => {
            if (e.key === 'Escape') setText(null);
            if (e.key === 'Enter' && !e.nativeEvent.isComposing) done(true);
          }}
        />
      </span>
      {bad ? <span className="f12 lg-red">{t('logs.mask.bad')}</span> : null}
    </>
  );
}

// ---------- 加一份日志, 改 ----------

type Tried = 'running' | { at: string; r: LogCheck } | { error: string } | null;

function LogForm(p: {
  calls: SettingsCalls;
  projectId: string;
  projectName: string;
  environments: EnvironmentRow[];
  data: LogSourceList;
  row: LogSourceRow | null;
  onClose: () => void;
  onBack: () => void;
  onSaved: (d: LogSourceList) => void;
  /** what someone else saved is taken: this form's own is dropped */
  onTheirs: () => Promise<void>;
  onRemoved: (row: LogSourceRow, r: DeleteResult) => void;
  onMarket?: (() => void) | undefined;
}) {
  const t = useT();
  const { calls, projectId, data, row } = p;
  const [f, setF] = useState<LogDraft>(() =>
    row
      ? draftOf(row)
      : {
          ...NEW_LOG,
          runner_id: (data.runners.find((r) => r.online) ?? data.runners[0])?.id ?? '',
          module_id: data.services[0]?.module_id ?? '',
          environment_id:
            (p.environments.find((e) => e.env_tier !== 'production') ?? p.environments[0])?.id ??
            '',
        },
  );
  const [tried, setTried] = useState<Tried>(null);
  const [how, setHow] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [conflict, setConflict] = useState<{ c: Conflict; again: (rev: number) => void } | null>(
    null,
  );
  /** an answer to a place that is no longer the one filled in is not used */
  const asked = useRef(0);
  const place = (x: Partial<LogDraft>) => {
    asked.current++;
    setTried(null);
    setF((s) => ({ ...s, ...x }));
  };
  const location = locationOf(f);
  const moved = !row?.location || !location || !sameLocation(location, row.location);
  const runner = data.runners.find((r) => r.id === f.runner_id);
  const r = tried && typeof tried === 'object' && 'r' in tried ? tried.r : null;
  const ready =
    !!f.name.trim() && !!f.environment_id && !!location && (moved ? !!r?.checked : true);

  const attempt = async () => {
    if (!location) return;
    const n = ++asked.current;
    setTried('running');
    setError('');
    let got: Tried;
    try {
      got = {
        at: new Date().toISOString(),
        r: await calls.checkLogSource(projectId, { location, timezone: row?.timezone ?? null }),
      };
    } catch (e) {
      got = { error: errText(e) };
    }
    if (n === asked.current) setTried(got);
  };
  /** saves or removes; someone else's change in between is answered here */
  const run = async (what: (rev: number) => Promise<void>, rev: number) => {
    setBusy(true);
    setError('');
    setConflict(null);
    try {
      await what(rev);
    } catch (e) {
      const c = conflictOf(e);
      if (c) setConflict({ c, again: (to) => void run(what, to) });
      else setError(errText(e));
      setBusy(false);
    }
  };
  const save = async (rev: number) => {
    if (!location) return;
    const named = { name: f.name.trim(), environment_id: f.environment_id };
    p.onSaved(
      row
        ? await calls.updateLogSource(projectId, row.id, {
            rev,
            ...named,
            ...(moved ? { location, checked: r!.checked! } : {}),
          })
        : await calls.addLogSource(projectId, {
            ...named,
            location,
            timezone: null,
            checked: r!.checked!,
          }),
    );
  };
  const remove = async (rev: number) =>
    p.onRemoved(row!, await calls.deleteLogSource(projectId, row!.id, rev));

  const fld = (label: string, width: number, body: ReactNode) => (
    <div className="row g8" style={{ minWidth: 0 }}>
      <span className="f12 t2 w6" style={{ width, flex: 'none' }}>
        {label}
      </span>
      {body}
    </div>
  );
  const select = (
    label: string,
    value: string,
    onChange: (v: string) => void,
    opts: { id: string; name: string }[],
  ) => (
    <label className="ob-dinp is-md ob-dsel" style={{ flex: 1 }}>
      <select
        className="cc-select"
        aria-label={label}
        value={value}
        onChange={(e) => onChange(e.target.value)}
      >
        {opts.some((o) => o.id === value) ? null : <option value={value}>{t('logs.pick')}</option>}
        {opts.map((o) => (
          <option key={o.id} value={o.id}>
            {o.name}
          </option>
        ))}
      </select>
      <ChevronDownIcon />
    </label>
  );
  const input = (label: string, value: string, onChange: (v: string) => void, mono = false) => (
    <label className="ob-dinp is-md" style={{ flex: 1 }}>
      <input
        className={mono ? 'mono' : undefined}
        aria-label={label}
        spellCheck={false}
        value={value}
        onChange={(e) => onChange(e.target.value)}
      />
    </label>
  );
  const button = (label: string, onClick: () => void, off = false, kind = 'sec') => (
    <button
      type="button"
      className={`cc-btn cc-btn-sm cc-btn-${kind}`}
      disabled={off}
      onClick={onClick}
    >
      {label}
    </button>
  );
  const where =
    f.kind === 'files'
      ? (runner?.name ?? '')
      : (data.services.find((s) => s.module_id === f.module_id)?.name ?? '');

  return (
    <Drawer
      width={620}
      gap={10}
      icon={<LogsIcon />}
      title={<Title>{row ? t('logs.edit.title', { name: row.name }) : t('logs.add')}</Title>}
      sub={
        <span className="ell">
          {t(row ? 'logs.edit.sub' : 'logs.add.sub', {
            name: p.projectName,
            env: row?.environment_name ?? '',
          })}
        </span>
      }
      onClose={p.onClose}
      footer={
        <>
          {row ? (
            <button
              type="button"
              className="cc-btn cc-btn-lg cc-btn-ghost lg-red"
              disabled={busy}
              onClick={() => void run(remove, row.rev)}
            >
              {t('logs.remove')}
            </button>
          ) : null}
          <span className="f12 t3 grow" style={{ lineHeight: 1.5 }}>
            {error ? (
              <span className="lg-red">{error}</span>
            ) : (
              t(row ? 'logs.edit.foot' : 'logs.add.foot')
            )}
          </span>
          <button type="button" className="cc-btn cc-btn-lg cc-btn-sec" onClick={p.onBack}>
            {t('ob.cancel')}
          </button>
          <button
            type="button"
            className="cc-btn cc-btn-lg cc-btn-pri"
            disabled={!ready || busy || !!conflict || tried === 'running'}
            onClick={() => void run(save, row?.rev ?? 0)}
          >
            <CheckIcon width={14} height={14} strokeWidth={2.6} />
            {t(busy ? 'rc.saving' : row ? 'rc.save' : 'logs.add.ok')}
          </button>
        </>
      }
    >
      {conflict ? (
        <Changed
          by={conflict.c.by}
          busy={busy}
          onTheirs={() => void p.onTheirs()}
          onMine={() => conflict.again(conflict.c.rev)}
        />
      ) : null}
      <Section title={t('logs.from')}>
        <div className="row g10" role="radiogroup" style={{ alignItems: 'stretch' }}>
          {(['files', 'service'] as const).map((k) => (
            <button
              key={k}
              type="button"
              role="radio"
              aria-checked={f.kind === k}
              className={`lg-pick${f.kind === k ? ' is-on' : ''}`}
              onClick={() => (f.kind === k ? undefined : place({ kind: k }))}
            >
              <span className={`cc-radio${f.kind === k ? ' is-checked' : ''}`} aria-hidden />
              <span className="lg-src-text grow">
                <span className="f13 w7">{t(`logs.from.${k}`)}</span>
                <span className="f12 t3" style={{ lineHeight: 1.45 }}>
                  {t(`logs.from.${k}.sub`)}
                </span>
              </span>
            </button>
          ))}
        </div>
      </Section>
      {f.kind === 'files' ? (
        <>
          <Section title={t('logs.computer')}>
            {data.runners.length ? (
              fld(
                t('logs.runner'),
                76,
                <>
                  {select(
                    t('logs.runner'),
                    f.runner_id,
                    (v) => place({ runner_id: v }),
                    data.runners,
                  )}
                  {runner ? (
                    <span
                      className={`lg-tone w6 is-${runner.online ? 'green' : 'orange'}`}
                      style={{ flex: 'none' }}
                    >
                      {t(runner.online ? 'logs.online' : 'logs.offline')}
                    </span>
                  ) : null}
                </>,
              )
            ) : (
              <Note>{t('logs.no_runner')}</Note>
            )}
            {runner ? <Roots runner={runner} how={how} onHow={() => setHow(!how)} /> : null}
          </Section>
          <Section title={t('logs.paths')} sub={t('logs.paths.sub')}>
            <div className="col g8">
              {f.paths.map((path, i) => (
                <div key={i} className="col g4">
                  <div className="row g8">
                    {input(
                      t('logs.path_no', { n: i + 1 }),
                      path,
                      (v) => place({ paths: f.paths.map((x, k) => (k === i ? v : x)) }),
                      true,
                    )}
                    {f.paths.length > 1 ? (
                      <button
                        type="button"
                        className="lg-x"
                        aria-label={t('logs.path_remove')}
                        onClick={() => place({ paths: f.paths.filter((_, k) => k !== i) })}
                      >
                        <CloseIcon width={14} height={14} strokeWidth={2.2} />
                      </button>
                    ) : null}
                  </div>
                  {r ? <PathLine r={r} path={path.trim()} /> : null}
                </div>
              ))}
            </div>
            {f.paths.length < 10 ? (
              <button
                type="button"
                className="ob-lnk lg-lnk"
                style={{ alignSelf: 'flex-start' }}
                onClick={() => place({ paths: [...f.paths, ''] })}
              >
                {t('logs.path_add')}
              </button>
            ) : null}
          </Section>
        </>
      ) : (
        <Section title={t('logs.service')} sub={t('logs.service.sub')}>
          {data.services.length ? (
            <>
              {fld(
                t('logs.service.one'),
                60,
                select(
                  t('logs.service.one'),
                  f.module_id,
                  (v) => place({ module_id: v }),
                  data.services.map((s) => ({ id: s.module_id, name: s.name })),
                ),
              )}
              {fld(
                t('logs.service.log'),
                60,
                input(t('logs.service.log'), f.remote_source, (v) => place({ remote_source: v })),
              )}
              <div className="lg-small">{t('logs.service.note')}</div>
            </>
          ) : (
            <>
              <Note tone="blue">{t('logs.no_service')}</Note>
              <div className="row g8">
                <span className="f12 t3 grow">{t('logs.no_service.sub')}</span>
                {p.onMarket ? button(t('logs.market'), p.onMarket) : null}
              </div>
            </>
          )}
        </Section>
      )}
      <Section title={t('logs.known')} sub={t('logs.known.sub')}>
        <div className="set-grid2">
          {fld(
            t('logs.name'),
            44,
            input(t('logs.name'), f.name, (v) => setF((s) => ({ ...s, name: v.slice(0, 40) }))),
          )}
          {fld(
            t('logs.env'),
            44,
            select(
              t('logs.env'),
              f.environment_id,
              (v) => setF((s) => ({ ...s, environment_id: v })),
              p.environments,
            ),
          )}
        </div>
      </Section>
      <Section
        title={t('logs.try')}
        sub={t('logs.try.sub')}
        act={button(
          t(tried ? 'logs.again' : 'logs.try'),
          () => void attempt(),
          !location || tried === 'running',
        )}
      >
        {tried === 'running' ? (
          <div className="lg-spin">
            <span className="cc-spinner" />
            <span className="lg-src-text grow" style={{ gap: 1 }}>
              <span className="f13 w6">{t(`logs.trying.${f.kind}`)}</span>
              <span className="f12 t3">{t('logs.trying.sub', { name: where })}</span>
            </span>
          </div>
        ) : tried && 'error' in tried ? (
          <span className="lg-tone is-red">{tried.error}</span>
        ) : r ? (
          <Outcome
            ok={!!r.checked}
            timed={r.timed}
            line={r.last?.text ?? null}
            when={t('logs.just_now')}
          />
        ) : row?.last_check && !moved ? (
          <Outcome
            ok
            timed={row.last_check.timed}
            line={row.last_check.line}
            when={logTime(row.last_check.at, t)}
          />
        ) : (
          <span className="f12 t3">{t('logs.try.first')}</span>
        )}
      </Section>
    </Drawer>
  );
}

/** the folders that computer lets be read, and what to run there for another one */
function Roots(p: { runner: LogRunner; how: boolean; onHow: () => void }) {
  const t = useT();
  const { log_roots: roots, log_command: command, name } = p.runner;
  if (roots === null) return <Note>{t('logs.roots.old', { name })}</Note>;
  const run = command ? <Command text={commandFor(command)} /> : null;
  if (!roots.length)
    return (
      <>
        <Note>{t('logs.roots.none', { name })}</Note>
        <div className="lg-small">{t(run ? 'logs.roots.run' : 'logs.roots.ask')}</div>
        {run}
      </>
    );
  return (
    <>
      <div className="row g6 f12 t3" style={{ alignItems: 'flex-start' }}>
        <LockIcon width={13} height={13} style={{ flex: 'none', marginTop: 2 }} />
        <span className="grow" style={{ lineHeight: 1.55 }}>
          {t('logs.roots.pre')}
          {roots.map((x, i) => (
            <span key={x}>
              {i ? t('ob.list_sep') : ''}
              <span className="mono" style={{ fontSize: '.95em' }}>
                {x}
              </span>
            </span>
          ))}
          {t('logs.roots.post')}
        </span>
        <button type="button" className="ob-lnk lg-lnk" aria-expanded={p.how} onClick={p.onHow}>
          {t('logs.roots.how')}
        </button>
      </div>
      {p.how ? (
        <>
          <div className="lg-small">{t(run ? 'logs.roots.run' : 'logs.roots.ask')}</div>
          {run}
        </>
      ) : null}
    </>
  );
}

function Command({ text }: { text: string }) {
  const t = useT();
  const [copied, setCopied] = useState<boolean | null>(null);
  return (
    <div className="lg-cmd">
      <span className="mono f12 grow" style={{ overflowWrap: 'anywhere' }}>
        {text}
      </span>
      <button
        type="button"
        className="ob-lnk lg-lnk"
        onClick={() =>
          void navigator.clipboard.writeText(text).then(
            () => setCopied(true),
            () => setCopied(false),
          )
        }
      >
        {t(copied ? 'logs.copied' : copied === false ? 'logs.copy_failed' : 'logs.copy')}
      </button>
    </div>
  );
}

/** What is at one location: how many files and the newest, or what is wrong with it. */
function PathLine({ r, path }: { r: LogCheck; path: string }) {
  const t = useT();
  const x = r.paths.find((y) => y.path === path);
  if (!x) return null;
  if (x.problem)
    return (
      <span className="lg-tone is-red">
        {x.problem.code === 'log_source.no_files' ? t('logs.path.no_files') : x.problem.message}
      </span>
    );
  const newest = r.paths.reduce((a, b) => ((b.latest_at ?? '') > (a.latest_at ?? '') ? b : a));
  if (r.last && !r.timed && x === newest)
    return <span className="lg-tone is-orange">{t('logs.path.no_time')}</span>;
  return (
    <span className="lg-tone is-green">
      {!x.latest_at
        ? t('logs.path.files', { n: x.files })
        : t(x.files === 1 ? 'logs.path.one' : 'logs.path.many', {
            n: x.files,
            at: logTime(x.latest_at, t),
          })}
    </span>
  );
}

function Outcome(p: { ok: boolean; timed: boolean; line: string | null; when: string }) {
  const t = useT();
  const key = !p.ok ? 'bad' : p.line === null ? 'empty' : p.timed ? 'ok' : 'no_time';
  const tone = key === 'bad' ? 'lg-red' : key === 'no_time' ? 'lg-orange' : 'lg-green';
  return (
    <>
      <div className="row g8 f12">
        <span className={tone} style={{ display: 'flex' }}>
          {key === 'bad' || key === 'no_time' ? (
            <AlertIcon width={14} height={14} strokeWidth={2.2} />
          ) : (
            <CheckIcon width={14} height={14} strokeWidth={2.6} />
          )}
        </span>
        <span className="w6 grow">{t(`logs.tried.${key}`)}</span>
        <span className="t3">{p.when}</span>
      </div>
      {p.line ? <div className="mono f12 lg-last">{p.line}</div> : null}
    </>
  );
}
