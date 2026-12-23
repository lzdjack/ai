// 集团 (M3q, docs/06 §10.1): the 集团管理后台 pages (designs PC-企业管理后台-集团汇总, -集团管理员,
// -邀请空间加入, -添加集团管理员) and a workspace's own 所属集团 (-所属集团, -所属集团-未加入,
// -所属集团-已加入, the leave confirmation in -集团入口与确认). The group sees numbers and names only.
import {
  GROUP_NAME_MAX,
  type GroupAdmin,
  type GroupInviteRequest,
  type GroupMembership,
  type GroupPeriod,
  type GroupSummary,
  type GroupWorkspace,
} from '@cloudcraft/core-protocol';
import {
  CheckIcon,
  CloseIcon,
  EyeIcon,
  HelpIcon,
  LayersIcon,
  LockIcon,
  PlusIcon,
  Seg,
  UsersIcon,
  useT,
  Avatar,
} from '@cloudcraft/ui-kit';
import { useState, type ReactNode } from 'react';

type T = ReturnType<typeof useT>;

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** one call at a time, its error shown where it was asked */
function useRun(onChanged: () => void) {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const run = (key: string, f: () => Promise<unknown>, after?: () => void) => {
    setBusy(key);
    setError(null);
    return f().then(
      () => {
        setBusy(null);
        after?.();
        onChanged();
      },
      (e: unknown) => {
        setBusy(null);
        setError(errText(e));
      },
    );
  };
  return { busy, error, setError, run };
}

const dayDiff = (iso: string) =>
  Math.round((new Date().setHours(0, 0, 0, 0) - new Date(iso).setHours(0, 0, 0, 0)) / 86_400_000);

/** 今天 · 昨天 · 11 月 20 日 */
function day(t: T, iso: string) {
  const n = dayDiff(iso);
  if (n === 0) return t('adm.grp.today');
  if (n === 1) return t('adm.grp.yesterday');
  const d = new Date(iso);
  return t('adm.grp.date', { month: d.getMonth() + 1, day: d.getDate() });
}

/** 刚刚 · 12 分钟前 · 3 小时前 · 3 天前 */
function since(t: T, iso: string | null) {
  if (!iso) return t('adm.grp.never');
  const min = Math.floor((Date.now() - new Date(iso).getTime()) / 60_000);
  if (min < 2) return t('adm.grp.just_now');
  if (min < 60) return t('adm.grp.min_ago', { n: min });
  if (min < 24 * 60) return t('adm.grp.hour_ago', { n: Math.floor(min / 60) });
  return t('adm.grp.day_ago', { n: Math.floor(min / 1440) });
}

/** days until an invitation lapses, at least 1 while it waits */
const daysLeft = (iso: string) =>
  Math.max(1, Math.ceil((new Date(iso).getTime() - Date.now()) / 86_400_000));

/** 3.7 小时 · 42 分钟 · — */
function duration(t: T, seconds: number | null) {
  if (seconds === null) return '—';
  if (seconds < 3600) return t('adm.grp.minutes', { n: Math.max(1, Math.round(seconds / 60)) });
  return t('adm.grp.hours', { n: (seconds / 3600).toFixed(1) });
}

const WS_TONES = 4;
const wsTone = (name: string) => [...name].reduce((n, c) => (n + c.charCodeAt(0)) % WS_TONES, 0);

function WsIcon(p: { name: string; muted?: boolean }) {
  return (
    <span className={`ic-box adm-grp-ws${p.muted ? ' is-muted' : ` is-${wsTone(p.name)}`}`}>
      <LayersIcon width={14} height={14} strokeWidth={2} />
    </span>
  );
}

function Note(p: { icon: ReactNode; children: ReactNode }) {
  return (
    <div className="row g8 adm-grp-note">
      {p.icon}
      <div className="f11 t2" style={{ lineHeight: 1.55 }}>
        {p.children}
      </div>
    </div>
  );
}

