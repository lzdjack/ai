// 设置 → 执行器 (P11b; design PC-设置-执行器, 01 §10): the machines that do the work — what each reported with
// its heartbeats and what it is on —, adding one with a one-time token, renaming, pausing and unbinding.
import type {
  OpsMetrics,
  RunnerConnectInfo,
  RunnerStep,
  RunnerSummary,
} from '@cloudcraft/core-protocol';
import {
  BoltIcon,
  BoxIcon,
  Card,
  CheckIcon,
  LoaderIcon,
  PlusIcon,
  RefreshIcon,
  ScrollArea,
  Seg,
  ServerIcon,
  ShieldIcon,
  useT,
  type Translate,
} from '@cloudcraft/ui-kit';
import { useCallback, useEffect, useState } from 'react';
import { ago, dayTime, hm } from './intake-parts.tsx';
import { Drawer } from './onboarding-drawers.tsx';
import { errText } from './onboarding-parts.tsx';
import { OpsPanel, OpsRail } from './settings-ops.tsx';
import { SmallDialog, refused, type PlatformCalls } from './settings-parts.tsx';
import { ConnectDialog, RunnerAddressCard } from './runner-connect.tsx';
import { SettingsLeft, type SettingsNav } from './settings.tsx';

const EVERY_MS = 10_000;
const OPS_EVERY_MS = 60_000;
const isRelease = (r: RunnerSummary) => r.roles.includes('release');

function stateOf(t: Translate, r: RunnerSummary): [tone: string, text: string] {
  if (r.status === 'pending') return ['orange', t('ex.st.pending')];
  if (!r.online)
    return [
      'text-3',
      r.last_heartbeat_at
        ? t('ex.st.offline_at', { ago: ago(t, r.last_heartbeat_at) })
        : t('ex.st.offline'),
    ];
  if (r.drain_mode) return ['orange', t(r.running_steps ? 'ex.st.draining' : 'ex.st.drained')];
  return ['green', t(r.running_steps ? 'ex.st.busy' : 'ex.st.idle')];
}
const ink = (tone: string) => (tone === 'text-3' ? 'var(--text-3)' : `var(--ink-${tone})`);

