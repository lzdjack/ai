// Sign-in, sign-up and the forgotten password (01 §9; approved designs PC-登录 / PC-注册 /
// PC-重置密码). Pure views: the app passes the calls (login, request a code, register, reset) and
// shows what they return; errors stay on the field ("邮箱或密码不对" under the password box), never a
// dialog. Opened with an invitation while signed
// out, sign-up is the same card with the invitation on top (design PC-邀请注册, 06 §10.1): the
// address the invitation is bound to is locked, the email code is still asked for.
// Self-hosted without mail (designs PC-私有部署-账号状态, PC-邀请加入, PC-邀请失效与切号 4): no codes —
// an invitation sets the password and joins, a forgotten password goes through an admin's one-time
// link, and the first admin must replace the initial password before anything else.
// No sign-up without an invitation here (invitation only, or no mail; design PC-登录-仅邀请注册): the
// card has no 登录 | 注册 tabs and says to ask an admin for an invitation link. Read from the
// instance every time, so opening sign-up again brings the tabs back.
// 用单点登录 (designs PC-登录-单点登录, -异常; M3p): the work address finds the company's sign-in, which
// opens in the browser; the card waits for it to come back, then welcomes or says why not. A password
// sign-in the company has closed turns the card to the single sign-on button.
import { isStrongPassword, type InvitationPreview, type SsoStart } from '@cloudcraft/core-protocol';
import {
  AlertIcon,
  Avatar,
  CheckBoldIcon,
  ChevronLeftIcon,
  EnterIcon,
  EyeIcon,
  KeyIcon,
  LayersIcon,
  LinkIcon,
  LockIcon,
  MailIcon,
  PlugIcon,
  ShieldCheckIcon,
  SparkFillIcon,
  UserIcon,
  UsersIcon,
  WarnIcon,
  CheckIcon,
  GlobeIcon,
  HelpIcon,
  useT,
  type Translate,
} from '@cloudcraft/ui-kit';
import logo from '@cloudcraft/ui-kit/assets/app-logo.svg';
import { useEffect, useState, type FormEvent, type ReactNode } from 'react';

export interface AuthCalls {
  login(email: string, password: string, remember: boolean): Promise<void>;
  requestCode(email: string, purpose: 'register' | 'password_reset'): Promise<void>;
  /** sets the new password and signs in */
  resetPassword(v: { email: string; code: string; password: string }): Promise<void>;
  register(v: {
    email: string;
    /** empty where no mail is sent: the invitation stands in for it */
    code: string;
    displayName: string;
    password: string;
    workspaceName: string;
    /** registering joins this invitation's workspace instead of creating one */
    invitation?: string;
  }): Promise<void>;
  /** first admin: replaces the initial password with the token of the refused sign-in, signs in */
  setInitialPassword(changeToken: string, password: string): Promise<void>;
}

/** what came back from the company's sign-in in the browser */
export type SsoBack =
  | { kind: 'signed_in'; name: string; email: string; workspace: string; provider: string }
  /** email: the address the identity provider answered with, where the reason names it */
  | { kind: 'failed'; error: string; email?: string | undefined };

/** 用单点登录: the app keeps the PKCE pair and hears the browser come back (M3p) */
export interface AuthSso {
  /** finds the company's sign-in for the address and opens it in the browser */
  start(email: string): Promise<SsoStart>;
  /** 重新打开浏览器 */
  open(url: string): void;
  copy(text: string): Promise<void>;
  /** the browser came back (one that came before the card was up is handed over at once) */
  onBack(fn: (b: SsoBack) => void): () => void;
  /** 取消: what still comes back of this sign-in is dropped */
  cancel(): void;
}

/** An invitation opened while signed out, already previewed. */
export interface AuthInvite {
  invitation: string;
  preview: InvitationPreview;
}

/** An error the call threw: `code` is the server's ApiError code, `message` already in the user's language. */
export interface AuthError {
  code: string;
  message: string;
  data?: Record<string, unknown> | undefined;
}

/** the signed-out backdrop with one card in the middle; also the 同域同事自动加入 card after sign-up */
export function AuthShell(p: {
  children: ReactNode;
  footer?: string | undefined;
  /** the footer pill's icon: the plug by default */
  footerIcon?: ReactNode;
  kind?: 'invite' | 'reset' | 'state' | 'join' | 'sso' | 'cli';
}) {
  return (
    <div className="au-root">
      <div className="au-ring" style={{ width: 620, height: 620 }} />
      <div className="au-ring" style={{ width: 900, height: 900 }} />
      <div className="au-aura" style={{ width: 420, height: 420 }} />
      <span className="au-ver">{useT()('auth.version')}</span>
      <div className={`au-card glass${p.kind ? ` is-${p.kind}` : ''}`}>{p.children}</div>
      {p.footer ? (
        <div className="au-ft">
          <span className="pill glass">
            {p.footerIcon ?? <PlugIcon />}
            {p.footer}
          </span>
        </div>
      ) : null}
    </div>
  );
}

function Tabs(p: {
  mode: 'login' | 'register';
  onMode: (m: 'login' | 'register') => void;
  top: number;
}) {
  const t = useT();
  return (
    <div style={{ marginTop: p.top }}>
      <div className="cc-seg cc-seg-lg au-seg" role="tablist">
        <span
          role="tab"
          aria-selected={p.mode === 'login'}
          className={p.mode === 'login' ? 'on' : undefined}
          onClick={() => p.onMode('login')}
        >
          <b className="au-bd is-in">
            <EnterIcon />
          </b>
          {t('auth.login')}
        </span>
        <span
          role="tab"
          aria-selected={p.mode === 'register'}
          className={p.mode === 'register' ? 'on' : undefined}
          onClick={() => p.onMode('register')}
        >
          <b className="au-bd is-up">
            <SparkFillIcon />
          </b>
          {t('auth.register')}
        </span>
      </div>
    </div>
  );
}

