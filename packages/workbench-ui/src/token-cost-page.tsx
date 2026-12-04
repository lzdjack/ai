// Token 费用 (06 §12, M2o-2; design PC-Token费用): the page the core draws for a Dock view declared
// with `page: "token_cost"`, and the top-bar capsule of today's cost that opens it. Both only read
// what the plugin's `summary` tool answers; 改单价 goes through its `set-price` tool. Nothing here
// stops or slows a ticket.
import type { PluginViewItem, TokenCostSummary } from '@cloudcraft/core-protocol';
import {
  BoltIcon,
  ChevronDownIcon,
  GearIcon,
  LoaderIcon,
  ScrollArea,
  useT,
} from '@cloudcraft/ui-kit';
import { useMemo, useState } from 'react';
import { refusal, useRead, type RollbackPageCalls } from './rollback-data.ts';
import { PluginMark } from './plugin-slots.tsx';

/** what the page and the capsule read through: the plugin tools and the caller's gates */
export type TokenCostCalls = RollbackPageCalls;

const DAYS = [7, 14, 30] as const;
const yuan = (n: number) => `¥${n.toFixed(1)}`;
const tokens = (n: number) =>
  n >= 1_000_000
    ? `${(n / 1_000_000).toFixed(2)} M`
    : n >= 1000
      ? `${Math.round(n / 1000)} K`
      : String(n);

function costTools(calls: TokenCostCalls, moduleId: string) {
  const run = async <T,>(project: string, tool: string, args: Record<string, unknown>) =>
    (await calls.callTool(moduleId, tool, { project_id: project, arguments: args }))
      .structuredContent as T;
  return {
    summary: (project: string, days: number) => run<TokenCostSummary>(project, 'summary', { days }),
    setPrice: (project: string, p: { model: string; input: number; output: number }) =>
      run<unknown>(project, 'set-price', p),
    async may(project: string, tool: string) {
      const caps = await calls.capabilities(project);
      return caps.items.some(
        (c) => c.module_id === moduleId && c.tool.name === tool && c.gate.allowed,
      );
    },
  };
}

export interface TokenCostPageProps {
  calls: TokenCostCalls;
  v: PluginViewItem;
  projects: { id: string; name: string }[];
  onSettings: (v: PluginViewItem) => void;
}