export function SettingsExecutors(p: {
  platform: PlatformCalls;
  nav: SettingsNav;
  /** the browser's own address: what an executor connects to when nothing else is set */
  serverUrl: string;
  onOpenTicket?: (id: string) => void;
  /** 看排队: the tickets, where the waiting ones are */
  onShowTickets?: () => void;
  onChanged?: () => void;
  /**
   * 数据加密 (M3r): the fingerprints of this computer's executors, computed here from their keys (the
   * desktop client), for a holder to compare with what the platform received
   */
  fingerprints?: () => Promise<Record<string, string[]>>;
}) {
  const t = useT();
  const { platform } = p;
  const [view, setView] = useState<'runners' | 'ops'>('runners');
  const [ops, setOps] = useState<OpsMetrics | null>(null);
  const [opsError, setOpsError] = useState<string | null>(null);
  const [runners, setRunners] = useState<RunnerSummary[] | null>(null);
  const [denied, setDenied] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [connect, setConnect] = useState<RunnerConnectInfo | null>(null);
  useEffect(() => {
    platform.runnerConnect().then(setConnect, () => setConnect(null));
  }, [platform]);
  const [renaming, setRenaming] = useState<RunnerSummary | null>(null);
  const [revoking, setRevoking] = useState<RunnerSummary | null>(null);
  const [steps, setSteps] = useState<RunnerSummary | null>(null);
  const [reading, setReading] = useState(false);
  const [prints, setPrints] = useState<Record<string, string[]>>({});
  // this computer's executors: their keys may be new since (a rotation)
  const readPrints = p.fingerprints;
  useEffect(() => {
    if (readPrints) readPrints().then(setPrints, () => setPrints({}));
  }, [readPrints, runners?.length]);

  const load = useCallback(
    () =>
      platform.runners().then(
        (xs) => {
          setRunners(xs.filter((x) => x.status !== 'revoked'));
          setError(null);
        },
        (e) => (refused(e) ? setDenied(true) : setError(errText(e))),
      ),
    [platform],
  );
  useEffect(() => {
    void load();
    const id = setInterval(() => void load(), EVERY_MS);
    return () => clearInterval(id);
  }, [load]);
  const loadOps = useCallback(
    () =>
      platform.opsMetrics().then(
        (m) => {
          setOps(m);
          setOpsError(null);
        },
        (e) => setOpsError(errText(e)),
      ),
    [platform],
  );
  useEffect(() => {
    void loadOps();
    const id = setInterval(() => void loadOps(), OPS_EVERY_MS);
    return () => clearInterval(id);
  }, [loadOps, view]);
  const refresh = () => {
    setReading(true);
    void (view === 'ops' ? loadOps() : load()).finally(() => setReading(false));
  };
  const changed = () => {
    void load();
    p.onChanged?.();
  };
  const drain = (r: RunnerSummary) =>
    platform.drainRunner(r.id, !r.drain_mode).then(
      () => {
        void load();
        void loadOps();
      },
      (e) => setError(errText(e)),
    );

  // the ones at work first; the server's order within
  const list = [...(runners ?? [])].sort((a, b) => Number(b.online) - Number(a.online));
  const fixers = list.filter((r) => r.online && !isRelease(r));
  const draining = list.some((r) => r.drain_mode);
  const shown = list.find((r) => r.id === selected) ?? list.find((r) => r.online) ?? list[0];

  const card = (r: RunnerSummary) => {
    const [tone, state] = stateOf(t, r);
    const h = r.host;
    const meta =
      r.status === 'pending'
        ? r.enroll_expires_at
          ? new Date(r.enroll_expires_at).getTime() > Date.now()
            ? t('ex.pending.until', { at: hm(r.enroll_expires_at) })
            : t('ex.pending.expired')
          : ''
        : h
          ? [
              `${h.os} ${h.arch}`,
              t('ex.size', { cpus: h.cpus, gb: h.memory_gb }),
              t(isRelease(r) ? 'ex.slots.release' : 'ex.slots.bot', {
                n: r.running_steps,
                max: h.slots,
              }),
              t('ex.version', { version: h.version }),
            ].join(' · ')
          : t('ex.no_host');
    const drained = r.drain_mode && !r.running_steps;
    const doing =
      r.status === 'pending'
        ? t('ex.pending.sub')
        : drained && r.online
          ? t('ex.drained.sub')
          : r.drain
            ? t(r.drain.by ? 'ex.drain.by' : 'ex.drain.at', {
                at: whenOf(r.drain.at),
                name: r.drain.by ?? '',
              })
            : r.running_tickets.length
              ? t('ex.doing', { tickets: r.running_tickets.join(t('ik.sep')) })
              : r.running_steps
                ? t('ex.doing_other', { n: r.running_steps })
                : t(isRelease(r) ? 'ex.free.release' : 'ex.free.bot');
    return (
      <div
        key={r.id}
        className={`card st-run${r.drain_mode && !drained ? ' is-drain' : shown?.id === r.id ? ' is-sel' : ''}`}
        onClick={() => setSelected(r.id)}
      >
        <div className="row g12" style={{ alignItems: 'flex-start' }}>
          <span className={`st-ic is-lg ${isRelease(r) ? 'is-blue' : 'is-green'}`}>
            {isRelease(r) ? (
              <BoxIcon width={18} height={18} />
            ) : (
              <ServerIcon width={18} height={18} />
            )}
          </span>
          <div className="col grow" style={{ minWidth: 0, gap: 4 }}>
            <div className="row g8">
              <span className="f15 w7 ell">{r.name}</span>
              <span className={`cc-tag cc-tag-${isRelease(r) ? 'b' : 'g'}`}>
                {t(isRelease(r) ? 'ex.kind.release' : 'ex.kind.bot')}
              </span>
              {r.scope === 'team' &&
              !isRelease(r) &&
              r.roles.includes('computer') &&
              r.host?.computers?.isolation ? (
                <span className="cc-tag cc-tag-b">{t('ex.kind.computer')}</span>
              ) : null}
              {r.drain_mode && (drained || !r.online) ? (
                <span className="cc-tag cc-tag-o">
                  {t(drained ? 'ex.tag.drained' : 'ex.tag.draining')}
                </span>
              ) : null}
              <span className="grow" />
              <span className="row g6 f12 w6" style={{ color: ink(tone), whiteSpace: 'nowrap' }}>
                <span className="cc-dot" style={{ background: `var(--${tone})` }} />
                {state}
              </span>
            </div>
            <div className="f12 t2 ell">{meta}</div>
            {prints[r.id] ? (
              <div className="row g6 f12 t2">
                <ShieldIcon width={12} height={12} />
                <span>{t('ex.fingerprint')}</span>
                <span className="mono w6" style={{ color: 'var(--text)', letterSpacing: 0.5 }}>
                  {prints[r.id]!.join(' ')}
                </span>
              </div>
            ) : null}
            {r.drain_mode && !drained ? (
              <div className="row g10 st-drain" onClick={(e) => e.stopPropagation()}>
                <LoaderIcon width={14} height={14} />
                <div className="col grow" style={{ gap: 1, minWidth: 0 }}>
                  <span className="f12 w7">{t('ex.drain.left', { n: r.running_steps })}</span>
                  <span className="f12 t2">
                    {t('ex.drain.then', {
                      steps: r.running
                        .map((x) => (x.ticket_no ? `${x.ticket_no} ${x.title}` : x.title))
                        .join(t('ik.sep')),
                    })}
                  </span>
                </div>
                <button
                  type="button"
                  className="cc-btn cc-btn-xs cc-btn-pri"
                  onClick={() => void drain(r)}
                >
                  {t('ex.resume')}
                </button>
              </div>
            ) : null}
            <div className="row g8 st-run-ft" onClick={(e) => e.stopPropagation()}>
              <span className="f12 t3 grow ell">{doing}</span>
              {r.status === 'pending' ? null : (
                <>
                  <button
                    type="button"
                    className="cc-btn cc-btn-xs cc-btn-sec"
                    onClick={() => setSteps(r)}
                  >
                    {t('ex.steps')}
                  </button>
                  {r.drain_mode && !drained ? null : (
                    <button
                      type="button"
                      className={`cc-btn cc-btn-xs ${drained ? 'cc-btn-pri' : 'cc-btn-sec'}`}
                      onClick={() => void drain(r)}
                    >
                      {t(drained ? 'ex.resume' : 'ex.drain')}
                    </button>
                  )}
                </>
              )}
              <button
                type="button"
                className="cc-btn cc-btn-xs cc-btn-sec"
                onClick={() => setRenaming(r)}
              >
                {t('ex.rename')}
              </button>
              <button
                type="button"
                className="cc-btn cc-btn-xs cc-btn-sec"
                onClick={() => setRevoking(r)}
              >
                {t('ex.revoke')}
              </button>
            </div>
          </div>
        </div>
      </div>
    );
  };

  if (denied)
    return (
      <>
        <SettingsLeft nav={p.nav} />
        <main className="glass panel col grow wb-main wb-empty">
          <div className="f15 w7">{t('ex.denied')}</div>
          <div className="f13 t3" style={{ marginTop: 6, maxWidth: 420, textAlign: 'center' }}>
            {t('ex.denied.sub')}
          </div>
        </main>
      </>
    );

  return (
    <>
      <SettingsLeft nav={p.nav} />
      <main className="glass panel col grow wb-main">
        <header className="wb-head">
          <div className="row g10">
            <div className="col grow" style={{ minWidth: 0 }}>
              <h1>{t('set.nav.executors')}</h1>
              <div className="f12 t3" style={{ marginTop: 2 }}>
                {t(view === 'ops' ? 'op.sub' : 'ex.sub')}
              </div>
            </div>
            {view === 'ops' && ops ? (
              <span className="f12 t3">{t('op.at', { ago: ago(t, ops.measured_at) })}</span>
            ) : null}
            <button
              type="button"
              className="cc-btn cc-btn-md cc-btn-sec"
              disabled={reading}
              onClick={refresh}
            >
              <RefreshIcon width={13} height={13} />
              {t(view === 'ops' ? 'op.refresh' : 'ex.refresh')}
            </button>
            {view === 'runners' ? (
              <button
                type="button"
                className="cc-btn cc-btn-md cc-btn-pri"
                onClick={() => setAdding(true)}
              >
                <PlusIcon width={14} height={14} strokeWidth={2.4} />
                {t('ex.add')}
              </button>
            ) : null}
          </div>
          <div className="row" style={{ marginTop: 10 }}>
            <Seg
              size="sm"
              value={view}
              onChange={setView}
              items={[
                { key: 'runners', label: t('set.nav.executors') },
                { key: 'ops', label: t('op.tab') },
              ]}
            />
          </div>
        </header>
        {view === 'ops' ? (
          <OpsPanel
            data={ops}
            error={opsError}
            onQueue={p.onShowTickets}
            onConnectors={p.nav.onNav && (() => p.nav.onNav!('connectors'))}
          />
        ) : (
          <ScrollArea style={{ flex: 1, minHeight: 0 }}>
            <div className="col g12" style={{ padding: '14px 22px 22px' }}>
              {error ? <div className="ob-err">{error}</div> : null}
              <RunnerAddressCard
                platform={platform}
                browserUrl={p.serverUrl}
                info={connect}
                onSaved={setConnect}
              />
              {draining ? null : (
                <Card className="row g12 cn-hint" style={{ padding: '11px 16px' }}>
                  <span className="st-ic is-pri">
                    <BoltIcon width={15} height={15} />
                  </span>
                  <div className="col grow" style={{ minWidth: 0, gap: 2 }}>
                    <span className="f13 w7">{t('ex.plan')}</span>
                    <span className="f12 t2">{t('ex.plan.sub')}</span>
                  </div>
                </Card>
              )}
              {!runners ? (
                error ? null : (
                  <div className="f13 t3">{t('set.loading')}</div>
                )
              ) : list.length ? (
                list.map(card)
              ) : (
                <Card className="col g6" style={{ padding: '22px 16px', alignItems: 'center' }}>
                  <span className="f14 w7">{t('ex.empty')}</span>
                  <span className="f12 t3">{t('ex.empty.sub')}</span>
                  <button
                    type="button"
                    className="cc-btn cc-btn-sm cc-btn-pri"
                    style={{ marginTop: 8 }}
                    onClick={() => setAdding(true)}
                  >
                    {t('ex.add')}
                  </button>
                </Card>
              )}
              <div className="row g8 f12 t3" style={{ padding: '2px 4px' }}>
                <ShieldIcon width={13} height={13} />
                <span>{t('ex.note')}</span>
              </div>
            </div>
          </ScrollArea>
        )}
      </main>
      <aside className="glass panel col g12 wb-rail">
        {view === 'ops' ? (
          <OpsRail />
        ) : draining ? (
          <DrainRail fixers={fixers} waiting={queued(ops)} />
        ) : (
          <>
            {shown?.host ? <Resources runner={shown} /> : null}
            {shown && shown.scope === 'team' && !isRelease(shown) ? (
              <RunnerComputersCard runner={shown} platform={platform} onDone={changed} />
            ) : null}
            <Card style={{ padding: '12px 14px' }}>
              <div className="wb-mini">{t('ex.rail.net')}</div>
              <div className="f12 t2 st-rail-text">{t('ex.rail.net.sub')}</div>
            </Card>
            <Card style={{ padding: '12px 14px' }}>
              <div className="wb-mini">{t('ex.rail.addr')}</div>
              <div className="f12 t2 st-rail-text">{t('ex.rail.addr.sub')}</div>
            </Card>
            <Card style={{ padding: '12px 14px' }}>
              <div className="wb-mini">{t('ex.rail.join')}</div>
              <div className="f12 t2 st-rail-text">{t('ex.rail.join.sub')}</div>
            </Card>
          </>
        )}
      </aside>
      {adding ? (
        <ConnectDialog
          platform={platform}
          browserUrl={p.serverUrl}
          info={connect}
          runners={runners}
          onMade={changed}
          onClose={() => {
            setAdding(false);
            changed();
          }}
        />
      ) : null}
      {renaming ? (
        <RenameDialog
          runner={renaming}
          platform={platform}
          onClose={() => setRenaming(null)}
          onDone={() => {
            setRenaming(null);
            changed();
          }}
        />
      ) : null}
      {revoking ? (
        <RevokeDialog
          runner={revoking}
          platform={platform}
          onClose={() => setRevoking(null)}
          onDone={changed}
        />
      ) : null}
      {steps ? (
        <StepsDrawer
          runner={steps}
          platform={platform}
          onOpenTicket={p.onOpenTicket}
          onClose={() => setSteps(null)}
        />
      ) : null}
    </>
  );
}

