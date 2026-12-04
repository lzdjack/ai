// /admin 域名验证 (design PC-企业管理后台-域名验证; docs/06 §10.1 workspace_domains): the workspace
// claims its mail domains. On the left, add one and see each one's state with 验证 / 重新验证 / 删除;
// on the right, for the domain picked, the TXT record to add at the DNS provider.
import {
  normalizeDomain,
  type AddDomainRequest,
  type WorkspaceDomain,
} from '@cloudcraft/core-protocol';
import { CopyIcon, GlobeIcon, PlusIcon, ScrollArea, WarnIcon, useT } from '@cloudcraft/ui-kit';
import { useState } from 'react';

export interface DomainCalls {
  add(r: AddDomainRequest): Promise<WorkspaceDomain>;
  verify(id: string): Promise<WorkspaceDomain>;
  remove(id: string, rev: number): Promise<unknown>;
}

const TAG: Record<WorkspaceDomain['status'], string> = {
  verified: 'cc-tag-g',
  pending: 'cc-tag-o',
  failed: 'cc-tag-r',
};

/** 12 月 2 日 10:14 */
function when(t: ReturnType<typeof useT>, iso: string) {
  const d = new Date(iso);
  return t('adm.dom.when', {
    month: d.getMonth() + 1,
    day: d.getDate(),
    time: `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`,
  });
}