/** a sentence with one value set off (a domain, a code): `{key}` in the text is where it goes */
function withValue(t: Translate, key: string, name: string, value: ReactNode) {
  const [a, b] = t(key, { [name]: '\u0001' }).split('\u0001');
  return (
    <>
      {a}
      {value}
      {b}
    </>
  );
}

const errOf = (e: unknown): AuthError => {
  const x = e as Partial<AuthError>;
  return { code: x.code ?? 'common.internal', message: x.message ?? String(e), data: x.data };
};

export function AuthScreen(p: {
  calls: AuthCalls;
  initialMode?: 'login' | 'register' | 'reset' | 'sso';
  defaultEmail?: string;
  /** opened with an invitation: sign-up joins it (signing in keeps it for the card after) */
  invite?: AuthInvite | undefined;
  /** this instance mails nothing (self-hosted without mail): no codes anywhere */
  mailOff?: boolean | undefined;
  /** no sign-up without an invitation (invitation only, or no mail): no 注册 tab */
  registerOff?: boolean | undefined;
  /** none: this client has no way back from the browser, so no 用单点登录 */
  sso?: AuthSso | undefined;
}) {
  const closed = !!p.registerOff && !p.invite;
  const [chosen, setMode] = useState<'login' | 'register' | 'reset' | 'sso'>(
    p.initialMode ?? (p.invite ? 'register' : 'login'),
  );
  // the instance's answer can come after the card: a closed sign-up is the sign-in card
  const mode = closed && chosen === 'register' ? 'login' : chosen;
  // carried between sign-in and the forgotten-password card
  const [email, setEmail] = useState(p.defaultEmail ?? p.invite?.preview.invited_email ?? '');
  /** the first admin signed in with the initial password: only changing it is open */
  const [first, setFirst] = useState<string | null>(null);
  if (first) return <FirstPasswordCard calls={p.calls} changeToken={first} />;
  const sso = p.sso;
  return mode === 'sso' && sso ? (
    <SsoCard
      sso={sso}
      defaultEmail={email}
      onBack={(e) => {
        setEmail(e);
        setMode('login');
      }}
    />
  ) : mode === 'login' || mode === 'sso' ? (
    <LoginCard
      calls={p.calls}
      onMode={closed ? undefined : setMode}
      defaultEmail={email}
      onForgot={(e) => {
        setEmail(e);
        setMode('reset');
      }}
      onFirst={setFirst}
      onSso={
        sso
          ? (e) => {
              setEmail(e);
              setMode('sso');
            }
          : undefined
      }
    />
  ) : mode === 'reset' && p.mailOff ? (
    <AskAdminCard onBack={() => setMode('login')} />
  ) : mode === 'reset' ? (
    <ResetCard
      calls={p.calls}
      defaultEmail={email}
      onBack={(e) => {
        setEmail(e);
        setMode('login');
      }}
    />
  ) : p.invite && p.mailOff ? (
    <InviteJoinCard calls={p.calls} onMode={setMode} invite={p.invite} />
  ) : p.invite ? (
    <InviteRegisterCard calls={p.calls} onMode={setMode} invite={p.invite} />
  ) : (
    <RegisterCard calls={p.calls} onMode={setMode} />
  );
}

function LoginCard(p: {
  calls: AuthCalls;
  /** none: no sign-up here without an invitation, so no tabs */
  onMode: ((m: 'login' | 'register') => void) | undefined;
  defaultEmail: string;
  onForgot: (email: string) => void;
  onFirst: (changeToken: string) => void;
  onSso?: ((email: string) => void) | undefined;
}) {
  const t = useT();
  const [email, setEmail] = useState(p.defaultEmail);
  const [password, setPassword] = useState('');
  const [show, setShow] = useState(false);
  const [remember, setRemember] = useState(true);
  const [error, setError] = useState<AuthError | null>(null);
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await p.calls.login(email, password, remember);
    } catch (x) {
      const err = errOf(x);
      const token = err.data?.change_token;
      if (err.code === 'auth.password_change_required' && typeof token === 'string')
        return p.onFirst(token);
      setError(err);
    } finally {
      setBusy(false);
    }
  };
  // this address's company signs in only with single sign-on
  const domain = error?.code === 'auth.sso_required' ? error.data?.domain : undefined;
  const required = typeof domain === 'string' ? domain : null;
  return (
    <AuthShell footer={t('auth.footer.login')}>
      <form onSubmit={submit} style={{ display: 'contents' }}>
        <div className="au-brand">
          <img src={logo} width={96} height={96} alt="" style={{ margin: '-8px 0 -4px' }} />
          <div className="au-nm" style={{ fontSize: 26 }}>
            {t('app.name')}
          </div>
          <div className="au-sub" style={{ fontSize: 12, marginTop: 6 }}>
            {t('app.name_latin')}
          </div>
        </div>
        {p.onMode ? <Tabs mode="login" onMode={p.onMode} top={24} /> : null}
        <div style={{ marginTop: p.onMode ? 18 : 28 }}>
          <div className="au-lab">{t('auth.email')}</div>
          <label className="au-inp">
            <MailIcon />
            <input
              type="email"
              autoComplete="username"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder={t('auth.email.placeholder')}
            />
          </label>
        </div>
        <div style={{ marginTop: 14 }}>
          <div className="au-lab">{t('auth.password')}</div>
          <label className={`au-inp${error?.code === 'auth.login_failed' ? ' is-error' : ''}`}>
            <LockIcon />
            <input
              type={show ? 'text' : 'password'}
              autoComplete="current-password"
              required
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
            <button
              type="button"
              className="au-eye"
              aria-label={t('auth.password.show')}
              onClick={() => setShow((s) => !s)}
            >
              <EyeIcon />
            </button>
          </label>
          {required ? null : error ? (
            <div className="au-err">
              {error.code === 'auth.login_failed' ? t('auth.login_failed') : error.message}
            </div>
          ) : null}
        </div>
        <div className="row" style={{ marginTop: 8, fontSize: 13, minHeight: 'var(--m-touch)' }}>
          <button
            type="button"
            className={`au-ck${remember ? ' is-on' : ''}`}
            aria-pressed={remember}
            onClick={() => setRemember((r) => !r)}
          >
            {remember ? <CheckIcon width={14} height={14} /> : null}
          </button>
          <span className="t2" style={{ marginLeft: 7 }}>
            {t('auth.remember')}
          </span>
          <span className="grow" />
          <button type="button" className="au-lnk" onClick={() => p.onForgot(email)}>
            {t('auth.forgot')}
          </button>
        </div>
        {required && p.onSso ? (
          <>
            <div className="au-note is-orange" style={{ marginTop: 6 }}>
              <KeyIcon width={14} height={14} />
              <span>
                {withValue(t, 'auth.sso.required', 'domain', <b className="mono">@{required}</b>)}
              </span>
            </div>
            <button
              type="button"
              className="au-btn"
              style={{ marginTop: 20 }}
              onClick={() => p.onSso?.(email)}
            >
              <KeyIcon width={16} height={16} />
              {t('auth.sso.entry')}
            </button>
            <div className="f12 t3" style={{ marginTop: 12, textAlign: 'center' }}>
              {t('auth.sso.required_note')}
            </div>
          </>
        ) : (
          <>
            <button type="submit" className="au-btn" style={{ marginTop: 20 }} disabled={busy}>
              {t('auth.login')}
            </button>
            {p.onSso ? (
              <>
                <div className="au-or">
                  <span />
                  {t('auth.or')}
                  <span />
                </div>
                <button
                  type="button"
                  className="au-btn is-sec"
                  style={{ marginTop: 12 }}
                  onClick={() => p.onSso?.(email)}
                >
                  <KeyIcon width={16} height={16} />
                  {t('auth.sso.entry')}
                </button>
              </>
            ) : null}
            {p.onMode ? (
              <div className="f12 t3" style={{ marginTop: 12, textAlign: 'center' }}>
                {t('auth.login.note')}
              </div>
            ) : (
              <div className="au-note is-fill" style={{ marginTop: 16 }}>
                <MailIcon width={15} height={15} />
                <span>{t('auth.login.invite_only')}</span>
              </div>
            )}
          </>
        )}
      </form>
    </AuthShell>
  );
}