function Dialog(p: {
  title: string;
  sub: string;
  note: string;
  ok: string;
  okDisabled: boolean;
  busy: boolean;
  error: string | null;
  onClose: () => void;
  onOk: () => void;
  children: ReactNode;
}) {
  const t = useT();
  return (
    <>
      <div className="cc-scrim" onClick={p.onClose} />
      <form
        className="cc-dialog adm-dlg adm-grp-dlg"
        role="dialog"
        aria-modal="true"
        onSubmit={(e) => {
          e.preventDefault();
          if (!p.okDisabled && !p.busy) p.onOk();
        }}
      >
        <div className="cc-drawer-hd">
          <div className="col grow">
            <div className="f17 w7">{p.title}</div>
            <div className="f12 t3" style={{ marginTop: 2 }}>
              {p.sub}
            </div>
          </div>
          <button
            type="button"
            className="cc-close"
            aria-label={t('adm.grp.cancel')}
            onClick={p.onClose}
          >
            <CloseIcon width={15} height={15} />
          </button>
        </div>
        <div className="cc-drawer-bd" style={{ gap: 14 }}>
          {p.children}
          <div className="row g8 adm-grp-note is-dlg">
            <LockIcon width={14} height={14} strokeWidth={2.2} className="adm-grp-note-ic" />
            <div className="f12 t2" style={{ lineHeight: 1.55 }}>
              {p.note}
            </div>
          </div>
          {p.error ? <div className="f12 adm-ink-red">{p.error}</div> : null}
        </div>
        <div className="cc-drawer-ft">
          <button
            type="button"
            className="cc-btn cc-btn-sm cc-btn-glass"
            style={{ marginLeft: 'auto' }}
            onClick={p.onClose}
          >
            {t('adm.grp.cancel')}
          </button>
          <button
            type="submit"
            className="cc-btn cc-btn-sm cc-btn-pri"
            disabled={p.okDisabled || p.busy}
          >
            <CheckIcon width={13} height={13} strokeWidth={2.6} />
            {p.ok}
          </button>
        </div>
      </form>
    </>
  );
}

function Field(p: {
  label: string;
  hint?: string;
  value: string;
  mono?: boolean;
  type?: string;
  autoFocus?: boolean;
  onChange: (v: string) => void;
}) {
  return (
    <div className="cc-field">
      <div className="cc-field-hd">
        <span>{p.label}</span>
        {p.hint ? <span className="cc-field-hint">{p.hint}</span> : null}
      </div>
      <label className="cc-input">
        <input
          className={p.mono ? 'mono' : undefined}
          type={p.type ?? 'text'}
          value={p.value}
          maxLength={p.type === 'email' ? 254 : GROUP_NAME_MAX}
          autoFocus={p.autoFocus}
          aria-label={p.label}
          onChange={(e) => p.onChange(e.target.value)}
        />
      </label>
    </div>
  );
}

/** 改集团名称 (designs PC-企业管理后台-改集团名称, -集团改名冲突与没有权限 tile 1), from either page */
export function AdminGroupRenameDialog(p: {
  groupName: string;
  onSave: (name: string) => Promise<unknown>;
  onClose: () => void;
}) {
  const t = useT();
  const { busy, error, run } = useRun(p.onClose);
  const [name, setName] = useState(p.groupName);
  const next = name.trim();
  return (
    <Dialog
      title={t('adm.grp.ren.title')}
      sub={t('adm.grp.ren.sub')}
      note={t('adm.grp.ren.note')}
      ok={t('adm.grp.ren.ok')}
      okDisabled={!next || next === p.groupName}
      busy={busy !== null}
      error={error}
      onClose={p.onClose}
      onOk={() => void run('rename', () => p.onSave(next))}
    >
      <Field
        label={t('adm.grp.mem.create_name')}
        hint={t('adm.grp.ren.hint', { n: GROUP_NAME_MAX })}
        value={name}
        autoFocus
        onChange={setName}
      />
    </Dialog>
  );
}

// ---------- 集团管理后台 · 各空间汇总 ----------

export interface GroupSummaryCalls {
  invite(r: GroupInviteRequest): Promise<unknown>;
  resend(id: string): Promise<unknown>;
  withdraw(id: string): Promise<unknown>;
}

const PERIODS: GroupPeriod[] = ['7d', '30d', 'quarter'];