export function TokenCostPage(p: TokenCostPageProps) {
  const t = useT();
  const { calls, v, projects } = p;
  const tools = useMemo(() => costTools(calls, v.module_id), [calls, v.module_id]);
  const [projectId, setProjectId] = useState<string | null>(projects[0]?.id ?? null);
  const project = projects.find((x) => x.id === projectId) ?? projects[0] ?? null;
  const [days, setDays] = useState<number>(14);
  const [menu, setMenu] = useState(false);
  const [editing, setEditing] = useState(false);
  const key = project ? `${project.id}:${days}` : null;
  const sum = useRead(key, () => tools.summary(project!.id, days));
  const canSet = useRead(project?.id ?? null, () => tools.may(project!.id, 'set-price'));
  const s = sum.data;

  return (
    <>
      <main className="glass panel col grow wb-main tc-main">
        <header className="row g14 tc-head">
          <PluginMark item={v} size={46} />
          <div className="col grow" style={{ minWidth: 0 }}>
            <h1 className="ell">{v.title}</h1>
            <div className="f13 t3 ell">{t('tc.sub')}</div>
          </div>
          {projects.length > 1 ? (
            <span style={{ position: 'relative' }}>
              <button
                type="button"
                className="cc-select tc-project"
                aria-expanded={menu}
                onClick={() => setMenu(!menu)}
              >
                <span className="cc-sel-val ell">{project?.name}</span>
                <span className="cc-sel-caret">
                  <ChevronDownIcon width={13} height={13} />
                </span>
              </button>
              {menu ? (
                <>
                  <div className="ik-popscrim" onClick={() => setMenu(false)} />
                  <div className="cc-menu ik-pop" style={{ right: 0, minWidth: 180 }}>
                    {projects.map((x) => (
                      <button
                        key={x.id}
                        type="button"
                        className={`cc-menu-item${x.id === project?.id ? ' is-selected' : ''}`}
                        onClick={() => {
                          setProjectId(x.id);
                          setMenu(false);
                        }}
                      >
                        <span className="cc-mi-main">
                          <b>{x.name}</b>
                        </span>
                      </button>
                    ))}
                  </div>
                </>
              ) : null}
            </span>
          ) : project ? (
            <span className="cc-select tc-project is-static">
              <span className="cc-sel-val ell">{project.name}</span>
            </span>
          ) : null}
          <div className="cc-seg" role="tablist">
            {DAYS.map((d) => (
              <span
                key={d}
                role="tab"
                aria-selected={d === days}
                className={d === days ? 'on' : undefined}
                onClick={() => setDays(d)}
              >
                {t('tc.days', { n: d })}
              </span>
            ))}
          </div>
          {v.has_settings ? (
            <button
              type="button"
              className="cc-btn cc-btn-md cc-btn-sec"
              onClick={() => p.onSettings(v)}
            >
              <GearIcon width={14} height={14} />
              {t('tc.settings')}
            </button>
          ) : null}
        </header>
        <ScrollArea className="grow tc-body">
          {!project ? (
            <div className="f13 t3 tc-blank">{t('tc.no_project')}</div>
          ) : sum.error ? (
            <div className="col g10 tc-blank">
              <span className="f13" style={{ color: 'var(--ink-red)' }}>
                {sum.error}
              </span>
              <span>
                <button type="button" className="cc-btn cc-btn-sm cc-btn-sec" onClick={sum.reload}>
                  {t('tc.retry')}
                </button>
              </span>
            </div>
          ) : !s ? (
            <div className="row g8 f13 t3 tc-blank">
              <LoaderIcon width={14} height={14} className="wb-spin" />
              {t('tc.loading')}
            </div>
          ) : (
            <Summary s={s} />
          )}
        </ScrollArea>
      </main>
      <aside className="glass panel col tc-rail">
        <ScrollArea className="grow">
          <div className="col g14 tc-rail-in">
            <section className="card tc-card">
              <div className="row tc-card-h">
                <span className="f13 w6 t2 grow">{t('tc.prices')}</span>
                {canSet.data ? (
                  <button
                    type="button"
                    className="rv-plain f13 w7 wb-link"
                    onClick={() => setEditing(true)}
                  >
                    {t('tc.edit_price')}
                  </button>
                ) : null}
              </div>
              {s?.prices.length ? (
                s.prices.map((x) => (
                  <div key={x.model} className="tc-price">
                    <div className="f14 w7 ell" title={x.model}>
                      {x.model}
                    </div>
                    <div className="row f12 t3">
                      <span className="grow">{t('tc.in', { v: x.input })}</span>
                      <span>{t('tc.out', { v: x.output })}</span>
                    </div>
                  </div>
                ))
              ) : s ? (
                <div className="f12 t3 tc-price">{t('tc.no_prices')}</div>
              ) : null}
              {s?.unpriced.length ? (
                <div className="f13 tc-unpriced" title={s.unpriced.join(', ')}>
                  {t('tc.unpriced', { n: s.unpriced.length })}
                </div>
              ) : null}
            </section>
            <section className="card tc-card">
              <div className="f13 w6 t2">{t('tc.capsule_t')}</div>
              <p className="f13 t2 tc-note">{t('tc.capsule_b')}</p>
            </section>
            <section className="card tc-card">
              <div className="f13 w6 t2">{t('tc.how_t')}</div>
              <p className="f13 t2 tc-note">{t('tc.how_b')}</p>
            </section>
          </div>
        </ScrollArea>
      </aside>
      {editing && project && s ? (
        <PriceDialog
          models={[...new Set([...s.prices.map((x) => x.model), ...s.unpriced])]}
          prices={s.prices}
          first={s.unpriced[0] ?? s.prices[0]?.model ?? ''}
          save={(x) => tools.setPrice(project.id, x).then(sum.reload)}
          onClose={() => setEditing(false)}
        />
      ) : null}
    </>
  );
}

