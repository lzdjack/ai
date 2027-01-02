// 统一任务列表（docs/10 §17.16 第 18～21、36～38 条；图 PC-全局AI、PC-项目-项目里的对话、PC-项目-全部任务、PC-项目-各种状态）：
// 右栏按组列的那份和「全部任务」那张表。一件在哪一组、第二行写什么都由服务端算好，这里照着显示。
import {
  WORK_BY_HAND,
  WORK_GROUPS,
  WORK_NO_FIXER,
  type TicketKind,
  type WorkGroup,
  type WorkLine,
  type WorkList,
  type WorkPerson,
  type WorkQuery,
  type WorkRef,
  type WorkRow,
} from '@cloudcraft/core-protocol';
import {
  Avatar,
  CheckIcon,
  ChevronDownIcon,
  ChevronLeftIcon,
  CloseIcon,
  PlusIcon,
  ScrollArea,
  SearchIcon,
  SparkleOutlineIcon,
  useT,
  type Translate,
} from '@cloudcraft/ui-kit';
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import type { AiLive } from './ai-data.ts';
import { PlacePick, type PlaceWorld } from './place-pick.tsx';
import {
  fieldParams,
  FieldFilter,
  NO_FILTER,
  type FieldFilterRow,
  type TicketFilterValue,
} from './ticket-filter.tsx';
import { shortTime } from './ticket-map.ts';

export type WorkRead = (q: WorkQuery) => Promise<WorkList>;

export const workKey = (r: WorkRef) => `${r.type}:${r.id}`;
/** 第二行；时间按看的人的时区写 */
export const workText = (l: WorkLine, t: Translate) =>
  t(
    `work.line.${l.key}`,
    typeof l.params.at === 'string' ? { ...l.params, at: shortTime(l.params.at, t) } : l.params,
  );

const PAGE = 100;
/** 一下子变了好几件，只读一次 */
const SETTLE_MS = 250;

export interface WorkBook {
  rows: WorkRow[] | null;
  counts: WorkList['counts'] | null;
  more: boolean;
  /** 最近一次没读成；已经显示的还留着 */
  failed: boolean;
  /** 显示的是什么时候读的 */
  at: number | null;
  reload: () => Promise<void>;
  older: () => Promise<void>;
}

/** 读一份列表，并跟着 `work_updated` 重读；`q` 是空的就不读 */
export function useWork(read: WorkRead, live: AiLive, q: WorkQuery | null): WorkBook {
  const key = JSON.stringify(q);
  const [data, setData] = useState<{ key: string; list: WorkList; at: number } | null>(null);
  const [failed, setFailed] = useState(false);
  const shown = useRef(0);
  const seq = useRef(0);
  const load = useCallback(
    async (atLeast: number) => {
      const want = JSON.parse(key) as WorkQuery | null;
      if (!want) return;
      const mine = ++seq.current;
      try {
        let page = await read({ ...want, limit: PAGE });
        const items = [...page.items];
        while (page.next_cursor && items.length < atLeast) {
          page = await read({ ...want, limit: PAGE, cursor: page.next_cursor });
          items.push(...page.items);
        }
        if (mine !== seq.current) return;
        shown.current = items.length;
        setData({ key, list: { ...page, items }, at: Date.now() });
        setFailed(false);
      } catch {
        if (mine === seq.current) setFailed(true);
      }
    },
    [read, key],
  );
  const project = q?.project;
  const on = !!q;
  useEffect(() => {
    if (!on) return;
    shown.current = 0;
    setFailed(false);
    void load(0);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const again = () => {
      clearTimeout(timer);
      timer = setTimeout(() => void load(shown.current), SETTLE_MS);
    };
    const ch = live.attach({
      // 断线重连：中间变过什么不知道，整份重读
      hello: (_, recent) => recent === null && again(),
      message(m) {
        if (m.op !== 'work_updated') return;
        const of = (m.data as { project_id: string | null }).project_id;
        if (!project || of === project) again();
      },
    });
    const offline = () => setFailed(true);
    window.addEventListener('offline', offline);
    window.addEventListener('online', again);
    return () => {
      clearTimeout(timer);
      seq.current++;
      ch.detach();
      window.removeEventListener('offline', offline);
      window.removeEventListener('online', again);
    };
  }, [live, load, on, project]);
  const mine = data?.key === key ? data : null;
  return {
    rows: mine?.list.items ?? null,
    counts: mine?.list.counts ?? null,
    more: !!mine?.list.has_more,
    failed,
    at: mine?.at ?? null,
    reload: () => load(shown.current),
    older: () => load(shown.current + 1),
  };
}

