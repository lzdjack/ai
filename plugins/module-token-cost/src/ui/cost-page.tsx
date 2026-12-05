// Token 费用's own page (design PC-Token费用), opened by the workbench on its Dock entry as an MCP App
// (docs/06 §12.2 「两种渲染」): the main area and the rail. It reads what the `summary` tool answers for
// one of the projects the workbench gave it; 改单价 goes through `set-price`, offered only where the
// workbench says the viewer may call it. Nothing here stops or slows a ticket.
import type { TokenCostSummary } from '@cloudcraft/core-protocol';
import {
  BoltIcon,
  ChevronDownIcon,
  GearIcon,
  LoaderIcon,
  ScrollArea,
  useT,
} from '@cloudcraft/ui-kit';
import type { AppHost, CloudcraftApp } from '@cloudcraft/ui-kit/app';
import { useCallback, useEffect, useRef, useState } from 'react';

const DAYS = [7, 14, 30] as const;
const yuan = (n: number) => `¥${n.toFixed(1)}`;
const tokens = (n: number) =>
  n >= 1_000_000
    ? `${(n / 1_000_000).toFixed(2)} M`
    : n >= 1000
      ? `${Math.round(n / 1000)} K`
      : String(n);
const said = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** what one key reads, read again when the key changes or on reload */
function useRead<T>(key: string | null, read: () => Promise<T>) {
  const [got, setGot] = useState<{ key: string; data?: T; error?: string } | null>(null);
  const [round, setRound] = useState(0);
  const fn = useRef(read);
  fn.current = read;
  useEffect(() => {
    if (key === null) return;
    let live = true;
    setGot(null);
    fn.current().then(
      (data) => live && setGot({ key, data }),
      (e: unknown) => live && setGot({ key, error: said(e) }),
    );
    return () => {
      live = false;
    };
  }, [key, round]);
  const reload = useCallback(() => setRound((n) => n + 1), []);
  const mine = got?.key === key ? got : null;
  return { data: mine?.data, error: mine?.error, reload };
}

/** the plugin's mark: the SVG it ships, else its initial */
function Mark(p: { icon: string | null; name: string; size: number }) {
  return (
    <span
      className={`cc-dock-ic tc-mark${p.icon ? ' is-img' : ''}`}
      style={{ width: p.size, height: p.size, borderRadius: Math.round(p.size * 0.27) }}
      aria-hidden
    >
      {p.icon ? (
        <img src={`data:image/svg+xml;utf8,${encodeURIComponent(p.icon)}`} alt="" />
      ) : (
        <b>{p.name.slice(0, 1).toUpperCase()}</b>
      )}
    </span>
  );
}

