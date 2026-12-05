// The parts of the rollback page (page.tsx; design PC-紧急回滚): the four steps, what going
// back would change, the confirmation, and the three results kept apart.
import type { RollbackDiffRow, RollbackRow } from '@cloudcraft/core-protocol';
import {
  CheckIcon,
  HistoryIcon,
  KeyIcon,
  LoaderIcon,
  WarnIcon,
  useT,
  type Translate,
} from '@cloudcraft/ui-kit';
import { Fragment, useEffect, useRef, useState, type ReactNode } from 'react';
import {
  appName,
  isOpen,
  refusal,
  versionOf,
  type Place,
  type Preview,
  type RollbackTools,
  type Rolled,
} from './data.ts';

const two = (n: number) => String(n).padStart(2, '0');
/** 11-18 21:40, as it stands on the provider; what is no time stays as it came. */
export function stamp(iso: string) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return `${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}`;
}

export function Steps(p: { at: number; done: boolean }) {
  const t = useT();
  const names = ['step.target', 'step.preview', 'step.confirm', 'step.run'];
  return (
    <div className="row g12 rb-steps">
      {names.map((n, i) => {
        const ok = i < p.at || p.done;
        return (
          <Fragment key={n}>
            <div className="row g8">
              <span className={`rb-dot${ok ? ' is-ok' : i === p.at ? ' is-on' : ''}`}>
                {ok ? <CheckIcon width={12} height={12} strokeWidth={3} /> : i + 1}
              </span>
              <span className={`f13 ${i === p.at ? 'w7' : 't2'}`}>{t(n)}</span>
            </div>
            {i < 3 ? <span className="rb-line" /> : null}
          </Fragment>
        );
      })}
    </div>
  );
}

// ---------- what would change ----------

const KIND_TONE = { own: 'blue', with_it: 'orange', same: 'gray' } as const;
type Version = { revision: string; version: string | null };

