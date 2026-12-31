// 设置 → 我的账号 → 改密码 (M2k-3; design PC-设置-我的账号-改密码): the current password, the new one twice,
// and how many other devices go back to the sign-in page.
import { isStrongPassword, type ChangePasswordRequest } from '@cloudcraft/core-protocol';
import { EyeIcon, KeyIcon, MonitorIcon, useT } from '@cloudcraft/ui-kit';
import { useEffect, useState, type FormEvent } from 'react';
import { errText } from './onboarding-parts.tsx';

export interface PasswordCalls {
  /** how many other sign-ins of mine are live */
  otherSessions(): Promise<number>;
  changePassword(body: ChangePasswordRequest, key?: string): Promise<void>;
  /** leaves the app for the e-mail code reset */
  onForgot(): void;
}

function Field(p: {
  label: string;
  value: string;
  autoComplete: 'current-password' | 'new-password';
  error?: string | null;
  hint?: string;
  autoFocus?: boolean;
  onChange: (v: string) => void;
}) {
  const t = useT();
  const [show, setShow] = useState(false);
  return (
    <label className="pw-field">
      <span className="wb-flabel">{p.label}</span>
      <span className={`cc-input cc-input-lg${p.error ? ' is-error' : ''}`}>
        <input
          type={show ? 'text' : 'password'}
          autoComplete={p.autoComplete}
          maxLength={200}
          required
          autoFocus={p.autoFocus}
          value={p.value}
          onChange={(e) => p.onChange(e.target.value)}
        />
        <button
          type="button"
          className="pw-eye"
          aria-label={t(show ? 'pw.hide' : 'auth.password.show')}
          onClick={(e) => {
            e.preventDefault();
            setShow((x) => !x);
          }}
        >
          <EyeIcon />
        </button>
      </span>
      {p.error ? (
        <span className="cc-field-err">{p.error}</span>
      ) : p.hint ? (
        <span className="cc-field-help">{p.hint}</span>
      ) : null}
    </label>
  );
}

export function PasswordDialog(p: {
  calls: PasswordCalls;
  email: string;
  /** 从对话里的卡打开：存的时候带上这张卡 */
  start?: { key: string };
  onClose: () => void;
  onDone: () => void;
}) {
  const t = useT();
  const { calls } = p;
  const [others, setOthers] = useState<number | null>(null);
  const [now, setNow] = useState('');
  const [next, setNext] = useState('');
  const [again, setAgain] = useState('');
  const [tried, setTried] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ code: string; text: string } | null>(null);
  useEffect(() => {
    calls.otherSessions().then(setOthers, () => setOthers(null));
  }, [calls]);

  const weak = !isStrongPassword(next);
  const differs = again !== next;
  const submit = (e: FormEvent) => {
    e.preventDefault();
    setTried(true);
    if (busy || !now || weak || differs) return;
    setBusy(true);
    setError(null);
    const body = { current_password: now, password: next };
    calls.changePassword(body, p.start?.key).then(p.onDone, (x: unknown) => {
      setBusy(false);
      setError({ code: String((x as { code?: string }).code ?? ''), text: errText(x) });
    });
  };
  const wrong = error?.code === 'auth.password_wrong';
  return (
    <>
      <div className="cc-scrim" onClick={busy ? undefined : p.onClose} />
      <form
        className="cc-dialog wb-dlg pw-dlg"
        role="dialog"
        aria-modal="true"
        aria-label={t('pw.title')}
        noValidate
        onSubmit={submit}
        onKeyDown={(e) => e.key === 'Escape' && !busy && p.onClose()}
      >
        <div className="row g10">
          <span className="wb-icbox is-purple">
            <KeyIcon width={16} height={16} />
          </span>
          <div className="col grow" style={{ minWidth: 0 }}>
            <span className="f18 w7">{t('pw.title')}</span>
            <span className="f12 t3 ell">
              {t('ac.mail')} <span className="mono">{p.email}</span>
            </span>
          </div>
        </div>
        <Field
          label={t('pw.now')}
          value={now}
          autoComplete="current-password"
          autoFocus
          error={wrong ? error.text : tried && !now ? t('pw.now.empty') : null}
          onChange={(v) => {
            setNow(v);
            if (wrong) setError(null);
          }}
        />
        <Field
          label={t('pw.next')}
          value={next}
          autoComplete="new-password"
          error={tried && weak ? t('auth.reset.weak') : null}
          hint={t('pw.next.rule')}
          onChange={setNext}
        />
        <Field
          label={t('pw.again')}
          value={again}
          autoComplete="new-password"
          error={
            differs && (again ? tried || again.length >= next.length : tried && !weak)
              ? t('auth.reset.differs')
              : null
          }
          onChange={setAgain}
        />
        {others === null ? null : (
          <div className="row g8 f12 t2 pw-note">
            <MonitorIcon width={14} height={14} />
            <span className="grow">
              {others ? t('pw.others', { n: others }) : t('pw.others.none')}
            </span>
          </div>
        )}
        {error && !wrong ? <div className="wb-err">{error.text}</div> : null}
        <div className="row g10 pw-ft">
          <span className="grow">
            <button
              type="button"
              className="ob-lnk f12"
              disabled={busy}
              onClick={() => calls.onForgot()}
            >
              {t('pw.forgot')}
            </button>
          </span>
          <button
            type="button"
            className="cc-btn cc-btn-md cc-btn-sec"
            disabled={busy}
            onClick={p.onClose}
          >
            {t('pw.cancel')}
          </button>
          <button type="submit" className="cc-btn cc-btn-md cc-btn-pri" disabled={busy}>
            {t('pw.title')}
          </button>
        </div>
      </form>
    </>
  );
}