function RunnerTag(p: { w: GroupWorkspace }) {
  const t = useT();
  const { runners_online: on, runners_total: all } = p.w;
  if (all === 0) return <span className="f12 t3">{t('adm.grp.runners_none')}</span>;
  const [cls, text] =
    on === all
      ? ['cc-tag-g', t('adm.grp.runners_all', { n: on })]
      : on === 0
        ? ['cc-tag-r', t('adm.grp.runners_off')]
        : ['cc-tag-o', t('adm.grp.runners_some', { on, all })];
  return <span className={`cc-tag ${cls} adm-tag adm-grp-tag`}>{text}</span>;
}

export function AdminGroupSummaryPage(p: {
  groupName: string;
  summary: GroupSummary;
  period: GroupPeriod;
  onPeriod: (p: GroupPeriod) => void;
  calls: GroupSummaryCalls;
  onChanged: () => void;
}) {
  const t = useT();
  const s = p.summary;
  const { busy, error, setError, run } = useRun(p.onChanged);
  const [inviting, setInviting] = useState(false);
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const per = t(`adm.grp.per.${s.period}`);
  const diff = s.fixed_total - s.fixed_before;
  const stat = (label: string, value: ReactNode, sub: string, ink = '') => (
    <div className="adm-card adm-grp-stat">
      <span className="f11 t3 w6">{label}</span>
      <span className={`w7 adm-grp-num${ink}`}>{value}</span>
      <span className="f11 t3">{sub}</span>
    </div>
  );
  const close = () => {
    setInviting(false);
    setError(null);
  };
  return (
    <>
      <div className="row g10" style={{ alignItems: 'flex-start' }}>
        <div className="col grow">
          <span className="f20 w7">{t('adm.grp.sum.title')}</span>
          <div className="f12 t3" style={{ marginTop: 2 }}>
            {t('adm.grp.sum.sub', { name: p.groupName })}
          </div>
        </div>
        <Seg
          size="sm"
          items={PERIODS.map((k) => ({ key: k, label: t(`adm.grp.period.${k}`) }))}
          value={p.period}
          onChange={p.onPeriod}
        />
        <button
          type="button"
          className="cc-btn cc-btn-sm cc-btn-pri"
          style={{ flex: 'none' }}
          onClick={() => setInviting(true)}
        >
          <PlusIcon width={13} height={13} strokeWidth={2.4} />
          {t('adm.grp.invite')}
        </button>
      </div>
      <div className="row g12">
        {stat(
          t('adm.grp.stat.ws'),
          s.workspaces.length,
          s.invites.length
            ? t('adm.grp.stat.ws_wait', { n: s.invites.length })
            : t('adm.grp.stat.ws_none'),
        )}
        {stat(t('adm.grp.stat.members'), s.member_total, t('adm.grp.stat.members_sub'))}
        {stat(
          t('adm.grp.stat.fixed'),
          s.fixed_total,
          diff > 0
            ? t('adm.grp.stat.more', { per, n: diff })
            : diff < 0
              ? t('adm.grp.stat.less', { per, n: -diff })
              : t('adm.grp.stat.same', { per }),
          ' is-green',
        )}
        {stat(t('adm.grp.stat.avg'), duration(t, s.fix_seconds), t('adm.grp.stat.avg_sub'))}
      </div>
      <div className="adm-card is-wide grow" style={{ gap: 8 }}>
        <div className="row">
          <span className="f14 w7 grow">{t('adm.grp.ws')}</span>
          <span className="f11 t3">
            {t('adm.grp.ws.note', { per: t(`adm.grp.period.${s.period}`) })}
          </span>
        </div>
        <div className="col" style={{ minHeight: 0, overflow: 'auto' }}>
          <div className="adm-grp-tr is-head f11 t3 w6">
            <span>{t('adm.grp.col.ws')}</span>
            <span>{t('adm.grp.col.admin')}</span>
            <span className="is-num">{t('adm.grp.col.members')}</span>
            <span className="is-num">{t('adm.grp.col.open')}</span>
            <span className="is-num">{t('adm.grp.col.fixed')}</span>
            <span className="is-num">{t('adm.grp.col.avg')}</span>
            <span>{t('adm.grp.col.runners')}</span>
            <span>{t('adm.grp.col.active')}</span>
          </div>
          {s.workspaces.map((w) => (
            <div key={w.id} className="adm-grp-tr">
              <div className="row g10" style={{ minWidth: 0 }}>
                <WsIcon name={w.name} />
                <span className="f13 w6 ell">{w.name}</span>
              </div>
              <span className="f12 t2 ell">
                {w.admin_name ?? '—'}
                {w.admin_count > 1 ? (
                  <span className="t3"> {t('adm.grp.more_admins', { n: w.admin_count - 1 })}</span>
                ) : null}
              </span>
              <span className="f13 mono is-num">{w.member_count}</span>
              <span className="f13 mono is-num">{w.open_count}</span>
              <span className="f13 mono w6 is-num">{w.fixed_count}</span>
              <span className="f13 is-num">{duration(t, w.fix_seconds)}</span>
              <span>
                <RunnerTag w={w} />
              </span>
              <span className="f12 t3">{since(t, w.last_active_at)}</span>
            </div>
          ))}
          {s.invites.map((i) => (
            <div key={i.id} className="row g12 adm-grp-wait">
              <div className="row g10 grow" style={{ minWidth: 0 }}>
                <WsIcon name={i.workspace_name} muted />
                <div className="col" style={{ minWidth: 0 }}>
                  <span className="f13 w6 t2 ell">{i.workspace_name}</span>
                  <span className="f11 t3">{t('adm.grp.wait', { n: daysLeft(i.expires_at) })}</span>
                </div>
              </div>
              <div className="row g6">
                <button
                  type="button"
                  className="cc-btn cc-btn-sm cc-btn-sec"
                  disabled={busy !== null}
                  onClick={() => void run(`re:${i.id}`, () => p.calls.resend(i.id))}
                >
                  {t('adm.grp.resend')}
                </button>
                <button
                  type="button"
                  className="cc-btn cc-btn-sm cc-btn-ghost"
                  disabled={busy !== null}
                  onClick={() => void run(`wd:${i.id}`, () => p.calls.withdraw(i.id))}
                >
                  {t('adm.grp.withdraw')}
                </button>
              </div>
            </div>
          ))}
        </div>
        {error && !inviting ? <div className="f12 adm-ink-red">{error}</div> : null}
        <span className="grow" />
        <Note
          icon={<LockIcon width={14} height={14} strokeWidth={2.2} className="adm-grp-note-ic" />}
        >
          {t('adm.grp.sum.foot')}
        </Note>
      </div>
      {inviting ? (
        <Dialog
          title={t('adm.grp.inv.title')}
          sub={t('adm.grp.inv.sub')}
          note={t('adm.grp.inv.note', { n: s.invite_days })}
          ok={t('adm.grp.inv.ok')}
          okDisabled={!name.trim() || !email.includes('@')}
          busy={busy !== null}
          error={error}
          onClose={close}
          onOk={() =>
            void run(
              'invite',
              () => p.calls.invite({ workspace_name: name.trim(), admin_email: email.trim() }),
              () => {
                setInviting(false);
                setName('');
                setEmail('');
              },
            )
          }
        >
          <Field
            label={t('adm.grp.inv.name')}
            hint={t('adm.grp.inv.name_hint')}
            value={name}
            autoFocus
            onChange={setName}
          />
          <Field
            label={t('adm.grp.inv.email')}
            value={email}
            type="email"
            mono
            onChange={setEmail}
          />
        </Dialog>
      ) : null}
    </>
  );
}

