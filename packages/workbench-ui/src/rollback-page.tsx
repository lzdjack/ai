// 紧急回滚 (01 §3.2, §10.10; 06 §7.4 item 4; designs PC-紧急回滚, PC-空状态-2 第 2 格): the page the core
// draws for a Dock view declared with `page: "rollback"`. Left: the application, the environment and
// what was released; middle: what going back would change; right: the confirmation and, kept apart,
// the three results. Nothing here runs by itself: a person types the environment's code.
import type { PluginViewItem, RollbackHistoryEntry } from '@cloudcraft/core-protocol';
import {
  ChevronDownIcon,
  GlobeIcon,
  HistoryIcon,
  LoaderIcon,
  MessageQuestionIcon,
  RefreshIcon,
  ScrollArea,
  ServerIcon,
  useT,
} from '@cloudcraft/ui-kit';
import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import {
  appKey,
  appName,
  isOpen,
  placeKey,
  rollbackTools,
  suggested,
  useRead,
  versionOf,
  type Place,
  type RollbackPageCalls,
  type Rolled,
} from './rollback-data.ts';
import { ConfirmCard, DiffBody, ResultCard, RowNotice, Steps, stamp } from './rollback-parts.tsx';

const POLL_MS = 1500;

export interface RollbackPageProps {
  calls: RollbackPageCalls;
  v: PluginViewItem;
  projects: { id: string; name: string }[];
  /** a rollback to open on (from its notice) */
  focus?: string | null;
  /** 设置 → 我的账号 */
  onAccounts: () => void;
  /** 设置 → 执行器 */
  onRunners: () => void;
}

