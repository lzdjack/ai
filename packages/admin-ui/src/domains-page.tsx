// /admin 域名验证 (designs PC-企业管理后台-域名验证, -域名自动加入, -域名自动加入-待同意; docs/06 §10.1
// workspace_domains): the workspace claims its mail domains. On the left, add one and see each one's
// state, whether 同域同事自动加入 is on, with 设置 / 验证 / 重新验证 / 删除; on the right, for the
// domain picked: a verified one's auto-join settings (on / off, direct or after an admin agrees, the
// role and department newcomers get) with who joined lately or the requests waiting; otherwise the
// TXT record to add at the DNS provider.
import {
  normalizeDomain,
  type AddDomainRequest,
  type ApprovedAll,
  type DomainJoinList,
  type DomainJoinRow,
  type OrgUnitRow,
  type RoleRow,
  type UpdateDomainJoinRequest,
  type WorkspaceDomain,
} from '@cloudcraft/core-protocol';
import {
  Avatar,
  CopyIcon,
  GlobeIcon,
  Pick,
  PlusIcon,
  RefreshIcon,
  ScrollArea,
  Seg,
  WarnIcon,
  useT,
} from '@cloudcraft/ui-kit';
import { useEffect, useState } from 'react';

export interface DomainCalls {
  add(r: AddDomainRequest): Promise<WorkspaceDomain>;
  verify(id: string): Promise<WorkspaceDomain>;
  remove(id: string, rev: number): Promise<unknown>;
  update(id: string, r: UpdateDomainJoinRequest): Promise<WorkspaceDomain>;
  joins(id: string, status: 'joined' | 'pending', cursor?: string): Promise<DomainJoinList>;
  decide(joinId: string, approve: boolean): Promise<unknown>;
  approveAll(id: string): Promise<ApprovedAll>;
}

const TAG: Record<WorkspaceDomain['status'], string> = {
  verified: 'cc-tag-g',
  pending: 'cc-tag-o',
  failed: 'cc-tag-r',
};