// ---------- 集团管理后台 · 集团管理员 ----------

export interface GroupAdminCalls {
  add(email: string): Promise<unknown>;
  remove(id: string): Promise<unknown>;
}

export function AdminGroupAdminsPage(p: {
  admins: GroupAdmin[];
  selfId: string;
  calls: GroupAdminCalls;
  onChanged: () => void;
}) {
  const t = useT();
  const { busy, error, setError, run } = useRun(p.onChanged);
  const [adding, setAdding] = useState(false);
  const [email, setEmail] = useState('');
  /** 移除 asks once more: the second click removes */
  const [arming, setArming] = useState<string | null>(null);
  const can = (ok: boolean, text: string) => (
    <div className="row g8 f12 adm-grp-can">
      {ok ? (
        <CheckIcon width={14} height={14} strokeWidth={2.6} className="adm-grp-yes" />
      ) : (
        <CloseIcon width={14} height={14} strokeWidth={2.6} className="adm-grp-no" />
      )}
      <span className={ok ? 't2' : 't3'}>{text}</span>
    </div>
  );
  return (
    <>
      <div className="row g10" style={{ alignItems: 'flex-start' }}>
        <div className="col grow">
          <span className="f20 w7">{t('adm.grp.adm.title')}</span>
          <div className="f12 t3" style={{ marginTop: 2 }}>
            {t('adm.grp.adm.sub')}
          </div>
        </div>
        <button
          type="button"
          className="cc-btn cc-btn-sm cc-btn-pri"
          style={{ flex: 'none' }}
          onClick={() => setAdding(true)}
        >
          <PlusIcon width={13} height={13} strokeWidth={2.4} />
          {t('adm.grp.adm.add')}
        </button>
      </div>
      <div className="adm-grid adm-grp-adm-grid">
        <div className="adm-card is-wide">
          <div className="col" style={{ minHeight: 0, overflow: 'auto' }}>
            <div className="adm-grp-atr is-head f11 t3 w6">
              <span>{t('adm.grp.adm.col.who')}</span>
              <span>{t('adm.grp.adm.col.from')}</span>
              <span>{t('adm.grp.adm.col.when')}</span>
              <span className="is-num">{t('adm.grp.adm.col.ops')}</span>
            </div>
            {p.admins.map((a) => {
              const pending = a.status === 'pending';
              return (
                <div key={a.id} className={`adm-grp-atr${pending ? ' is-pending' : ''}`}>
                  <div className="row g10" style={{ minWidth: 0 }}>
                    <Avatar
                      name={a.display_name}
                      label={a.display_name.slice(0, 1)}
                      size={30}
                      fontSize={12}
                      {...(pending ? { tone: 'sys' as const } : {})}
                    />
                    <div className="col" style={{ minWidth: 0 }}>
                      <div className="row g6">
                        <span className="f13 w6 ell">{a.display_name}</span>
                        {a.user_id === p.selfId ? (
                          <span className="cc-tag cc-tag-b adm-tag">{t('adm.grp.adm.me')}</span>
                        ) : null}
                        {pending ? (
                          <span className="cc-tag cc-tag-o adm-tag">
                            {t('adm.grp.adm.pending')}
                          </span>
                        ) : null}
                      </div>
                      <span className="f11 t3 mono ell">{a.email}</span>
                    </div>
                  </div>
                  <span className="f12 t2 ell">{a.workspace_name}</span>
                  <span className="f12 t3">
                    {pending
                      ? t('adm.grp.adm.invited', { when: day(t, a.created_at) })
                      : a.invited_by_name === null
                        ? t('adm.grp.adm.founder')
                        : day(t, a.accepted_at ?? a.created_at)}
                  </span>
                  <div className="row" style={{ justifyContent: 'flex-end' }}>
                    <button
                      type="button"
                      className={`cc-btn cc-btn-sm ${arming === a.id ? 'cc-btn-danger-solid' : 'cc-btn-ghost'}`}
                      disabled={busy !== null}
                      onBlur={() => setArming((x) => (x === a.id ? null : x))}
                      onClick={() => {
                        if (!pending && arming !== a.id) return setArming(a.id);
                        setArming(null);
                        void run(`rm:${a.id}`, () => p.calls.remove(a.id));
                      }}
                    >
                      {pending
                        ? t('adm.grp.withdraw')
                        : t(arming === a.id ? 'adm.grp.adm.remove_confirm' : 'adm.grp.adm.remove')}
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
          {error && !adding ? <div className="f12 adm-ink-red">{error}</div> : null}
          <span className="grow" />
          <Note
            icon={
              <UsersIcon width={14} height={14} strokeWidth={2.2} className="adm-grp-note-ic" />
            }
          >
            {t('adm.grp.adm.foot')}
          </Note>
        </div>
        <div className="adm-card is-wide">
          <span className="f14 w7">{t('adm.grp.adm.can')}</span>
          <div className="col">
            {can(true, t('adm.grp.adm.can.sum'))}
            {can(true, t('adm.grp.adm.can.invite'))}
            {can(true, t('adm.grp.adm.can.admins'))}
            {can(true, t('adm.grp.adm.can.rename'))}
          </div>
          <div className="adm-grp-hr" />
          <div className="col">
            {can(false, t('adm.grp.adm.cant.tickets'))}
            {can(false, t('adm.grp.adm.cant.members'))}
            {can(false, t('adm.grp.adm.cant.settings'))}
            {can(false, t('adm.grp.adm.cant.remove'))}
          </div>
          <span className="grow" />
          <div className="f11 t3" style={{ lineHeight: 1.6 }}>
            {t('adm.grp.adm.can_foot')}
          </div>
        </div>
      </div>
      {adding ? (
        <Dialog
          title={t('adm.grp.add.title')}
          sub={t('adm.grp.add.sub')}
          note={t('adm.grp.add.note')}
          ok={t('adm.grp.add.ok')}
          okDisabled={!email.includes('@')}
          busy={busy !== null}
          error={error}
          onClose={() => {
            setAdding(false);
            setError(null);
          }}
          onOk={() =>
            void run(
              'add',
              () => p.calls.add(email.trim()),
              () => {
                setAdding(false);
                setEmail('');
              },
            )
          }
        >
          <Field
            label={t('adm.grp.add.email')}
            hint={t('adm.grp.add.email_hint')}
            value={email}
            type="email"
            mono
            autoFocus
            onChange={setEmail}
          />
        </Dialog>
      ) : null}
    </>
  );
}

// ---------- 企业管理后台 · 所属集团 ----------

export interface GroupMembershipCalls {
  create(name: string): Promise<unknown>;
  decide(inviteId: string, accept: boolean): Promise<unknown>;
  leave(): Promise<unknown>;
}

export function AdminGroupMembershipPage(p: {
  membership: GroupMembership;
  calls: GroupMembershipCalls;
  onChanged: () => void;
}) {
  const t = useT();
  const { busy, error, run } = useRun(p.onChanged);
  const listOf = (names: string[]) => names.join(t('ob.list_sep'));
  const [name, setName] = useState('');
  const [leaving, setLeaving] = useState(false);
  const g = p.membership.group;
  const inv = g ? null : (p.membership.invites[0] ?? null);
  const see = (text: string) => (
    <div className="row g8 f12 adm-grp-li">
      <CheckIcon width={13} height={13} strokeWidth={2.6} className="adm-grp-yes" />
      <span className="t2">{text}</span>
    </div>
  );
  const hide = (text: string) => (
    <div className="row g8 f12 adm-grp-li">
      <CloseIcon width={13} height={13} strokeWidth={2.6} className="adm-grp-no" />
      <span className="t3">{text}</span>
    </div>
  );
  const point = (icon: ReactNode, text: string) => (
    <div className="row g8" style={{ alignItems: 'flex-start' }}>
      {icon}
      <span>{text}</span>
    </div>
  );
  const ic = { width: 14, height: 14, strokeWidth: 2.2, className: 'adm-grp-pt' };

  let card: ReactNode;
  if (g)
    card = (
      <div className="adm-card is-wide adm-grp-main">
        <div className="row g12">
          <span className="ic-box adm-grp-logo">
            <LayersIcon width={22} height={22} strokeWidth={2} />
          </span>
          <div className="col grow">
            <div className="row g8">
              <span className="f16 w7">{g.name}</span>
              <span className="cc-tag cc-tag-g adm-tag">{t('adm.grp.mem.joined')}</span>
            </div>
            <span className="f12 t3" style={{ marginTop: 3 }}>
              {t('adm.grp.mem.joined_sub', { when: day(t, g.joined_at) })}
            </span>
          </div>
        </div>
        <div className="col">
          <div className="row g12 adm-grp-kv">
            <span className="f12 t3 adm-grp-k">{t('adm.grp.mem.spaces')}</span>
            <span className="f13 t2 grow">{listOf(g.workspace_names)}</span>
          </div>
          <div className="row g12 adm-grp-kv">
            <span className="f12 t3 adm-grp-k">{t('adm.grp.mem.admins')}</span>
            <span className="f13 t2 grow">{listOf(g.admin_names)}</span>
          </div>
        </div>
        {error ? <div className="f12 adm-ink-red">{error}</div> : null}
        <span className="grow" />
        <div className="row g8">
          <button
            type="button"
            className="cc-btn cc-btn-md cc-btn-sec adm-ink-red"
            disabled={busy !== null}
            onClick={() => setLeaving(true)}
          >
            {t('adm.grp.mem.leave')}
          </button>
          <span className="grow" />
          <span className="f11 t3">{t('adm.grp.mem.leave_note')}</span>
        </div>
      </div>
    );
  else if (inv)
    card = (
      <div className="adm-card is-wide adm-grp-main">
        <div className="row g12">
          <span className="ic-box adm-grp-logo">
            <LayersIcon width={22} height={22} strokeWidth={2} />
          </span>
          <div className="col grow">
            <div className="row g8">
              <span className="f16 w7">
                {t('adm.grp.mem.invited', { name: inv.organization_name })}
              </span>
              <span className="cc-tag cc-tag-o adm-tag">{t('adm.grp.mem.yours')}</span>
            </div>
            <span className="f12 t3" style={{ marginTop: 3 }}>
              {t('adm.grp.mem.invited_sub', {
                by: inv.invited_by_name,
                email: inv.invited_by_email,
                when: day(t, inv.created_at),
                n: daysLeft(inv.expires_at),
              })}
            </span>
          </div>
        </div>
        <div className="row g8 adm-grp-well">
          <LayersIcon width={14} height={14} strokeWidth={2.2} className="adm-grp-pur" />
          <span className="f12 t2" style={{ lineHeight: 1.55 }}>
            {t('adm.grp.mem.has', {
              n: inv.workspace_names.length,
              names: listOf(inv.workspace_names),
            })}
          </span>
        </div>
        <div className="adm-grp-2">
          <div className="adm-grp-box is-see">
            <div className="f12 w7" style={{ marginBottom: 4 }}>
              {t('adm.grp.mem.see')}
            </div>
            {see(t('adm.grp.mem.see.name'))}
            {see(t('adm.grp.mem.see.members'))}
            {see(t('adm.grp.mem.see.tickets'))}
            {see(t('adm.grp.mem.see.avg'))}
            {see(t('adm.grp.mem.see.runners'))}
            {see(t('adm.grp.mem.see.active'))}
          </div>
          <div className="adm-grp-box">
            <div className="f12 w7" style={{ marginBottom: 4 }}>
              {t('adm.grp.mem.hide')}
            </div>
            {hide(t('adm.grp.mem.hide.tickets'))}
            {hide(t('adm.grp.mem.hide.code'))}
            {hide(t('adm.grp.mem.hide.members'))}
            {hide(t('adm.grp.mem.hide.connectors'))}
            {hide(t('adm.grp.mem.hide.records'))}
            {hide(t('adm.grp.mem.hide.settings'))}
          </div>
        </div>
        {error ? <div className="f12 adm-ink-red">{error}</div> : null}
        <span className="grow" />
        <div className="row g8">
          <button
            type="button"
            className="cc-btn cc-btn-md cc-btn-pri"
            disabled={busy !== null}
            onClick={() => void run('accept', () => p.calls.decide(inv.id, true))}
          >
            <CheckIcon width={14} height={14} strokeWidth={2.6} />
            {t('adm.grp.mem.accept', { name: inv.organization_name })}
          </button>
          <button
            type="button"
            className="cc-btn cc-btn-md cc-btn-sec"
            disabled={busy !== null}
            onClick={() => void run('reject', () => p.calls.decide(inv.id, false))}
          >
            {t('adm.grp.mem.reject')}
          </button>
          <span className="grow" />
          <span className="f11 t3">{t('adm.grp.mem.audit')}</span>
        </div>
      </div>
    );
  else
    card = (
      <div className="adm-card is-wide adm-grp-main">
        <div className="row g12">
          <span className="ic-box adm-grp-logo is-muted">
            <LayersIcon width={22} height={22} strokeWidth={2} />
          </span>
          <div className="col grow">
            <span className="f16 w7">{t('adm.grp.mem.none')}</span>
            <span className="f12 t3" style={{ marginTop: 3 }}>
              {t('adm.grp.mem.none_sub')}
            </span>
          </div>
        </div>
        <div className="adm-grp-hr" />
        <form
          className="col g10"
          onSubmit={(e) => {
            e.preventDefault();
            if (name.trim()) void run('create', () => p.calls.create(name.trim()));
          }}
        >
          <span className="f14 w7">{t('adm.grp.mem.create')}</span>
          <span className="f12 t2" style={{ lineHeight: 1.6 }}>
            {t('adm.grp.mem.create_sub')}
          </span>
          <Field label={t('adm.grp.mem.create_name')} value={name} onChange={setName} />
          {error ? <div className="f12 adm-ink-red">{error}</div> : null}
          <div className="row g8">
            <button
              type="submit"
              className="cc-btn cc-btn-md cc-btn-pri"
              disabled={busy !== null || !name.trim()}
            >
              <PlusIcon width={14} height={14} strokeWidth={2.4} />
              {t('adm.grp.mem.create_go')}
            </button>
            <span className="grow" />
            <span className="f11 t3">{t('adm.grp.mem.create_audit')}</span>
          </div>
        </form>
        <span className="grow" />
      </div>
    );

  return (
    <>
      <div className="col">
        <span className="f20 w7">{t('adm.grp.mem.title')}</span>
        <div className="f12 t3" style={{ marginTop: 2 }}>
          {t('adm.grp.mem.sub')}
        </div>
      </div>
      <div className="adm-grid adm-grp-mem-grid">
        {card}
        <div className="adm-card is-wide">
          <span className="f14 w7">{inv ? t('adm.grp.mem.after') : t('adm.grp.mem.what')}</span>
          <div className="col g10 f12 t2" style={{ lineHeight: 1.6 }}>
            {inv ? (
              <>
                {point(<LayersIcon {...ic} />, t('adm.grp.mem.after.page'))}
                {point(<EyeIcon {...ic} />, t('adm.grp.mem.after.leave'))}
                {point(<UsersIcon {...ic} />, t('adm.grp.mem.after.same'))}
                {point(<LockIcon {...ic} />, t('adm.grp.mem.after.one'))}
              </>
            ) : (
              <>
                {point(<LayersIcon {...ic} />, t('adm.grp.mem.what.numbers'))}
                {point(<EyeIcon {...ic} />, t('adm.grp.mem.what.hidden'))}
                {point(<UsersIcon {...ic} />, t('adm.grp.mem.what.admins'))}
                {point(<LockIcon {...ic} />, t('adm.grp.mem.what.one'))}
              </>
            )}
          </div>
          <span className="grow" />
          {inv ? (
            <Note
              icon={
                <HelpIcon width={14} height={14} strokeWidth={2.2} className="adm-grp-note-ic" />
              }
            >
              {t('adm.grp.mem.unknown')}
            </Note>
          ) : null}
        </div>
      </div>
      {leaving && g ? (
        <>
          <div className="cc-scrim" onClick={() => setLeaving(false)} />
          <div className="cc-dialog cc-dialog-sm adm-dlg" role="dialog" aria-modal="true">
            <div className="cc-drawer-hd">
              <div className="col grow">
                <div className="f17 w7">{t('adm.grp.leave.title', { name: g.name })}</div>
                <div className="f12 t3" style={{ marginTop: 2 }}>
                  {t('adm.grp.leave.sub')}
                </div>
              </div>
            </div>
            <div className="cc-drawer-bd">
              <div className="f13 t2" style={{ lineHeight: 1.6 }}>
                {t('adm.grp.leave.body')}
              </div>
              {error ? <div className="f12 adm-ink-red">{error}</div> : null}
            </div>
            <div className="cc-drawer-ft">
              <button
                type="button"
                className="cc-btn cc-btn-sm cc-btn-glass"
                style={{ marginLeft: 'auto' }}
                onClick={() => setLeaving(false)}
              >
                {t('adm.grp.cancel')}
              </button>
              <button
                type="button"
                className="cc-btn cc-btn-sm cc-btn-danger-solid"
                disabled={busy !== null}
                onClick={() =>
                  void run(
                    'leave',
                    () => p.calls.leave(),
                    () => setLeaving(false),
                  )
                }
              >
                {t('adm.grp.mem.leave')}
              </button>
            </div>
          </div>
        </>
      ) : null}
    </>
  );
}