const queued = (ops: OpsMetrics | null) =>
  ops?.items.find((m) => m.key === 'queue_length')?.value ?? 0;
/** today by the clock, earlier with its date */
const whenOf = (iso: string) =>
  new Date(iso).toDateString() === new Date().toDateString() ? hm(iso) : dayTime(iso);

/** While a machine is set aside: what that means, what can still take work, who may do it. */
function DrainRail(p: { fixers: RunnerSummary[]; waiting: number }) {
  const t = useT();
  const taking = p.fixers.filter((r) => !r.drain_mode);
  const slots = taking.reduce((n, r) => n + (r.host?.slots ?? 0), 0);
  const row = (label: string, value: string, warn = false) => (
    <div className="row st-kv">
      <span className="f13 t2 grow">{label}</span>
      <span className={`f13 w6${warn ? ' st-todo' : ''}`}>{value}</span>
    </div>
  );
  const n = (x: number) => t('ex.n', { n: x });
  return (
    <>
      <Card style={{ padding: '12px 14px' }}>
        <div className="wb-mini">{t('ex.rail.what')}</div>
        <div className="f12 t2 st-rail-text">{t('ex.rail.what.sub')}</div>
      </Card>
      <Card style={{ padding: '12px 14px' }}>
        <div className="wb-mini">{t('ex.rail.now')}</div>
        {row(t('ex.rail.online'), n(p.fixers.length))}
        {row(
          t('ex.rail.draining'),
          n(p.fixers.length - taking.length),
          p.fixers.length > taking.length,
        )}
        {row(t('ex.rail.taking'), t('ex.rail.taking.n', { n: taking.length, slots }))}
        {p.waiting ? (
          <div className="f12 st-todo" style={{ marginTop: 8, lineHeight: 1.6 }}>
            {t(taking.length ? 'ex.rail.waiting' : 'ex.rail.stuck', { n: p.waiting })}
          </div>
        ) : null}
      </Card>
      <Card style={{ padding: '12px 14px' }}>
        <div className="wb-mini">{t('ex.rail.who')}</div>
        <div className="f12 t2 st-rail-text">{t('ex.rail.who.sub')}</div>
      </Card>
    </>
  );
}