// ---------- 没有内容时的几种样子（第 37 条） ----------

const SLOW_MS = 300;
/** 灰色占位，超过 0.3 秒才出来 */
export function Waiting(p: { rows?: number }) {
  const t = useT();
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setSlow(true), SLOW_MS);
    return () => clearTimeout(timer);
  }, []);
  if (!slow) return null;
  return (
    <div role="status" aria-label={t('pj.loading')}>
      {Array.from({ length: p.rows ?? 4 }, (_, i) => (
        <div key={i} className="row g12 wk-wait">
          <span className="cc-skeleton" style={{ width: 34, height: 34, borderRadius: 11 }} />
          <span className="col grow g8">
            <span className="cc-skeleton" style={{ height: 13, width: `${78 - i * 9}%` }} />
            <span className="cc-skeleton" style={{ height: 11, width: `${48 + (i % 2) * 14}%` }} />
          </span>
        </div>
      ))}
    </div>
  );
}

/** 没读到：已经显示的不清空，说那是什么时候的 */
export function Stale(p: { at: number | null; onRetry: () => void }) {
  const t = useT();
  const m = p.at === null ? 0 : Math.max(1, Math.round((Date.now() - p.at) / 60_000));
  const off = typeof navigator !== 'undefined' && navigator.onLine === false;
  return (
    <div className="row g10 f13 wk-stale" role="alert">
      <span className="grow">
        {p.at === null
          ? t(off ? 'pj.offline' : 'pj.failed')
          : t(off ? 'pj.offline_old' : 'pj.failed_old', { m })}
      </span>
      <button type="button" className="cc-btn cc-btn-sm cc-btn-sec" onClick={p.onRetry}>
        {t('pj.retry')}
      </button>
    </div>
  );
}

/** ↑↓ 在这一列里走，回车是按钮自己的 */
export function walk(e: KeyboardEvent<HTMLElement>) {
  if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
  const all = [...e.currentTarget.querySelectorAll<HTMLElement>('[data-walk]')];
  const i = all.indexOf((e.target as HTMLElement).closest<HTMLElement>('[data-walk]')!);
  if (i < 0) return;
  e.preventDefault();
  all[i + (e.key === 'ArrowDown' ? 1 : -1)]?.focus();
}

// ---------- 右栏：按组列 ----------

const SAID_MS = 8000;
const DOT: Record<WorkGroup, string> = {
  needs_you: 'var(--blue)',
  going: 'var(--teal)',
  stopped: 'var(--text-3)',
  done: 'var(--green)',
};
const dotOf = (r: WorkRow) => (r.warn ? 'var(--orange)' : DOT[r.group]);

export function WorkFace({ r, size }: { r: WorkRow; size: number }) {
  const name = r.by ?? r.fixer?.name ?? r.title;
  return (
    <span className="wk-face">
      <Avatar name={name} label={name.slice(0, size > 32 ? 2 : 1)} size={size} />
      <i style={{ background: dotOf(r) }} />
    </span>
  );
}

