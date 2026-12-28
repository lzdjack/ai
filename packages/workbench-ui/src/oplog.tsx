// 操作记录与数据恢复 (docs/06 §2.11; design PC-设置-操作记录与数据回滚): the entry pill on the settings
// pages, the drawer that lists every recorded change the caller may see and restores a configuration
// change or delete after a preview, and the 5-second undo bar shown right after a delete.
import type {
  OpLogHow,
  OpLogItem,
  OpLogList,
  OpLogQuery,
  RestorePreview,
  RestoreResult,
} from '@cloudcraft/core-protocol';
import {
  BotIcon,
  Card,
  ChevronDownIcon,
  HistoryIcon,
  ScrollArea,
  Seg,
  ShieldIcon,
  useT,
} from '@cloudcraft/ui-kit';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import { ago, dayTime, hm } from './intake-parts.tsx';
import { Drawer } from './onboarding-drawers.tsx';
import { errText } from './onboarding-parts.tsx';
import { diffRows, type DiffRow } from './oplog-diff.ts';
import { Pick } from './workflow-panel.tsx';

type Translate = ReturnType<typeof useT>;

export interface OpLogCalls {
  operationLogs(q: OpLogQuery): Promise<OpLogList>;
  restorePreview(eventId: string): Promise<RestorePreview>;
  restoreOperation(
    eventId: string,
    stateDigest: string,
    idempotencyKey: string,
  ): Promise<RestoreResult>;
}

/** 「去看这句话」：打开那个会话，停在那一句 */
export const OpenSaid = createContext<((sessionId: string, entryId: number) => void) | null>(null);

const SOURCES = ['pc_ui', 'mobile_ui', 'ai', 'api', 'system_sync'];
const VERSION_FIELDS = ['current_version_id', 'version_id'];
const WHOLE_ROW = ['deleted_at', ...VERSION_FIELDS];
const DAY = 86_400_000;
const PAGE = 30;
type Day = 'today' | 'yesterday' | 'earlier';

/** t(key), or t(fallback) when the key has no text. */
const textOr = (t: Translate, key: string, fallback: string, values?: Record<string, unknown>) => {
  const s = t(key, values as never);
  return s === key ? t(fallback, values as never) : s;
};

const typeName = (t: Translate, type: string) => textOr(t, `ol.type.${type}`, 'ol.type.other');
const sourceName = (t: Translate, s: string) => textOr(t, `ol.src.${s}`, 'ol.src.api');

/** 已删除 / 改版本 / 已修改 / 已恢复 / 仅记录 */
function kindOf(i: OpLogItem): { key: string; tone: string } {
  if (i.system) return { key: 'system', tone: 'n' };
  if (i.action === 'soft_delete') return { key: 'deleted', tone: 'r' };
  if (i.action === 'restore' || i.action === 'revert_patch') return { key: 'restored', tone: 'g' };
  if (i.revert_mode === 'version_pointer') return { key: 'version', tone: 'p' };
  if (i.revert_mode === 'restore_before') return { key: 'changed', tone: 'b' };
  return { key: 'record', tone: 'n' };
}

function hintOf(t: Translate, i: OpLogItem) {
  if (i.block) return t(`ol.block.${i.block}`);
  if (i.revert_mode === 'soft_undelete')
    return i.batch_size > 1
      ? t('ol.hint.undelete_batch', { n: i.batch_size - 1 })
      : t('ol.hint.undelete');
  return t(i.revert_mode === 'version_pointer' ? 'ol.hint.version' : 'ol.hint.write_back');
}

/** TK-20871 · 浏览器验证完成 for a flow step, otherwise the kind of thing and its name. */
const titleOf = (t: Translate, i: OpLogItem) => {
  if (i.step?.title) {
    const what = textOr(t, `ol.run.${i.step.status ?? ''}`, 'ol.run.other', {
      step: i.step.title,
    });
    return i.step.ticket_no ? `${i.step.ticket_no} · ${what}` : what;
  }
  return i.entity_display
    ? `${typeName(t, i.entity_type)} · ${i.entity_display}`
    : typeName(t, i.entity_type);
};

const midnight = () => {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  return d.toISOString();
};

const dayKey = (iso: string) => new Date(iso).toDateString();

function whenOf(t: Translate, iso: string) {
  const day = dayKey(iso);
  if (day === dayKey(new Date().toISOString())) return ago(t, iso);
  if (day === new Date(Date.now() - DAY).toDateString()) return hm(iso);
  return dayTime(iso);
}