const hm = (d: Date) =>
  `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;

/** 今天 09:12 · 昨天 17:40 · 12 月 5 日; asked: 今天 09:12 申请 · 12 月 5 日申请 */
export function ago(t: ReturnType<typeof useT>, iso: string, asked = false) {
  const d = new Date(iso);
  const days = Math.round(
    (new Date().setHours(0, 0, 0, 0) - new Date(d).setHours(0, 0, 0, 0)) / 86_400_000,
  );
  const k = asked ? '_ask' : '';
  if (days === 0) return t(`adm.dom.today${k}`, { time: hm(d) });
  if (days === 1) return t(`adm.dom.yesterday${k}`, { time: hm(d) });
  return t(`adm.dom.day${k}`, { month: d.getMonth() + 1, day: d.getDate() });
}

const roleName = (t: ReturnType<typeof useT>, r: { key: string; name: string | null }) =>
  r.name ?? t(`ik.role.${r.key}`);

/** the list on the right: the latest who joined (all of them once asked), or every request waiting */
function useJoins(
  calls: DomainCalls,
  d: WorkspaceDomain | null,
  status: 'joined' | 'pending',
  stamp: unknown,
) {
  const [rows, setRows] = useState<DomainJoinRow[]>([]);
  const [next, setNext] = useState<string | null>(null);
  const id = d?.status === 'verified' ? d.id : null;
  useEffect(() => {
    if (!id) return setRows([]);
    let live = true;
    void calls.joins(id, status).then(
      (r) => {
        if (!live) return;
        setRows(r.items);
        setNext(r.next_cursor);
      },
      () => live && setRows([]),
    );
    return () => {
      live = false;
    };
  }, [calls, id, status, stamp]);
  const more = () =>
    id && next
      ? calls.joins(id, status, next).then((r) => {
          setRows((x) => [...x, ...r.items]);
          setNext(r.next_cursor);
        })
      : Promise.resolve();
  return { rows, more, hasMore: next !== null };
}

export function AdminDomainsPage(p: {
  domains: WorkspaceDomain[];
  /** false without a mail service: nobody can prove an address, so auto-join stays off */
  autoJoinAvailable: boolean;
  roles: RoleRow[];
  units: OrgUnitRow[];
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
  /** 全部 N 人: the whole list instead of the latest three */
  const [all, setAll] = useState(false);

  const shown =
    p.domains.find((d) => d.id === picked) ??
    p.domains.find((d) => d.status !== 'verified') ??
    p.domains[0] ??
    null;
  /** the requests show while the domain asks for approval, and while any still wait */
  const asking = !!shown && (shown.join_mode === 'approve' || shown.pending_count > 0);
  const joined = useJoins(p.calls, shown, 'joined', p.domains);
  const pending = useJoins(p.calls, shown, 'pending', p.domains);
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

  const pick = (id: string) => {
    setPicked(id);
    setAll(false);
  };

  const autoCell = (d: WorkspaceDomain) => {
    if (d.auto_join_paused)
      return <span className="cc-tag cc-tag-o adm-tag">{t('adm.dom.auto.paused')}</span>;
    if (d.status !== 'verified') return <span className="f12 t3">{t('adm.dom.auto.later')}</span>;
    return d.auto_join ? (
      <span className="cc-tag cc-tag-b adm-tag">{t('adm.dom.auto.on')}</span>
    ) : (
      <span className="f12 t3">{t('adm.dom.auto.off')}</span>
    );
  };

  const row = (d: WorkspaceDomain) => {
    const on = d.id === shown?.id;
    const verified = d.status === 'verified';
    const label = verified
      ? t('adm.dom.settings')
      : d.status === 'pending'
        ? t('adm.dom.verify')
        : t('adm.dom.reverify');
    return (
      <div
        key={d.id}
        className={`adm-dom-tr is-row${on ? ' is-on' : ''}`}
        onClick={() => pick(d.id)}
      >
        <span className="mono f13 w6 ell">{d.domain}</span>
        <span className={`cc-tag ${TAG[d.status]} adm-tag`}>{t(`adm.dom.st.${d.status}`)}</span>
        <span>{autoCell(d)}</span>
        <span className="f12 t3">{d.checked_at ? ago(t, d.checked_at) : t('adm.dom.never')}</span>
        <div className="row g6" style={{ justifyContent: 'flex-end' }}>
          <button
            type="button"
            className={`cc-btn cc-btn-sm ${d.status === 'pending' ? 'cc-btn-pri' : 'cc-btn-sec'}`}
            disabled={busy !== null}
            onClick={(e) => {
              e.stopPropagation();
              pick(d.id);
              if (!verified) void run(d.id, () => p.calls.verify(d.id));
            }}
          >
            {busy === d.id ? t('adm.dom.checking') : label}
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

  const how = (d: WorkspaceDomain) => (
    <>
      <div className="col">
        <span className="f16 w7">{t('adm.dom.how')}</span>
        <span className="f11 t3 mono" style={{ marginTop: 3 }}>
          {d.domain}
        </span>
      </div>
      <div className="row g10" style={{ alignItems: 'flex-start' }}>
        {step(1)}
        <div className="col grow" style={{ gap: 10, minWidth: 0 }}>
          <span className="f13 w6">{t('adm.dom.step1')}</span>
          {field('host', t('adm.dom.host'), d.record_host)}
          {field('value', t('adm.dom.value'), d.record_value)}
          <span className="f11 t3" style={{ lineHeight: 1.55 }}>
            {t('adm.dom.full_host')} <span className="mono">{`${d.record_host}.${d.domain}`}</span>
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
  );

  const person = (r: DomainJoinRow) => (
    <div key={r.id} className="row g10 adm-dj-person">
      <Avatar name={r.display_name} label={r.display_name.slice(0, 1)} size={26} fontSize={10.5} />
      <div className="col grow" style={{ minWidth: 0 }}>
        <span className="f12 w6">{r.display_name}</span>
        <span className="f11 t3 mono ell">{r.email}</span>
      </div>
      <span className="f11 t3" style={{ whiteSpace: 'nowrap' }}>
        {ago(t, r.decided_at ?? r.created_at)}
      </span>
    </div>
  );

  const ask = (r: DomainJoinRow) => (
    <div key={r.id} className="row g10 adm-dj-person is-ask">
      <Avatar name={r.display_name} label={r.display_name.slice(0, 1)} size={26} fontSize={10.5} />
      <div className="col grow" style={{ minWidth: 0 }}>
        <span className="f12 w6">
          {r.display_name}
          <span className="f11 t3 adm-dj-when">{ago(t, r.created_at, true)}</span>
        </span>
        <span className="f11 t3 mono ell">{r.email}</span>
      </div>
      <button
        type="button"
        className="cc-btn cc-btn-sm cc-btn-ghost"
        disabled={busy !== null}
        onClick={() => void run(`no:${r.id}`, () => p.calls.decide(r.id, false))}
      >
        {t('adm.dom.reject')}
      </button>
      <button
        type="button"
        className="cc-btn cc-btn-sm cc-btn-pri"
        disabled={busy !== null}
        onClick={() => void run(`ok:${r.id}`, () => p.calls.decide(r.id, true))}
      >
        {t('adm.dom.approve')}
      </button>
    </div>
  );

  const roleOptions = p.roles
    .filter((r) => !r.is_owner)
    .map((r) => [r.id, roleName(t, r)] as const);
  const member = p.roles.find((r) => r.is_builtin && r.key === 'member');
  const unitOptions = [
    ['', t('adm.dom.unit.none')] as const,
    ...p.units.map((u) => [u.id, u.name] as const),
  ];

  const settings = (d: WorkspaceDomain) => {
    const set = (r: Omit<UpdateDomainJoinRequest, 'rev'>) =>
      void run('set', () => p.calls.update(d.id, { ...r, rev: d.rev }));
    const roleId = d.join_role_id ?? member?.id ?? '';
    const unitId = d.join_org_unit_id ?? '';
    const latest = all ? joined.rows : joined.rows.slice(0, 3);
    return (
      <>
        <div className="row g10">
          <div className="col grow">
            <span className="f16 w7">{t('adm.dom.auto.title')}</span>
            <span className="f11 t3 mono" style={{ marginTop: 3 }}>
              {d.domain}
            </span>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={d.auto_join}
            aria-label={t('adm.dom.auto.title')}
            className="cc-switch"
            disabled={busy !== null || (!d.auto_join && !p.autoJoinAvailable)}
            onClick={() => set({ auto_join: !d.auto_join })}
          />
        </div>
        <div className="f12 t2" style={{ lineHeight: 1.6 }}>
          {t(d.join_mode === 'approve' ? 'adm.dom.auto.desc_approve' : 'adm.dom.auto.desc_direct', {
            domain: `@${d.domain}`,
          })}
        </div>
        <div className="cc-field" style={{ gap: 5 }}>
          <div className="cc-field-hd">{t('adm.dom.mode')}</div>
          <div style={{ width: 'max-content' }}>
            <Seg
              size="sm"
              value={d.join_mode}
              items={[
                { key: 'direct', label: t('adm.dom.mode.direct') },
                { key: 'approve', label: t('adm.dom.mode.approve') },
              ]}
              onChange={(m) => m !== d.join_mode && set({ join_mode: m })}
            />
          </div>
        </div>
        <div className="row g10">
          <div className="cc-field grow" style={{ gap: 5 }}>
            <div className="cc-field-hd">{t('adm.dom.role')}</div>
            <Pick
              value={roleId}
              label={t('adm.dom.role')}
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
              onChange={(v) => set({ join_role_id: v === member?.id ? null : v })}
            />
          </div>
          <div className="cc-field grow" style={{ gap: 5 }}>
            <div className="cc-field-hd">{t('adm.dom.unit')}</div>
            <Pick
              value={unitId}
              label={t('adm.dom.unit')}
              options={unitOptions}
              face={
                <>
                  <span className="cc-sel-val">
                    {unitOptions.find(([k]) => k === unitId)?.[1] ?? ''}
                  </span>
                  {unitId ? null : <span className="cc-sel-sub">{t('adm.dom.unit.later')}</span>}
                </>
              }
              onChange={(v) => set({ join_org_unit_id: v || null })}
            />
          </div>
        </div>
        {asking ? (
          <div className="col" style={{ gap: 2, minHeight: 0 }}>
            <div className="row">
              <span className="f12 w7 grow">
                {t('adm.dom.waiting')}
                {d.pending_count ? (
                  <span className="cc-tag cc-tag-o adm-dj-count">{d.pending_count}</span>
                ) : null}
              </span>
              {pending.rows.length ? (
                <button
                  type="button"
                  className="lnk f11 w6 adm-lnk"
                  disabled={busy !== null}
                  onClick={() => void run('all', () => p.calls.approveAll(d.id))}
                >
                  {t('adm.dom.approve_all')}
                </button>
              ) : null}
            </div>
            <ScrollArea style={{ maxHeight: 190 }}>
              {pending.rows.length ? (
                pending.rows.map(ask)
              ) : (
                <div className="f12 t3 adm-dj-empty">{t('adm.dom.waiting.none')}</div>
              )}
            </ScrollArea>
            <div className="f11 t3" style={{ marginTop: 6, lineHeight: 1.55 }}>
              {t('adm.dom.waiting.foot')}
            </div>
          </div>
        ) : (
          <div className="col" style={{ gap: 2, minHeight: 0 }}>
            <div className="row">
              <span className="f12 w7 grow">{t('adm.dom.recent')}</span>
              {d.joined_count > 3 && !all ? (
                <button type="button" className="lnk f11 w6 adm-lnk" onClick={() => setAll(true)}>
                  {t('adm.dom.recent.all', { n: d.joined_count })}
                </button>
              ) : null}
            </div>
            <ScrollArea style={{ maxHeight: all ? 240 : undefined }}>
              {latest.length ? (
                latest.map(person)
              ) : (
                <div className="f12 t3 adm-dj-empty">{t('adm.dom.recent.none')}</div>
              )}
              {all && joined.hasMore ? (
                <button
                  type="button"
                  className="lnk f11 w6 adm-lnk adm-dj-more"
                  onClick={() => void joined.more()}
                >
                  {t('adm.dom.recent.more')}
                </button>
              ) : null}
            </ScrollArea>
          </div>
        )}
        <span className="grow" />
        <div className="row g8 adm-dj-note">
          <RefreshIcon
            width={14}
            height={14}
            strokeWidth={2.2}
            className="t3"
            style={{ flex: 'none' }}
          />
          <div className="f11 t2" style={{ lineHeight: 1.55 }}>
            {d.checked_at
              ? t('adm.dom.recheck', { when: ago(t, d.checked_at) })
              : t('adm.dom.recheck.never')}
          </div>
        </div>
        <div className="f11 t3" style={{ lineHeight: 1.6 }}>
          {t('adm.dom.auto.mail')}
        </div>
      </>
    );
  };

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
              <span>{t('adm.dom.col.auto')}</span>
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
                    : d.auto_join_paused
                      ? 'adm.dom.err.paused'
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
        <div className="adm-card" style={{ gap: 13 }}>
          {shown ? (
            shown.status === 'verified' ? (
              settings(shown)
            ) : (
              how(shown)
            )
          ) : (
            <div className="f12 t3">{t('adm.dom.pick')}</div>
          )}
        </div>
      </div>
    </>
  );
}