function Resources(p: { runner: RunnerSummary }) {
  const t = useT();
  const h = p.runner.host!;
  const row = (label: string, value: string, used: number) => (
    <div style={{ marginTop: 9 }}>
      <div className="row f12">
        <span className="t2 grow">{label}</span>
        <span className="mono w6">{value}</span>
      </div>
      <div className={`st-bar${used >= 0.9 ? ' is-full' : ''}`}>
        <i style={{ width: `${Math.round(Math.min(1, used) * 100)}%` }} />
      </div>
    </div>
  );
  const pct = (x: number) => `${Math.round(x * 100)}%`;
  return (
    <Card style={{ padding: '12px 14px' }}>
      <div className="row">
        <span className="wb-mini grow ell">
          {t('ex.res', { name: p.runner.name, cpus: h.cpus, gb: h.memory_gb })}
        </span>
        <span className={`cc-tag cc-tag-${p.runner.online ? 'g' : 'n'}`}>
          {t(p.runner.online ? 'ex.res.ok' : 'ex.res.off')}
        </span>
      </div>
      {row(
        t(isRelease(p.runner) ? 'ex.res.slots.release' : 'ex.res.slots.bot'),
        `${p.runner.running_steps} / ${h.slots}`,
        h.slots ? p.runner.running_steps / h.slots : 0,
      )}
      {row(t('ex.res.cpu'), pct(h.cpu_used), h.cpu_used)}
      {h.memory_used === null ? null : row(t('ex.res.mem'), pct(h.memory_used), h.memory_used)}
      <div className="f11 t3" style={{ marginTop: 10, lineHeight: 1.5 }}>
        {p.runner.last_heartbeat_at
          ? t('ex.res.at', { ago: ago(t, p.runner.last_heartbeat_at) })
          : null}
      </div>
    </Card>
  );
}

