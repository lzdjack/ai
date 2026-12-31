import type { PersonalAccountRow } from '@cloudcraft/core-protocol';
import {
  BoxIcon,
  CheckBoldIcon,
  CheckIcon,
  CloseIcon,
  KeyIcon,
  LockIcon,
  useT,
} from '@cloudcraft/ui-kit';
import { useState } from 'react';
import { fieldsOf } from './onboarding-drawers.tsx';

/**
 * PC-第一次发布-配账号: the caller's own account on a shared connector, asked for right where the
 * action needs it; saved (after a test login on the server) and the action continues.
 */
export function AccountDialog(p: {
  account: PersonalAccountRow;
  /** 发布 or 合入: what the account is for, and the button that continues */
  purpose: 'release' | 'merge';
  /** the action that continues after saving; none when the account is only filled in or changed */
  action?: string;
  footnote?: string;
  onClose: () => void;
  onSave: (credential: Record<string, string>) => Promise<void>;
}) {
  const t = useT();
  const schema = fieldsOf(p.account.personal_auth_schema);
  const fields = schema.map(([k]) => k);
  const titles = Object.fromEntries(schema.map(([k, f]) => [k, f.title]));
  const [v, setV] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [ok, setOk] = useState(false);
  const label = (f: string) => {
    const key = `rel.acct.field.${f}`;
    const s = t(key);
    return s === key ? (titles[f] ?? f) : s;
  };
  const secret = (f: string) => /pass|token|secret|key/i.test(f);
  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      await p.onSave(v);
      setOk(true);
    } catch (e) {
      setError((e as { message?: string }).message ?? String(e));
      setBusy(false);
    }
  };
  return (
    <>
      <div className="cc-scrim" onClick={p.onClose} />
      <div className="cc-dialog wb-dlg" role="dialog" aria-modal="true" style={{ width: 540 }}>
        <div className="row g10">
          <span className="wb-icbox is-orange">
            <KeyIcon width={16} height={16} />
          </span>
          <div className="col grow" style={{ minWidth: 0 }}>
            <div className="row g8" style={{ minWidth: 0 }}>
              <span className="f18 w7 ell">
                {t(
                  !p.action
                    ? 'rel.acct.title_own'
                    : p.purpose === 'release'
                      ? 'rel.acct.title_release'
                      : 'rel.acct.title_merge',
                  { connector: p.account.connector_name },
                )}
              </span>
              <span className="wb-tag is-blue">
                {t(p.purpose === 'release' ? 'rel.acct.kind_release' : 'rel.acct.kind_code')}
              </span>
            </div>
            <span className="f12 t3" style={{ marginTop: 2 }}>
              {t('rel.acct.sub', { connector: p.account.connector_name })}
            </span>
          </div>
          <button type="button" className="cc-close" aria-label={t('ob.close')} onClick={p.onClose}>
            <CloseIcon width={15} height={15} />
          </button>
        </div>
        <div className="row g12" style={{ marginTop: 18, alignItems: 'flex-start' }}>
          {fields.map((f, i) => (
            <label key={f} className="col grow" style={{ minWidth: 0 }}>
              <span className="wb-flabel">
                {i === 0 && fields.length > 1
                  ? `${p.account.connector_name} ${label(f)}`
                  : label(f)}
              </span>
              <input
                className="wb-input wb-acct-input"
                type={secret(f) ? 'password' : 'text'}
                autoFocus={i === 0}
                autoComplete="off"
                value={v[f] ?? ''}
                onChange={(e) => setV({ ...v, [f]: e.target.value })}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') void submit();
                }}
              />
            </label>
          ))}
        </div>
        {ok ? (
          <div className="row g8 wb-ok-bar">
            <span className="wb-ck is-ok">
              <CheckIcon width={11} height={11} />
            </span>
            <span className="f13 grow">{t('rel.acct.ok')}</span>
          </div>
        ) : null}
        {error ? <div className="wb-err">{error}</div> : null}
        <div className="row g8 f12 t3" style={{ marginTop: 14, alignItems: 'flex-start' }}>
          <LockIcon width={13} height={13} style={{ flex: 'none', marginTop: 2 }} />
          <span style={{ lineHeight: 1.6 }}>
            {t(p.purpose === 'release' ? 'rel.acct.where' : 'rel.acct.where_merge')}
          </span>
        </div>
        <div className="row g10 wb-dlg-ft">
          <span className="f12 t3 grow ell">{p.footnote}</span>
          <button type="button" className="cc-btn cc-btn-md cc-btn-sec" onClick={p.onClose}>
            {t('ob.cancel')}
          </button>
          <button
            type="button"
            className="cc-btn cc-btn-md cc-btn-pri"
            style={{ padding: '0 18px' }}
            disabled={busy || fields.some((f) => !v[f]?.trim())}
            onClick={submit}
          >
            {p.purpose === 'release' ? <BoxIcon width={14} height={14} /> : <CheckBoldIcon />}
            {p.action ? t('rel.acct.save_and', { action: p.action }) : t('rel.acct.save')}
          </button>
        </div>
      </div>
    </>
  );
}
