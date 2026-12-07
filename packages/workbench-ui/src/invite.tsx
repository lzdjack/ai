// Joining a workspace by invitation (06 §10.1, 01 §9): the card for a copied or opened invitation
// (design PC-剪贴板识别邀请), the dead one and the one bound to another address (design
// PC-邀请失效与切号, tiles 1 and 2), and the account menu that switches workspaces and takes a
// typed short code (design PC-头像菜单-切换空间与升级团队). Pure views on the calls the app passes.
import {
  findInvitation,
  type InvitationPreview,
  type Me,
  type MyGroup,
  type WorkspaceSummary,
} from '@cloudcraft/core-protocol';
import {
  AlertIcon,
  Avatar,
  CheckIcon,
  CloseIcon,
  CopyIcon,
  ExternalIcon,
  ShieldIcon,
  LayersIcon,
  LinkIcon,
  UserIcon,
  UsersIcon,
  useT,
  type Translate,
} from '@cloudcraft/ui-kit';
import logo from '@cloudcraft/ui-kit/assets/app-logo.svg';
import { useEffect, useRef, useState, type FormEvent } from 'react';

export interface InviteCalls {
  preview(invitation: string): Promise<InvitationPreview>;
  accept(invitation: string): Promise<{ workspace_id: string }>;
}

/** where the invitation came from: the clipboard card says so and shows what it read */
export type InviteSource = 'clipboard' | 'link' | 'typed';

const codeOf = (e: unknown) => (e as { code?: string }).code ?? '';
const messageOf = (e: unknown) => (e as { message?: string }).message ?? String(e);

/** what the invitation is called on the card: the short code, or the link's token cut short */
export const invitationLabel = (inv: string) =>
  inv.startsWith('#CC-') ? inv : `/join/${inv.slice(0, 8)}…`;

const roleOf = (t: Translate, p: InvitationPreview) => p.role_name ?? t(`ik.role.${p.role_key}`);
const hoursLeft = (iso: string) =>
  Math.max(1, Math.round((new Date(iso).getTime() - Date.now()) / 3_600_000));

type Step =
  | { kind: 'loading' }
  | { kind: 'card'; preview: InvitationPreview }
  | { kind: 'dead' }
  | { kind: 'mismatch'; invitedEmail: string };

/**
 * One invitation, from preview to joined. A signed-in user who is already in the workspace is not
 * asked: a copied one is set aside quietly, an opened or typed one switches to it.
 */