/** 团队执行器上「开 AI 同事电脑」的开关与容量设置（06 §16.8 AC8c） */
function RunnerComputersCard(p: {
  runner: RunnerSummary;
  platform: PlatformCalls;
  onDone: () => void;
}) {
  const t = useT();
  const r = p.runner;
  const info = r.host?.computers;
  const unavailable = r.status === 'online' && Boolean(info && !info.isolation);
  const enabled = r.roles.includes('computer') && !unavailable;
  const defPersonal = info?.slots.personal ?? 1;
  const defTask = info?.slots.task ?? 1;
  const curPersonal = r.computer_slots?.personal ?? defPersonal;
  const curTask = r.computer_slots?.task ?? defTask;
  const [personal, setPersonal] = useState(String(curPersonal));
  const [task, setTask] = useState(String(curTask));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    setPersonal(String(curPersonal));
    setTask(String(curTask));
    setError(null);
  }, [r.id, r.rev, curPersonal, curTask]);

  const parsed = (raw: string) => {
    const n = Number(raw);
    return Number.isInteger(n) && n >= 0 && n <= 32 ? n : null;
  };
  const pVal = parsed(personal);
  const tVal = parsed(task);
  const dirty = pVal !== null && tVal !== null && (pVal !== curPersonal || tVal !== curTask);

  const save = async (next: {
    enabled: boolean;
    slots?: { personal: number; task: number } | null;
  }) => {
    setBusy(true);
    setError(null);
    try {
      await p.platform.updateRunnerComputers(r.id, { ...next, rev: r.rev });
      p.onDone();
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card style={{ padding: '12px 14px' }}>
      <div className="row g8">
        <span className="wb-mini grow ell">{t('ex.comp.title')}</span>
        {info?.isolation ? (
          <span className="cc-tag cc-tag-g">{t(`ex.comp.iso.${info.isolation}`)}</span>
        ) : unavailable ? (
          <span className="cc-tag cc-tag-n">{t('ex.comp.unavail.tag')}</span>
        ) : null}
      </div>
      <label
        className="row g8"
        style={{
          marginTop: 8,
          alignItems: 'flex-start',
          cursor: unavailable || busy ? 'default' : 'pointer',
        }}
      >
        <button
          type="button"
          role="checkbox"
          aria-checked={enabled}
          disabled={unavailable || busy}
          className={`cc-checkbox${enabled ? ' is-checked' : ''}${unavailable || busy ? ' is-disabled' : ''}`}
          onClick={() => void save({ enabled: !enabled })}
        >
          {enabled ? <CheckIcon width={11} height={11} /> : null}
        </button>
        <span className="col grow" style={{ gap: 2 }}>
          <span className="f13 w6">{t('ex.comp.enable')}</span>
          <span className="f12 t3">{t('ex.comp.enable.sub')}</span>
        </span>
      </label>
      {unavailable ? (
        <div className="f12 st-todo" style={{ marginTop: 8, lineHeight: 1.55 }}>
          {t(`ex.comp.unavail.${info?.unavailable ?? 'no_runtime'}`)}
        </div>
      ) : enabled ? (
        <>
          <div className="row st-kv" style={{ marginTop: 10 }}>
            <span className="f12 t2 grow">{t('ex.comp.running.label')}</span>
            <span className="f12 mono w6">
              {t('ex.comp.running', {
                personal: r.running_computers.personal,
                task: r.running_computers.task,
              })}
            </span>
          </div>
          <div className="row g8" style={{ marginTop: 8 }}>
            <label className="col grow" style={{ gap: 3 }}>
              <span className="f11 t3">{t('ex.comp.personal')}</span>
              <input
                type="number"
                min={0}
                max={32}
                className="wb-input mono f12"
                aria-label={t('ex.comp.personal')}
                value={personal}
                disabled={busy}
                onChange={(e) => setPersonal(e.target.value)}
              />
            </label>
            <label className="col grow" style={{ gap: 3 }}>
              <span className="f11 t3">{t('ex.comp.task')}</span>
              <input
                type="number"
                min={0}
                max={32}
                className="wb-input mono f12"
                aria-label={t('ex.comp.task')}
                value={task}
                disabled={busy}
                onChange={(e) => setTask(e.target.value)}
              />
            </label>
          </div>
          <div className="row g6" style={{ marginTop: 8 }}>
            <span className="f11 t3 grow">
              {t('ex.comp.default', { personal: defPersonal, task: defTask })}
            </span>
            {r.computer_slots ? (
              <button
                type="button"
                className="cc-btn cc-btn-xs cc-btn-sec"
                disabled={busy}
                onClick={() => void save({ enabled: true, slots: null })}
              >
                {t('ex.comp.reset')}
              </button>
            ) : null}
            {dirty ? (
              <button
                type="button"
                className="cc-btn cc-btn-xs cc-btn-pri"
                disabled={busy}
                onClick={() =>
                  void save({ enabled: true, slots: { personal: pVal!, task: tVal! } })
                }
              >
                {t('rel.acct.save')}
              </button>
            ) : null}
          </div>
        </>
      ) : null}
      {error ? (
        <div className="f12 cn-bad" style={{ marginTop: 8 }}>
          {error}
        </div>
      ) : null}
    </Card>
  );
}