export function WorkGroups(p: {
  book: WorkBook;
  /** 全局 AI：第二行前面写哪个项目 */
  withProject?: boolean;
  onOpen: (r: WorkRow) => void;
  place: PlaceWorld;
  /** 一件都没有时 */
  empty: ReactNode;
  /** 更早做完的去哪看 */
  onAll?: () => void;
  selected?: WorkRef | null;
}) {
  const t = useT();
  const { rows, counts, failed, at } = p.book;
  // 还不知道放哪的第一件自己展开，其余点了再展开
  const first = rows?.find((r) => r.group === 'needs_you' && r.places);
  const [placing, setPlacing] = useState<string | null>(null);
  /** 刚选好、或者别人先选了的那一句，过几秒自己收起来 */
  const [said, setSaid] = useState<string | null>(null);
  useEffect(() => {
    if (!said) return;
    const timer = setTimeout(() => setSaid(null), SAID_MS);
    return () => clearTimeout(timer);
  }, [said]);
  const openPlace = placing ?? (first ? workKey(first.ref) : null);
  if (!rows) return failed ? <Stale at={null} onRetry={() => void p.book.reload()} /> : <Waiting />;
  const on = p.selected && workKey(p.selected);
  return (
    <div onKeyDown={walk}>
      {failed ? <Stale at={at} onRetry={() => void p.book.reload()} /> : null}
      {said ? (
        <div className="f13 wk-said" role="status">
          {said}
        </div>
      ) : null}
      {rows.length ? null : p.empty}
      {WORK_GROUPS.map((g) => {
        const of = rows.filter((r) => r.group === g);
        if (!of.length) return null;
        return (
          <section key={g} aria-label={t(`work.group.${g}`)}>
            <div className="wk-gh">
              {t(`work.group.${g}`)}
              {g === 'done' ? null : <em>{counts?.[g] ?? of.length}</em>}
            </div>
            {of.map((r) => {
              const key = workKey(r.ref);
              const pick = !!r.places && r.group === 'needs_you';
              return (
                <div key={key}>
                  <button
                    type="button"
                    data-walk
                    data-work={key}
                    className={`wk-row${g === 'done' ? ' is-done' : ''}${on === key ? ' is-on' : ''}`}
                    aria-expanded={pick ? openPlace === key : undefined}
                    aria-current={on === key || undefined}
                    onClick={() => (pick ? setPlacing(openPlace === key ? '' : key) : p.onOpen(r))}
                  >
                    <WorkFace r={r} size={34} />
                    <span className="grow wk-txt">
                      <span className="wk-nm ell">{r.title}</span>
                      <span className={`wk-sb ell${r.warn ? ' is-warn' : ''}`}>
                        {[p.withProject ? r.project?.name : null, workText(r.line, t)]
                          .filter(Boolean)
                          .join(' · ')}
                      </span>
                    </span>
                  </button>
                  {pick && openPlace === key ? (
                    <PlacePick row={r} world={p.place} onSaid={setSaid} />
                  ) : null}
                </div>
              );
            })}
          </section>
        );
      })}
      {p.book.more ? (
        <button
          type="button"
          className="cc-btn cc-btn-sm cc-btn-ghost wk-more"
          onClick={() => void p.book.older()}
        >
          {t('pj.more')}
        </button>
      ) : null}
      {p.onAll && (counts?.done ?? 0) > rows.filter((r) => r.group === 'done').length ? (
        <button type="button" className="cc-btn cc-btn-sm cc-btn-ghost wk-more" onClick={p.onAll}>
          {t('work.older')}
        </button>
      ) : null}
    </div>
  );
}

// ---------- 全部任务 ----------

export interface AllFilter extends TicketFilterValue {
  scope: 'me' | 'all';
  project: string;
  source: string;
  group: WorkGroup | '';
  fixer: string;
}
export const ALL: AllFilter = {
  ...NO_FILTER,
  scope: 'all',
  project: '',
  source: '',
  group: '',
  fixer: '',
};