/** the small logo over a card's title (designs PC-登录-单点登录 1, 4) */
function SsoHead(p: { title: string; sub: string }) {
  return (
    <div className="au-hero">
      <img src={logo} width={64} height={64} alt="" style={{ margin: '-6px 0 -2px' }} />
      <div className="au-hero-t">{p.title}</div>
      <div className="au-hero-s">{p.sub}</div>
    </div>
  );
}

/** the colour tile, a title and what it means, centred (designs PC-登录-单点登录, PC-命令行登录) */
export function AuthHero(p: {
  tone: 'blue' | 'green' | 'red';
  icon: ReactNode;
  title: string;
  sub: ReactNode;
}) {
  return (
    <div className="au-hero">
      <span className={`au-tile is-${p.tone}`}>{p.icon}</span>
      <div className="au-hero-t" style={{ marginTop: 14 }}>
        {p.title}
      </div>
      <div className="au-hero-s" style={{ lineHeight: 1.6 }}>
        {p.sub}
      </div>
    </div>
  );
}

const minutesLeft = (iso: string) =>
  Math.max(1, Math.round((new Date(iso).getTime() - Date.now()) / 60_000));

/**
 * 用单点登录 (designs PC-登录-单点登录 1, 2, 4 and -异常 1, 2): the work address, then waiting for the
 * browser, then signed in or why not.
 */
