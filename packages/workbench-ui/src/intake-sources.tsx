// 设置 → 来源采集 (06 §4.2, §4.3; 01 §10.6; design PC-设置-来源采集): whether reports come in — one card
// per ticket source with its last run, the recent intake with what became of each report, and per
// project which rule collects what. Rules are edited in the connector drawer (改 › / 更新令牌).
import type {
  CollectStatus,
  ConnectorRow,
  EnvironmentRow,
  IdentityIssueRow,
  PluginInfo,
  ProjectRow,
  RecentIntake,
  RequestView,
  TriggerRow,
} from '@cloudcraft/core-protocol';
import { Card, RefreshIcon, ScrollArea, useT } from '@cloudcraft/ui-kit';
import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import {
  SourceTag,
  ago,
  conditionSummary,
  hm,
  triggerFields,
  type IntakeCalls,
} from './intake-parts.tsx';
import { AnswerDialog, uncoveredText } from './intake-assign.tsx';
import { ConnectorDrawer } from './onboarding-drawers.tsx';
import { Mark, errText } from './onboarding-parts.tsx';
import { useOpLog } from './oplog.tsx';
import { valueText } from './source-fields.tsx';
import type { SettingsCalls } from './release-config.tsx';
import { SettingsLeft, type SettingsNav } from './settings.tsx';

type Filter = 'all' | 'todo' | 'dup';