export function CostPage({ app, host }: { app: CloudcraftApp; host: AppHost }) {
  const t = useT();
  const { view, projects, has_settings } = host.cloudcraft;
  const [projectId, setProjectId] = useState<string | null>(projects[0]?.id ?? null);
  const project = projects.find((x) => x.id === projectId) ?? projects[0] ?? null;
  const [days, setDays] = useState<number>(14);
  const [menu, setMenu] = useState(false);
  const [editing, setEditing] = useState(false);
  const sum = useRead(project ? `${project.id}:${days}` : null, () =>
    app.callTool<TokenCostSummary>('summary', { days }, project!.id),
  );
  const canSet = !!project?.tools.includes('set-price');
  const s = sum.data;

  return (
    <>
      <main className="glass panel col grow tc-main">
        <header className="row g14 tc-head">
          <Mark icon={view.icon} name={view.title} size={46} />
          <div className="col grow" style={{ minWidth: 0 }}>
            <h1 className="ell">{view.title}</h1>
            <div className="f13 t3 ell">{t('sub')}</div>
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
                {t('days', { n: d })}
              </span>
            ))}
          </div>
          {has_settings ? (
            <button
              type="button"
              className="cc-btn cc-btn-md cc-btn-sec"
              onClick={() => void app.openSettings()}
            >
              <GearIcon width={14} height={14} />
              {t('settings')}
            </button>
          ) : null}
        </header>
        <ScrollArea className="grow tc-body">
          {!project ? (
            <div className="f13 t3 tc-blank">{t('no_project')}</div>
          ) : sum.error ? (
            <div className="col g10 tc-blank">
              <span className="f13" style={{ color: 'var(--ink-red)' }}>
                {sum.error}
              </span>
              <span>
                <button type="button" className="cc-btn cc-btn-sm cc-btn-sec" onClick={sum.reload}>
                  {t('retry')}
                </button>
              </span>
            </div>
          ) : !s ? (
            <div className="row g8 f13 t3 tc-blank">
              <LoaderIcon width={14} height={14} className="tc-spin" />
              {t('loading')}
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
                <span className="f13 w6 t2 grow">{t('prices')}</span>
                {canSet ? (
                  <button
                    type="button"
                    className="tc-plain f13 w7 tc-link"
                    onClick={() => setEditing(true)}
                  >
                    {t('edit_price')}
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
                      <span className="grow">{t('in', { v: x.input })}</span>
                      <span>{t('out', { v: x.output })}</span>
                    </div>
                  </div>
                ))
              ) : s ? (
                <div className="f12 t3 tc-price">{t('no_prices')}</div>
              ) : null}
              {s?.unpriced.length ? (
                <div className="f13 tc-unpriced" title={s.unpriced.join(', ')}>
                  {t('unpriced', { n: s.unpriced.length })}
                </div>
              ) : null}
            </section>
            <section className="card tc-card">
              <div className="f13 w6 t2">{t('capsule_t')}</div>
              <p className="f13 t2 tc-note">{t('capsule_b')}</p>
            </section>
            <section className="card tc-card">
              <div className="f13 w6 t2">{t('how_t')}</div>
              <p className="f13 t2 tc-note">{t('how_b')}</p>
            </section>
          </div>
        </ScrollArea>
      </aside>
      {editing && project && s ? (
        <PriceDialog
          models={[...new Set([...s.prices.map((x) => x.model), ...s.unpriced])]}
          prices={s.prices}
          first={s.unpriced[0] ?? s.prices[0]?.model ?? ''}
          save={(x) => app.callTool('set-price', x, project.id).then(sum.reload)}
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
    { label: t('today'), value: s.today.cost, sub: t('today_sub', s.today) },
    {
      label: t('period', { n: s.days }),
      value: s.period.cost,
      sub: t('per_day', { v: yuan(s.period.per_day) }),
    },
    {
      label: t('per_ticket'),
      value: s.per_ticket.cost,
      sub: t('tickets', { n: s.per_ticket.tickets }),
    },
    { label: t('assistant'), value: s.assistant.cost, sub: t('assistant_sub') },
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
          <span className="f16 w7 grow">{t('daily')}</span>
          {top.cost ? (
            <span className="f13 t3">
              {t('peak', { day: top.day.slice(5), v: yuan(top.cost) })}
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
          <span className="f16 w7 grow">{t('top')}</span>
          <span className="f13 t3">{t('recent', { n: s.days })}</span>
        </div>
        {s.top.length ? (
          <table className="tc-table">
            <thead>
              <tr>
                <th>{t('col.no')}</th>
                <th>{t('col.title')}</th>
                <th>{t('col.rounds')}</th>
                <th>{t('col.input')}</th>
                <th>{t('col.output')}</th>
                <th className="is-r">{t('col.cost')}</th>
              </tr>
            </thead>
            <tbody>
              {s.top.map((x) => (
                <tr key={x.ticket_id}>
                  <td className="mono tc-no">{x.ticket_no}</td>
                  <td className="ell" title={x.title}>
                    {x.title}
                  </td>
                  <td>{t('rounds', { n: x.rounds })}</td>
                  <td>{tokens(x.input)}</td>
                  <td>{tokens(x.output)}</td>
                  <td className="is-r w7">{yuan(x.cost)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <div className="f13 t3" style={{ padding: '18px 0 6px' }}>
            {t('none')}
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
      setError(said(e));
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
          <div className="f16 w7 grow">{t('dlg.title')}</div>
        </div>
        <div className="f12 t3" style={{ marginTop: 6 }}>
          {t('dlg.sub')}
        </div>
        <label className="col g6 tc-field">
          <span className="f12 w6 t2">{t('dlg.model')}</span>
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
            <span className="f12 w6 t2">{t('dlg.input')}</span>
            <input
              className="cc-input"
              inputMode="decimal"
              value={input}
              onChange={(e) => setInput(e.target.value.replace(/[^\d.]/g, ''))}
            />
          </label>
          <label className="col g6 grow tc-field">
            <span className="f12 w6 t2">{t('dlg.output')}</span>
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
            {t('dlg.cancel')}
          </button>
          <button
            type="button"
            className="cc-btn cc-btn-md cc-btn-pri"
            disabled={!ok || busy}
            onClick={submit}
          >
            {t('dlg.save')}
          </button>
        </div>
      </div>
    </>
  );
}