export function InviteFlow(p: {
  invitation: string;
  source: InviteSource;
  me: Me;
  calls: InviteCalls;
  /** joined (or already in): enter that workspace */
  onJoined: (workspaceId: string) => void;
  /** answered: joined, ignored, closed or dead, not to be offered again */
  onAnswered: () => void;
  /** went away unanswered (the server could not be asked): may be offered again */
  onReleased: () => void;
  /** 退出并用 … 登录: sign out and sign in with the invited address, keeping the invitation */
  onSwitchAccount: (email: string) => void;
}) {
  const [step, setStep] = useState<Step>({ kind: 'loading' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const done = useRef(false);
  const { invitation, source, me, calls } = p;
  const cb = useRef(p);
  cb.current = p;
  useEffect(() => {
    let alive = true;
    calls.preview(invitation).then(
      (preview) => {
        if (!alive) return;
        if (me.workspaces.some((w) => w.id === preview.workspace_id)) {
          cb.current.onAnswered();
          if (source !== 'clipboard') cb.current.onJoined(preview.workspace_id);
          return;
        }
        if (preview.invited_email && preview.invited_email.toLowerCase() !== me.email.toLowerCase())
          return setStep({ kind: 'mismatch', invitedEmail: preview.invited_email });
        setStep({ kind: 'card', preview });
      },
      (e) => {
        if (!alive) return;
        if (codeOf(e) === 'invitation.not_found') return setStep({ kind: 'dead' });
        cb.current.onReleased();
      },
    );
    return () => {
      alive = false;
    };
  }, [invitation, source, me, calls]);

  const answer = () => {
    if (done.current) return;
    done.current = true;
    p.onAnswered();
  };
  const join = async (preview: InvitationPreview) => {
    setBusy(true);
    setError(null);
    try {
      const r = await calls.accept(invitation);
      answer();
      p.onJoined(r.workspace_id);
    } catch (e) {
      const code = codeOf(e);
      if (code === 'invitation.not_found') setStep({ kind: 'dead' });
      else if (code === 'invitation.email_mismatch')
        setStep({ kind: 'mismatch', invitedEmail: preview.invited_email ?? '' });
      else if (code === 'invitation.already_member') {
        answer();
        p.onJoined(preview.workspace_id);
      } else setError(messageOf(e));
    } finally {
      setBusy(false);
    }
  };

  if (step.kind === 'loading') return null;
  if (step.kind === 'dead')
    return <InviteDeadCard invitation={invitation} onBack={answer} back="workbench" />;
  if (step.kind === 'mismatch')
    return (
      <InviteMismatchCard
        current={me.email}
        invited={step.invitedEmail}
        onStay={answer}
        onSwitch={() => p.onSwitchAccount(step.invitedEmail)}
      />
    );
  return (
    <InviteCard
      preview={step.preview}
      invitation={invitation}
      source={source}
      email={me.email}
      busy={busy}
      error={error}
      onJoin={() => void join(step.preview)}
      onIgnore={answer}
    />
  );
}

/** The card of a recognised invitation (design PC-剪贴板识别邀请). */
export function InviteCard(p: {
  preview: InvitationPreview;
  invitation: string;
  source: InviteSource;
  email: string;
  busy?: boolean;
  error?: string | null;
  onJoin: () => void;
  onIgnore: () => void;
}) {
  const t = useT();
  const v = p.preview;
  const target = v.org_unit_name ? `${v.workspace_name} · ${v.org_unit_name}` : v.workspace_name;
  return (
    <>
      <div className="cc-scrim" />
      <div className="inv-modal" role="dialog" aria-modal="true" aria-label={t('inv.card.aria')}>
        <div className="row g8">
          {p.source === 'clipboard' ? (
            <span className="cc-tag cc-tag-b inv-tg">
              <LinkIcon width={12} height={12} />
              {t('inv.card.detected')}
            </span>
          ) : null}
          <span className="cc-tag cc-tag-g inv-tg">
            <CheckIcon width={12} height={12} />
            {t('inv.card.verified')}
          </span>
          <span className="grow" />
          <button
            type="button"
            className="cc-close"
            aria-label={t('ob.close')}
            onClick={p.onIgnore}
          >
            <CloseIcon width={15} height={15} />
          </button>
        </div>
        <div className="row g12" style={{ marginTop: 2 }}>
          <img src={logo} width={52} height={52} alt="" style={{ flex: 'none' }} />
          <div className="col grow" style={{ minWidth: 0, gap: 3 }}>
            <div className="inv-title">{t('inv.card.title', { name: v.workspace_name })}</div>
            <div className="f12 t2" style={{ lineHeight: 1.45 }}>
              {t('inv.card.sub')}
            </div>
          </div>
        </div>
        {p.source === 'clipboard' ? (
          <div className="inv-src">
            <div className="row f11">
              <span className="w6 inv-src-hd">
                <CopyIcon width={12} height={12} />
                {t('inv.card.from_clipboard')}
              </span>
              <span className="grow" />
              <span className="t3">{t('inv.card.once')}</span>
            </div>
            <div className="f12 mono t2 inv-src-tx">
              {p.invitation.startsWith('#CC-') ? (
                <>
                  {t('inv.card.code')} <b>{p.invitation}</b>
                </>
              ) : (
                <>
                  {t('inv.card.link')}{' '}
                  <span className="inv-lnk">{invitationLabel(p.invitation)}</span>
                </>
              )}
            </div>
          </div>
        ) : null}
        <div className="inv-org">
          <div className="row g10">
            <span className="wb-icbox is-blue">
              <UsersIcon width={18} height={18} />
            </span>
            <div className="col grow" style={{ minWidth: 0 }}>
              <div className="row g6">
                <span className="f15 w7">{v.workspace_name}</span>
                <span className="cc-tag cc-tag-b">
                  {t(v.workspace_kind === 'personal' ? 'inv.kind.personal' : 'inv.kind.org')}
                </span>
              </div>
              <div className="f11 t3" style={{ marginTop: 2 }}>
                {t('inv.card.by', { name: v.inviter_name, h: hoursLeft(v.expires_at) })}
              </div>
            </div>
          </div>
          <div className="col g6 inv-kv">
            {v.org_unit_name ? (
              <div className="row f12">
                <span className="t3 inv-k">{t('inv.card.dept')}</span>
                <span className="w6">{v.org_unit_name}</span>
              </div>
            ) : null}
            <div className="row f12">
              <span className="t3 inv-k">{t('inv.card.role')}</span>
              <span className="w6">{roleOf(t, v)}</span>
            </div>
            {v.project_names.length ? (
              <div className="row f12">
                <span className="t3 inv-k">{t('inv.card.inherit')}</span>
                <span className="w6 inv-ok">{v.project_names.join(' · ')}</span>
              </div>
            ) : null}
          </div>
        </div>
        <div className="row g8 f11 t2 inv-note">
          <LayersIcon width={14} height={14} className="inv-note-ic" />
          <span>
            {t('inv.card.signed_in_a')}
            <b>{p.email}</b>
            {t('inv.card.signed_in_b')}
          </span>
        </div>
        {p.error ? <div className="wb-err">{p.error}</div> : null}
        <div className="col g8" style={{ marginTop: 2 }}>
          <button
            type="button"
            className="cc-btn cc-btn-lg cc-btn-pri inv-wide"
            disabled={p.busy}
            onClick={p.onJoin}
          >
            <CheckIcon width={15} height={15} />
            {t('inv.card.join', { name: target })}
          </button>
          <button
            type="button"
            className="cc-btn cc-btn-glass inv-wide"
            disabled={p.busy}
            onClick={p.onIgnore}
          >
            {t('inv.card.ignore')}
          </button>
        </div>
      </div>
    </>
  );
}

/** The invitation is unknown, used, revoked or expired; nothing about the workspace is shown. */
export function InviteDeadCard(p: {
  invitation: string;
  onBack: () => void;
  /** where 返回 goes: the workbench, or the sign-in page when signed out */
  back: 'workbench' | 'login';
}) {
  const t = useT();
  return (
    <>
      <div className="cc-scrim" />
      <div className="inv-modal inv-state" role="alertdialog" aria-modal="true">
        <span className="inv-big is-red">
          <AlertIcon width={24} height={24} />
        </span>
        <div className="f18 w7" style={{ marginTop: 12 }}>
          {t('inv.dead.title')}
        </div>
        <div className="f13 t2 inv-state-tx">
          {t('inv.dead.body_a')}
          <span className="mono">{invitationLabel(p.invitation)}</span>
          {t('inv.dead.body_b')}
          <br />
          {t('inv.dead.body_c')}
        </div>
        <div className="row g10" style={{ marginTop: 16 }}>
          <button type="button" className="cc-btn cc-btn-sec" onClick={p.onBack}>
            {t(p.back === 'login' ? 'inv.dead.back_login' : 'inv.dead.back')}
          </button>
          <button type="button" className="cc-btn cc-btn-pri" onClick={p.onBack}>
            {t('inv.dead.ask')}
          </button>
        </div>
      </div>
    </>
  );
}

/** Signed in with another address than the one the invitation is bound to. */
export function InviteMismatchCard(p: {
  current: string;
  invited: string;
  onStay: () => void;
  onSwitch: () => void;
}) {
  const t = useT();
  return (
    <>
      <div className="cc-scrim" />
      <div className="inv-modal inv-state" role="alertdialog" aria-modal="true">
        <span className="inv-big is-orange">
          <UsersIcon width={24} height={24} />
        </span>
        <div className="f18 w7" style={{ marginTop: 12 }}>
          {t('inv.mis.title')}
        </div>
        <div className="col g6 inv-mis">
          <div className="row f12">
            <span className="t3 inv-mis-k">{t('inv.mis.current')}</span>
            <span className="mono w6">{p.current}</span>
            <span className="cc-tag cc-tag-r" style={{ marginLeft: 'auto' }}>
              {t('inv.mis.no_match')}
            </span>
          </div>
          <div className="row f12">
            <span className="t3 inv-mis-k">{t('inv.mis.invited')}</span>
            <span className="mono w6 inv-ok">{p.invited}</span>
          </div>
        </div>
        <div className="row g10" style={{ marginTop: 14 }}>
          <button type="button" className="cc-btn cc-btn-sec" onClick={p.onStay}>
            {t('inv.mis.stay')}
          </button>
          <button type="button" className="cc-btn cc-btn-pri" onClick={p.onSwitch}>
            {t('inv.mis.switch', { email: p.invited })}
          </button>
        </div>
      </div>
    </>
  );
}

const wsInitial = (w: WorkspaceSummary) =>
  w.kind === 'personal' ? <UserIcon width={15} height={15} /> : w.name.slice(0, 1);

/**
 * The avatar in the top bar and its menu: the account, the workspaces (only once there are two or
 * more; the avatar then carries the current one's badge), a short code typed in, sign out.
 */
export function AccountMenu(p: {
  me: Me;
  current: string;
  onSwitch: (workspaceId: string) => void;
  /** the invitation in a typed short code or link: the app looks it up and shows its card */
  onInvitation: (invitation: string) => void;
  /** 企业管理后台 ↗: only passed for a team workspace the caller may manage (06 §10.1) */
  onAdmin?: (() => void) | undefined;
  /** 集团管理后台 ↗ (M3q): the groups the person looks after or is asked to, whatever the workspace */
  groups?: MyGroup[] | undefined;
  onGroup?: ((groupId: string) => void) | undefined;
  onLogout: () => void;
}) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [typing, setTyping] = useState(false);
  const [code, setCode] = useState('');
  const [bad, setBad] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const many = p.me.workspaces.length >= 2;
  const cur = p.me.workspaces.find((w) => w.id === p.current);
  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => {
      if (!box.current?.contains(e.target as Node)) setOpen(false);
    };
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('mousedown', away);
    document.addEventListener('keydown', esc);
    return () => {
      document.removeEventListener('mousedown', away);
      document.removeEventListener('keydown', esc);
    };
  }, [open]);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const inv = findInvitation(code.trim());
    if (!inv) return setBad(true);
    setOpen(false);
    setTyping(false);
    setCode('');
    setBad(false);
    p.onInvitation(inv);
  };
  const name = p.me.display_name;
  return (
    <div className="inv-acct" ref={box}>
      <button
        type="button"
        className={`inv-av${open ? ' is-open' : ''}`}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={t('inv.menu.aria')}
        onClick={() => setOpen((o) => !o)}
      >
        <Avatar name={name} label={name.slice(0, 1)} size={34} tone={6} fontSize={13} />
        {many && cur ? <i className="inv-wsb">{wsInitial(cur)}</i> : null}
      </button>
      {open ? (
        <div className="inv-pop" role="menu">
          <div className="row g10 inv-me">
            <Avatar name={name} label={name.slice(0, 1)} size={38} tone={6} fontSize={14} />
            <div className="col grow" style={{ minWidth: 0 }}>
              <span className="f14 w7">{name}</span>
              <span className="f12 t3 mono ell">{p.me.email}</span>
            </div>
          </div>
          <div className="inv-dv" />
          {many ? (
            <>
              <div className="f11 t3 w7 inv-gh">{t('inv.menu.workspaces')}</div>
              {p.me.workspaces.map((w) => {
                const on = w.id === p.current;
                return (
                  <button
                    key={w.id}
                    type="button"
                    role="menuitemradio"
                    aria-checked={on}
                    className={`row g10 inv-ws${on ? ' is-on' : ''}`}
                    onClick={() => {
                      setOpen(false);
                      if (!on) p.onSwitch(w.id);
                    }}
                  >
                    <span className={`inv-ws-ic is-${w.kind}`}>{wsInitial(w)}</span>
                    <span className="col grow" style={{ minWidth: 0 }}>
                      <span className="f13 w7 ell">{w.name}</span>
                      <span className="f11 t3 ell">
                        {t(w.kind === 'personal' ? 'inv.ws.personal' : 'inv.ws.org')}
                      </span>
                    </span>
                    {on ? (
                      <CheckIcon width={15} height={15} className="inv-ck" />
                    ) : w.unread_notifications ? (
                      <span className="cc-tag cc-tag-o">
                        {t('inv.ws.unread', { n: w.unread_notifications })}
                      </span>
                    ) : null}
                  </button>
                );
              })}
            </>
          ) : null}
          {typing ? (
            <form className="inv-type" onSubmit={submit}>
              <div className="row g8">
                <LinkIcon width={15} height={15} className="inv-ck" />
                <span className="f13 w7 grow">{t('inv.menu.type')}</span>
                <button
                  type="button"
                  className="cc-close inv-x"
                  aria-label={t('ob.close')}
                  onClick={() => setTyping(false)}
                >
                  <CloseIcon width={12} height={12} />
                </button>
              </div>
              <label className={`cc-input cc-input-sm${bad ? ' is-error' : ''}`}>
                <input
                  className="mono"
                  autoFocus
                  maxLength={200}
                  value={code}
                  placeholder={t('inv.menu.type_ph')}
                  onChange={(e) => {
                    setCode(e.target.value);
                    setBad(false);
                  }}
                />
              </label>
              <div className="row g8">
                <span className="grow">
                  {bad ? (
                    <span className="cc-field-err" role="alert">
                      {t('inv.menu.type_bad')}
                    </span>
                  ) : null}
                </span>
                <button type="submit" className="cc-btn cc-btn-sm cc-btn-pri">
                  {t('inv.menu.type_go')}
                </button>
              </div>
            </form>
          ) : (
            <button
              type="button"
              role="menuitem"
              className="row g10 inv-mi is-link"
              onClick={() => setTyping(true)}
            >
              <LinkIcon width={15} height={15} />
              <span className="f13 w6 grow">{t('inv.menu.type')}</span>
            </button>
          )}
          <div className="inv-dv" />
          <button type="button" role="menuitem" className="row g10 inv-mi" aria-disabled="true">
            <UserIcon width={15} height={15} />
            <span className="f13 w6 grow">{t('inv.menu.account')}</span>
          </button>
          {p.onAdmin ? (
            <button
              type="button"
              role="menuitem"
              className="row g10 inv-mi"
              onClick={() => {
                setOpen(false);
                p.onAdmin!();
              }}
            >
              <ShieldIcon width={15} height={15} />
              <span className="f13 w6 grow">{t('inv.menu.admin')}</span>
              <ExternalIcon width={13} height={13} className="inv-ck" />
            </button>
          ) : null}
          {p.onGroup
            ? p.groups?.map((g) => (
                <button
                  key={g.id}
                  type="button"
                  role="menuitem"
                  className="row g10 inv-mi"
                  onClick={() => {
                    setOpen(false);
                    p.onGroup!(g.id);
                  }}
                >
                  <LayersIcon width={15} height={15} />
                  <span className="f13 w6 grow ell">{t('inv.menu.group', { name: g.name })}</span>
                  {g.status === 'pending' ? (
                    <span className="cc-tag cc-tag-o">{t('inv.menu.group_pending')}</span>
                  ) : null}
                  <ExternalIcon width={13} height={13} className="inv-ck" />
                </button>
              ))
            : null}
          <button
            type="button"
            role="menuitem"
            className="row g10 inv-mi is-quiet"
            onClick={() => {
              setOpen(false);
              p.onLogout();
            }}
          >
            <ExternalIcon width={15} height={15} />
            <span className="f13 w6 grow">{t('inv.menu.logout')}</span>
          </button>
        </div>
      ) : null}
    </div>
  );
}