export function AdminDomainsPage(p: {
  domains: WorkspaceDomain[];
  calls: DomainCalls;
  /** after a change, read everything again */
  onChanged: () => void;
}) {
  const t = useT();
  const [picked, setPicked] = useState<string | null>(null);
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  /** 删除 asks once more: the second click deletes */
  const [arming, setArming] = useState<string | null>(null);

  const shown =
    p.domains.find((d) => d.id === picked) ??
    p.domains.find((d) => d.status !== 'verified') ??
    p.domains[0] ??
    null;
  const failed = p.domains.filter((d) => d.status === 'failed' || d.last_error === 'dns_error');

  const run = (key: string, f: () => Promise<unknown>) => {
    setBusy(key);
    setError(null);
    return f().then(
      () => {
        setBusy(null);
        p.onChanged();
      },
      (e: unknown) => {
        setBusy(null);
        setError(e instanceof Error ? e.message : String(e));
      },
    );
  };

  const add = () => {
    const n = normalizeDomain(input);
    if ('error' in n) return setError(t(`error.domain.${n.error}`));
    void run('add', async () => {
      const d = await p.calls.add({ domain: input });
      setInput('');
      setPicked(d.id);
    });
  };

  const copy = (key: string, text: string) =>
    void navigator.clipboard?.writeText(text).then(() => {
      setCopied(key);
      setTimeout(() => setCopied((c) => (c === key ? null : c)), 1500);
    });

  const row = (d: WorkspaceDomain) => {
    const on = d.id === shown?.id;
    const verifyLabel = d.status === 'pending' ? t('adm.dom.verify') : t('adm.dom.reverify');
    return (
      <div
        key={d.id}
        className={`adm-dom-tr is-row${on ? ' is-on' : ''}`}
        onClick={() => setPicked(d.id)}
      >
        <span className="mono f13 w6 ell">{d.domain}</span>
        <span className={`cc-tag ${TAG[d.status]} adm-tag`}>{t(`adm.dom.st.${d.status}`)}</span>
        <span className="f12 t3">{d.checked_at ? when(t, d.checked_at) : t('adm.dom.never')}</span>
        <div className="row g6" style={{ justifyContent: 'flex-end' }}>
          <button
            type="button"
            className={`cc-btn cc-btn-sm ${d.status === 'pending' ? 'cc-btn-pri' : 'cc-btn-sec'}`}
            disabled={busy !== null}
            onClick={(e) => {
              e.stopPropagation();
              setPicked(d.id);
              void run(d.id, () => p.calls.verify(d.id));
            }}
          >
            {busy === d.id ? t('adm.dom.checking') : verifyLabel}
          </button>
          <button
            type="button"
            className={`cc-btn cc-btn-sm ${arming === d.id ? 'cc-btn-danger-solid' : 'cc-btn-ghost'}`}
            disabled={busy !== null}
            onBlur={() => setArming((a) => (a === d.id ? null : a))}
            onClick={(e) => {
              e.stopPropagation();
              if (arming !== d.id) return setArming(d.id);
              setArming(null);
              void run(`rm:${d.id}`, () => p.calls.remove(d.id, d.rev));
            }}
          >
            {t(arming === d.id ? 'adm.dom.remove_confirm' : 'adm.dom.remove')}
          </button>
        </div>
      </div>
    );
  };

  const field = (key: string, label: string, value: string) => (
    <div className="col" style={{ gap: 5 }}>
      <span className="f11 t3 w6">{label}</span>
      <div className="row g8 adm-dom-field">
        <span className="mono f12 grow adm-dom-value">{value}</span>
        <button
          type="button"
          className="cc-btn cc-btn-sm cc-btn-ghost adm-dom-copy"
          onClick={() => copy(key, value)}
        >
          <CopyIcon width={12} height={12} strokeWidth={2.2} />
          {copied === key ? t('adm.dom.copied') : t('adm.dom.copy')}
        </button>
      </div>
    </div>
  );

  const step = (n: number) => <span className="ic-box adm-dom-step">{n}</span>;

  return (
    <>
      <div className="row g10">
        <div className="col grow">
          <span className="f20 w7">{t('adm.nav.domains')}</span>
          <div className="f12 t3" style={{ marginTop: 2 }}>
            {t('adm.dom.sub')}
          </div>
        </div>
      </div>
      <div className="adm-grid adm-dom-grid">
        <div className="adm-card" style={{ gap: 10 }}>
          <form
            className="row g8"
            onSubmit={(e) => {
              e.preventDefault();
              add();
            }}
          >
            <label className="cc-input cc-input-sm grow">
              <GlobeIcon
                width={13}
                height={13}
                strokeWidth={2}
                className="t3"
                style={{ flex: 'none' }}
              />
              <input
                value={input}
                placeholder={t('adm.dom.placeholder')}
                aria-label={t('adm.dom.placeholder')}
                onChange={(e) => setInput(e.target.value)}
              />
            </label>
            <button
              type="submit"
              className="cc-btn cc-btn-sm cc-btn-pri"
              disabled={busy !== null || !input.trim()}
            >
              <PlusIcon width={13} height={13} strokeWidth={2.4} />
              {t('adm.dom.add')}
            </button>
          </form>
          {error ? <div className="f12 adm-ink-red">{error}</div> : null}
          <div className="col" style={{ flex: 1, minHeight: 0 }}>
            <div className="adm-dom-tr is-head f11 t3 w6">
              <span>{t('adm.dom.col.domain')}</span>
              <span>{t('adm.dom.col.status')}</span>
              <span>{t('adm.dom.col.checked')}</span>
              <span style={{ textAlign: 'right' }}>{t('adm.dom.col.ops')}</span>
            </div>
            <ScrollArea style={{ flex: 1, minHeight: 0 }}>
              {p.domains.length ? (
                p.domains.map(row)
              ) : (
                <div className="f12 t3" style={{ padding: '18px 8px' }}>
                  {t('adm.dom.empty')}
                </div>
              )}
            </ScrollArea>
          </div>
          {failed.map((d) => (
            <div key={d.id} className="row g8 adm-callout is-deny">
              <WarnIcon width={14} height={14} strokeWidth={2.2} className="adm-callout-ic" />
              <div className="f12 t2" style={{ lineHeight: 1.55 }}>
                <b className="mono">{d.domain}</b>{' '}
                {t(
                  d.last_error === 'dns_error'
                    ? 'adm.dom.err.dns'
                    : d.last_error === 'mismatch'
                      ? 'adm.dom.err.mismatch'
                      : d.verified_at
                        ? 'adm.dom.err.gone'
                        : 'adm.dom.err.not_yet',
                )}
              </div>
            </div>
          ))}
          <div className="f11 t3" style={{ lineHeight: 1.6 }}>
            {t('adm.dom.public')}
          </div>
        </div>
        <div className="adm-card" style={{ gap: 14 }}>
          {shown ? (
            <>
              <div className="col">
                <span className="f16 w7">{t('adm.dom.how')}</span>
                <span className="f11 t3 mono" style={{ marginTop: 3 }}>
                  {shown.domain}
                </span>
              </div>
              <div className="row g10" style={{ alignItems: 'flex-start' }}>
                {step(1)}
                <div className="col grow" style={{ gap: 10, minWidth: 0 }}>
                  <span className="f13 w6">{t('adm.dom.step1')}</span>
                  {field('host', t('adm.dom.host'), shown.record_host)}
                  {field('value', t('adm.dom.value'), shown.record_value)}
                  <span className="f11 t3" style={{ lineHeight: 1.55 }}>
                    {t('adm.dom.full_host')}{' '}
                    <span className="mono">{`${shown.record_host}.${shown.domain}`}</span>
                  </span>
                </div>
              </div>
              <div className="row g10" style={{ alignItems: 'flex-start' }}>
                {step(2)}
                <div className="col grow" style={{ gap: 4, minWidth: 0 }}>
                  <span className="f13 w6">{t('adm.dom.step2')}</span>
                  <span className="f11 t3" style={{ lineHeight: 1.55 }}>
                    {t('adm.dom.step2.sub')}
                  </span>
                </div>
              </div>
              <span className="grow" />
              <div className="f11 t3" style={{ lineHeight: 1.6 }}>
                {t('adm.dom.foot')}
              </div>
            </>
          ) : (
            <div className="f12 t3">{t('adm.dom.pick')}</div>
          )}
        </div>
      </div>
    </>
  );
}