function SsoCard(p: { sso: AuthSso; defaultEmail: string; onBack: (email: string) => void }) {
  const t = useT();
  const [email, setEmail] = useState(p.defaultEmail);
  const [started, setStarted] = useState<SsoStart | null>(null);
  const [back, setBack] = useState<SsoBack | null>(null);
  const [error, setError] = useState<AuthError | null>(null);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  useEffect(() => p.sso.onBack(setBack), [p.sso]);
  const go = async () => {
    setBusy(true);
    setError(null);
    setBack(null);
    try {
      setStarted(await p.sso.start(email));
      setCopied(false);
    } catch (x) {
      setStarted(null);
      setError(errOf(x));
    } finally {
      setBusy(false);
    }
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void go();
  };

  if (back?.kind === 'signed_in')
    return (
      <AuthShell kind="sso">
        <SsoHead
          title={t('auth.sso.welcome', { name: back.name })}
          sub={t('auth.sso.welcome_sub', { workspace: back.workspace, provider: back.provider })}
        />
        <div className="au-who">
          <Avatar name={back.name} label={back.name.slice(0, 1)} size={34} fontSize={13} />
          <div className="col grow" style={{ minWidth: 0 }}>
            <span className="f13 w6">{back.name}</span>
            <span className="f12 t3">{back.email}</span>
          </div>
          <span className="cc-tag cc-tag-g">{t('auth.sso.signed')}</span>
        </div>
        <div className="f12 t3" style={{ marginTop: 12, lineHeight: 1.6 }}>
          {t('auth.sso.first_note')}
        </div>
        <span className="grow" />
        <div className="row g8" style={{ justifyContent: 'center' }}>
          <span className="cc-spinner cc-spinner-sm" />
          <span className="f13 t2">{t('auth.sso.opening')}</span>
        </div>
      </AuthShell>
    );

  if (back?.kind === 'failed')
    return (
      <AuthShell kind="sso">
        <AuthHero
          tone="red"
          icon={<WarnIcon width={26} height={26} />}
          title={t('auth.sso.failed')}
          sub={t(`error.${back.error}`, { email: back.email ?? '' })}
        />
        <div className="au-note is-fill" style={{ marginTop: 22 }}>
          <HelpIcon width={14} height={14} />
          <span>
            {withValue(
              t,
              'auth.sso.failed_code',
              'code',
              <span className="mono">{back.error}</span>,
            )}
          </span>
        </div>
        <span className="grow" />
        <button type="button" className="au-btn" disabled={busy} onClick={() => void go()}>
          {t('auth.sso.retry')}
        </button>
        <button type="button" className="au-tx" onClick={() => p.onBack(email)}>
          {t('auth.back_login')}
        </button>
      </AuthShell>
    );

  if (started)
    return (
      <AuthShell kind="sso">
        <AuthHero
          tone="blue"
          icon={<GlobeIcon width={26} height={26} />}
          title={t('auth.sso.wait.title')}
          sub={
            <>
              {t('auth.sso.wait.sub_a')}
              <br />
              {t('auth.sso.wait.sub_b')}
            </>
          }
        />
        <div className="row g8" style={{ justifyContent: 'center', marginTop: 22 }}>
          <span className="cc-spinner" />
          <span className="f13 t2">{t('auth.sso.wait.spin')}</span>
        </div>
        <span className="grow" />
        <div className="au-note is-fill" style={{ marginBottom: 14 }}>
          <LinkIcon width={14} height={14} />
          <span>
            {t('auth.sso.wait.copy_a')}
            <button
              type="button"
              className="au-lnk"
              style={{ fontSize: 'inherit' }}
              onClick={() => void p.sso.copy(started.url).then(() => setCopied(true))}
            >
              {copied ? t('auth.sso.wait.copied') : t('auth.sso.wait.copy')}
            </button>
            {t('auth.sso.wait.copy_b', { minutes: minutesLeft(started.expires_at) })}
          </span>
        </div>
        <button type="button" className="au-btn is-sec" onClick={() => p.sso.open(started.url)}>
          {t('auth.sso.reopen')}
        </button>
        <button
          type="button"
          className="au-tx"
          onClick={() => {
            p.sso.cancel();
            setStarted(null);
          }}
        >
          {t('auth.sso.cancel')}
        </button>
      </AuthShell>
    );

  const off = error?.code === 'sso.not_enabled';
  const domain = email.split('@')[1] ?? '';
  return (
    <AuthShell kind="sso">
      <form onSubmit={submit} style={{ display: 'contents' }}>
        <SsoHead title={t('auth.sso.entry')} sub={t('auth.sso.sub')} />
        <div style={{ marginTop: 28 }}>
          <div className="au-lab">{t('auth.sso.email')}</div>
          <label className={`au-inp${off ? ' is-error' : ''}`}>
            <MailIcon />
            <input
              type="email"
              autoComplete="username"
              autoFocus
              required
              value={email}
              onChange={(e) => {
                setEmail(e.target.value);
                if (off) setError(null);
              }}
              placeholder={t('auth.email.placeholder')}
            />
          </label>
          {off ? (
            <div className="au-err is-strong">
              <WarnIcon width={14} height={14} />
              <span>
                {withValue(t, 'auth.sso.off', 'domain', <span className="mono">{domain}</span>)}
              </span>
            </div>
          ) : error ? (
            <div className="au-err">{error.message}</div>
          ) : null}
        </div>
        <span className="grow" />
        {off ? (
          <>
            <button type="button" className="au-btn" onClick={() => p.onBack(email)}>
              {t('auth.sso.use_password')}
            </button>
            <button
              type="button"
              className="au-tx"
              onClick={() => {
                setEmail('');
                setError(null);
              }}
            >
              {t('auth.sso.other_email')}
            </button>
          </>
        ) : (
          <>
            <button type="submit" className="au-btn" disabled={busy}>
              {t('auth.sso.go')}
            </button>
            <button type="button" className="au-lnk au-tx" onClick={() => p.onBack(email)}>
              {t('auth.sso.back')}
            </button>
          </>
        )}
      </form>
    </AuthShell>
  );
}

/** a form confirmed by an e-mailed code: its fields, the code's resend countdown and the call */
function useCodeForm<V extends { email: string; code: string }>(
  initial: V,
  requestCode: (email: string) => Promise<void>,
  done: (v: V) => Promise<void>,
) {
  const [v, setV] = useState(initial);
  const [wait, setWait] = useState(0);
  const [error, setError] = useState<AuthError | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!wait) return;
    const id = setTimeout(() => setWait((w) => w - 1), 1000);
    return () => clearTimeout(id);
  }, [wait]);
  const set = (k: keyof V) => (e: { target: { value: string } }) =>
    setV((x) => ({ ...x, [k]: e.target.value }));
  const sendCode = async () => {
    setError(null);
    try {
      await requestCode(v.email);
      setWait(60);
    } catch (x) {
      setError(errOf(x));
    }
  };
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await done(v);
    } catch (x) {
      setError(errOf(x));
    } finally {
      setBusy(false);
    }
  };
  return { v, set, wait, error, busy, sendCode, submit };
}

/** shared by both sign-up cards */
function useRegister(calls: AuthCalls, email: string, invitation?: string) {
  return useCodeForm(
    { email, code: '', displayName: '', password: '', workspaceName: '' },
    (e) => calls.requestCode(e, 'register'),
    (v) => calls.register(invitation ? { ...v, workspaceName: '', invitation } : v),
  );
}

interface CodeForm {
  v: { email: string; code: string };
  set: (k: 'code') => (e: { target: { value: string } }) => void;
  wait: number;
  error: AuthError | null;
  sendCode: () => void;
}