export function RollbackPage(p: RollbackPageProps) {
  const t = useT();
  const { calls, v, projects, focus } = p;
  const tools = useMemo(() => rollbackTools(calls, v.module_id), [calls, v.module_id]);
  const all = useRead(projects.length ? projects.map((x) => x.id).join() : null, () =>
    tools.load(projects),
  );
  const places = useMemo(() => all.data?.places ?? [], [all.data]);
  const [at, setAt] = useState<string | null>(null);
  const place = places.find((x) => placeKey(x) === at) ?? places[0] ?? null;
  const [row, setRow] = useState<Rolled | null>(null);
  // what has been seen of a rollback since the page read them
  const [seen, setSeen] = useState<Record<string, Rolled>>({});
  const show = useCallback((r: Rolled) => {
    setRow(r);
    setSeen((m) => ({ ...m, [r.id]: r }));
  }, []);
  const rows = useMemo(() => {
    const read = (all.data?.rows ?? []).filter((r) => !seen[r.id]);
    return [...Object.values(seen), ...read].sort((a, b) =>
      b.created_at.localeCompare(a.created_at),
    );
  }, [all.data, seen]);
  const [menu, setMenu] = useState(false);
  const [stale, setStale] = useState(false);

  // a rollback asked for from its notice, else one still under way, is what opens first
  useEffect(() => {
    const rows = all.data?.rows ?? [];
    const r = rows.find((x) => x.id === focus) ?? rows.find(isOpen);
    if (!r) return;
    setAt(placeKey(r));
    setRow(r);
  }, [all.data, focus]);

  const history = useRead(place ? placeKey(place) : null, () => tools.history(place!));
  const items = history.data?.items ?? [];
  // no release executor would read the provider: said at once, nothing waits (M2q-1)
  const offline = !row && history.code === 'rollback.no_executor';
  const lastRunner = all.data?.executor ?? null;
  const [chosen, setChosen] = useState<{ at: string; revision: string } | null>(null);
  const picked =
    items.find((e) => chosen?.at === at && e.revision === chosen.revision && !e.active) ??
    suggested(items);
  const preview = useRead(
    place && picked && !row ? `${placeKey(place)}@${picked.revision}` : null,
    () => tools.preview(place!, picked!.revision),
  );

  const go = (x: Place) => {
    setAt(placeKey(x));
    setRow(null);
    setStale(false);
    setMenu(false);
  };
  const pick = (e: RollbackHistoryEntry) => {
    if (!place) return;
    setAt(placeKey(place));
    setRow(null);
    setStale(false);
    setChosen({ at: placeKey(place), revision: e.revision });
  };
  const { reload: rereadHistory } = history;
  const { reload: rereadPreview } = preview;
  const again = useCallback(() => {
    setRow(null);
    rereadHistory();
    rereadPreview();
  }, [rereadHistory, rereadPreview]);

  // follow it to its end; the live version having moved on means: look and confirm again
  const following = row && isOpen(row) ? `${row.project_id} ${row.id}` : null;
  useEffect(() => {
    if (!following) return;
    const [project, id] = following.split(' ') as [string, string];
    let live = true;
    const timer = setInterval(() => {
      tools.status(project, id).then(
        (r) => {
          if (!live) return;
          if (r.failure === 'live_changed') {
            setStale(true);
            again();
          } else show(r);
        },
        () => undefined,
      );
    }, POLL_MS);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [following, tools, again, show]);
  // what is live changed: the list says so
  const finished = row && !isOpen(row) ? row.id : null;
  useEffect(() => {
    if (finished) rereadHistory();
  }, [finished, rereadHistory]);

  if (projects.length && all.loading)
    return (
      <Blank>
        <Busy text={t('rb.loading')} />
      </Blank>
    );
  if (all.error || !place)
    return (
      <Blank>
        <Empty
          title={t(all.error ? 'rb.failed' : 'rb.no_target')}
          body={all.error ?? t('rb.no_target_body')}
        >
          {all.error ? (
            <button type="button" className="cc-btn cc-btn-sm cc-btn-sec" onClick={all.reload}>
              {t('rb.retry')}
            </button>
          ) : null}
        </Empty>
      </Blank>
    );

  const apps = places.filter((x, i) => places.findIndex((y) => appKey(y) === appKey(x)) === i);
  const envs = places.filter((x) => appKey(x) === appKey(place));
  const other = envs.find((x) => x.environment_id !== place.environment_id) ?? null;
  const app = appName(place);
  const prod = place.env_tier === 'production';
  const only = history.data && (history.data.empty_reason || !picked);
  const waiting = rows.find(
    (r) =>
      r.repo_id === place.repo_id &&
      r.environment_id === place.environment_id &&
      !['cancelled', 'failed'].includes(r.status),
  );
  const unverified =
    waiting && waiting.status === 'done' && waiting.verification.business === 'pending'
      ? waiting
      : null;
  const live = row ? row.from : preview.data?.live;
  const target = row ? row.to : (preview.data?.target ?? picked);
  const targetAt = items.find((e) => e.revision === target?.revision)?.at;
  const step = row ? 3 : preview.data ? 1 : 0;

  return (
    <>
      <section className="glass panel col rb-left">
        <div className="row rb-left-h">
          <span className="f18 w7 grow">{v.title}</span>
        </div>
        <div className="rb-label">{t('rb.app')}</div>
        <div className="rb-pick">
          <button
            type="button"
            className="row g10 rb-app"
            aria-expanded={menu}
            onClick={() => setMenu(!menu)}
          >
            <span className="rb-app-ic">
              <GlobeIcon width={14} height={14} />
            </span>
            <span className="col grow" style={{ minWidth: 0 }}>
              <span className="f13 w6 ell">{app}</span>
              <span className="f11 t3 ell">{place.connector_name}</span>
            </span>
            <ChevronDownIcon width={13} height={13} style={{ color: 'var(--text-3)' }} />
          </button>
          {menu ? (
            <>
              <div className="ik-popscrim" onClick={() => setMenu(false)} />
              <div className="cc-menu ik-pop rb-menu">
                {apps.map((x) => (
                  <button
                    key={appKey(x)}
                    type="button"
                    className={`cc-menu-item${appKey(x) === appKey(place) ? ' is-selected' : ''}`}
                    onClick={() => go(x)}
                  >
                    <span className="cc-mi-main">
                      <b>{appName(x)}</b>
                      <em>{x.project_name}</em>
                    </span>
                  </button>
                ))}
              </div>
            </>
          ) : null}
        </div>
        <div className="rb-label is-next">{t('rb.env')}</div>
        <div className="cc-seg cc-seg-sm rb-envs" role="tablist">
          {envs.map((x) => {
            const on = x.environment_id === place.environment_id;
            return (
              <span
                key={x.environment_id}
                role="tab"
                aria-selected={on}
                className={`ell${on ? ' on' : ''}${on && x.env_tier === 'production' ? ' is-prod' : ''}`}
                onClick={() => go(x)}
              >
                {x.env_code} {x.environment_name}
              </span>
            );
          })}
        </div>
        {place.labels.length ? (
          <div className="row g6 rb-labels">
            {place.labels.map((x) => (
              <span key={x} className="rb-chip">
                {x}
              </span>
            ))}
          </div>
        ) : null}
        <div className="row g6 rb-group">
          {only ? t('rb.history') : t('rb.history_pick')}
          {only ? <span>{items.length}</span> : null}
        </div>
        <ScrollArea style={{ flex: 1, minHeight: 0 }}>
          <div className="col g2" role="radiogroup" aria-label={t('rb.history')}>
            {history.loading ? (
              <Busy text={t('rb.reading', { name: place.connector_name })} />
            ) : null}
            {offline ? (
              <div className="row g8 f12 t3 rb-ph is-offline">
                <ServerIcon width={13} height={13} />
                <span className="grow">{t('rb.no_executor.list')}</span>
              </div>
            ) : null}
            {items.map((e) => (
              <HistoryRow
                key={e.revision}
                e={e}
                on={!row && !only && e.revision === picked?.revision}
                onPick={e.active ? undefined : () => pick(e)}
              />
            ))}
            {only ? <div className="rb-ph" /> : null}
          </div>
        </ScrollArea>
        <div className="f11 t3 rb-foot">{t('rb.foot', { name: place.connector_name })}</div>
      </section>
      <main className="glass panel col grow wb-main">
        {!row && history.loading ? (
          <Busy text={t('rb.reading', { name: place.connector_name })} page />
        ) : offline ? (
          <Empty
            icon={<ServerIcon width={24} height={24} strokeWidth={2} />}
            wide
            title={t('rb.no_executor.title')}
            body={t('rb.no_executor.body', { name: place.connector_name })}
            note={
              lastRunner?.last_name && lastRunner.last_seen_at
                ? t('rb.no_executor.last', {
                    name: lastRunner.last_name,
                    at: stamp(lastRunner.last_seen_at),
                  })
                : t('rb.no_executor.never')
            }
          >
            <button type="button" className="cc-btn cc-btn-sm cc-btn-pri" onClick={history.reload}>
              <RefreshIcon width={13} height={13} />
              {t('rb.retry')}
            </button>
            <button type="button" className="cc-btn cc-btn-sm cc-btn-sec" onClick={p.onRunners}>
              {t('rb.to_runners')}
            </button>
          </Empty>
        ) : !row && history.error ? (
          <Empty title={t('rb.history_failed')} body={history.error}>
            <button type="button" className="cc-btn cc-btn-sm cc-btn-sec" onClick={history.reload}>
              {t('rb.retry')}
            </button>
            {place.account_ready ? null : (
              <button type="button" className="cc-btn cc-btn-sm cc-btn-pri" onClick={p.onAccounts}>
                {t('rb.to_accounts')}
              </button>
            )}
          </Empty>
        ) : only && !row ? (
          <Empty
            title={t(items.length ? 'rb.empty.title' : 'rb.empty.never')}
            body={t(
              `rb.empty.${!items.length ? 'never_' : items.length > 1 ? 'withdrawn_' : ''}body`,
              {
                app,
                env: place.environment_name,
                name: place.connector_name,
              },
            )}
            note={t('rb.empty.note', { name: place.connector_name })}
          >
            {apps.length > 1 ? (
              <button
                type="button"
                className="cc-btn cc-btn-sm cc-btn-sec"
                onClick={() => setMenu(true)}
              >
                {t('rb.empty.other_app')}
              </button>
            ) : null}
            {other ? (
              <button
                type="button"
                className="cc-btn cc-btn-sm cc-btn-sec"
                onClick={() => go(other)}
              >
                {t('rb.empty.other_env', { name: other.environment_name })}
              </button>
            ) : null}
          </Empty>
        ) : (
          <>
            <header className="rb-head">
              <div className="row g12">
                <span className="rb-head-ic">
                  <HistoryIcon width={20} height={20} strokeWidth={2} />
                </span>
                <div className="col grow" style={{ minWidth: 0 }}>
                  <h1 className="ell">
                    {targetAt
                      ? t('rb.title', { env: place.env_code, at: stamp(targetAt) })
                      : t('rb.title_version', {
                          env: place.env_code,
                          to: target ? versionOf(target) : '',
                        })}
                  </h1>
                  <div className="f12 t3 ell" style={{ marginTop: 2 }}>
                    {[
                      app,
                      ...place.labels,
                      live && target
                        ? t('rb.from_to', { from: versionOf(live), to: versionOf(target) })
                        : null,
                      !row && picked?.verified ? t('rb.picked_verified') : null,
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </div>
                </div>
              </div>
              <Steps at={step} done={row?.status === 'done'} />
            </header>
            <ScrollArea style={{ flex: 1, minHeight: 0 }}>
              <div className="col g14 rb-body">
                {row ? <RowNotice row={row} /> : null}
                {!row && stale ? (
                  <div className="rb-note is-orange" role="status">
                    <span className="f13">{t('rb.live_changed')}</span>
                  </div>
                ) : null}
                {!row && unverified ? (
                  <div className="row g10 rb-note is-orange">
                    <span className="f13 grow">
                      {t('rb.unverified', {
                        at: stamp(unverified.created_at),
                        to: versionOf(unverified.to),
                      })}
                    </span>
                    <button
                      type="button"
                      className="ob-lnk f12 w6"
                      onClick={() => setRow(unverified)}
                    >
                      {t('rb.unverified_open')}
                    </button>
                  </div>
                ) : null}
                {row ? (
                  <DiffBody
                    place={place}
                    rows={row.changes}
                    more={0}
                    unpublished={[]}
                    affected={row.affected_repos}
                    from={row.from}
                    to={row.to}
                    bundle={items.find((e) => e.revision === row.to.revision)?.bundle_repos ?? []}
                  />
                ) : preview.data ? (
                  <DiffBody
                    place={place}
                    rows={preview.data.rows}
                    more={preview.data.more}
                    unpublished={preview.data.unpublished}
                    affected={preview.data.affected_repos}
                    from={preview.data.live}
                    to={preview.data.target}
                    bundle={picked?.bundle_repos ?? []}
                  />
                ) : preview.error ? (
                  <Empty title={t('rb.preview_failed')} body={preview.error}>
                    <button
                      type="button"
                      className="cc-btn cc-btn-sm cc-btn-sec"
                      onClick={preview.reload}
                    >
                      {t('rb.retry')}
                    </button>
                  </Empty>
                ) : (
                  <Busy text={t('rb.previewing')} page />
                )}
              </div>
            </ScrollArea>
          </>
        )}
      </main>
      {only && !row ? null : (
        <aside className="glass panel wb-rail col g12 rb-right">
          <ConfirmCard
            key={row ? row.id : (preview.data?.preview_id ?? 'none')}
            place={place}
            prod={prod}
            offline={offline}
            row={row}
            preview={preview.data ?? null}
            tools={tools}
            onAccounts={p.onAccounts}
            onRow={(r) => {
              setStale(false);
              show(r);
            }}
            onAgain={again}
          />
          <ResultCard row={row} place={place} tools={tools} onRow={show} />
        </aside>
      )}
    </>
  );
}

function HistoryRow(p: { e: RollbackHistoryEntry; on: boolean; onPick?: () => void }) {
  const t = useT();
  const e = p.e;
  const [tone, tag] = e.active
    ? ['red', 'rb.tag.active']
    : e.withdrawn
      ? ['gray', 'rb.tag.withdrawn']
      : e.verified
        ? ['green', 'rb.tag.verified']
        : ['gray', 'rb.tag.unverified'];
  return (
    <button
      type="button"
      role="radio"
      aria-checked={p.on}
      disabled={!p.onPick}
      className={`row g10 rb-row${p.on ? ' is-on' : ''}`}
      onClick={p.onPick}
    >
      <span className={`cc-radio${p.on ? ' is-checked' : ''}`} />
      <span className="col grow" style={{ minWidth: 0 }}>
        <span className="f13 w6 ell">{e.version ?? (e.title || `#${e.revision}`)}</span>
        <span className="f11 ell rb-row-sub">
          {[stamp(e.at), e.by, e.ticket_no].filter(Boolean).join(' · ')}
        </span>
      </span>
      <span className={`wb-tag is-${tone}`}>{t(tag!)}</span>
    </button>
  );
}

const Blank = (p: { children: ReactNode }) => (
  <main className="glass panel col grow wb-main">{p.children}</main>
);

const Busy = (p: { text: string; page?: boolean }) => (
  <div className={`row g8 f12 t3 rb-busy${p.page ? ' is-page' : ''}`} role="status">
    <LoaderIcon className="pl-spin" width={13} height={13} />
    {p.text}
  </div>
);

function Empty(p: {
  title: string;
  body: string;
  note?: string;
  icon?: ReactNode;
  /** a body of two long lines */
  wide?: boolean;
  children?: ReactNode;
}) {
  return (
    <div className="col rb-empty">
      <span className="rb-empty-ic">
        {p.icon ?? <HistoryIcon width={24} height={24} strokeWidth={2} />}
      </span>
      <div className="rb-empty-h">{p.title}</div>
      <div className={`f13 t2 rb-empty-b${p.wide ? ' is-wide' : ''}`}>{p.body}</div>
      <div className="row g8" style={{ marginTop: 14 }}>
        {p.children}
      </div>
      {p.note ? (
        <div className="row g8 f12 t2 rb-empty-note">
          <MessageQuestionIcon width={13} height={13} style={{ color: 'var(--text-3)' }} />
          <span className="grow">{p.note}</span>
        </div>
      ) : null}
    </div>
  );
}