export function DiffBody(p: {
  place: Place;
  rows: RollbackDiffRow[];
  more: number;
  unpublished: string[];
  affected: string[];
  from: Version;
  to: Version;
  bundle: string[];
}) {
  const t = useT();
  const changed = p.rows.filter((r) => r.kind !== 'same');
  const withIt = p.rows.filter((r) => r.kind === 'with_it');
  const val = (v: string | null) => v ?? t('absent');
  const others = p.bundle.filter((x) => x !== p.place.repo_path);
  return (
    <>
      <div className="card rb-card is-table">
        <div className="row g8" style={{ marginBottom: 6 }}>
          <span className="rb-sec grow">{t('diff')}</span>
          <span className="f12 t3">
            {t('diff_hint', { total: p.rows.length + p.more, changed: changed.length })}
          </span>
        </div>
        <table className="rb-tbl">
          <thead>
            <tr>
              <th style={{ width: '22%' }}>{t('diff.key')}</th>
              <th>{t('diff.now')}</th>
              <th>{t('diff.target')}</th>
              <th style={{ width: '16%' }}>{t('diff.note')}</th>
            </tr>
          </thead>
          <tbody>
            {p.rows.map((r) => (
              <tr key={r.key} className={`is-${r.kind}`}>
                <td className="mono f12">{r.key}</td>
                <td className="mono f12 rb-now">{val(r.now)}</td>
                <td className="mono f12 w6 rb-target">{val(r.target)}</td>
                <td>
                  <span className={`rb-tag is-${KIND_TONE[r.kind]}`}>{t(`kind.${r.kind}`)}</span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {p.more ? <div className="f12 t3 rb-more">{t('diff.more', { count: p.more })}</div> : null}
      </div>
      {withIt.length ? (
        <div className="row g10 rb-note is-orange">
          <WarnIcon width={18} height={18} />
          <div className="f13">
            <b>
              {t('with_it', {
                what: withIt
                  .slice(0, 3)
                  .map((r) => `${r.key} = ${val(r.target)}`)
                  .join(t('and')),
                count: withIt.length,
              })}
            </b>
            &emsp;
            {t('with_it_why')}
          </div>
        </div>
      ) : null}
      {p.unpublished.length ? (
        <div className="row g10 rb-note is-orange">
          <WarnIcon width={18} height={18} />
          <div className="f13">
            <b>{t('unpublished', { keys: p.unpublished.slice(0, 3).join(t('and')) })}</b>
            &emsp;
            {t('unpublished_why')}
          </div>
        </div>
      ) : null}
      <div className="row g14 rb-pair">
        <div className="card grow rb-card">
          <div className="rb-mini">{t('affected')}</div>
          {p.affected.length ? (
            p.affected.map((x) => (
              <div key={x} className="rb-kv">
                <span className="row g8 grow" style={{ minWidth: 0 }}>
                  <span className="rb-tag is-teal">{t('affected.app')}</span>
                  <span className="ell">{appName({ repo_path: x })}</span>
                </span>
                <span className="mono f12" style={{ flex: 'none' }}>
                  {x === p.place.repo_path
                    ? t('arrow', { from: versionOf(p.from), to: versionOf(p.to) })
                    : t('affected.too')}
                </span>
              </div>
            ))
          ) : (
            <div className="rb-kv t3">{t('affected.none')}</div>
          )}
        </div>
        {others.length ? (
          <div className="card grow rb-card">
            <div className="rb-mini">{t('bundle')}</div>
            {others.map((x) => {
              const hit = p.affected.includes(x);
              return (
                <div key={x} className="rb-kv">
                  <span className="t2 grow ell">{appName({ repo_path: x })}</span>
                  <span className={`f12 ${hit ? 'rb-warn' : 't3'}`}>
                    {t(hit ? 'affected.too' : 'bundle.untouched')}
                  </span>
                </div>
              );
            })}
          </div>
        ) : null}
      </div>
      <div className="card rb-card">
        <div className="rb-mini">{t('verify')}</div>
        <div className="row g14 f13 rb-verify">
          {['verify.readback', 'verify.page', 'verify.record'].map((k, i) => (
            <span key={k} className="row g6">
              <span className="rb-tag is-gray">{i + 1}</span>
              {t(k)}
            </span>
          ))}
        </div>
      </div>
    </>
  );
}

// ---------- how a rollback went ----------

type Tone = 'blue' | 'green' | 'orange' | 'red' | 'gray';

/** The one line that says where a rollback stands; done is not 「恢复」 until someone says it works. */
function standing(r: RollbackRow): { tone: Tone; key: string } {
  switch (r.status) {
    case 'queued':
      return { tone: 'blue', key: 'now.queued' };
    case 'running':
      return { tone: 'blue', key: 'now.running' };
    case 'failed':
      return {
        tone: 'red',
        key: r.failure === 'target_gone' ? 'now.target_gone' : 'now.failed',
      };
    case 'interrupted':
      return { tone: 'red', key: 'now.interrupted' };
    case 'cancelled':
      return { tone: 'gray', key: 'now.cancelled' };
    case 'done':
      if (r.verification.readback !== 'matched') return { tone: 'red', key: 'now.unmatched' };
      return {
        pending: { tone: 'orange' as const, key: 'now.pending' },
        passed: { tone: 'green' as const, key: 'now.passed' },
        failed: { tone: 'red' as const, key: 'now.business_failed' },
      }[r.verification.business];
  }
}

export function RowNotice(p: { row: Rolled }) {
  const t = useT();
  const r = p.row;
  const s = standing(r);
  return (
    <div className={`col g4 rb-note is-${s.tone}`} role="status">
      <div className="row g8 f13">
        {isOpen(r) ? <LoaderIcon className="rb-spin" width={14} height={14} /> : null}
        <b>{t(s.key, { to: versionOf(r.to) })}</b>
        <span className="grow" />
        <span className="f12 t3" style={{ flex: 'none' }}>
          {t('by', { name: r.operator_name, at: stamp(r.created_at) })}
        </span>
      </div>
      <div className="f12 t2">{t('reason_of', { reason: r.reason })}</div>
      {r.method === 'republish' ? <div className="f12 t2">{t('republished')}</div> : null}
      {r.paused_releases.length ? (
        <div className="f12 t2">{t('paused', { list: r.paused_releases.join(t('and')) })}</div>
      ) : null}
      {r.error && r.status !== 'interrupted' ? (
        <div className="f12 mono rb-raw">{r.error}</div>
      ) : null}
    </div>
  );
}

// ---------- confirming it ----------

export function ConfirmCard(p: {
  place: Place;
  prod: boolean;
  /** no release executor online: nothing to read, nothing to confirm */
  offline?: boolean;
  row: Rolled | null;
  preview: Preview | null;
  tools: RollbackTools;
  onAccounts: () => void;
  onRow: (r: Rolled) => void;
  /** look at the history again and choose anew */
  onAgain: () => void;
}) {
  const t = useT();
  const { place, preview, row } = p;
  const [reason, setReason] = useState('');
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState<string | null>(null);
  // sent again after a lost answer, it is still the same rollback
  const key = useRef(crypto.randomUUID());
  const act = (fn: () => Promise<Rolled>) => {
    setBusy(true);
    setSaid(null);
    fn()
      .then(p.onRow, (e: unknown) => setSaid(refusal(e).text))
      .finally(() => setBusy(false));
  };
  const from = row ? row.from : preview?.live;
  const to = row ? row.to : preview?.target;
  const changed = (row ? row.changes : (preview?.rows ?? [])).filter((r) => r.kind !== 'same');
  const apps = (row ? row.affected_repos : (preview?.affected_repos ?? [])).length;
  const ready = !!preview && changed.length > 0 && place.account_ready && place.can_run;

  let body: ReactNode;
  if (row)
    body = (
      <>
        {row.status === 'queued' ? (
          <>
            <div className="f12 t3 rb-hint">{t('queued_hint')}</div>
            <button
              type="button"
              className="cc-btn cc-btn-sm cc-btn-sec rb-wide"
              disabled={busy || !place.can_run}
              onClick={() => act(() => p.tools.cancel(row.project_id, row.id))}
            >
              {t('cancel')}
            </button>
          </>
        ) : isOpen(row) ? null : (
          <button type="button" className="cc-btn cc-btn-sm cc-btn-sec rb-wide" onClick={p.onAgain}>
            {t('again')}
          </button>
        )}
      </>
    );
  else if (p.offline)
    body = (
      <>
        <button type="button" className="cc-btn cc-btn-sm cc-btn-sec rb-go" disabled>
          <HistoryIcon width={15} height={15} />
          {t('confirm')}
        </button>
        <div className="f11 t3 rb-hint">{t('no_executor.confirm')}</div>
      </>
    );
  else if (!preview) body = <div className="f12 t3 rb-hint">{t('confirm_wait')}</div>;
  else if (!changed.length) body = <div className="f12 t3 rb-hint">{t('nothing')}</div>;
  else if (!place.can_run) body = <div className="f12 t3 rb-hint">{t('no_permission')}</div>;
  else if (!place.account_ready)
    body = (
      <>
        <div className="f12 t3 rb-hint">{t('need_account', { name: place.connector_name })}</div>
        <button
          type="button"
          className="cc-btn cc-btn-sm cc-btn-pri rb-wide"
          onClick={p.onAccounts}
        >
          {t('to_accounts')}
        </button>
      </>
    );
  else
    body = (
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (!ready || busy || !reason.trim() || code !== place.env_code) return;
          act(() =>
            p.tools.start(place, {
              preview_id: preview.preview_id,
              env_code: code,
              reason: reason.trim(),
              request_key: key.current,
            }),
          );
        }}
      >
        <label className="rb-label is-field" htmlFor="rb-reason">
          {t('reason')}
        </label>
        <textarea
          id="rb-reason"
          className="cc-textarea f12 rb-reason"
          maxLength={1000}
          placeholder={t('reason_ph')}
          value={reason}
          onChange={(e) => setReason(e.target.value)}
        />
        <label className="rb-label is-field" htmlFor="rb-code">
          {t('code', { code: place.env_code })}
        </label>
        <div className="cc-input">
          <input
            id="rb-code"
            className="mono"
            autoComplete="off"
            spellCheck={false}
            value={code}
            onChange={(e) => setCode(e.target.value)}
          />
        </div>
        <button
          type="submit"
          className="cc-btn cc-btn-danger-solid rb-go"
          disabled={busy || !reason.trim() || code !== place.env_code}
        >
          {busy ? (
            <LoaderIcon className="rb-spin" width={15} height={15} />
          ) : (
            <HistoryIcon width={15} height={15} />
          )}
          {t('go', { to: versionOf(preview.target) })}
        </button>
        <div className="row g6 f12 t3" style={{ marginTop: 8 }}>
          <KeyIcon width={12} height={12} />
          <span className="grow ell">
            {t('account', { name: place.connector_name })}{' '}
            <span className="mono t2">{place.account_name}</span>
          </span>
          <button type="button" className="rb-lnk f12 w6" onClick={p.onAccounts}>
            {t('account_change')}
          </button>
        </div>
        <div className="f11 t3 rb-hint">{t('confirm_hint')}</div>
      </form>
    );

  return (
    <div className={`card rb-side${p.offline ? ' is-off' : ''}`}>
      <div className="row g8">
        <span className="rb-sec grow">{t('confirm')}</span>
        <span className={`rb-tag ${p.prod ? 'is-red' : 'is-orange'}`}>
          {place.env_code} {place.environment_name}
        </span>
      </div>
      {p.offline ? (
        <div style={{ marginTop: 6 }}>
          <div className="rb-kv">
            <span className="t2 grow">{t('diff.now')}</span>
            <span className="mono f13 t3">—</span>
          </div>
          <div className="rb-kv">
            <span className="t2 grow">{t('target')}</span>
            <span className="mono f13 t3">—</span>
          </div>
        </div>
      ) : from && to ? (
        <div style={{ marginTop: 6 }}>
          <div className="rb-kv">
            <span className="t2 grow">{t('diff.now')}</span>
            <span className="mono f13 ell">{versionOf(from)}</span>
          </div>
          <div className="rb-kv">
            <span className="t2 grow">{t('target')}</span>
            <span className="mono f13 w7 ell rb-good">{versionOf(to)}</span>
          </div>
          <div className="rb-kv">
            <span className="t2 grow">{t('impact')}</span>
            <span className="f12">{t('impact_of', { items: changed.length, apps })}</span>
          </div>
        </div>
      ) : null}
      {body}
      {said ? (
        <div className="f12 rb-said" role="alert">
          {said}
        </div>
      ) : null}
    </div>
  );
}

// ---------- 请求结果 / 配置回读 / 业务验证 ----------

function results(r: Rolled | null, name: string, t: Translate): [string, string, Tone][] {
  if (!r)
    return [
      ['result.request', t('result.request_from', { name }), 'gray'],
      ['result.readback', t('result.readback_from'), 'gray'],
      ['result.business', t('result.business_from'), 'gray'],
    ];
  const v = r.verification;
  const ran = r.status === 'done';
  const request: [string, Tone] = {
    queued: ['result.queued', 'gray' as Tone],
    running: ['result.running', 'blue' as Tone],
    done: ['result.ok', 'green' as Tone],
    failed: ['result.failed', 'red' as Tone],
    interrupted: ['result.unknown', 'red' as Tone],
    cancelled: ['result.cancelled', 'gray' as Tone],
  }[r.status] as [string, Tone];
  const readback: [string, Tone] = !ran
    ? ['result.none', 'gray']
    : {
        pending: ['result.none', 'gray' as Tone] as [string, Tone],
        matched: ['result.matched', 'green' as Tone] as [string, Tone],
        mismatch: ['result.mismatch', 'red' as Tone] as [string, Tone],
        unknown: ['result.unknown', 'red' as Tone] as [string, Tone],
      }[v.readback];
  const business: [string, Tone] = !ran
    ? ['result.none', 'gray']
    : {
        pending: ['result.pending', 'orange' as Tone] as [string, Tone],
        passed: ['result.passed', 'green' as Tone] as [string, Tone],
        failed: ['result.business_failed', 'red' as Tone] as [string, Tone],
      }[v.business];
  return [
    ['result.request', t(request[0]), request[1]],
    ['result.readback', t(readback[0]), readback[1]],
    ['result.business', t(business[0]), business[1]],
  ];
}

export function ResultCard(p: {
  row: Rolled | null;
  place: Place;
  tools: RollbackTools;
  onRow: (r: Rolled) => void;
}) {
  const t = useT();
  const { row } = p;
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState<string | null>(null);
  useEffect(() => setSaid(null), [row?.id]);
  const verify = (result: 'passed' | 'failed') => {
    if (!row) return;
    setBusy(true);
    setSaid(null);
    p.tools
      .verify(row.project_id, row.id, result)
      .then(p.onRow, (e: unknown) => setSaid(refusal(e).text))
      .finally(() => setBusy(false));
  };
  return (
    <div className="card rb-side">
      <div className="rb-mini">{t(row ? 'results' : 'results_after')}</div>
      {results(row, p.place.connector_name, t).map(([k, text, tone]) => (
        <div key={k} className="rb-kv">
          <span className="t2 grow">{t(k)}</span>
          {row ? (
            <span className={`rb-tag is-${tone}`}>{text}</span>
          ) : (
            <span className="f12 t3">{text}</span>
          )}
        </div>
      ))}
      {row?.verification.readback_keys?.length ? (
        <div className="f12 mono rb-raw">{row.verification.readback_keys.join(t('and'))}</div>
      ) : null}
      {row?.status === 'done' && row.verification.business === 'pending' && p.place.can_run ? (
        <div className="row g8 rb-judge">
          <button
            type="button"
            className="cc-btn cc-btn-sm cc-btn-pri grow"
            disabled={busy}
            onClick={() => verify('passed')}
          >
            {t('judge.passed')}
          </button>
          <button
            type="button"
            className="cc-btn cc-btn-sm cc-btn-sec grow"
            disabled={busy}
            onClick={() => verify('failed')}
          >
            {t('judge.failed')}
          </button>
        </div>
      ) : null}
      {said ? (
        <div className="f12 rb-said" role="alert">
          {said}
        </div>
      ) : null}
    </div>
  );
}