function Summary({ s }: { s: TokenCostSummary }) {
  const t = useT();
  const top = s.daily.reduce(
    (m, d) => (d.cost > m.cost ? d : m),
    s.daily[0] ?? { day: '', cost: 0 },
  );
  const scale = top.cost || 1;
  const stats = [
    { label: t('tc.today'), value: s.today.cost, sub: t('tc.today_sub', s.today) },
    {
      label: t('tc.period', { n: s.days }),
      value: s.period.cost,
      sub: t('tc.per_day', { v: yuan(s.period.per_day) }),
    },
    {
      label: t('tc.per_ticket'),
      value: s.per_ticket.cost,
      sub: t('tc.tickets', { n: s.per_ticket.tickets }),
    },
    { label: t('tc.assistant'), value: s.assistant.cost, sub: t('tc.assistant_sub') },
  ];
  return (
    <div className="col g14 tc-in">
      <div className="tc-stats">
        {stats.map((x) => (
          <div key={x.label} className="card tc-card tc-stat">
            <div className="f13 t2">{x.label}</div>
            <div className="tc-big">{yuan(x.value)}</div>
            <div className="f13 t3">{x.sub}</div>
          </div>
        ))}
      </div>
      <section className="card tc-card">
        <div className="row">
          <span className="f16 w7 grow">{t('tc.daily')}</span>
          {top.cost ? (
            <span className="f13 t3">
              {t('tc.peak', { day: top.day.slice(5), v: yuan(top.cost) })}
            </span>
          ) : null}
        </div>
        <div className="tc-bars">
          {s.daily.map((d, i) => (
            <div key={d.day} className="col tc-bar-col" title={`${d.day} ${yuan(d.cost)}`}>
              <div className="tc-bar-well">
                <div
                  className={`tc-bar${i === s.daily.length - 1 ? ' is-today' : ''}`}
                  style={{ height: `${Math.max(d.cost ? 4 : 0, (d.cost / scale) * 100)}%` }}
                />
              </div>
              <span className="f12 t3">{Number(d.day.slice(8))}</span>
            </div>
          ))}
        </div>
      </section>
      <section className="card tc-card">
        <div className="row">
          <span className="f16 w7 grow">{t('tc.top')}</span>
          <span className="f13 t3">{t('tc.recent', { n: s.days })}</span>
        </div>
        {s.top.length ? (
          <table className="tc-table">
            <thead>
              <tr>
                <th>{t('tc.col.no')}</th>
                <th>{t('tc.col.title')}</th>
                <th>{t('tc.col.rounds')}</th>
                <th>{t('tc.col.input')}</th>
                <th>{t('tc.col.output')}</th>
                <th className="is-r">{t('tc.col.cost')}</th>
              </tr>
            </thead>
            <tbody>
              {s.top.map((x) => (
                <tr key={x.ticket_id}>
                  <td className="mono tc-no">{x.ticket_no}</td>
                  <td className="ell" title={x.title}>
                    {x.title}
                  </td>
                  <td>{t('tc.rounds', { n: x.rounds })}</td>
                  <td>{tokens(x.input)}</td>
                  <td>{tokens(x.output)}</td>
                  <td className="is-r w7">{yuan(x.cost)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <div className="f13 t3" style={{ padding: '18px 0 6px' }}>
            {t('tc.none')}
          </div>
        )}
      </section>
    </div>
  );
}

function PriceDialog(p: {
  models: string[];
  prices: TokenCostSummary['prices'];
  first: string;
  save: (x: { model: string; input: number; output: number }) => Promise<unknown>;
  onClose: () => void;
}) {
  const t = useT();
  const of = (m: string) => p.prices.find((x) => x.model === m);
  const [model, setModel] = useState(p.first);
  const [input, setInput] = useState(String(of(p.first)?.input ?? ''));
  const [output, setOutput] = useState(String(of(p.first)?.output ?? ''));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const pick = (m: string) => {
    setModel(m);
    const x = of(m);
    if (x) {
      setInput(String(x.input));
      setOutput(String(x.output));
    }
  };
  const ok = model.trim() && input !== '' && output !== '' && +input >= 0 && +output >= 0;
  const submit = () => {
    if (!ok || busy) return;
    setBusy(true);
    setError(null);
    p.save({ model: model.trim(), input: +input, output: +output }).then(p.onClose, (e) => {
      setError(refusal(e).text);
      setBusy(false);
    });
  };
  return (
    <>
      <div className="cc-scrim" onClick={p.onClose} />
      <div className="cc-dialog cc-dialog-sm tc-dlg" role="dialog" aria-modal="true">
        <div className="row g10">
          <span className="tc-dlg-ic">
            <BoltIcon width={16} height={16} />
          </span>
          <div className="f16 w7 grow">{t('tc.dlg.title')}</div>
        </div>
        <div className="f12 t3" style={{ marginTop: 6 }}>
          {t('tc.dlg.sub')}
        </div>
        <label className="col g6 tc-field">
          <span className="f12 w6 t2">{t('tc.dlg.model')}</span>
          <input
            className="cc-input"
            list="tc-models"
            value={model}
            onChange={(e) => pick(e.target.value)}
          />
          <datalist id="tc-models">
            {p.models.map((m) => (
              <option key={m} value={m} />
            ))}
          </datalist>
        </label>
        <div className="row g10">
          <label className="col g6 grow tc-field">
            <span className="f12 w6 t2">{t('tc.dlg.input')}</span>
            <input
              className="cc-input"
              inputMode="decimal"
              value={input}
              onChange={(e) => setInput(e.target.value.replace(/[^\d.]/g, ''))}
            />
          </label>
          <label className="col g6 grow tc-field">
            <span className="f12 w6 t2">{t('tc.dlg.output')}</span>
            <input
              className="cc-input"
              inputMode="decimal"
              value={output}
              onChange={(e) => setOutput(e.target.value.replace(/[^\d.]/g, ''))}
            />
          </label>
        </div>
        {error ? (
          <div className="f12" style={{ color: 'var(--ink-red)', marginTop: 10 }}>
            {error}
          </div>
        ) : null}
        <div className="row g8" style={{ marginTop: 18, justifyContent: 'flex-end' }}>
          <button type="button" className="cc-btn cc-btn-md cc-btn-sec" onClick={p.onClose}>
            {t('tc.dlg.cancel')}
          </button>
          <button
            type="button"
            className="cc-btn cc-btn-md cc-btn-pri"
            disabled={!ok || busy}
            onClick={submit}
          >
            {t('tc.dlg.save')}
          </button>
        </div>
      </div>
    </>
  );
}

/**
 * 「今日费用 ¥x」 in the top bar: today's cost of every project the caller may look at, and the
 * assistant's once (it is the same in each answer). A click opens the page.
 */
export function TokenCostCapsule(p: {
  calls: TokenCostCalls;
  v: PluginViewItem;
  projects: { id: string; name: string }[];
  onOpen: () => void;
}) {
  const t = useT();
  const tools = useMemo(() => costTools(p.calls, p.v.module_id), [p.calls, p.v.module_id]);
  const ids = p.projects.map((x) => x.id).join();
  const today = useRead(ids || null, async () => {
    const all = await Promise.all(
      p.projects.map(async (x) =>
        (await tools.may(x.id, 'summary').catch(() => false))
          ? tools.summary(x.id, 7).catch(() => null)
          : null,
      ),
    );
    const got = all.filter((x): x is TokenCostSummary => !!x);
    if (!got.length) return null;
    return got.reduce((n, x) => n + x.today.cost, 0) + got[0]!.assistant.today;
  });
  if (today.data === null) return null;
  return (
    <button
      type="button"
      className={`pill glass cc-status-pill pl-capsule tc-capsule is-${today.error ? 'warning' : 'neutral'}`}
      title={p.v.module_name}
      onClick={today.error ? today.reload : p.onOpen}
    >
      <BoltIcon width={14} height={14} className="tc-capsule-ic" />
      <span className="ell">
        {today.error
          ? t('pl.down.capsule', { name: p.v.title })
          : today.data === undefined
            ? p.v.title
            : t('tc.capsule', { v: yuan(today.data) })}
      </span>
    </button>
  );
}