export const allQuery = (f: AllFilter, q: string): WorkQuery => ({
  scope: f.scope,
  ...(f.project ? { project: f.project } : {}),
  ...(f.source ? { source: f.source } : {}),
  ...(f.group ? { group: f.group } : {}),
  ...(f.fixer ? { fixer: f.fixer } : {}),
  ...(f.kind ? { kind: f.kind } : {}),
  ...(f.phase ? { phase: f.phase } : {}),
  ...(f.label ? { label: f.label } : {}),
  ...(f.fields.length ? { field: fieldParams(f.fields) } : {}),
  ...(q ? { q } : {}),
});

/** 一个筛选：没选时写筛什么，选了写选的是什么 */
function Choose(p: {
  name: string;
  value: string;
  options: readonly (readonly [string, string])[];
  onChange: (v: string) => void;
}) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    if (open) box.current?.querySelector<HTMLElement>('.is-selected')?.focus();
  }, [open]);
  const pick = (v: string) => {
    setOpen(false);
    box.current?.querySelector('button')?.focus();
    if (v !== p.value) p.onChange(v);
  };
  const now = p.options.find(([k]) => k === p.value)?.[1];
  return (
    <span
      ref={box}
      className="wk-choose"
      onKeyDown={(e) => {
        if (!open) return;
        if (e.key === 'Escape') {
          e.stopPropagation();
          pick(p.value);
        } else walk(e);
      }}
    >
      <button
        type="button"
        className={`cc-btn cc-btn-sm cc-btn-sec${now ? ' is-set' : ''}`}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={[p.name, now].filter(Boolean).join(' ')}
        onClick={() => setOpen(!open)}
      >
        <span className="ell">{now ?? p.name}</span>
        <ChevronDownIcon width={13} height={13} />
      </button>
      {open ? (
        <>
          <span className="ik-popscrim" onClick={() => setOpen(false)} />
          <span className="cc-menu ik-pop wk-menu" role="menu">
            {[['', t('work.scope.all')] as const, ...p.options].map(([k, label]) => (
              <button
                key={k}
                type="button"
                role="menuitemradio"
                aria-checked={k === p.value}
                data-walk
                className={`cc-menu-item${k === p.value ? ' is-selected' : ''}`}
                onClick={() => pick(k)}
              >
                <span className="ell">{label}</span>
              </button>
            ))}
          </span>
        </>
      ) : null}
    </span>
  );
}

const TAG: Record<WorkGroup, string> = { needs_you: 'b', going: 't', stopped: 'n', done: 'g' };
/** 一次最多指几件问 AI */
const PICK_MAX = 20;

