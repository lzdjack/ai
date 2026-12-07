// /admin 单点登录 (designs PC-企业管理后台-单点登录, -SAML; docs/06 §10.1 workspace_sso_providers): an
// organization workspace points each verified mail domain at its identity provider. On the left the
// providers with their state and 设置 / 停用 / 删除, why one cannot be used yet, and what switching off
// means; on the right the provider picked: OIDC (issuer, client ID and secret, the callback to copy)
// or SAML (the metadata address or file, what to fill in at the provider), the login requirement,
// automatic joining with its role and department, 测试登录 in a new window, and 保存. A switched-on
// provider's connection is saved only with a passed test of exactly those settings; 添加身份提供方 opens
// the same card with the name and the domain to cover.
import type {
  AddSsoProviderRequest,
  OrgUnitRow,
  RoleRow,
  SsoConnection,
  SsoProtocol,
  SsoProvider,
  SsoTestResult,
  SsoTestStart,
  UpdateSsoProviderRequest,
  WorkspaceDomain,
} from '@cloudcraft/core-protocol';
import {
  CheckIcon,
  CopyIcon,
  DownloadIcon,
  LockIcon,
  Pick,
  PlusIcon,
  ScrollArea,
  Seg,
  WarnIcon,
  useT,
} from '@cloudcraft/ui-kit';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ago } from './domains-page.tsx';

export interface SsoCalls {
  add(r: AddSsoProviderRequest): Promise<SsoProvider>;
  update(id: string, r: UpdateSsoProviderRequest): Promise<SsoProvider>;
  remove(id: string, rev: number): Promise<unknown>;
  test(id: string, draft: SsoConnection): Promise<SsoTestStart>;
  testResult(testId: string): Promise<SsoTestResult>;
}

/** how often 测试登录 asks whether the new window finished */
const POLL_MS = 2000;

interface Draft {
  name: string;
  domainId: string;
  protocol: SsoProtocol;
  issuer: string;
  clientId: string;
  /** a new secret; null keeps the saved one */
  secret: string | null;
  metadataUrl: string;
  /** an uploaded metadata file; undefined: as saved, null: cleared */
  metadataXml: string | null | undefined;
  enforced: boolean;
  autoJoin: boolean;
  roleId: string | null;
  unitId: string | null;
}

const draftOf = (p: SsoProvider | null, domainId = ''): Draft => ({
  name: p?.name ?? '',
  domainId: p?.domain_id ?? domainId,
  protocol: p?.protocol ?? 'oidc',
  issuer: p?.oidc_issuer ?? '',
  clientId: p?.oidc_client_id ?? '',
  secret: null,
  metadataUrl: p?.saml_metadata_url ?? '',
  metadataXml: undefined,
  enforced: p?.enforced ?? false,
  autoJoin: p?.auto_join ?? true,
  roleId: p?.join_role_id ?? null,
  unitId: p?.join_org_unit_id ?? null,
});

/** what the draft changes in the connection; {} when nothing */
function connectionOf(p: SsoProvider, d: Draft): SsoConnection {
  const c: SsoConnection = {};
  const orNull = (s: string) => s.trim() || null;
  if (d.protocol !== p.protocol) c.protocol = d.protocol;
  if (orNull(d.issuer) !== p.oidc_issuer) c.oidc_issuer = orNull(d.issuer);
  if (orNull(d.clientId) !== p.oidc_client_id) c.oidc_client_id = orNull(d.clientId);
  if (d.secret) c.oidc_client_secret = d.secret;
  if (orNull(d.metadataUrl) !== p.saml_metadata_url) c.saml_metadata_url = orNull(d.metadataUrl);
  if (d.metadataXml !== undefined) c.saml_metadata_xml = d.metadataXml;
  return c;
}

function changesOf(p: SsoProvider, d: Draft): Omit<UpdateSsoProviderRequest, 'rev'> {
  const r: Omit<UpdateSsoProviderRequest, 'rev'> = connectionOf(p, d);
  if (d.name.trim() && d.name.trim() !== p.name) r.name = d.name.trim();
  if (d.enforced !== p.enforced) r.enforced = d.enforced;
  if (d.autoJoin !== p.auto_join) r.auto_join = d.autoJoin;
  if (d.roleId !== p.join_role_id) r.join_role_id = d.roleId;
  if (d.unitId !== p.join_org_unit_id) r.join_org_unit_id = d.unitId;
  return r;
}

