// 同域同事自动加入, as the newcomer sees it right after sign-up (designs PC-同域自动加入 and
// PC-同域等管理员同意; 06 §10.1): the workspace that verified the domain of their address either took
// them in at once — enter it or go to the personal workspace first — or holds their request until an
// admin agrees, which they may withdraw. A pure view on the calls the app passes.
import type { DomainJoin } from '@cloudcraft/core-protocol';
import {
  ArrowRightIcon,
  CheckIcon,
  ClockIcon,
  LayersIcon,
  ShieldIcon,
  UsersIcon,
  useT,
  type Translate,
} from '@cloudcraft/ui-kit';
import logo from '@cloudcraft/ui-kit/assets/app-logo.svg';
import { useState } from 'react';
import { AuthShell } from './auth.tsx';

const hm = (d: Date) =>
  `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;

/** 今天 09:12 · 12 月 5 日 09:12 */
function when(t: Translate, iso: string) {
  const d = new Date(iso);
  return new Date().toDateString() === d.toDateString()
    ? t('dj.today', { time: hm(d) })
    : t('dj.day', { month: d.getMonth() + 1, day: d.getDate(), time: hm(d) });
}

/** how many days a request waits before it lapses (the server's CC_DOMAIN_JOIN_REQUEST_DAYS) */
const lapseDays = (j: DomainJoin) =>
  j.expires_at ? Math.round((Date.parse(j.expires_at) - Date.parse(j.created_at)) / 86_400_000) : 7;

export function DomainJoinScreen(p: {
  join: DomainJoin;
  email: string;
  /** 进入 …: into the workspace just joined */
  onEnter: (workspaceId: string) => void;
  /** 先去我的个人空间 / 先用我的个人空间 */
  onPersonal: () => void;
  /** 撤回申请: the request is gone, then on to the personal workspace */
  onWithdraw: () => Promise<void>;
}) {
  const t = useT();
  const j = p.join;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const wait = j.status === 'pending';
  const at = `@${j.domain}`;

  const withdraw = async () => {
    setBusy(true);
    setError(null);
    try {
      await p.onWithdraw();
    } catch (e) {
      setError((e as { message?: string }).message ?? String(e));
      setBusy(false);
    }
  };

  const verified = (
    <span className="cc-tag cc-tag-g au-inv-tg">
      <CheckIcon width={12} height={12} strokeWidth={2.6} />
      {t('dj.verified', { email: p.email })}
    </span>
  );

  const step = (state: 'done' | 'wait' | 'todo', label: string, sub: string) => (
    <div className="dj-step">
      <span className={`dj-dot is-${state}`}>
        {state === 'done' ? (
          <CheckIcon width={11} height={11} strokeWidth={2.8} />
        ) : state === 'wait' ? (
          <ClockIcon width={11} height={11} strokeWidth={2.6} />
        ) : null}
      </span>
      <span className={state === 'wait' ? 'w7' : 'w6'}>{label}</span>
      <span className="grow" />
      <span className="f11 t3">{sub}</span>
    </div>
  );

  const role = j.role_name ?? t(`ik.role.${j.role_key}`);
  const admins =
    j.admin_name === null
      ? t('dj.members', { n: j.member_count })
      : j.admin_count > 1
        ? t('dj.admins_many', { name: j.admin_name, n: j.admin_count, m: j.member_count })
        : t('dj.admins_one', { name: j.admin_name, m: j.member_count });

  return (
    <AuthShell
      kind="join"
      footer={t(wait ? 'dj.foot.wait' : 'dj.foot.joined')}
      footerIcon={<ShieldIcon width={13} height={13} />}
    >
      <div className="row g8">
        {verified}
        {wait ? (
          <>
            <span className="grow" />
            <span className="cc-tag cc-tag-o au-inv-tg">
              <ClockIcon width={12} height={12} strokeWidth={2.4} />
              {t('dj.waiting')}
            </span>
          </>
        ) : null}
      </div>
      <div className="col dj-hero">
        <img src={logo} width={68} height={68} alt="" className="dj-logo" />
        <div className="f20 w7">
          {t(wait ? 'dj.title.wait' : 'dj.title.joined', { ws: j.workspace_name })}
        </div>
        <div className="f12 t2 dj-sub">
          {wait ? t('dj.sub.wait') : t('dj.sub.joined', { domain: at })}
        </div>
      </div>
      {wait ? (
        <div className="dj-steps">
          <div className="row g10 dj-steps-hd">
            <span className="wb-icbox is-blue dj-ic-sm">
              <UsersIcon width={15} height={15} />
            </span>
            <div className="col grow" style={{ minWidth: 0 }}>
              <span className="f14 w7">{j.workspace_name}</span>
              <span className="f11 t3">
                {t('dj.via_short')} · <span className="mono">{at}</span>
              </span>
            </div>
          </div>
          {step('done', t('dj.step.mail'), when(t, j.created_at))}
          {step('done', t('dj.step.asked'), when(t, j.created_at))}
          {step('wait', t('dj.step.admin'), t('dj.step.admin_sub'))}
          {step('todo', t('dj.step.enter'), '')}
        </div>
      ) : (
        <div className="inv-org">
          <div className="row g10">
            <span className="wb-icbox is-blue">
              <UsersIcon width={18} height={18} />
            </span>
            <div className="col grow" style={{ minWidth: 0 }}>
              <div className="row g6">
                <span className="f15 w7">{j.workspace_name}</span>
                <span className="cc-tag cc-tag-b">{t('inv.kind.org')}</span>
              </div>
              <div className="f11 t3" style={{ marginTop: 2 }}>
                {admins}
              </div>
            </div>
          </div>
          <div className="col g6 inv-kv">
            <div className="row f12">
              <span className="t3 inv-k">{t('dj.how')}</span>
              <span className="w6">
                {t('dj.via')} · <span className="mono">{at}</span>
              </span>
            </div>
            <div className="row f12">
              <span className="t3 inv-k">{t('dj.role')}</span>
              <span className="w6">{t('dj.role_v', { role })}</span>
            </div>
            <div className="row f12">
              <span className="t3 inv-k">{t('dj.unit')}</span>
              <span className="w6">{j.org_unit_name ?? t('dj.unit_none')}</span>
            </div>
          </div>
        </div>
      )}
      <div className="row g8 f11 t2 inv-note">
        <LayersIcon width={14} height={14} className="inv-note-ic" />
        <span>{wait ? t('dj.tip.wait', { n: lapseDays(j) }) : t('dj.tip.joined')}</span>
      </div>
      {error ? <div className="au-err">{error}</div> : null}
      <div className="col g8" style={{ marginTop: 2 }}>
        {wait ? (
          <>
            <button
              type="button"
              className="cc-btn cc-btn-lg cc-btn-pri inv-wide"
              disabled={busy}
              onClick={p.onPersonal}
            >
              {t('dj.use_personal')}
            </button>
            <button
              type="button"
              className="cc-btn cc-btn-md cc-btn-glass inv-wide"
              disabled={busy}
              onClick={() => void withdraw()}
            >
              {t('dj.withdraw')}
            </button>
          </>
        ) : (
          <>
            <button
              type="button"
              className="cc-btn cc-btn-lg cc-btn-pri inv-wide"
              onClick={() => p.onEnter(j.workspace_id)}
            >
              <ArrowRightIcon width={15} height={15} strokeWidth={2.4} />
              {t('dj.enter', { ws: j.workspace_name })}
            </button>
            <button
              type="button"
              className="cc-btn cc-btn-md cc-btn-glass inv-wide"
              onClick={p.onPersonal}
            >
              {t('dj.go_personal')}
            </button>
          </>
        )}
      </div>
    </AuthShell>
  );
}