function CodeField(p: { r: CodeForm; hint?: boolean; top?: number; children?: ReactNode }) {
  const t = useT();
  const { v, set, wait, error, sendCode } = p.r;
  return (
    <div style={{ marginTop: p.top ?? 10 }}>
      <div className="au-lab">
        {t('auth.code')}
        {p.hint ? <em>{t('auth.code.hint')}</em> : null}
      </div>
      <label className={`au-inp${error?.code === 'auth.code_invalid' ? ' is-error' : ''}`}>
        <ShieldCheckIcon />
        <input
          className="is-code"
          inputMode="numeric"
          pattern="[0-9]{6}"
          maxLength={6}
          required
          value={v.code}
          onChange={set('code')}
        />
        <button type="button" className="au-cbtn" disabled={!!wait || !v.email} onClick={sendCode}>
          {wait ? t('auth.code.resend_in', { s: wait }) : t('auth.code.send')}
        </button>
      </label>
      {p.children}
    </div>
  );
}

function NameAndPassword(p: { r: ReturnType<typeof useRegister> }) {
  const t = useT();
  const { v, set } = p.r;
  return (
    <div className="au-grid" style={{ marginTop: 10 }}>
      <div>
        <div className="au-lab">{t('auth.nickname')}</div>
        <label className="au-inp">
          <UserIcon />
          <input required maxLength={40} value={v.displayName} onChange={set('displayName')} />
        </label>
      </div>
      <div>
        <div className="au-lab">{t('auth.set_password')}</div>
        <label className="au-inp">
          <LockIcon />
          <input
            type="password"
            autoComplete="new-password"
            minLength={8}
            required
            value={v.password}
            onChange={set('password')}
            placeholder={t('auth.set_password.placeholder')}
          />
        </label>
      </div>
    </div>
  );
}

const roleName = (t: Translate, p: InvitationPreview) => p.role_name ?? t(`ik.role.${p.role_key}`);
const hoursLeft = (iso: string) =>
  Math.max(1, Math.round((new Date(iso).getTime() - Date.now()) / 3_600_000));

/** Sign-up opened with an invitation (design PC-邀请注册): no workspace name, it joins that one. */
function InviteRegisterCard(p: {
  calls: AuthCalls;
  onMode: (m: 'login' | 'register') => void;
  invite: AuthInvite;
}) {
  const t = useT();
  const { preview, invitation } = p.invite;
  const bound = preview.invited_email;
  const r = useRegister(p.calls, bound ?? '', invitation);
  const name = preview.workspace_name;
  const role = roleName(t, preview);
  return (
    <AuthShell kind="invite">
      <form onSubmit={r.submit} style={{ display: 'contents' }}>
        <div className="row" style={{ marginBottom: 2 }}>
          <span className="cc-tag cc-tag-b au-inv-tg">
            <LinkIcon width={12} height={12} />
            {t('auth.inv.tag', { h: hoursLeft(preview.expires_at) })}
          </span>
          <span className="grow" />
          <button type="button" className="au-lnk f12" onClick={() => p.onMode('login')}>
            {t('auth.inv.to_login')}
          </button>
        </div>
        <div className="au-brand" style={{ marginTop: 2 }}>
          <img src={logo} width={66} height={66} alt="" style={{ margin: '-2px 0 0' }} />
          <div className="au-inv-title">{t('auth.inv.title', { name })}</div>
        </div>
        <div className="au-ctx">
          <div className="row g10">
            <Avatar
              name={preview.inviter_name}
              label={preview.inviter_name.slice(0, 1)}
              size={36}
              fontSize={14}
            />
            <div className="grow" style={{ minWidth: 0 }}>
              <div className="f13 w7 ell">
                {t('auth.inv.by', { name: preview.inviter_name, ws: name })}
              </div>
              <div className="f12 t2" style={{ marginTop: 2 }}>
                {preview.org_unit_name
                  ? t('auth.inv.dept_role', { dept: preview.org_unit_name, role })
                  : t('auth.inv.role', { role })}
              </div>
            </div>
          </div>
        </div>
        <div style={{ marginTop: 14 }}>
          <div className="au-lab">
            {t('auth.work_email')}
            {bound ? (
              <span className="cc-tag cc-tag-g au-inv-bound">{t('auth.inv.bound')}</span>
            ) : null}
          </div>
          <label className={`au-inp${bound ? ' is-ro' : ''}`}>
            <MailIcon />
            <input
              type="email"
              autoComplete="email"
              required
              readOnly={!!bound}
              value={r.v.email}
              onChange={r.set('email')}
              placeholder={t('auth.email.placeholder')}
            />
            {bound ? <LockIcon width={15} height={15} /> : null}
          </label>
        </div>
        <CodeField r={r} />
        <NameAndPassword r={r} />
        {r.error ? <div className="au-err">{r.error.message}</div> : null}
        <button type="submit" className="au-btn" style={{ marginTop: 16 }} disabled={r.busy}>
          {t('auth.inv.submit', { name })}
        </button>
        <div className="f12 t3" style={{ marginTop: 10, textAlign: 'center' }}>
          {t('auth.inv.note', { name })}
        </div>
      </form>
    </AuthShell>
  );
}