export function AllWork(p: {
  read: WorkRead;
  live: AiLive;
  filter: AllFilter;
  onFilter: (f: AllFilter) => void;
  projects: { id: string; name: string }[];
  /** 收单的平台 */
  sources: { id: string; name: string }[];
  people: { id: string; name: string }[];
  kinds: readonly TicketKind[];
  labels: string[];
  loadFields: () => Promise<FieldFilterRow[]>;
  onOpen: (r: WorkRow) => void;
  /** 勾选的几件去问 AI */
  onAsk: (rows: WorkRow[]) => void;
  onNew: () => void;
  onBack: () => void;
}) {
  const t = useT();
  const f = p.filter;
  const [text, setText] = useState('');
  const [q, setQ] = useState('');
  useEffect(() => {
    const timer = setTimeout(() => setQ(text.trim()), 250);
    return () => clearTimeout(timer);
  }, [text]);
  const query = useMemo(() => allQuery(f, q), [f, q]);
  const book = useWork(p.read, p.live, query);
  const { counts } = book;
  const rows = book.rows ?? [];
  const [marked, setMarked] = useState<string[]>([]);
  // 换了筛选、不在表里的不算；没有编号的指不了
  const picked = rows.filter((r) => r.no && marked.includes(workKey(r.ref)));
  const total = counts
    ? f.group
      ? counts[f.group]
      : WORK_GROUPS.reduce((n, g) => n + counts[g], 0)
    : null;
  const set = (x: Partial<AllFilter>) => p.onFilter({ ...f, ...x });
  const sourceName = (r: WorkRow) =>
    r.source && (p.sources.find((x) => x.id === r.source!.connector_id)?.name ?? t('pj.brought'));
  const filtered = q || JSON.stringify(f) !== JSON.stringify(ALL);
  return (
    <section className="glass panel col grow wk-all" aria-label={t('pj.all')}>
      <header className="row g8 pj-hd">
        <button
          type="button"
          className="cc-icon-btn"
          aria-label={t('pj.back_home')}
          onClick={p.onBack}
        >
          <ChevronLeftIcon width={19} height={19} />
        </button>
        <h2 className="f16 w7">{t('pj.all')}</h2>
        {total === null ? null : <span className="f13 t3">{t('pj.all_n', { n: total })}</span>}
        <span className="grow" />
        <Choose
          name={t('work.filter.project')}
          value={f.project}
          options={p.projects.map((x) => [x.id, x.name])}
          onChange={(project) => set({ project })}
        />
        <Choose
          name={t('work.filter.source')}
          value={f.source}
          options={[
            [WORK_BY_HAND, t('work.filter.by_hand')],
            ...p.sources.map((x) => [x.id, x.name] as const),
          ]}
          onChange={(source) => set({ source })}
        />
        <Choose
          name={t('work.filter.state')}
          value={f.group}
          options={WORK_GROUPS.map((g) => [g, t(`work.group.${g}`)])}
          onChange={(group) => set({ group: group as WorkGroup | '' })}
        />
        <Choose
          name={t('work.filter.fixer')}
          value={f.fixer}
          options={[
            [WORK_NO_FIXER, t('work.filter.no_fixer')],
            ...p.people.map((x) => [x.id, x.name] as const),
          ]}
          onChange={(fixer) => set({ fixer })}
        />
        <Choose
          name={t('work.filter.kind')}
          value={f.kind}
          options={p.kinds.map((k) => [k, t(`item_kind.${k}.name`)])}
          onChange={(kind) => set({ kind: kind as TicketKind | '' })}
        />
        <FieldFilter
          value={f}
          onChange={(x) => set(x)}
          labels={p.labels}
          loadFields={p.loadFields}
        />
        <label className="cc-search cc-search-sm wk-search">
          <SearchIcon width={14} height={14} />
          <input
            value={text}
            maxLength={200}
            aria-label={t('work.search')}
            placeholder={t('work.search')}
            onChange={(e) => setText(e.target.value)}
          />
        </label>
        <button type="button" className="cc-btn cc-btn-sm cc-btn-pri" onClick={p.onNew}>
          <PlusIcon width={14} height={14} />
          {t('pj.new')}
        </button>
      </header>
      {f.scope === 'me' ? (
        <div className="row g6 wk-chips">
          <span className="ik-mchip">
            <span className="ell">{t('work.scope.me')}</span>
            <button
              type="button"
              aria-label={t('wb.filter.off', { what: t('work.scope.me') })}
              onClick={() => set({ scope: 'all' })}
            >
              <CloseIcon width={10} height={10} />
            </button>
          </span>
        </div>
      ) : null}
      <ScrollArea className="grow" style={{ minHeight: 0 }}>
        <div className="wk-body">
          {book.failed ? <Stale at={book.at} onRetry={() => void book.reload()} /> : null}
          {book.rows === null ? (
            book.failed ? null : (
              <Waiting rows={8} />
            )
          ) : !rows.length ? (
            <div className="wk-none">{t(filtered ? 'work.no_match' : 'work.empty')}</div>
          ) : (
            <table className={`cc-table wk-table${picked.length ? ' is-picking' : ''}`}>
              <thead>
                <tr>
                  <th>{t('pj.col.what')}</th>
                  <th style={{ width: 90 }}>{t('work.filter.project')}</th>
                  <th style={{ width: 90 }}>{t('work.filter.source')}</th>
                  <th style={{ width: 90 }}>{t('work.filter.fixer')}</th>
                  <th style={{ width: 210 }}>{t('pj.col.state')}</th>
                  <th style={{ width: 90 }}>{t('pj.col.at')}</th>
                </tr>
              </thead>
              <tbody onKeyDown={walk}>
                {rows.map((r) => {
                  const key = workKey(r.ref);
                  const on = picked.includes(r);
                  return (
                    <tr key={key} onClick={() => p.onOpen(r)}>
                      <td>
                        <div className="row g10">
                          <span className="wk-pickable">
                            <WorkFace r={r} size={30} />
                            {r.no ? (
                              <button
                                type="button"
                                role="checkbox"
                                className="wk-check"
                                aria-checked={on}
                                aria-label={t('ip.pick', { name: r.title })}
                                disabled={!on && picked.length >= PICK_MAX}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setMarked(
                                    on ? marked.filter((x) => x !== key) : [...marked, key],
                                  );
                                }}
                              >
                                <span className={`cc-checkbox${on ? ' is-checked' : ''}`}>
                                  {on ? <CheckIcon width={12} height={12} /> : null}
                                </span>
                              </button>
                            ) : null}
                          </span>
                          <button
                            type="button"
                            data-walk
                            data-work={key}
                            className="rv-plain w6 ell wk-open"
                            onClick={(e) => {
                              e.stopPropagation();
                              p.onOpen(r);
                            }}
                          >
                            {r.title}
                          </button>
                        </div>
                      </td>
                      <td className="ell">{r.project?.name ?? ''}</td>
                      <td>
                        {r.source ? (
                          <span className="wb-src">{sourceName(r)}</span>
                        ) : (
                          <span className="f12 t3">{t('work.filter.by_hand')}</span>
                        )}
                      </td>
                      <td className={r.fixer ? 'ell' : 'ell is-warn'}>{fixerName(r.fixer, t)}</td>
                      <td>
                        <span
                          className={`cc-tag cc-tag-${r.warn ? 'o' : TAG[r.group]} wk-state`}
                          title={workText(r.line, t)}
                        >
                          <span className="ell">{workText(r.line, t)}</span>
                        </span>
                      </td>
                      <td className="t3">{shortTime(r.updated_at, t)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
          {book.more ? (
            <button
              type="button"
              className="cc-btn cc-btn-sm cc-btn-sec wk-more"
              onClick={() => void book.older()}
            >
              {t('pj.more')}
            </button>
          ) : rows.length && !f.group && (counts?.done ?? 0) > doneOf(rows) ? (
            <button
              type="button"
              className="cc-btn cc-btn-sm cc-btn-ghost wk-more"
              onClick={() => set({ group: 'done' })}
            >
              {t('pj.older_done')}
            </button>
          ) : null}
        </div>
      </ScrollArea>
      {picked.length ? (
        <div className="row g8 wk-foot">
          <span className="f13 t2 grow">{t('pj.picked', { n: picked.length })}</span>
          <button
            type="button"
            className="cc-btn cc-btn-sm cc-btn-sec"
            onClick={() => setMarked([])}
          >
            {t('ob.cancel')}
          </button>
          <button
            type="button"
            className="cc-btn cc-btn-sm cc-btn-pri"
            onClick={() => p.onAsk(picked)}
          >
            <SparkleOutlineIcon width={13} height={13} />
            {t('ip.point')}
          </button>
        </div>
      ) : null}
    </section>
  );
}

const doneOf = (rows: WorkRow[]) => rows.filter((r) => r.group === 'done').length;
const fixerName = (x: WorkPerson | null, t: Translate) => (x ? x.name : t('work.filter.no_fixer'));