function RenameDialog(p: {
  runner: RunnerSummary;
  platform: PlatformCalls;
  onClose: () => void;
  onDone: () => void;
}) {
  const t = useT();
  const [name, setName] = useState(p.runner.name);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      await p.platform.renameRunner(p.runner.id, name.trim(), p.runner.rev);
      p.onDone();
    } catch (e) {
      setError(errText(e));
      setBusy(false);
    }
  };
  return (
    <SmallDialog
      title={t('ex.rename.title')}
      body={
        <input
          className="wb-input wb-acct-input"
          style={{ marginTop: 12, width: '100%' }}
          aria-label={t('ex.add.name')}
          autoFocus
          maxLength={60}
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
      }
      action={t('rel.acct.save')}
      cancel={t('ob.cancel')}
      busy={busy}
      disabled={!name.trim() || name.trim() === p.runner.name}
      error={error}
      onClose={p.onClose}
      onSubmit={() => void submit()}
    />
  );
}

function RevokeDialog(p: {
  runner: RunnerSummary;
  platform: PlatformCalls;
  onClose: () => void;
  onDone: () => void;
}) {
  const t = useT();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [exposed, setExposed] = useState<string[] | null>(null);
  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      const r = await p.platform.revokeRunner(p.runner.id, p.runner.rev);
      p.onDone();
      if (r.exposed.length) setExposed(r.exposed);
      else p.onClose();
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy(false);
    }
  };
  if (exposed)
    return (
      <SmallDialog
        title={t('ex.revoked', { name: p.runner.name })}
        body={
          <div className="f13 t2" style={{ marginTop: 10, lineHeight: 1.6 }}>
            {t('ex.revoked.exposed', { names: exposed.join(t('ik.sep')) })}
          </div>
        }
        action={t('ex.add.done')}
        cancel={t('ob.cancel')}
        onClose={p.onClose}
      />
    );
  return (
    <SmallDialog
      title={t('ex.revoke.title', { name: p.runner.name })}
      body={
        <div className="f13 t2" style={{ marginTop: 10, lineHeight: 1.6 }}>
          {t(p.runner.running_steps ? 'ex.revoke.busy' : 'ex.revoke.sub')}
        </div>
      }
      action={t('ex.revoke')}
      cancel={t('ob.cancel')}
      danger
      busy={busy}
      error={error}
      onClose={p.onClose}
      onSubmit={() => void submit()}
    />
  );
}