function RegisterCard(p: { calls: AuthCalls; onMode: (m: 'login' | 'register') => void }) {
  const t = useT();
  const r = useRegister(p.calls, '');
  const { v, set, error, busy, submit } = r;
  return (
    <AuthShell footer={t('auth.footer.register')}>
      <form onSubmit={submit} style={{ display: 'contents' }}>
        <div className="au-brand">
          <img src={logo} width={84} height={84} alt="" style={{ margin: '-6px 0 -4px' }} />
          <div className="au-nm" style={{ fontSize: 24 }}>
            {t('app.name')}
          </div>
          <div className="au-sub" style={{ fontSize: 11.5, marginTop: 4 }}>
            {t('app.name_latin')}
          </div>
        </div>
        <Tabs mode="register" onMode={p.onMode} top={18} />
        <div style={{ marginTop: 14 }}>
          <div className="au-lab">{t('auth.work_email')}</div>
          <label className="au-inp">
            <MailIcon />
            <input
              type="email"
              autoComplete="email"
              required
              value={v.email}
              onChange={set('email')}
              placeholder={t('auth.email.placeholder')}
            />
          </label>
        </div>
        <CodeField r={r} hint />
        <NameAndPassword r={r} />
        <div style={{ marginTop: 10 }}>
          <div className="au-lab">
            {t('auth.workspace')}
            <em>{t('auth.workspace.hint')}</em>
          </div>
          <label className="au-inp">
            <LayersIcon width={15} height={15} />
            <input
              maxLength={60}
              value={v.workspaceName}
              onChange={set('workspaceName')}
              placeholder={t('auth.workspace.placeholder')}
            />
          </label>
        </div>
        {error ? <div className="au-err">{error.message}</div> : null}
        <button type="submit" className="au-btn" style={{ marginTop: 16 }} disabled={busy}>
          {t('auth.register.submit')}
        </button>
        <div className="f12 t3" style={{ marginTop: 10, textAlign: 'center' }}>
          {t('auth.register.note')}
        </div>
      </form>
    </AuthShell>
  );
}

function NewPasswordField(p: {
  label: string;
  value: string;
  bad: boolean;
  onChange: (e: { target: { value: string } }) => void;
}) {
  const t = useT();
  const [show, setShow] = useState(false);
  return (
    <div>
      <div className="au-lab">{p.label}</div>
      <label className={`au-inp${p.bad ? ' is-error' : ''}`}>
        <LockIcon />
        <input
          type={show ? 'text' : 'password'}
          autoComplete="new-password"
          maxLength={200}
          required
          value={p.value}
          onChange={p.onChange}
        />
        <button
          type="button"
          className="au-eye"
          aria-label={t('auth.password.show')}
          onClick={() => setShow((s) => !s)}
        >
          <EyeIcon />
        </button>
      </label>
    </div>
  );
}

/** Forgotten password (design PC-重置密码). Nothing here tells whether the address has an account. */
function ResetCard(p: { calls: AuthCalls; defaultEmail: string; onBack: (email: string) => void }) {
  const t = useT();
  const [tried, setTried] = useState(false);
  const r = useCodeForm(
    { email: p.defaultEmail, code: '', password: '', confirm: '' },
    (e) => p.calls.requestCode(e, 'password_reset'),
    ({ email, code, password }) => p.calls.resetPassword({ email, code, password }),
  );
  const { v, set, error, busy } = r;
  const weak = !isStrongPassword(v.password);
  const differs = v.confirm !== v.password;
  const submit = (e: FormEvent) => {
    setTried(true);
    if (!weak && !differs) return r.submit(e);
    e.preventDefault();
  };
  const problem =
    tried && weak
      ? t('auth.reset.weak')
      : v.confirm && differs && (tried || v.confirm.length >= v.password.length)
        ? t('auth.reset.differs')
        : null;
  const codeBad = error?.code === 'auth.code_invalid';
  return (
    <AuthShell kind="reset">
      <form onSubmit={submit} style={{ display: 'contents' }}>
        <div className="row" style={{ marginBottom: 4 }}>
          <button type="button" className="au-lnk au-back" onClick={() => p.onBack(v.email)}>
            <ChevronLeftIcon width={15} height={15} />
            {t('auth.reset.back')}
          </button>
          <span className="grow" />
          <span className="cc-tag cc-tag-b au-inv-tg">{t('auth.reset.tag')}</span>
        </div>
        <div className="au-brand" style={{ marginTop: 2 }}>
          <img src={logo} width={76} height={76} alt="" style={{ margin: '-4px 0 0' }} />
          <div className="au-reset-title">{t('auth.reset.title')}</div>
          <div className="f13 t2" style={{ marginTop: 4 }}>
            {t('auth.reset.sub')}
          </div>
        </div>
        <div style={{ marginTop: 18 }}>
          <div className="au-lab">{t('auth.reset.email')}</div>
          <label className="au-inp">
            <MailIcon />
            <input
              type="email"
              autoComplete="username"
              required
              value={v.email}
              onChange={set('email')}
              placeholder={t('auth.email.placeholder')}
            />
          </label>
        </div>
        <CodeField r={r} top={12}>
          {codeBad ? <div className="au-err">{error.message}</div> : null}
        </CodeField>
        <div className="au-grid is-even" style={{ marginTop: 12 }}>
          <NewPasswordField
            label={t('auth.reset.password')}
            value={v.password}
            bad={tried && weak}
            onChange={set('password')}
          />
          <NewPasswordField
            label={t('auth.reset.confirm')}
            value={v.confirm}
            bad={problem === t('auth.reset.differs')}
            onChange={set('confirm')}
          />
        </div>
        <div className={`au-rule${problem ? ' is-bad' : !weak && !differs ? ' is-ok' : ''}`}>
          {!problem && !weak && !differs ? <CheckBoldIcon width={13} height={13} /> : null}
          {problem ?? t(!weak && !differs ? 'auth.reset.ok' : 'auth.reset.rule')}
        </div>
        {error && !codeBad ? <div className="au-err">{error.message}</div> : null}
        <button type="submit" className="au-btn" style={{ marginTop: 16 }} disabled={busy}>
          {t('auth.reset.submit')}
        </button>
        <div className="f12 t3" style={{ marginTop: 11, textAlign: 'center' }}>
          {t('auth.reset.note')}
        </div>
      </form>
    </AuthShell>
  );
}

