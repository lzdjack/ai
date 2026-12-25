// 补上修复人 (06 §4.4; design PC-工单-缺修复人 dialog): a collected report whose assignee matches no
// member. Three ways out — bind the external person to a member for good, name a fixer for this ticket
// only, or give the ticket back. A way the caller has no permission for is shown greyed.
import type {
  IdentityIssueRow,
  IdentityRow,
  ResolveIdentityIssueRequest,
} from '@cloudcraft/core-protocol';
import { Avatar, CheckIcon, SearchIcon, UsersIcon, useT } from '@cloudcraft/ui-kit';
import { useState, type ReactNode } from 'react';
import { mayDo, type Person } from './intake-parts.tsx';
import { Dialog } from './review-dialogs.tsx';

export type FixerWay = 'bind' | 'temp' | 'cancel';
const PERMISSION: Record<FixerWay, string> = {
  bind: 'core:members:manage',
  temp: 'core:tickets:assign',
  cancel: 'core:tickets:cancel',
};

export function FixerDialog(p: {
  issue: IdentityIssueRow;
  /** the platform of the report's connector, e.g. Jira */
  platform: string;
  people: Person[];
  identities: IdentityRow[];
  /** the caller, for greying the ways it may not take */
  me?: Person;
  initial?: FixerWay;
  /** 李娜、王芳: the others who said it, told when the ticket is cancelled */
  waiting?: string;
  onClose: () => void;
  onResolve: (body: ResolveIdentityIssueRequest) => Promise<void>;
}) {
  const t = useT();
  const { issue } = p;
  const extId = issue.external_id;
  const ways: FixerWay[] = extId ? ['bind', 'temp', 'cancel'] : ['temp', 'cancel'];
  const allowed = (w: FixerWay) => mayDo(p.me, PERMISSION[w]);
  const first = ways.find((w) => w === p.initial && allowed(w)) ?? ways.find(allowed) ?? ways[0]!;
  const [way, setWay] = useState<FixerWay>(first);
  const [pick, setPick] = useState<string | null>(null);
  const [q, setQ] = useState('');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const linked = new Set(
    p.identities.filter((x) => x.connector_id === issue.connector_id).map((x) => x.user_id),
  );
  const match = (x: Person) =>
    !q.trim() || `${x.name} ${x.email}`.toLowerCase().includes(q.trim().toLowerCase());
  const shown = p.people.filter(match);
  const unlinked = shown.filter((x) => !linked.has(x.id));
  const others = shown.filter((x) => linked.has(x.id));
  const picked = p.people.find((x) => x.id === pick);
  const name = extId ? (issue.external_display ?? extId) : '';

  const member = (x: Person, tag?: ReactNode) => (
    <button
      key={x.id}
      type="button"
      className={`ik-mem${x.id === pick ? ' is-on' : ''}`}
      onClick={() => setPick(x.id)}
    >
      <Avatar name={x.name} label={x.name.slice(0, 1)} size={24} fontSize={10} />
      <span className="f12 w6">{x.name}</span>
      <span className="mono f11 t3 ell">{x.email}</span>
      {tag}
      <span className="grow" />
      {x.id === pick ? (
        <span style={{ color: 'var(--ink-blue)', display: 'inline-flex' }}>
          <CheckIcon width={13} height={13} strokeWidth={2.6} />
        </span>
      ) : null}
    </button>
  );
  const picker = (
    <div className="col g4" style={{ marginLeft: 28 }}>
      <label className="ob-dinp is-md" style={{ height: 'var(--ctl-sm)' }}>
        <SearchIcon width={13} height={13} style={{ color: 'var(--text-3)' }} />
        <input
          className="f12"
          value={q}
          placeholder={t('ik.fx.search')}
          onChange={(e) => setQ(e.target.value)}
        />
      </label>
      {unlinked.length ? (
        <>
          <div className="f11 t3" style={{ padding: '4px 2px 0' }}>
            {t('ik.fx.unlinked', { platform: p.platform })}
          </div>
          {unlinked.map((x) =>
            member(
              x,
              <span className="cc-tag cc-tag-o" style={{ height: 18, fontSize: 10 }}>
                {t('ik.fx.unlinked_tag', { platform: p.platform })}
              </span>,
            ),
          )}
        </>
      ) : null}
      {others.length ? (
        <>
          <div className="f11 t3" style={{ padding: '4px 2px 0' }}>
            {t('ik.fx.others')}
          </div>
          {others.map((x) => member(x))}
        </>
      ) : null}
      {!shown.length ? <div className="f12 t3 ik-pop-note">{t('ik.fx.none')}</div> : null}
    </div>
  );

  const option = (w: FixerWay) => {
    const on = w === way;
    const ok = allowed(w);
    const title =
      w === 'bind' ? t('ik.fx.bind') : w === 'temp' ? t('ik.fx.temp') : t('ik.fx.cancel');
    const desc =
      w === 'bind'
        ? t('ik.fx.bind.sub', { platform: p.platform, id: extId ?? '' })
        : w === 'temp'
          ? extId
            ? t('ik.fx.temp.sub', { id: extId })
            : t('ik.fx.temp.sub_nobody')
          : t('ik.fx.cancel.sub');
    return (
      <div key={w} className={`col g8 ik-way${on ? ' is-on' : ''}${ok ? '' : ' is-off'}`}>
        <button
          type="button"
          className="row g10 ik-way-h"
          disabled={!ok}
          aria-pressed={on}
          onClick={() => {
            setWay(w);
            setError(null);
          }}
        >
          <span className={`cc-radio${on ? ' is-checked' : ''}`} />
          <span className="f13 w7" style={w === 'cancel' ? { color: 'var(--ink-red)' } : undefined}>
            {title}
          </span>
          <span className="f12 t3 grow ell">{desc}</span>
        </button>
        {on && w !== 'cancel' ? picker : null}
        {on && w === 'cancel' ? (
          <div className="col g8" style={{ paddingLeft: 26 }}>
            <input
              className="cc-input"
              value={reason}
              maxLength={200}
              aria-label={t('same.cancel.reason')}
              placeholder={t('same.cancel.reason')}
              onChange={(e) => setReason(e.target.value)}
            />
            {p.waiting ? (
              <span className="f12 t2">{t('same.cancel.waiting', { names: p.waiting })}</span>
            ) : null}
          </div>
        ) : null}
      </div>
    );
  };

  const ready = way === 'cancel' || !!pick;
  const go = async () => {
    setBusy(true);
    setError(null);
    try {
      await p.onResolve(
        way === 'cancel'
          ? { action: 'cancel', ...(reason.trim() ? { reason: reason.trim() } : {}) }
          : { action: way === 'bind' ? 'bind' : 'temp_override', user_id: pick! },
      );
    } catch (e) {
      setError((e as { message?: string }).message ?? String(e));
      setBusy(false);
    }
  };

  return (
    <Dialog
      width={650}
      icon={<UsersIcon width={16} height={16} strokeWidth={2.2} />}
      iconClass="is-red"
      title={t('ik.fx.title')}
      sub={
        extId
          ? t('ik.fx.sub', { no: issue.ticket_no, platform: p.platform, name, id: extId })
          : t('ik.fx.sub_nobody', { no: issue.ticket_no, platform: p.platform })
      }
      onClose={p.onClose}
      footer={
        <>
          <span className="f12 t3 grow">
            {way === 'cancel'
              ? t('ik.fx.note.cancel')
              : t(`ik.fx.note.${way}`, { name: picked?.name ?? '' })}
          </span>
          <button type="button" className="cc-btn cc-btn-sec" onClick={p.onClose}>
            {t('ob.cancel')}
          </button>
          <button
            type="button"
            className={`cc-btn ${way === 'cancel' ? 'cc-btn-danger-solid' : 'cc-btn-pri'}`}
            style={{ padding: '0 18px' }}
            disabled={!ready || busy || !allowed(way)}
            onClick={go}
          >
            {way !== 'cancel' ? <CheckIcon width={14} height={14} strokeWidth={2.6} /> : null}
            {t(`ik.fx.go.${way}`)}
          </button>
        </>
      }
    >
      <div className="col g8" style={{ marginTop: 14 }}>
        {ways.map(option)}
      </div>
      {error ? (
        <div className="ob-err" style={{ marginTop: 10 }}>
          {error}
        </div>
      ) : null}
    </Dialog>
  );
}