export function IntakeSources(p: {
  calls: SettingsCalls;
  intake: IntakeCalls;
  nav: SettingsNav;
  /** no ticket source yet: open the first-run wizard at its connectors step */
  onAddSource: () => void;
  /** the plugin market, where a newer version of a connector's plugin is */
  onMarket?: () => void;
  /** something was resolved here (the menu badges follow) */
  onChanged?: () => void;
}) {
  const t = useT();
  const { calls, intake } = p;
  const [sources, setSources] = useState<CollectStatus[] | null>(null);
  const [recent, setRecent] = useState<RecentIntake[]>([]);
  const [waiting, setWaiting] = useState<RequestView[]>([]);
  /** the places a ticket can be made in */
  const [places, setPlaces] = useState<ProjectRow[]>([]);
  const [issues, setIssues] = useState<IdentityIssueRow[]>([]);
  const [connectors, setConnectors] = useState<ConnectorRow[]>([]);
  const [plugins, setPlugins] = useState<PluginInfo[]>([]);
  const [projects, setProjects] = useState<ProjectRow[]>([]);
  const [envs, setEnvs] = useState<Record<string, EnvironmentRow[]>>({});
  const [rules, setRules] = useState<TriggerRow[] | null>(null);
  const [filter, setFilter] = useState<Filter>('all');
  const [answering, setAnswering] = useState<string | null>(null);
  const [queued, setQueued] = useState<Record<string, boolean>>({});
  const [drawer, setDrawer] = useState<{ id: string; project?: string | null } | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const [ss, rs, ws, cs, pl, ps, repos] = await Promise.all([
        intake.sources(),
        intake.recent(),
        intake.waiting(),
        calls.connectors(),
        calls.plugins(),
        calls.projects(),
        calls.repos(),
      ]);
      setRecent(rs);
      setWaiting(ws);
      setConnectors(cs);
      setPlugins(pl);
      setProjects(ps);
      setPlaces(
        ps.filter((x) =>
          repos.some((r) => r.project_id === x.id && r.access_mode === 'read_write'),
        ),
      );
      setSources(ss);
      intake.issues().then(setIssues, () => setIssues([]));
      const tickets = cs.filter((c) => c.category === 'ticket_source');
      Promise.all(tickets.map((c) => calls.triggers(c.id))).then(
        (xs) => setRules(xs.flat()),
        () => setRules(null), // only people who manage projects see the rules
      );
      const e: Record<string, EnvironmentRow[]> = {};
      await Promise.all(
        ps.map(async (x) => (e[x.id] = await calls.environments(x.id).catch(() => []))),
      );
      setEnvs(e);
    } catch (e) {
      setError(errText(e));
    }
  }, [calls, intake]);
  useEffect(() => {
    void load();
  }, [load]);

  const ticketSources = connectors.filter((c) => c.category === 'ticket_source');
  const connector = (id: string) => connectors.find((c) => c.id === id);
  const projectName = (id: string | null) => projects.find((x) => x.id === id)?.name ?? '';
  const openIssue = useMemo(
    () => new Set(issues.filter((x) => x.status === 'open').map((x) => x.ticket_id)),
    [issues],
  );
  const waitingOf = (r: RecentIntake) => waiting.find((x) => x.id === r.request_id);
  const needsAction = (r: RecentIntake) =>
    r.result === 'waiting'
      ? !!waitingOf(r)
      : r.missing_people && !!r.ticket_id && openIssue.has(r.ticket_id);
  const todo = recent.filter((r) => needsAction(r) && waitingOf(r)?.status !== 'finding');

  const collect = async (id: string) => {
    setQueued((q) => ({ ...q, [id]: true }));
    try {
      await intake.collect(id);
      // the run is queued; read the outcome again shortly (the menu badge and top bar too)
      setTimeout(() => {
        setQueued((q) => ({ ...q, [id]: false }));
        void load();
        p.onChanged?.();
      }, 3000);
    } catch (e) {
      setQueued((q) => ({ ...q, [id]: false }));
      setError(errText(e));
    }
  };
  const settled = async () => {
    setAnswering(null);
    await load();
    p.onChanged?.();
  };

  const left = <SettingsLeft nav={p.nav} />;
  const opLog = useOpLog({
    calls,
    onRestored: () => {
      void load();
      p.onChanged?.();
    },
  });

  if (sources && !ticketSources.length)
    return (
      <>
        {left}
        <main className="glass panel col grow wb-main wb-empty">
          <div className="f15 w7">{t('ik.src.empty.title')}</div>
          <div className="f13 t3" style={{ marginTop: 6, maxWidth: 420, textAlign: 'center' }}>
            {t('ik.src.empty.sub')}
          </div>
          <div className="row g8" style={{ marginTop: 14 }}>
            <button type="button" className="cc-btn cc-btn-sm cc-btn-pri" onClick={p.onAddSource}>
              {t('ik.src.empty.go')}
            </button>
            {/* the last source was deleted by mistake: it can be brought back from here */}
            {opLog.button}
          </div>
        </main>
        {opLog.drawer}
      </>
    );

  const kv = (k: string, v: ReactNode) => (
    <div className="wb-kv" key={k}>
      <span className="t3">{k}</span>
      <span className="f13">{v}</span>
    </div>
  );
  const card = (s: CollectStatus) => {
    const c = connector(s.connector_id);
    const plugin = plugins.find((x) => x.id === s.plugin_id);
    const failed = s.auth_failed || s.last_run?.ok === false;
    const [tone, state] = failed
      ? ['r', t('ik.src.failed')]
      : s.stale
        ? ['o', t('ik.src.stale')]
        : !s.last_run
          ? ['n', t('ik.src.never')]
          : ['g', t('ik.src.ok')];
    const url = Object.values(s.config).find(
      (v): v is string => typeof v === 'string' && /^https?:\/\//.test(v),
    );
    const cutMin = s.last_ok_at
      ? Math.floor((Date.now() - new Date(s.last_ok_at).getTime()) / 60_000)
      : null;
    const lastOk = s.last_ok_at ? (
      failed ? (
        <>
          {hm(s.last_ok_at)} ·{' '}
          <span style={{ color: 'var(--ink-red)' }}>{t('ik.src.cut', { min: cutMin ?? 0 })}</span>
        </>
      ) : (
        t('ik.src.last_ok.v', { ago: ago(t, s.last_ok_at), n: s.last_run?.created ?? 0 })
      )
    ) : (
      t('ik.src.last_ok.none')
    );
    const button = (label: string, onClick: () => void, pri = false) => (
      <button
        type="button"
        className={`cc-btn cc-btn-sm ${pri ? 'cc-btn-pri' : 'cc-btn-sec'}`}
        onClick={onClick}
      >
        {label}
      </button>
    );
    return (
      <Card
        key={s.connector_id}
        className="col"
        style={{
          flex: '1 1 300px',
          minWidth: 0,
          padding: '14px 16px 10px',
          ...(failed
            ? { boxShadow: '0 0 0 2px color-mix(in srgb, var(--red) 55%, transparent)' }
            : {}),
        }}
      >
        <div className="row g10">
          <Mark plugin={plugin} name={s.name} size={30} />
          <span className="f15 w7 grow ell">{s.name}</span>
          <span className={`cc-tag cc-tag-${tone}`}>{state}</span>
        </div>
        <div style={{ marginTop: 8 }}>
          {failed ? (
            <>
              {kv(t('ik.src.last_ok'), lastOk)}
              {kv(
                t('ik.src.retry'),
                s.next_run_at
                  ? t('ik.src.retry.v', { n: s.last_run?.attempts ?? 0, at: hm(s.next_run_at) })
                  : t('ik.src.retry.v_nonext', { n: s.last_run?.attempts ?? 0 }),
              )}
            </>
          ) : (
            <>
              {url ? kv(t('ik.src.addr'), <span className="mono f12">{strip(url)}</span>) : null}
              {c
                ? kv(t('ik.src.token'), <span className="mono f12">{c.credential_hint}</span>)
                : null}
              {kv(
                t('ik.src.every'),
                t('ik.src.every.v', { min: Math.round(s.poll_interval_sec / 60) }),
              )}
              {kv(t('ik.src.last_ok'), lastOk)}
            </>
          )}
        </div>
        {failed && s.last_run?.error ? (
          <div
            className="wb-log t2"
            style={{
              marginTop: 8,
              padding: '8px 10px',
              borderRadius: 10,
              background: 'color-mix(in srgb, var(--red) 7%, transparent)',
            }}
          >
            <div className="ln" style={{ whiteSpace: 'pre-wrap', wordBreak: 'break-all' }}>
              <span className="ts">{hm(s.last_run.finished_at ?? s.last_run.started_at)}</span>
              <span>{s.last_run.error}</span>
            </div>
          </div>
        ) : null}
        <span className="grow" />
        <div className="row g8" style={{ marginTop: 10 }}>
          <span className="f12 t3 grow">
            {queued[s.connector_id]
              ? t('ik.src.queued')
              : failed
                ? s.auth_failed
                  ? t('ik.src.auth_note')
                  : t('ik.src.err_note')
                : ''}
          </span>
          {failed ? (
            <>
              {button(t('ik.src.retry_now'), () => void collect(s.connector_id))}
              {s.auth_failed && c
                ? button(t('ik.src.renew'), () => setDrawer({ id: c.id }), true)
                : null}
            </>
          ) : (
            <button
              type="button"
              className="cc-btn cc-btn-sm cc-btn-sec"
              disabled={!!queued[s.connector_id]}
              onClick={() => void collect(s.connector_id)}
            >
              <RefreshIcon width={13} height={13} />
              {t('ik.src.collect')}
            </button>
          )}
        </div>
      </Card>
    );
  };

  const resultOf = (r: RecentIntake): [string, string] => {
    if (r.result === 'waiting') {
      const w = waitingOf(r);
      if (!w) return ['n', t('ik.res.settled')];
      if (w.reason === 'skipped_transient') return ['o', t('ik.res.transient')];
      if (w.uncovered.length)
        return ['o', t('ik.res.no_field_rule', { what: uncoveredText(t, w.uncovered) })];
      const names = w.candidate_project_ids.map(projectName).filter(Boolean);
      return [
        'o',
        names.length > 1
          ? t('ik.res.multi', { names: names.join(t('ik.res.multi.or')) })
          : t('ik.res.waiting'),
      ];
    }
    if (r.missing_people && r.ticket_id && openIssue.has(r.ticket_id))
      return ['o', t('ik.res.created_missing')];
    const tone: Record<string, string> = {
      created: 'g',
      waiting_onboard: 'o',
      duplicate: 'n',
      reentered: 'b',
      updated: 'n',
    };
    return [tone[r.result] ?? 'n', t(`ik.res.${r.result}`)];
  };
  const rows = recent.filter((r) =>
    filter === 'todo' ? needsAction(r) : filter === 'dup' ? r.result === 'duplicate' : true,
  );

  const asked = waiting.find((x) => x.id === answering);

  const action = (r: RecentIntake) => {
    if (!needsAction(r)) return null;
    if (r.result !== 'waiting')
      return (
        <button type="button" className="ob-lnk w6" onClick={() => p.nav.onNav?.('members')}>
          {t('ik.recent.go_bind')}
        </button>
      );
    if (waitingOf(r)?.status === 'finding')
      return <span className="f12 t3">{t('request.row.finding')}</span>;
    return (
      <button type="button" className="ob-lnk w6" onClick={() => setAnswering(r.request_id)}>
        {t('ik.recent.answer')}
      </button>
    );
  };

  const today = new Date().toDateString();
  const day = recent.filter((r) => new Date(r.at).toDateString() === today);
  /** how many of today's reports wait for the same value */
  const waitingToday = (r: RequestView) => {
    const [v] = r.uncovered;
    return waiting.filter(
      (x) =>
        x.source?.connector_id === r.source?.connector_id &&
        new Date(x.created_at).toDateString() === today &&
        x.uncovered.some((u) => u.key === v?.key && u.id === v?.id),
    ).length;
  };
  const stat = (n: number, label: string, color?: string) => (
    <div className="col grow">
      <span className="w7" style={{ fontSize: 24, lineHeight: 1.2, color }}>
        {n}
      </span>
      <span className="f11 t3">{label}</span>
    </div>
  );

  const ruleOf = (projectId: string | null, c: ConnectorRow) =>
    rules?.find((x) => x.project_id === projectId && x.connector_id === c.id);
  // each project, then the rule that names none
  const ruled: { id: string | null; name: string }[] = [
    ...projects,
    ...(ticketSources.some((c) => ruleOf(null, c)) ? [{ id: null, name: t('ik.cd.any') }] : []),
  ];
  const ruleLine = (projectId: string | null, c: ConnectorRow) => {
    const r = ruleOf(projectId, c);
    if (!r) return t('ik.rules.none', { name: c.name });
    const plugin = plugins.find((x) => x.id === c.plugin_id);
    const fields = triggerFields(plugin?.trigger_schema);
    const env = r.env_field_mapping.default;
    return t('ik.rules.line', {
      name: c.name,
      cond: [
        conditionSummary(t, fields, r.condition),
        ...r.field_conditions.map((x) =>
          t('ik.rules.field', {
            field: c.ticket_fields.find((f) => f.key === x.key)?.name ?? x.key,
            values: x.values.map((v) => valueText(t, v)).join(t('ik.sep')),
          }),
        ),
      ]
        .filter(Boolean)
        .join(' · '),
      env: env
        ? ((projectId ? envs[projectId] : Object.values(envs).flat())?.find(
            (e) => e.env_code === env,
          )?.name ?? env)
        : t('ik.cd.env.first'),
    });
  };
  const editRule = (projectId: string | null) => {
    const c =
      ticketSources.find((x) =>
        rules?.some((r) => r.project_id === projectId && r.connector_id === x.id),
      ) ?? ticketSources[0];
    if (c) setDrawer({ id: c.id, project: projectId });
  };
  const editing = drawer ? connector(drawer.id) : undefined;

  return (
    <>
      {left}
      <main className="glass panel col grow wb-main">
        <header className="wb-head row g10">
          <div className="col grow">
            <h1>{t('ik.src.title')}</h1>
            <div className="f12 t3" style={{ marginTop: 2 }}>
              {t('ik.src.sub')}
            </div>
          </div>
          {opLog.button}
        </header>
        <ScrollArea style={{ flex: 1, minHeight: 0 }}>
          <div className="col g14" style={{ padding: '14px 22px 22px' }}>
            {error ? <div className="ob-err">{error}</div> : null}
            {!sources ? (
              <div className="f13 t3">{t('set.loading')}</div>
            ) : (
              <>
                <div className="row g14" style={{ alignItems: 'stretch', flexWrap: 'wrap' }}>
                  {sources.map(card)}
                </div>
                <Card style={{ padding: '12px 16px 4px' }}>
                  <div className="row g8" style={{ marginBottom: 6 }}>
                    <span className="wb-sec grow">{t('ik.recent.title')}</span>
                    <div className="cc-seg cc-seg-xs">
                      {(['all', 'todo', 'dup'] as const).map((f) => (
                        <button
                          key={f}
                          type="button"
                          className={filter === f ? 'on' : undefined}
                          onClick={() => setFilter(f)}
                        >
                          {f === 'all'
                            ? t('ik.recent.all')
                            : f === 'todo'
                              ? t('ik.recent.todo', { n: todo.length })
                              : t('ik.recent.dup')}
                        </button>
                      ))}
                    </div>
                  </div>
                  {rows.length ? (
                    <table className="wb-tbl ik-tbl">
                      <thead>
                        <tr>
                          <th className="is-fit">{t('ik.recent.c.time')}</th>
                          <th className="is-fit">{t('ik.recent.c.src')}</th>
                          <th>{t('ik.recent.c.ticket')}</th>
                          <th className="is-fit">{t('ik.recent.c.project')}</th>
                          <th className="is-fit">{t('ik.recent.c.result')}</th>
                          <th className="is-fit" />
                        </tr>
                      </thead>
                      <tbody>
                        {rows.map((r) => {
                          const [tone, text] = resultOf(r);
                          return (
                            <tr key={`${r.connector_id}-${r.external_id}-${r.at}`}>
                              <td className="mono f12 t3">{hm(r.at)}</td>
                              <td>
                                <SourceTag
                                  connector={connector(r.connector_id)}
                                  connectors={connectors}
                                />
                              </td>
                              <td className="is-fill">
                                <span className="mono f12 w6">{r.key}</span>{' '}
                                <span className="t2">{r.title}</span>
                              </td>
                              <td className="t2">{projectName(r.project_id) || '—'}</td>
                              <td>
                                <span className={`cc-tag cc-tag-${tone}`}>{text}</span>
                              </td>
                              <td style={{ textAlign: 'right' }}>{action(r)}</td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  ) : (
                    <div className="f12 t3" style={{ padding: '10px 0' }}>
                      {t('ik.recent.empty')}
                    </div>
                  )}
                  <div
                    className="f12 t3"
                    style={{ padding: '8px 0', borderTop: '1px solid var(--hair)' }}
                  >
                    {t('ik.recent.note')}
                  </div>
                </Card>
              </>
            )}
          </div>
        </ScrollArea>
      </main>
      <aside className="glass panel col g12 wb-rail">
        <ScrollArea style={{ flex: 1, minHeight: 0 }}>
          <div className="col g12">
            <Card style={{ padding: '12px 14px' }}>
              <div className="wb-mini">{t('ik.today')}</div>
              <div className="row g8" style={{ marginTop: 8 }}>
                {stat(day.length, t('ik.today.got'))}
                {stat(
                  day.filter((r) => r.result === 'created').length,
                  t('ik.today.created'),
                  'var(--ink-green)',
                )}
                {stat(
                  day.filter((r) => r.result === 'duplicate').length,
                  t('ik.today.dup'),
                  'var(--text-3)',
                )}
                {stat(day.filter(needsAction).length, t('ik.today.todo'), 'var(--ink-orange)')}
              </div>
            </Card>
            {rules ? (
              <Card style={{ padding: '12px 14px 4px' }}>
                <div className="wb-mini">{t('ik.rules.title')}</div>
                {ruled.length ? (
                  ruled.map((x) => (
                    <div
                      key={x.id ?? 'any'}
                      className="col g4"
                      style={{ padding: '8px 0', borderTop: '1px solid var(--hair)' }}
                    >
                      <div className="row">
                        <span className="f13 w6 grow ell">{x.name}</span>
                        <button type="button" className="ob-lnk f12" onClick={() => editRule(x.id)}>
                          {t('ik.rules.edit')}
                        </button>
                      </div>
                      {ticketSources
                        .filter((c) => x.id || ruleOf(null, c))
                        .map((c) => (
                          <span key={c.id} className="f12 t2">
                            {ruleLine(x.id, c)}
                          </span>
                        ))}
                    </div>
                  ))
                ) : (
                  <div className="f12 t3" style={{ padding: '8px 0' }}>
                    {t('ik.rules.empty')}
                  </div>
                )}
              </Card>
            ) : null}
            <Card style={{ padding: '12px 14px' }}>
              <div className="wb-mini">{t('ik.lost.title')}</div>
              <div className="f12 t2" style={{ marginTop: 6, lineHeight: 1.6 }}>
                {t('ik.lost.body')}
              </div>
            </Card>
          </div>
        </ScrollArea>
      </aside>
      {editing ? (
        <ConnectorDrawer
          calls={calls}
          plugins={plugins}
          connector={editing}
          focusProject={drawer?.project}
          onClose={() => setDrawer(null)}
          onTouched={() => void load()}
          onMarket={p.onMarket}
          onSaved={() => {
            setDrawer(null);
            void load();
            p.onChanged?.();
          }}
        />
      ) : null}
      {asked ? (
        <AnswerDialog
          request={asked}
          places={places}
          today={waitingToday(asked)}
          onAnswer={async (id) => {
            await intake.answer(asked, id);
            await settled();
          }}
          onDrop={async () => {
            await intake.drop(asked);
            await settled();
          }}
          onClose={() => setAnswering(null)}
        />
      ) : null}
      {opLog.drawer}
    </>
  );
}

const strip = (url: string) => url.replace(/^https?:\/\//, '').replace(/\/$/, '');