/** Two new-password boxes and the rule under them; `ok` once both are filled and agree. */
function usePasswordPair() {
  const t = useT();
  const [v, setV] = useState({ password: '', confirm: '' });
  const [tried, setTried] = useState(false);
  const weak = !isStrongPassword(v.password);
  const differs = v.confirm !== v.password;
  const problem =
    tried && weak
      ? t('auth.reset.weak')
      : v.confirm && differs && (tried || v.confirm.length >= v.password.length)
        ? t('auth.reset.differs')
        : null;
  const set = (k: 'password' | 'confirm') => (e: { target: { value: string } }) =>
    setV((x) => ({ ...x, [k]: e.target.value }));
  return { v, set, weak, differs, problem, tried, setTried, ok: !weak && !differs };
}

function PasswordRule(p: { r: ReturnType<typeof usePasswordPair> }) {
  const t = useT();
  const { problem, ok } = p.r;
  return (
    <div className={`au-rule${problem ? ' is-bad' : ok ? ' is-ok' : ''}`}>
      {!problem && ok ? <CheckBoldIcon width={13} height={13} /> : null}
      {problem ?? t(ok ? 'auth.reset.ok' : 'auth.reset.rule')}
    </div>
  );
}

/** a password box without a label: the placeholder says what goes in */
function BarePasswordField(p: {
  value: string;
  bad: boolean;
  placeholder: string;
  onChange: (e: { target: { value: string } }) => void;
  autoFocus?: boolean;
}) {
  const t = useT();
  const [show, setShow] = useState(false);
  return (
    <label className={`au-inp${p.bad ? ' is-error' : ''}`}>
      <LockIcon />
      <input
        type={show ? 'text' : 'password'}
        autoComplete="new-password"
        maxLength={200}
        required
        autoFocus={p.autoFocus}
        value={p.value}
        placeholder={p.placeholder}
        onChange={p.onChange}
      />
      <button
        type="button"
        className="au-eye"
        aria-label={t('auth.password.show')}
        onClick={() => setShow((s) => !s)}
      >
        <EyeIcon />
      </button>
    </label>
  );
}

/** a centred state card: the colour tile, a title, what to do (designs PC-私有部署-账号状态 1–3) */
function StateCard(p: {
  tone: 'blue' | 'red' | 'orange' | 'purple';
  icon: ReactNode;
  title: string;
  children?: ReactNode;
}) {
  return (
    <AuthShell kind="state">
      <div className="au-brand">
        <span className={`inv-big is-${p.tone}`}>{p.icon}</span>
        <div className="au-state-title">{p.title}</div>
      </div>
      {p.children}
    </AuthShell>
  );
}

/** Forgot the password where nothing is mailed: an admin makes a one-time link instead. */
function AskAdminCard(p: { onBack: () => void }) {
  const t = useT();
  return (
    <StateCard
      tone="orange"
      icon={<UsersIcon width={24} height={24} />}
      title={t('auth.ask.title')}
    >
      <div className="au-state-tx">
        {t('auth.ask.body_a')}
        <br />
        {t('auth.ask.body_b')}
      </div>
      <div className="row au-state-act">
        <button type="button" className="cc-btn cc-btn-sec" onClick={p.onBack}>
          {t('auth.back_login')}
        </button>
      </div>
    </StateCard>
  );
}

/** The first admin of an empty instance: the initial password goes before anything else opens. */
function FirstPasswordCard(p: { calls: AuthCalls; changeToken: string }) {
  const t = useT();
  const r = usePasswordPair();
  const [error, setError] = useState<AuthError | null>(null);
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    r.setTried(true);
    if (!r.ok) return;
    setBusy(true);
    setError(null);
    try {
      await p.calls.setInitialPassword(p.changeToken, r.v.password);
    } catch (x) {
      setError(errOf(x));
    } finally {
      setBusy(false);
    }
  };
  return (
    <StateCard
      tone="purple"
      icon={<KeyIcon width={24} height={24} />}
      title={t('auth.first.title')}
    >
      <form onSubmit={submit} className="au-state-form">
        <div className="au-state-tx" style={{ marginTop: 0 }}>
          {t('auth.first.sub')}
        </div>
        <div className="col g10" style={{ marginTop: 16 }}>
          <BarePasswordField
            autoFocus
            value={r.v.password}
            bad={r.tried && r.weak}
            placeholder={t('auth.first.password')}
            onChange={r.set('password')}
          />
          <BarePasswordField
            value={r.v.confirm}
            bad={r.problem === t('auth.reset.differs')}
            placeholder={t('auth.first.confirm')}
            onChange={r.set('confirm')}
          />
        </div>
        <PasswordRule r={r} />
        {error ? <div className="au-err">{error.message}</div> : null}
        <button type="submit" className="au-btn" style={{ marginTop: 16 }} disabled={busy}>
          {t('auth.first.submit')}
        </button>
      </form>
    </StateCard>
  );
}

/** What the reset link page shows: the account it is for, or that it no longer works. */
export type ResetLinkState = { email: string; expires_at: string } | 'dead';

/**
 * The page of an admin's one-time reset link (design PC-私有部署-账号状态 1, 2): a new password
 * signs in; an expired or used link says so the same way.
 */