interface Tested {
  testId: string;
  /** the connection the test tried: it counts for a save of exactly this */
  connection: string;
  result: SsoTestResult | null;
}

export function AdminSsoPage(p: {
  providers: SsoProvider[];
  /** the workspace's mail domains: a new provider covers one that has none yet */
  domains: WorkspaceDomain[];
  roles: RoleRow[];
  units: OrgUnitRow[];
  calls: SsoCalls;
  /** after a change, read everything again */
  onChanged: () => void;
}) {
  const t = useT();
  const [picked, setPicked] = useState<string | 'new' | null>(null);
  const shown =
    picked === 'new' ? null : (p.providers.find((x) => x.id === picked) ?? p.providers[0] ?? null);
  const adding = picked === 'new';
  const free = p.domains.filter((d) => !p.providers.some((x) => x.domain_id === d.id));
  const [draft, setDraft] = useState<Draft>(() => draftOf(shown));
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  const [arming, setArming] = useState<string | null>(null);
  const [changingSecret, setChangingSecret] = useState(false);
  const [tested, setTested] = useState<Tested | null>(null);
  const file = useRef<HTMLInputElement>(null);

  // a fresh form for another provider, or the same one read again after a save
  const key = adding ? 'new' : `${shown?.id ?? ''}:${shown?.rev ?? ''}`;
  useEffect(() => {
    setDraft(draftOf(adding ? null : shown, free[0]?.id ?? ''));
    setChangingSecret(false);
    setError(null);
  }, [key]);
  useEffect(() => setTested(null), [adding ? 'new' : shown?.id]);

  // 测试登录 runs in a new window: ask until it finished or lapsed
  const pendingTest =
    tested && (!tested.result || tested.result.status === 'pending') ? tested.testId : null;
  useEffect(() => {
    if (!pendingTest) return;
    let live = true;
    const tick = setInterval(() => {
      void p.calls.testResult(pendingTest).then(
        (r) => live && setTested((x) => (x && x.testId === r.test_id ? { ...x, result: r } : x)),
        () => {},
      );
    }, POLL_MS);
    return () => {
      live = false;
      clearInterval(tick);
    };
  }, [pendingTest]);

  const run = (k: string, f: () => Promise<unknown>) => {
    setBusy(k);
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

  const copy = (k: string, text: string) =>
    void navigator.clipboard?.writeText(text).then(() => {
      setCopied(k);
      setTimeout(() => setCopied((c) => (c === k ? null : c)), 1500);
    });

  const set = (patch: Partial<Draft>) => setDraft((d) => ({ ...d, ...patch }));

  const status = (x: SsoProvider) =>
    x.enabled ? (
      <span className="cc-tag cc-tag-g adm-tag">{t('adm.sso.st.on')}</span>
    ) : !x.domain_verified ? (
      <span className="cc-tag cc-tag-o adm-tag">{t('adm.sso.st.unverified')}</span>
    ) : (
      <span className="cc-tag cc-tag-n adm-tag">{t('adm.sso.st.off')}</span>
    );

  const row = (x: SsoProvider) => {
    const on = !adding && x.id === shown?.id;
    return (
      <div
        key={x.id}
        className={`adm-sso-tr is-row${on ? ' is-on' : ''}`}
        onClick={() => setPicked(x.id)}
      >
        <span className="f13 w6 ell">{x.name}</span>
        <span className="f12 t2 mono">{t(`adm.sso.proto.${x.protocol}`)}</span>
        <span className="f12 mono ell">{x.domain}</span>
        {status(x)}
        <span className="f12 t3 ell">
          {x.last_login_at ? ago(t, x.last_login_at) : t('adm.sso.never')}
        </span>
        <div className="row g6" style={{ justifyContent: 'flex-end' }}>
          <button
            type="button"
            className="cc-btn cc-btn-sm cc-btn-sec"
            onClick={(e) => {
              e.stopPropagation();
              setPicked(x.id);
            }}
          >
            {t('adm.sso.settings')}
          </button>
          {x.enabled ? (
            <button
              type="button"
              className="cc-btn cc-btn-sm cc-btn-ghost"
              disabled={busy !== null}
              onClick={(e) => {
                e.stopPropagation();
                void run(`off:${x.id}`, () => p.calls.update(x.id, { enabled: false, rev: x.rev }));
              }}
            >
              {t('adm.sso.disable')}
            </button>
          ) : (
            <button
              type="button"
              className={`cc-btn cc-btn-sm ${arming === x.id ? 'cc-btn-danger-solid' : 'cc-btn-ghost'}`}
              disabled={busy !== null}
              onBlur={() => setArming((a) => (a === x.id ? null : a))}
              onClick={(e) => {
                e.stopPropagation();
                if (arming !== x.id) return setArming(x.id);
                setArming(null);
                void run(`rm:${x.id}`, async () => {
                  await p.calls.remove(x.id, x.rev);
                  setPicked(null);
                });
              }}
            >
              {t(arming === x.id ? 'adm.sso.remove_confirm' : 'adm.sso.remove')}
            </button>
          )}
        </div>
      </div>
    );
  };

  const input = (
    label: string,
    value: string,
    onChange: (v: string) => void,
    o: { hint?: string; placeholder?: string; mono?: boolean; right?: ReactNode } = {},
  ) => (
    <div className="cc-field" style={{ gap: 5 }}>
      <div className="cc-field-hd">{label}</div>
      <div className="row g6">
        <label className="cc-input cc-input-sm grow">
          <input
            className={o.mono ? 'mono' : undefined}
            value={value}
            placeholder={o.placeholder}
            aria-label={label}
            onChange={(e) => onChange(e.target.value)}
          />
        </label>
        {o.right}
      </div>
      {o.hint ? (
        <div className="f11 t3" style={{ marginTop: 4, lineHeight: 1.5 }}>
          {o.hint}
        </div>
      ) : null}
    </div>
  );

  const copyBtn = (k: string, text: string) => (
    <button type="button" className="cc-btn cc-btn-sm cc-btn-sec" onClick={() => copy(k, text)}>
      <CopyIcon width={12} height={12} strokeWidth={2.2} />
      {copied === k ? t('adm.sso.copied') : t('adm.sso.copy')}
    </button>
  );

  const fixed = (label: string, value: string, k: string, hint?: string) => (
    <div className="cc-field" style={{ gap: 5 }}>
      <div className="cc-field-hd">{label}</div>
      <div className="row g6">
        <div className="cc-input cc-input-sm grow">
          <span className="mono f12 ell" style={{ minWidth: 0 }}>
            {value}
          </span>
        </div>
        {copyBtn(k, value)}
      </div>
      {hint ? (
        <div className="f11 t3" style={{ marginTop: 4, lineHeight: 1.5 }}>
          {hint}
        </div>
      ) : null}
    </div>
  );

  const oidc = (x: SsoProvider | null) => (
    <>
      {input(t('adm.sso.issuer'), draft.issuer, (v) => set({ issuer: v }), {
        mono: true,
        placeholder: 'https://',
        hint: t('adm.sso.issuer.hint'),
      })}
      <div className="row g10">
        <div className="grow" style={{ minWidth: 0 }}>
          {input(t('adm.sso.client_id'), draft.clientId, (v) => set({ clientId: v }), {
            mono: true,
          })}
        </div>
        <div className="grow" style={{ minWidth: 0 }}>
          {x?.oidc_secret_saved && !changingSecret ? (
            <div className="cc-field" style={{ gap: 5 }}>
              <div className="cc-field-hd">{t('adm.sso.secret')}</div>
              <div className="row g6">
                <div className="cc-input cc-input-sm grow">
                  <span className="f12 ell">{t('adm.sso.secret.saved')}</span>
                </div>
                <button
                  type="button"
                  className="cc-btn cc-btn-sm cc-btn-sec"
                  onClick={() => setChangingSecret(true)}
                >
                  {t('adm.sso.secret.change')}
                </button>
              </div>
            </div>
          ) : (
            <div className="cc-field" style={{ gap: 5 }}>
              <div className="cc-field-hd">{t('adm.sso.secret')}</div>
              <label className="cc-input cc-input-sm">
                <input
                  type="password"
                  autoComplete="off"
                  value={draft.secret ?? ''}
                  aria-label={t('adm.sso.secret')}
                  onChange={(e) => set({ secret: e.target.value || null })}
                />
              </label>
            </div>
          )}
        </div>
      </div>
      {x ? fixed(t('adm.sso.callback'), x.callback_url, 'cb', t('adm.sso.callback.hint')) : null}
    </>
  );

  const saml = (x: SsoProvider | null) => {
    const uploaded =
      draft.metadataXml !== undefined ? draft.metadataXml !== null : !!x?.saml_metadata_uploaded;
    return (
      <>
        {uploaded ? (
          <div className="cc-field" style={{ gap: 5 }}>
            <div className="cc-field-hd">{t('adm.sso.metadata')}</div>
            <div className="row g6">
              <div className="cc-input cc-input-sm grow">
                <span className="f12 ell">{t('adm.sso.metadata.uploaded')}</span>
              </div>
              <button
                type="button"
                className="cc-btn cc-btn-sm cc-btn-sec"
                onClick={() => set({ metadataXml: null })}
              >
                {t('adm.sso.metadata.clear')}
              </button>
            </div>
          </div>
        ) : (
          input(t('adm.sso.metadata'), draft.metadataUrl, (v) => set({ metadataUrl: v }), {
            mono: true,
            placeholder: 'https://',
          })
        )}
        <div className="f11 t3" style={{ marginTop: -6, lineHeight: 1.5 }}>
          {t('adm.sso.metadata.hint')}{' '}
          <button
            type="button"
            className="lnk f11 w6 adm-lnk"
            onClick={() => file.current?.click()}
          >
            {t('adm.sso.metadata.upload')}
          </button>
          <input
            ref={file}
            type="file"
            accept=".xml,application/xml,text/xml"
            hidden
            onChange={(e) => {
              const f = e.target.files?.[0];
              e.target.value = '';
              if (f) void f.text().then((xml) => set({ metadataXml: xml }));
            }}
          />
        </div>
        {x ? (
          <div className="col adm-sso-box" style={{ gap: 6 }}>
            <div className="row g8">
              <span className="f12 w6 grow">{t('adm.sso.fill')}</span>
              <a className="lnk f11 w6 adm-lnk" href={x.metadata_url} download>
                <DownloadIcon width={11} height={11} strokeWidth={2.2} />
                {t('adm.sso.fill.download')}
              </a>
            </div>
            {[
              ['entity', t('adm.sso.entity_id'), x.entity_id],
              ['acs', t('adm.sso.acs'), x.acs_url],
            ].map(([k, label, value]) => (
              <div key={k} className="col" style={{ gap: 3 }}>
                <span className="f11 t3">{label}</span>
                <div className="row g6">
                  <span className="mono f12 ell grow" style={{ minWidth: 0 }}>
                    {value}
                  </span>
                  <button
                    type="button"
                    className="lnk f11 adm-lnk"
                    onClick={() => copy(k!, value!)}
                  >
                    <CopyIcon width={11} height={11} strokeWidth={2.2} />
                    {copied === k ? t('adm.sso.copied') : t('adm.sso.copy')}
                  </button>
                </div>
              </div>
            ))}
          </div>
        ) : null}
      </>
    );
  };

  const roleOptions = p.roles
    .filter((r) => !r.is_owner)
    .map((r) => [r.id, r.name ?? t(`ik.role.${r.key}`)] as const);
  const member = p.roles.find((r) => r.is_builtin && r.key === 'member');
  const unitOptions = [
    ['', t('adm.dom.unit.none')] as const,
    ...p.units.map((u) => [u.id, u.name] as const),
  ];

  const joinFields = () => {
    const roleId = draft.roleId ?? member?.id ?? '';
    const unitId = draft.unitId ?? '';
    return (
      <div className="row g10">
        <div className="cc-field grow" style={{ gap: 5, minWidth: 0 }}>
          <div className="cc-field-hd">{t('adm.sso.role')}</div>
          <Pick
            value={roleId}
            label={t('adm.sso.role')}
            options={roleOptions}
            face={
              <>
                <span className="cc-sel-val">
                  {roleOptions.find(([k]) => k === roleId)?.[1] ?? ''}
                </span>
                {roleId === member?.id ? (
                  <span className="cc-sel-sub">{t('adm.dom.role.default')}</span>
                ) : null}
              </>
            }
            onChange={(v) => set({ roleId: v === member?.id ? null : v })}
          />
        </div>
        <div className="cc-field grow" style={{ gap: 5, minWidth: 0 }}>
          <div className="cc-field-hd">{t('adm.sso.unit')}</div>
          <Pick
            value={unitId}
            label={t('adm.sso.unit')}
            options={unitOptions}
            face={
              <>
                <span className="cc-sel-val">
                  {unitOptions.find(([k]) => k === unitId)?.[1] ?? ''}
                </span>
                {unitId ? null : <span className="cc-sel-sub">{t('adm.dom.unit.later')}</span>}
              </>
            }
            onChange={(v) => set({ unitId: v || null })}
          />
        </div>
      </div>
    );
  };

  const card = (x: SsoProvider | null) => {
    const conn = x ? connectionOf(x, draft) : {};
    const connKey = JSON.stringify(conn);
    const changes = x ? changesOf(x, draft) : {};
    const dirty = Object.keys(changes).length > 0;
    const connDirty = Object.keys(conn).length > 0;
    const passed =
      tested?.result?.status === 'passed' && tested.connection === connKey ? tested : null;
    const verified = !!x?.domain_verified;
    const domain = x?.domain ?? p.domains.find((d) => d.id === draft.domainId)?.domain ?? '';

    const save = () => {
      if (!x) {
        const name = draft.name.trim();
        if (!name || !draft.domainId) return;
        return void run('save', async () => {
          const created = await p.calls.add({
            name,
            protocol: draft.protocol,
            domain_id: draft.domainId,
          });
          const rest = changesOf(created, {
            ...draft,
            protocol: created.protocol,
            name: created.name,
          });
          if (Object.keys(rest).length)
            await p.calls.update(created.id, { ...rest, rev: created.rev });
          setPicked(created.id);
        });
      }
      void run('save', () =>
        p.calls.update(x.id, {
          ...changes,
          ...(passed ? { test_id: passed.testId } : {}),
          rev: x.rev,
        }),
      );
    };
    const toggle = () =>
      x &&
      void run('switch', () =>
        p.calls.update(x.id, {
          enabled: !x.enabled,
          ...(!x.enabled && passed && !connDirty ? { test_id: passed.testId } : {}),
          rev: x.rev,
        }),
      );
    const test = () =>
      x &&
      void run('test', async () => {
        // the window opens on the click, before the address is known, so it is not blocked
        const w = window.open('about:blank', '_blank');
        try {
          const s = await p.calls.test(x.id, conn);
          setTested({ testId: s.test_id, connection: connKey, result: null });
          if (w) w.location.href = s.url;
          else window.open(s.url, '_blank');
        } catch (e) {
          w?.close();
          throw e;
        }
      });

    const note = () => {
      if (!x) return null;
      if (!verified)
        return (
          <div className="row g8 adm-callout is-warn">
            <WarnIcon width={14} height={14} strokeWidth={2.2} className="adm-callout-ic" />
            <div className="f11 t2 grow" style={{ lineHeight: 1.55 }}>
              {t('adm.sso.note.unverified')}
            </div>
          </div>
        );
      const r = tested?.result;
      if (tested && (!r || r.status === 'pending'))
        return (
          <div className="row g8 adm-callout">
            <span className="cc-spinner cc-spinner-sm adm-callout-ic" />
            <div className="f11 t2 grow" style={{ lineHeight: 1.55 }}>
              {t('adm.sso.note.testing')}
            </div>
          </div>
        );
      if (r?.status === 'failed')
        return (
          <div className="row g8 adm-callout is-deny">
            <WarnIcon width={14} height={14} strokeWidth={2.2} className="adm-callout-ic" />
            <div className="f11 t2 grow" style={{ lineHeight: 1.55 }}>
              {t('adm.sso.note.failed', {
                reason: t(
                  `error.${r.error ?? 'sso.answer_invalid'}`,
                  r.email ? { email: r.email } : {},
                ),
              })}
            </div>
          </div>
        );
      const at = passed?.result?.finished_at ?? (!connDirty ? x.tested_at : null);
      const who = passed?.result?.email ?? x.tested_email;
      if (at)
        return (
          <div className="row g8 adm-callout is-ok">
            <CheckIcon width={14} height={14} strokeWidth={2.4} className="adm-callout-ic" />
            <div className="f11 t2 grow" style={{ lineHeight: 1.55 }}>
              {t('adm.sso.note.passed', { when: ago(t, at), email: who ?? '' })}
            </div>
          </div>
        );
      if (x.enabled && connDirty)
        return (
          <div className="row g8 adm-callout is-warn">
            <WarnIcon width={14} height={14} strokeWidth={2.2} className="adm-callout-ic" />
            <div className="f11 t2 grow" style={{ lineHeight: 1.55 }}>
              {t('adm.sso.note.retest')}
            </div>
          </div>
        );
      return (
        <div className="row g8 adm-callout is-plain">
          <WarnIcon width={14} height={14} strokeWidth={2.2} className="adm-callout-ic" />
          <div className="f11 t2 grow" style={{ lineHeight: 1.55 }}>
            {t('adm.sso.note.untested')}
          </div>
        </div>
      );
    };

    return (
      <>
        <div className="row g10">
          <div className="col grow" style={{ minWidth: 0 }}>
            <span className="f16 w7 ell">{x ? x.name : t('adm.sso.new')}</span>
            {domain ? (
              <span className="f11 t3" style={{ marginTop: 3 }}>
                <span className="mono">{t(`adm.sso.proto.${draft.protocol}`)}</span> ·{' '}
                <span className="mono">{domain}</span>
              </span>
            ) : null}
          </div>
          {x ? (
            <button
              type="button"
              role="switch"
              aria-checked={x.enabled}
              aria-label={t('adm.sso.switch')}
              className="cc-switch"
              disabled={busy !== null || (!x.enabled && !verified)}
              onClick={toggle}
            />
          ) : null}
        </div>
        <ScrollArea style={{ flex: 1, minHeight: 0 }}>
          <div className="col" style={{ gap: 12 }}>
            {!x ? (
              <div className="row g10">
                <div className="grow" style={{ minWidth: 0 }}>
                  {input(t('adm.sso.name'), draft.name, (v) => set({ name: v }), {
                    placeholder: t('adm.sso.name.placeholder'),
                  })}
                </div>
                <div className="cc-field grow" style={{ gap: 5, minWidth: 0 }}>
                  <div className="cc-field-hd">{t('adm.sso.domain')}</div>
                  <Pick
                    value={draft.domainId}
                    label={t('adm.sso.domain')}
                    options={free.map((d) => [d.id, d.domain] as const)}
                    face={
                      <span className="cc-sel-val mono">
                        {free.find((d) => d.id === draft.domainId)?.domain ??
                          t('adm.sso.domain.none')}
                      </span>
                    }
                    onChange={(v) => set({ domainId: v })}
                  />
                </div>
              </div>
            ) : null}
            <div className="cc-field" style={{ gap: 5 }}>
              <div className="cc-field-hd">{t('adm.sso.protocol')}</div>
              <div style={{ width: 'max-content' }}>
                <Seg
                  size="sm"
                  value={draft.protocol}
                  items={[
                    { key: 'oidc', label: t('adm.sso.proto.oidc') },
                    { key: 'saml', label: t('adm.sso.proto.saml') },
                  ]}
                  onChange={(v) => set({ protocol: v })}
                />
              </div>
            </div>
            {draft.protocol === 'oidc' ? oidc(x) : saml(x)}
            <div className="cc-field" style={{ gap: 5 }}>
              <div className="cc-field-hd">{t('adm.sso.require')}</div>
              <div style={{ width: 'max-content' }}>
                <Seg
                  size="sm"
                  value={draft.enforced ? 'sso' : 'both'}
                  items={[
                    { key: 'both', label: t('adm.sso.require.both') },
                    { key: 'sso', label: t('adm.sso.require.sso') },
                  ]}
                  onChange={(v) => set({ enforced: v === 'sso' })}
                />
              </div>
              {draft.enforced ? (
                <div className="f11 t3" style={{ marginTop: 4, lineHeight: 1.5 }}>
                  {t('adm.sso.require.owner')}
                </div>
              ) : null}
            </div>
            <div className="row g10" style={{ paddingTop: 2 }}>
              <div className="col grow">
                <span className="f12 w6">{t('adm.sso.join')}</span>
                <span className="f11 t3" style={{ marginTop: 2 }}>
                  {t('adm.sso.join.sub')}
                </span>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={draft.autoJoin}
                aria-label={t('adm.sso.join')}
                className="cc-switch"
                onClick={() => set({ autoJoin: !draft.autoJoin })}
              />
            </div>
            {draft.autoJoin ? joinFields() : null}
          </div>
        </ScrollArea>
        {note()}
        {error ? <div className="f12 adm-ink-red">{error}</div> : null}
        <div className="row g8" style={{ justifyContent: 'flex-end' }}>
          {adding ? (
            <button
              type="button"
              className="cc-btn cc-btn-sm cc-btn-ghost"
              onClick={() => setPicked(null)}
            >
              {t('adm.sso.cancel')}
            </button>
          ) : null}
          {x ? (
            <button
              type="button"
              className="cc-btn cc-btn-sm cc-btn-sec"
              disabled={busy !== null || !verified}
              onClick={test}
            >
              {t('adm.sso.test')}
            </button>
          ) : null}
          <button
            type="button"
            className="cc-btn cc-btn-sm cc-btn-pri"
            disabled={busy !== null || (x ? !dirty : !draft.name.trim() || !draft.domainId)}
            onClick={save}
          >
            {busy === 'save' ? t('adm.sso.saving') : t('adm.sso.save')}
          </button>
        </div>
      </>
    );
  };

  const unverified = p.providers.filter((x) => !x.domain_verified);

  return (
    <>
      <div className="row g10">
        <div className="col grow">
          <span className="f20 w7">{t('adm.nav.sso')}</span>
          <div className="f12 t3" style={{ marginTop: 2 }}>
            {t('adm.sso.sub')}
          </div>
        </div>
      </div>
      <div className="adm-grid adm-sso-grid">
        <div className="adm-card" style={{ gap: 10 }}>
          <div className="row g8">
            <div className="col grow">
              <span className="f14 w7">{t('adm.sso.list')}</span>
              <span className="f11 t3" style={{ marginTop: 2 }}>
                {t('adm.sso.list.sub')}
              </span>
            </div>
            <button
              type="button"
              className="cc-btn cc-btn-sm cc-btn-pri"
              disabled={free.length === 0}
              title={free.length === 0 ? t('adm.sso.add.no_domain') : undefined}
              onClick={() => setPicked('new')}
            >
              <PlusIcon width={13} height={13} strokeWidth={2.4} />
              {t('adm.sso.add')}
            </button>
          </div>
          <div className="col" style={{ flex: 1, minHeight: 0 }}>
            <div className="adm-sso-tr is-head f11 t3 w6">
              <span>{t('adm.sso.col.name')}</span>
              <span>{t('adm.sso.col.protocol')}</span>
              <span>{t('adm.sso.col.domain')}</span>
              <span>{t('adm.sso.col.status')}</span>
              <span>{t('adm.sso.col.last')}</span>
              <span style={{ textAlign: 'right' }}>{t('adm.sso.col.ops')}</span>
            </div>
            <ScrollArea style={{ flex: 1, minHeight: 0 }}>
              {p.providers.length ? (
                p.providers.map(row)
              ) : (
                <div className="f12 t3" style={{ padding: '18px 8px', lineHeight: 1.6 }}>
                  {t(p.domains.length ? 'adm.sso.empty' : 'adm.sso.empty.no_domain')}
                </div>
              )}
            </ScrollArea>
          </div>
          {unverified.map((x) => (
            <div key={x.id} className="row g8 adm-callout is-warn">
              <WarnIcon width={14} height={14} strokeWidth={2.2} className="adm-callout-ic" />
              <div className="f12 t2" style={{ lineHeight: 1.55 }}>
                <b>{x.name}</b>
                {t('adm.sso.unverified.a')}
                <b className="mono">{x.domain}</b>
                {t('adm.sso.unverified.b')}
              </div>
            </div>
          ))}
          <div className="row g8 adm-callout is-plain">
            <LockIcon width={14} height={14} strokeWidth={2.2} className="adm-callout-ic" />
            <div className="f11 t2" style={{ lineHeight: 1.55 }}>
              {t('adm.sso.off_note')}
            </div>
          </div>
        </div>
        <div className="adm-card is-wide">
          {adding || shown ? (
            card(adding ? null : shown)
          ) : (
            <div className="f12 t3">{t('adm.sso.pick')}</div>
          )}
        </div>
      </div>
    </>
  );
}