function StepsDrawer(p: {
  runner: RunnerSummary;
  platform: PlatformCalls;
  onOpenTicket?: (id: string) => void;
  onClose: () => void;
}) {
  const t = useT();
  const [steps, setSteps] = useState<RunnerStep[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    p.platform.runnerSteps(p.runner.id).then(setSteps, (e) => setError(errText(e)));
  }, [p.platform, p.runner.id]);
  const tone: Record<string, string> = { done: 'g', failed: 'r', running: 'b' };
  return (
    <Drawer
      icon={
        <span className="st-ic is-lg is-green">
          <ServerIcon width={18} height={18} />
        </span>
      }
      title={<div className="f18 w7">{t('ex.steps.title', { name: p.runner.name })}</div>}
      sub={t('ex.steps.sub')}
      onClose={p.onClose}
      footer={
        <>
          <span className="grow" />
          <button type="button" className="cc-btn cc-btn-lg cc-btn-sec" onClick={p.onClose}>
            {t('ob.close')}
          </button>
        </>
      }
    >
      {error ? <div className="ob-err">{error}</div> : null}
      {steps && !steps.length ? <div className="f13 t3">{t('ex.steps.none')}</div> : null}
      <div className="col">
        {(steps ?? []).map((s) => (
          <div key={s.id} className="col g4 st-step">
            <div className="row g8">
              {s.ticket_no && s.ticket_id ? (
                <button
                  type="button"
                  className="ob-lnk mono f12 w6"
                  disabled={!p.onOpenTicket}
                  onClick={() => p.onOpenTicket?.(s.ticket_id!)}
                >
                  {s.ticket_no}
                </button>
              ) : null}
              <span className="f13 grow ell">{s.title}</span>
              <span className="f11 t3">{s.started_at ? dayTime(s.started_at) : ''}</span>
              <span className={`cc-tag cc-tag-${tone[s.status] ?? 'n'}`}>
                {t(`ex.step.${s.status}`)}
              </span>
            </div>
            {s.error ? <div className="f11 mono cn-bad st-err">{s.error}</div> : null}
          </div>
        ))}
      </div>
    </Drawer>
  );
}