export function ResetLinkScreen(p: {
  state: ResetLinkState;
  onSubmit: (password: string) => Promise<void>;
  onBack: () => void;
}) {
  const t = useT();
  const r = usePasswordPair();
  const [error, setError] = useState<AuthError | null>(null);
  const [busy, setBusy] = useState(false);
  if (p.state === 'dead')
    return (
      <StateCard tone="red" icon={<AlertIcon width={24} height={24} />} title={t('auth.link.dead')}>
        <div className="au-state-tx">
          {t('auth.link.dead_a')}
          <br />
          {t('auth.link.dead_b')}
        </div>
        <div className="row au-state-act">
          <button type="button" className="cc-btn cc-btn-pri" onClick={p.onBack}>
            {t('auth.back_login')}
          </button>
        </div>
      </StateCard>
    );
  const minutes = Math.max(
    1,
    Math.round((new Date(p.state.expires_at).getTime() - Date.now()) / 60_000),
  );
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    r.setTried(true);
    if (!r.ok) return;
    setBusy(true);
    setError(null);
    try {
      await p.onSubmit(r.v.password);
    } catch (x) {
      setError(errOf(x));
    } finally {
      setBusy(false);
    }
  };
  return (
    <StateCard tone="blue" icon={<KeyIcon width={24} height={24} />} title={t('auth.link.title')}>
      <form onSubmit={submit} className="au-state-form">
        <div className="au-state-tx" style={{ marginTop: 6 }}>
          {t('auth.link.account')}
          <b className="mono">{p.state.email}</b>
          {t('auth.link.left', { min: minutes })}
        </div>
        <div className="col g10" style={{ marginTop: 16 }}>
          <BarePasswordField
            autoFocus
            value={r.v.password}
            bad={r.tried && r.weak}
            placeholder={t('auth.reset.password')}
            onChange={r.set('password')}
          />
          <BarePasswordField
            value={r.v.confirm}
            bad={r.problem === t('auth.reset.differs')}
            placeholder={t('auth.reset.confirm')}
            onChange={r.set('confirm')}
          />
        </div>
        <PasswordRule r={r} />
        {error ? <div className="au-err">{error.message}</div> : null}
        <button type="submit" className="au-btn" style={{ marginTop: 16 }} disabled={busy}>
          {t('auth.link.submit')}
        </button>
      </form>
    </StateCard>
  );
}

/**
 * Opened with an invitation where nothing is mailed (design PC-邀请加入): no code — the address the
 * inviter assigned is locked, a nickname and a password join the workspace.
 */
function InviteJoinCard(p: {
  calls: AuthCalls;
  onMode: (m: 'login' | 'register') => void;
  invite: AuthInvite;
}) {
  const t = useT();
  const { preview, invitation } = p.invite;
  const bound = preview.invited_email;
  const [email, setEmail] = useState(bound ?? '');
  const [name, setName] = useState('');
  const r = usePasswordPair();
  const [error, setError] = useState<AuthError | null>(null);
  const [busy, setBusy] = useState(false);
  const role = roleName(t, preview);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    r.setTried(true);
    if (!r.ok) return;
    setBusy(true);
    setError(null);
    try {
      await p.calls.register({
        email,
        code: '',
        displayName: name,
        password: r.v.password,
        workspaceName: '',
        invitation,
      });
    } catch (x) {
      setError(errOf(x));
    } finally {
      setBusy(false);
    }
  };
  return (
    <AuthShell kind="invite">
      <form onSubmit={submit} style={{ display: 'contents' }}>
        <div className="row" style={{ marginBottom: 2 }}>
          <span className="cc-tag cc-tag-b au-inv-tg">
            <LinkIcon width={12} height={12} />
            {t('auth.join.tag', { h: hoursLeft(preview.expires_at) })}
          </span>
          <span className="grow" />
          <button type="button" className="au-lnk f12" onClick={() => p.onMode('login')}>
            {t('auth.inv.to_login')}
          </button>
        </div>
        <div className="au-brand" style={{ marginTop: 2 }}>
          <img src={logo} width={66} height={66} alt="" style={{ margin: '-2px 0 0' }} />
          <div className="au-inv-title">{t('auth.join.title')}</div>
        </div>
        <div className="au-ctx">
          <div className="row g10">
            <Avatar
              name={preview.inviter_name}
              label={preview.inviter_name.slice(0, 1)}
              size={36}
              fontSize={14}
            />
            <div className="grow" style={{ minWidth: 0 }}>
              <div className="f13 w7 ell">
                {t('auth.inv.by', { name: preview.inviter_name, ws: preview.workspace_name })}
              </div>
              <div className="f12 t2" style={{ marginTop: 2 }}>
                {preview.org_unit_name
                  ? t('auth.inv.dept_role', { dept: preview.org_unit_name, role })
                  : t('auth.inv.role', { role })}
              </div>
            </div>
          </div>
        </div>
        <div style={{ marginTop: 14 }}>
          <div className="au-lab">
            {t('auth.join.email')}
            {bound ? (
              <span className="cc-tag cc-tag-g au-inv-bound">{t('auth.join.assigned')}</span>
            ) : null}
          </div>
          <label className={`au-inp${bound ? ' is-ro' : ''}`}>
            <MailIcon />
            <input
              type="email"
              autoComplete="email"
              required
              readOnly={!!bound}
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder={t('auth.email.placeholder')}
            />
            {bound ? <LockIcon width={15} height={15} /> : null}
          </label>
        </div>
        <div style={{ marginTop: 10 }}>
          <div className="au-lab">{t('auth.nickname')}</div>
          <label className="au-inp">
            <UserIcon />
            <input required maxLength={40} value={name} onChange={(e) => setName(e.target.value)} />
          </label>
        </div>
        <div className="au-grid is-even" style={{ marginTop: 10 }}>
          <NewPasswordField
            label={t('auth.join.password')}
            value={r.v.password}
            bad={r.tried && r.weak}
            onChange={r.set('password')}
          />
          <NewPasswordField
            label={t('auth.reset.confirm')}
            value={r.v.confirm}
            bad={r.problem === t('auth.reset.differs')}
            onChange={r.set('confirm')}
          />
        </div>
        <PasswordRule r={r} />
        {error ? <div className="au-err">{error.message}</div> : null}
        <button type="submit" className="au-btn" style={{ marginTop: 16 }} disabled={busy}>
          {t('auth.join.submit')}
        </button>
        <div className="f12 t3" style={{ marginTop: 10, textAlign: 'center' }}>
          {t('auth.join.note')}
        </div>
      </form>
    </AuthShell>
  );
}