const subOf = (t: Translate, i: OpLogItem) =>
  t(i.system ? 'ol.sub.system' : 'ol.sub', {
    name: i.actor?.name ?? t('ol.system'),
    src: sourceName(t, i.client_source),
    time: whenOf(t, i.created_at),
  });

/** The two whole-row changes that are not a setting: in the recycle bin, or an earlier version. */
function rowText(
  t: Translate,
  field: string,
  v: unknown,
  side: 'restored' | 'current',
  keep: number,
) {
  if (field !== 'deleted_at')
    return t(side === 'restored' ? 'ol.val.old_version' : 'ol.val.now_version');
  if (side === 'restored' || !v) return t('ol.val.in_use');
  const left = Math.max(0, keep - Math.floor((Date.now() - new Date(String(v)).getTime()) / DAY));
  return t('ol.val.in_recycle', { n: left });
}

/**
 * 操作记录 · 可恢复 N and the drawer it opens. The page puts `button` in its header and `drawer` next
 * to its <main> (a fixed drawer inside the glass panel would be clipped by it), and calls `refresh`
 * after a delete so the count follows.
 */
export function useOpLog(p: {
  calls: OpLogCalls;
  /** the scope filter: projects the caller can see */
  projects?: { id: string; name: string }[];
  /** opens scoped to this project */
  projectId?: string;
  onRestored?: () => void;
}): { button: ReactNode; drawer: ReactNode; refresh: () => void } {
  const t = useT();
  const { calls } = p;
  const [open, setOpen] = useState(false);
  const [count, setCount] = useState(0);
  const [bump, setBump] = useState(0);
  useEffect(() => {
    let live = true;
    calls.operationLogs({ segment: 'deleted', limit: 1 }).then(
      (r) => live && setCount(r.deleted_count),
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [calls, bump]);
  const refresh = useCallback(() => setBump((b) => b + 1), []);
  return {
    refresh,
    button: (
      <button type="button" className="cc-btn cc-btn-sm cc-btn-glass" onClick={() => setOpen(true)}>
        <HistoryIcon width={13} height={13} />
        {count ? t('ol.entry.count', { n: count }) : t('ol.entry')}
      </button>
    ),
    drawer: open ? (
      <OpLogDrawer
        calls={calls}
        projects={p.projects ?? []}
        projectId={p.projectId}
        onClose={() => {
          setOpen(false);
          refresh();
        }}
        onRestored={() => {
          refresh();
          p.onRestored?.();
        }}
      />
    ) : null,
  };
}

export function OpLogDrawer(p: {
  calls: OpLogCalls;
  projects: { id: string; name: string }[];
  projectId?: string;
  onClose: () => void;
  onRestored?: () => void;
}) {
  const t = useT();
  const { calls } = p;
  const [segment, setSegment] = useState<'all' | 'deleted'>('all');
  const [projectId, setProjectId] = useState<string | null>(p.projectId ?? null);
  const [source, setSource] = useState<string | null>(null);
  const [system, setSystem] = useState(false);
  const [list, setList] = useState<OpLogList | null>(null);
  const [items, setItems] = useState<OpLogItem[]>([]);
  const [counts, setCounts] = useState<OpLogList['system_count']>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [preview, setPreview] = useState<{ data: RestorePreview; key: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  const query = useMemo(
    (): OpLogQuery => ({
      segment,
      limit: PAGE,
      include_system: system,
      day_start: midnight(),
      ...(projectId ? { project_id: projectId } : {}),
      ...(source ? { client_source: source } : {}),
    }),
    [segment, projectId, source, system],
  );

  const load = useCallback(
    async (keep?: string | null) => {
      setError(null);
      try {
        const r = await calls.operationLogs(query);
        setList(r);
        setCounts(r.system_count);
        setItems(r.items);
        setSelected(keep && r.items.some((i) => i.id === keep) ? keep : (r.items[0]?.id ?? null));
      } catch (e) {
        setError(errText(e));
      }
    },
    [calls, query],
  );
  useEffect(() => {
    void load();
  }, [load]);

  const more = async () => {
    if (!list?.next_cursor) return;
    try {
      const r = await calls.operationLogs({ ...query, cursor: list.next_cursor });
      setList(r);
      setItems((x) => [...x, ...r.items]);
    } catch (e) {
      setError(errText(e));
    }
  };

  const loadPreview = useCallback(
    async (id: string) => {
      setPreview(null);
      try {
        setPreview({ data: await calls.restorePreview(id), key: crypto.randomUUID() });
      } catch (e) {
        setError(errText(e));
      }
    },
    [calls],
  );
  useEffect(() => {
    setDone(false);
    if (selected) void loadPreview(selected);
    else setPreview(null);
  }, [selected, loadPreview]);

  const restore = async () => {
    if (!preview || !selected) return;
    setBusy(true);
    setError(null);
    try {
      await calls.restoreOperation(selected, preview.data.state_digest, preview.key);
      setDone(true);
      p.onRestored?.();
      await load(selected);
      await loadPreview(selected);
    } catch (e) {
      setError(errText(e));
      // something changed since the preview: show what it would do now
      if ((e as { code?: string }).code === 'oplog.state_stale') await loadPreview(selected);
    } finally {
      setBusy(false);
    }
  };

  const keepDays = list?.recycle_keep_days ?? 30;
  const scopeName = p.projects.find((x) => x.id === projectId)?.name;
  const groups = useMemo(() => {
    const today = dayKey(new Date().toISOString());
    const yesterday = new Date(Date.now() - DAY).toDateString();
    const out: { label: Day; items: OpLogItem[] }[] = [];
    for (const i of items) {
      const d = dayKey(i.created_at);
      const label: Day = d === today ? 'today' : d === yesterday ? 'yesterday' : 'earlier';
      const last = out[out.length - 1];
      if (last?.label === label) last.items.push(i);
      else out.push({ label, items: [i] });
    }
    // nobody changed anything today, yet the system did: the day still says how much is put away
    if (counts?.today && out[0]?.label !== 'today') out.unshift({ label: 'today', items: [] });
    return out;
  }, [items, counts]);

  const ev = preview?.data.event;
  const restorable = !!ev?.restorable && !done;
  return (
    <Drawer
      width={780}
      bare
      gap={10}
      icon={
        <span className="ol-ic">
          <HistoryIcon width={18} height={18} />
        </span>
      }
      title={
        <div className="row g8">
          <span className="ell" style={{ fontSize: 17, fontWeight: 700 }}>
            {t('ol.title')}
          </span>
          <span className="cc-tag cc-tag-b">
            {scopeName ? t('ol.scope.project', { name: scopeName }) : t('ol.scope.all')}
          </span>
        </div>
      }
      sub={t('ol.sub.head')}
      onClose={p.onClose}
      footer={
        <>
          <span className="f11 t3 grow">{t('ol.foot')}</span>
          <button type="button" className="cc-btn cc-btn-glass" onClick={p.onClose}>
            {t('ol.cancel')}
          </button>
          <button
            type="button"
            className="cc-btn cc-btn-pri"
            disabled={!restorable || busy}
            aria-busy={busy}
            onClick={() => void restore()}
          >
            <HistoryIcon width={14} height={14} />
            {t('ol.restore')}
          </button>
        </>
      }
    >
      <div className="row g8 ol-bar">
        <Seg
          size="xs"
          value={segment}
          onChange={setSegment}
          items={[
            { key: 'all', label: t('ol.seg.all') },
            { key: 'deleted', label: t('ol.seg.deleted', { n: list?.deleted_count ?? 0 }) },
          ]}
        />
        <Pick
          className="ol-sel"
          value={projectId}
          onChange={setProjectId}
          choices={[
            { key: null, label: t('ol.scope.pick') },
            ...p.projects.map((x) => ({
              key: x.id,
              label: t('ol.scope.project', { name: x.name }),
            })),
          ]}
        />
        <Pick
          className="ol-sel"
          value={source}
          onChange={setSource}
          choices={[
            { key: null, label: t('ol.src.all') },
            ...SOURCES.map((s) => ({ key: s, label: sourceName(t, s) })),
          ]}
        />
        <span className="grow" />
        {segment === 'all' ? (
          <label className="row g8 f12 t2 ol-sys">
            {t('ol.system.show')}
            <button
              type="button"
              role="switch"
              aria-checked={system}
              aria-label={t('ol.system.show')}
              className={`cc-switch${system ? ' on' : ''}`}
              onClick={() => setSystem(!system)}
            />
          </label>
        ) : (
          <span className="f11 t3">{t('ol.keep', { d: keepDays, k: list?.keep_days ?? 180 })}</span>
        )}
      </div>
      <div className="row g12 ol-cols">
        <ScrollArea className="ol-list">
          <div className="col g8">
            {list && !items.length && !groups.length ? (
              <div className="f12 t3 ol-empty">
                {t(segment === 'deleted' ? 'ol.empty.deleted' : 'ol.empty.all')}
              </div>
            ) : null}
            {groups.map((g) => (
              <div key={g.label + (g.items[0]?.id ?? '')} className="col g8">
                <div className="row f11 t3 w7 ol-day">
                  <span className="grow">{t(`ol.day.${g.label}`)}</span>
                  {counts?.[g.label] ? (
                    <span>
                      {t(system ? 'ol.system.with' : 'ol.system.without', { n: counts[g.label] })}
                    </span>
                  ) : null}
                </div>
                {g.items.map((i) => (
                  <OpRow
                    key={i.id}
                    t={t}
                    item={i}
                    on={i.id === selected}
                    onClick={() => setSelected(i.id)}
                  />
                ))}
              </div>
            ))}
            {list?.has_more ? (
              <button type="button" className="row g6 f11 w6 ol-more" onClick={() => void more()}>
                {t('ol.more')}
                <ChevronDownIcon width={11} height={11} />
              </button>
            ) : null}
          </div>
        </ScrollArea>
        <div className="col g10 ol-detail">
          <ScrollArea style={{ flex: 1, minHeight: 0 }}>
            <div className="col g10">
              {error ? <div className="ob-err">{error}</div> : null}
              {ev && preview ? (
                <Detail t={t} data={preview.data} keep={keepDays} done={done} />
              ) : selected ? (
                <div className="f12 t3 ol-empty">{t('ol.loading')}</div>
              ) : null}
            </div>
          </ScrollArea>
          {preview &&
          restorable &&
          (preview.data.warnings.length || preview.data.event.revert_mode !== 'restore_before') ? (
            <Card className="ol-note">
              <div className="row g6 ol-note-hd">
                <ShieldIcon width={14} height={14} />
                <span className="f12 w7">{t('ol.note.title')}</span>
              </div>
              <ul className="f11 t2 ol-note-list">
                {preview.data.warnings.map((w) => (
                  <li key={w}>{t(`ol.warn.${w}`)}</li>
                ))}
                <li>{t('ol.note.perm')}</li>
                <li>{t('ol.note.ai')}</li>
              </ul>
            </Card>
          ) : null}
        </div>
      </div>
    </Drawer>
  );
}

function OpRow(p: { t: Translate; item: OpLogItem; on: boolean; onClick: () => void }) {
  const { t, item: i } = p;
  const k = kindOf(i);
  return (
    <button
      type="button"
      className={`col g4 ol-row${p.on ? ' is-on' : ''}${i.system ? ' is-system' : ''}`}
      onClick={p.onClick}
    >
      <span className="row g6">
        {i.system ? (
          <span className="ol-bot">
            <BotIcon width={11} height={11} />
          </span>
        ) : null}
        <span className="mono f10 t3 w7">#{i.seq}</span>
        <span className={`cc-tag cc-tag-${k.tone} ol-tag`}>{t(`ol.kind.${k.key}`)}</span>
        <span className="f12 w7 grow ell">{titleOf(t, i)}</span>
      </span>
      <span className="f11 t2 ell">{subOf(t, i)}</span>
      <span
        className={`ol-hint ell ${i.restorable && i.revert_mode === 'soft_undelete' ? 't2' : 't3'}`}
      >
        {hintOf(t, i)}
      </span>
    </button>
  );
}

function Detail(p: { t: Translate; data: RestorePreview; keep: number; done: boolean }) {
  const { t, data } = p;
  const ev = data.event;
  const k = kindOf(ev);
  const ok = ev.restorable && !p.done;
  const what = typeName(t, ev.entity_type);
  const whole = data.changes.filter((c) => WHOLE_ROW.includes(c.field));
  const rows = useMemo(
    () =>
      diffRows(
        t,
        data.changes.filter((c) => !WHOLE_ROW.includes(c.field)),
        { names: data.names, plugin: data.plugin_id },
      ),
    [t, data],
  );
  const changed = rows.filter((r) => !r.group && r.changed).length;
  const after = `ol.after.${ev.entity_type}`;
  return (
    <>
      <Card className="col g6 ol-head">
        <div className="row g8">
          <span className={`cc-tag cc-tag-${k.tone}`}>{t(`ol.kind.${k.key}`)}</span>
          <span className="f14 w7 grow ell">{titleOf(t, ev)}</span>
          <span className={`cc-tag ${ok ? 'cc-tag-g' : 'cc-tag-n'}`}>
            {t(p.done ? 'ol.state.done' : ok ? 'ol.state.ok' : 'ol.state.no')}
          </span>
        </div>
        <div className="f11 t3">
          {subOf(t, ev)}
          {changed ? ` · ${t('ol.changed', { n: changed })}` : ''}
          {ok ? '' : ` · ${p.done ? t('ol.block.already_restored') : hintOf(t, ev)}`}
        </div>
      </Card>
      {data.how ? <How t={t} how={data.how} /> : null}
      {whole.length ? (
        <Card className="ol-diff">
          <DiffHead t={t} />
          {whole.map((c) => (
            <div key={c.field} className="ol-diff-row">
              <span className="t3">{textOr(t, `ol.field.${c.field}`, 'ol.field.other')}</span>
              <span className="ol-v-new">
                {rowText(t, c.field, c.restored, 'restored', p.keep)}
              </span>
              <span
                className={`ol-v-cur${c.field === 'deleted_at' && c.current ? ' is-warn' : ''}`}
              >
                {rowText(t, c.field, c.current, 'current', p.keep)}
              </span>
            </div>
          ))}
        </Card>
      ) : null}
      {rows.length ? <DiffTable key={ev.id} t={t} rows={rows} changed={changed} /> : null}
      {data.hidden && !rows.length ? <div className="f12 t3 ol-empty">{t('ol.hidden')}</div> : null}
      {ok && changed ? (
        <Card className="ol-steps">
          <div className="f12 w7">{t('ol.steps')}</div>
          <div className="f12 t2 ol-after">
            {t('ol.step.write_back', { n: changed })}
            {t(after) === after ? '' : t(after)}
          </div>
        </Card>
      ) : ok && data.steps.length ? (
        <Card className="col g12 ol-steps">
          <div className="f12 w7">{t('ol.steps')}</div>
          {data.steps.map((s, n) => (
            <div key={s.code} className="row g8 f12 t2">
              <span className="ol-stepn">{n + 1}</span>
              <span className="grow">{t(`ol.step.${s.code}`, { what, ...(s.data ?? {}) })}</span>
            </div>
          ))}
        </Card>
      ) : null}
    </>
  );
}

const DiffHead = (p: { t: Translate }) => (
  <div className="ol-diff-row ol-diff-hd">
    <span>{p.t('ol.diff.field')}</span>
    <span>{p.t('ol.diff.restored')}</span>
    <span>{p.t('ol.diff.current')}</span>
  </div>
);

/** One line per setting, folded by group; what did not change is grey and can be left out. */
/** 怎么来的（docs/10 §6.5）：做的是哪个操作、从哪来、谁确认的、哪句话、用了多久 */
function How({ t, how }: { t: Translate; how: OpLogHow }) {
  const open = useContext(OpenSaid);
  const { said } = how;
  const line = (k: string, v: string, right?: ReactNode) => (
    <div className="row g8 f12 ol-how-r">
      <span className="t3 ol-how-k">{t(`ol.how.${k}`)}</span>
      <span className="grow ol-how-v">{v}</span>
      {right}
    </div>
  );
  const ai = how.client_source === 'ai';
  return (
    <Card className="ol-how">
      <div className="f12 w7 ol-how-t">{t('ol.how')}</div>
      {line('action', t(`action.${how.action}.title`))}
      {line(
        'from',
        ai
          ? t(how.said_via ? `ol.how.from.ai_${how.said_via}` : 'ol.how.from.ai')
          : sourceName(t, how.client_source),
      )}
      {how.access_key ? line('key', t('ol.how.key.n', { ...how.access_key })) : null}
      {ai
        ? line(
            'confirmed',
            how.confirmed
              ? t(`ol.how.confirmed.${how.confirmed.via}`, { name: how.confirmed.name })
              : t('ol.how.confirmed.none'),
          )
        : null}
      {said
        ? line(
            'said',
            said.text ? t('ol.how.said.text', { text: said.text }) : t('ol.how.said.private'),
            said.text && open ? (
              <button
                type="button"
                className="ob-lnk f12"
                onClick={() => open(said.session_id, said.entry_id)}
              >
                {t('ol.how.said.go')}
              </button>
            ) : null,
          )
        : null}
      {line('took', t('ol.how.took.n', { n: Math.max(0.1, Math.round(how.took_ms / 100) / 10) }))}
    </Card>
  );
}

function DiffTable(p: { t: Translate; rows: DiffRow[]; changed: number }) {
  const { t } = p;
  const [only, setOnly] = useState(false);
  const [folded, setFolded] = useState<ReadonlySet<string>>(new Set());
  const fold = (id: string) => {
    const next = new Set(folded);
    if (!next.delete(id)) next.add(id);
    setFolded(next);
  };
  const shown = p.rows.filter((r) =>
    r.group
      ? !only || p.rows.some((x) => x.parent === r.id && x.changed)
      : (!only || r.changed) && !(r.parent && folded.has(r.parent)),
  );
  const same = p.rows.some((r) => !r.group && !r.changed);
  return (
    <>
      <Card className="ol-diff is-tree">
        <DiffHead t={t} />
        {shown.map((r) =>
          r.group ? (
            <button
              key={r.id}
              type="button"
              className="row g6 f12 w7 ol-diff-group"
              aria-expanded={!folded.has(r.id)}
              onClick={() => fold(r.id)}
            >
              <ChevronDownIcon width={12} height={12} />
              {r.label}
            </button>
          ) : (
            <div
              key={r.id}
              className={`ol-diff-row${r.parent ? ' is-child' : ''}${r.changed ? '' : ' is-same'}`}
            >
              <span className="t2">{r.label}</span>
              <span className="ol-v-new">{r.restored}</span>
              <span className="ol-v-cur">{r.current}</span>
            </div>
          ),
        )}
      </Card>
      {same && p.changed ? (
        <button type="button" className="f12 w6 ol-only" onClick={() => setOnly(!only)}>
          {t(only ? 'ol.diff.all' : 'ol.diff.only', { n: p.changed })}
        </button>
      ) : null}
    </>
  );
}

/**
 * Shown right after a delete: 「刚才删除了… 撤销 ›」 for five seconds (or `seconds`). Undo goes through the same
 * preview + restore as the drawer, so it is recorded like any restore.
 */
export function UndoBar(p: {
  calls: OpLogCalls;
  eventId: string;
  /** 连接器 GitLab 审批仓 */
  what: ReactNode;
  /** in place of 刚才删除了 (刚才移出了仓库) */
  pre?: string;
  /** in place of ，30 天内可以恢复: the change was not a delete */
  post?: string;
  /** how long it stays; 5 when left out */
  seconds?: number;
  onDone: (undone: boolean) => void;
}) {
  const t = useT();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [keep, setKeep] = useState<number | null>(null);
  const { onDone, post, seconds = 5 } = p;
  useEffect(() => {
    if (post !== undefined) return;
    let live = true;
    p.calls.operationLogs({ segment: 'deleted', limit: 1 }).then(
      (r) => live && setKeep(r.recycle_keep_days),
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [p.calls, post]);
  useEffect(() => {
    if (busy) return;
    const h = setTimeout(() => onDone(false), seconds * 1000);
    return () => clearTimeout(h);
  }, [busy, error, seconds, onDone]);
  const undo = async () => {
    setBusy(true);
    setError(null);
    try {
      const pv = await p.calls.restorePreview(p.eventId);
      await p.calls.restoreOperation(p.eventId, pv.state_digest, crypto.randomUUID());
      onDone(true);
    } catch (e) {
      setError(errText(e));
      setBusy(false);
    }
  };
  return (
    <div className="row g10 ol-undo" role="status">
      <span className="ol-undo-dot" />
      <span className="f12 t2 grow">
        {error ?? (
          <>
            {p.pre ?? t('ol.undo.pre')}
            <span className="w6">{p.what}</span>
            {post ?? (keep === null ? null : t('ol.undo.post', { n: keep }))}
          </>
        )}
      </span>
      <button
        type="button"
        className="ol-undo-btn f12 w7"
        disabled={busy}
        onClick={() => void undo()}
      >
        {t('ol.undo.do')}
      </button>
    </div>
  );
}
