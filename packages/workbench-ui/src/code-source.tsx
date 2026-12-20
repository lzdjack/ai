// 设置 → 项目 → 代码来源 (M2u-1/2; design PC-设置-项目-代码来源-通用Git / -接入服务, docs/06 §12.5): per
// repository, where Bot fetches the code and where a reviewed fix is merged — any Git address the core
// reaches itself with a token (it merges and pushes back), or a service the workspace connected, whose
// code slots do what it fills and the core's own Git the rest.
import { KERNEL_GIT } from '@cloudcraft/core-protocol';
import type {
  CodeService,
  CodeSourceCheck,
  ConnectorRow,
  RemoteBranch,
  RepoRow,
  RepoUsage,
} from '@cloudcraft/core-protocol';
import { CheckIcon, ChevronDownIcon, GitIcon, LockIcon, WarnIcon, useT } from '@cloudcraft/ui-kit';
import { useEffect, useState } from 'react';
import { Drawer } from './onboarding-drawers.tsx';
import { errText } from './onboarding-parts.tsx';
import type { SettingsCalls } from './release-config.tsx';

type Kind = 'git' | 'service';

/** what the drawer shows for the slots a service may fill: the row, and the slots that make it the service's */
const CAN = [
  ['bot', ['code.git_access@1']],
  ['read', ['code.list_branches@1', 'code.branch_head@1', 'code.is_ancestor@1']],
  ['open', ['code.open_mr@1']],
  ['merge', ['code.merge@1']],
] as const;

interface Bound {
  kind: Kind;
  url: string;
  module: string;
  remote: string;
}

function boundOf(repo: RepoRow | undefined, conns: ConnectorRow[]): Bound {
  const c = conns.find((x) => x.id === repo?.connector_id);
  const cfg = (c?.plugin_id === KERNEL_GIT ? c.config : {}) as {
    url?: string;
    service?: { module_id: string; repo: string } | null;
  };
  return cfg.service
    ? { kind: 'service', url: '', module: cfg.service.module_id, remote: cfg.service.repo }
    : { kind: 'git', url: cfg.url ?? repo?.clone_url ?? '', module: '', remote: '' };
}

export function CodeSourceDrawer(p: {
  calls: SettingsCalls;
  projectName: string;
  repos: RepoRow[];
  connectors: ConnectorRow[];
  onClose: () => void;
  onSaved: (repo: RepoRow) => void;
  /** 移出这个仓库 went through: the delete's event id is for the 5-second undo */
  onRemoved: (repo: RepoRow, eventId: string) => void;
  onMarket?: () => void;
}) {
  const t = useT();
  const [repoId, setRepoId] = useState(p.repos[0]?.id ?? '');
  const repo = p.repos.find((r) => r.id === repoId);
  const conn = p.connectors.find((c) => c.id === repo?.connector_id);
  const ownGit = conn?.plugin_id === KERNEL_GIT;
  const [form, setForm] = useState<Bound>(() => boundOf(repo, p.connectors));
  /** null: keep the token there is */
  const [token, setToken] = useState<string | null>(null);
  const [branch, setBranch] = useState('');
  const [branches, setBranches] = useState<RemoteBranch[]>([]);
  const [services, setServices] = useState<CodeService[] | null>(null);
  const [check, setCheck] = useState<CodeSourceCheck | 'running' | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** 409 repo.in_use: the tickets still changing this repository */
  const [inUse, setInUse] = useState<number[] | null>(null);
  const set = (x: Partial<Bound>) => setForm((f) => ({ ...f, ...x }));

  useEffect(() => {
    p.calls.codeServices().then(setServices, () => setServices([]));
  }, [p.calls]);
  const tryNow = (id: string) => {
    setCheck('running');
    p.calls.checkCodeSource(id).then(setCheck, (e: unknown) => {
      setCheck(null);
      setError(errText(e));
    });
  };
  useEffect(() => {
    const r = p.repos.find((x) => x.id === repoId);
    setForm(boundOf(r, p.connectors));
    setToken(null);
    setError(null);
    setInUse(null);
    setBranch(r?.settings?.default_branch ?? '');
    setBranches([]);
    setCheck(null);
    if (!r?.connector_id) return;
    tryNow(r.id);
    p.calls.branches(r.id).then(setBranches, () => setBranches([]));
    // only on changing the repository
  }, [repoId]);

  const was = boundOf(repo, p.connectors);
  const svc = services?.find((s) => s.module_id === form.module);
  const autoBranch = !repo?.manual_overrides.includes('default_branch');
  const needToken = form.kind === 'git' && !(ownGit && was.kind === 'git' && conn?.credential_hint);
  const ready =
    !!repo &&
    (form.kind === 'git'
      ? /^https?:\/\/\S+$/.test(form.url.trim()) && (!needToken || token !== null)
      : !!form.module && !!form.remote.trim());

  // the same as step 2's ×: out of the list at once, 撤销 on the project page
  const remove = async (r: RepoRow) => {
    setBusy(true);
    setError(null);
    setInUse(null);
    try {
      const res = await p.calls.deleteRepo(r.id);
      p.onRemoved(r, res.event_id);
    } catch (e) {
      const err = e as { code?: string; data?: RepoUsage };
      if (err.code === 'repo.in_use' && err.data?.tickets) setInUse(err.data.tickets);
      else setError(errText(e));
      setBusy(false);
    }
  };
  const save = async () => {
    if (!repo || !ready) return;
    setBusy(true);
    setError(null);
    try {
      let row = await p.calls.setCodeSource(
        repo.id,
        form.kind === 'git'
          ? { kind: 'git', url: form.url.trim(), ...(token !== null ? { token } : {}) }
          : { kind: 'service', module_id: form.module, repo: form.remote.trim() },
      );
      if (form.kind === 'git' && row.clone_url && row.clone_url !== form.url.trim()) {
        set({ url: row.clone_url });
      }
      if (form.kind === 'git' && branch && branch !== row.settings?.default_branch)
        row = await p.calls.updateRepo(row.id, {
          settings: { default_branch: branch },
          rev: row.rev,
        });
      p.onSaved(row);
    } catch (e) {
      const err = e as { code?: string; data?: { target?: string } };
      if (err.code === 'source.repo_url_redirect' && err.data?.target) {
        setError(t('error.source.repo_url_redirect', { target: err.data.target }));
      } else {
        setError(errText(e));
      }
    } finally {
      setBusy(false);
    }
  };

  const fld = (label: string, body: React.ReactNode) => (
    <div className="row g8" style={{ minWidth: 0 }}>
      <span className="f12 t2 w6 set-flab">{label}</span>
      {body}
    </div>
  );
  const sel = (
    value: string,
    onChange: (v: string) => void,
    options: { value: string; label: string }[],
    mono?: boolean,
  ) => (
    <label className="ob-dinp is-md ob-dsel" style={{ flex: 1 }}>
      <select
        className={mono ? 'cc-select mono' : 'cc-select'}
        value={value}
        onChange={(e) => onChange(e.target.value)}
      >
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
      <ChevronDownIcon />
    </label>
  );
  const pick = (k: Kind, title: string, sub: string, tag?: string) => (
    <button
      type="button"
      role="radio"
      aria-checked={form.kind === k}
      aria-label={title}
      className={`set-pick${form.kind === k ? ' is-on' : ''}`}
      onClick={() => set({ kind: k })}
    >
      <span className={`cc-radio${form.kind === k ? ' is-checked' : ''}`} aria-hidden />
      <span className="grow" style={{ minWidth: 0 }}>
        <span className="row g6">
          <span className="f13 w7">{title}</span>
          {tag ? <span className="cc-tag cc-tag-n set-pick-tag">{tag}</span> : null}
        </span>
        <span className="f12 t3 set-pick-sub">{sub}</span>
      </span>
    </button>
  );
  const can = (name: string, sub: string, byService: boolean) => (
    <div className="set-can" key={name}>
      <span className="f13 w6 set-can-name">{name}</span>
      <span className="f12 t3 grow ell">{sub}</span>
      {byService ? (
        <span className="row g4 f12 set-can-svc">
          <CheckIcon width={13} height={13} strokeWidth={3} />
          {t('cs.by.service')}
        </span>
      ) : (
        <span className="cc-tag cc-tag-n" style={{ height: 22, flex: 'none' }}>
          {t('cs.by.core')}
        </span>
      )}
    </div>
  );
  const state =
    check === 'running' ? (
      <span className="row g6 f12 t3" style={{ flex: 'none' }}>
        {t('cs.checking')}
      </span>
    ) : check && form.kind === was.kind ? (
      <span
        className="row g6 f12"
        style={{
          flex: 'none',
          fontWeight: 600,
          color: check.ok ? 'var(--ink-green)' : 'var(--ink-red)',
          minWidth: 0,
        }}
        title={check.error ?? undefined}
      >
        <span
          className="set-dot"
          style={{ background: check.ok ? 'var(--green)' : 'var(--red)' }}
        />
        <span className="ell">
          {check.ok
            ? form.kind === 'git'
              ? t('cs.ok.git', { n: check.branches ?? 0, at: hm(check.checked_at) })
              : t('cs.ok.service', { at: hm(check.checked_at) })
            : t('cs.failed', { at: hm(check.checked_at) })}
        </span>
      </span>
    ) : null;

  return (
    <Drawer
      width={640}
      gap={10}
      icon={
        <span className="set-dic is-git">
          <GitIcon width={17} height={17} />
        </span>
      }
      title={
        <div className="row g8">
          <span style={{ fontSize: 17, fontWeight: 800 }}>{t('cs.title')}</span>
          <span className="cc-tag cc-tag-n">{t('cs.per_repo')}</span>
        </div>
      }
      sub={<span className="ell">{t('cs.sub', { name: p.projectName })}</span>}
      onClose={p.onClose}
      footer={
        <>
          {repo ? (
            <button
              type="button"
              className="cc-btn cc-btn-lg cc-btn-sec"
              style={{ color: 'var(--ink-red)' }}
              disabled={busy}
              onClick={() => remove(repo)}
            >
              {t('cs.remove')}
            </button>
          ) : null}
          <span className="row g6 f12 t3 grow" style={{ minWidth: 0 }}>
            <LockIcon width={13} height={13} style={{ flex: 'none' }} />
            <span className="ell">
              {form.kind === 'git' ? t('cs.foot.git') : t('cs.foot.service')}
            </span>
          </span>
          <button type="button" className="cc-btn cc-btn-lg cc-btn-sec" onClick={p.onClose}>
            {t('ob.cancel')}
          </button>
          <button
            type="button"
            className="cc-btn cc-btn-lg cc-btn-pri"
            disabled={!ready || busy}
            onClick={save}
          >
            <CheckIcon width={14} height={14} strokeWidth={2.6} />
            {busy ? t('cs.saving') : t('cs.save')}
          </button>
        </>
      }
    >
      <div className="row g8">
        <span className="f12 t3">{t('cs.repo')}</span>
        {sel(
          repoId,
          setRepoId,
          p.repos.map((r) => ({
            value: r.id,
            label: t('cs.repo.opt', {
              path: r.path,
              mode: t(r.access_mode === 'read_write' ? 'cs.rw' : 'cs.ro'),
            }),
          })),
          true,
        )}
      </div>

      <div className="ob-tsec">
        <div className="ob-tsec-h">
          <span>{t('cs.from')}</span>
          <em className="set-em">{t('cs.from.sub')}</em>
        </div>
        <div className="row g10" role="radiogroup" style={{ alignItems: 'stretch' }}>
          {pick('git', t('cs.git'), t('cs.git.sub'), t('cs.builtin'))}
          {pick('service', t('cs.service'), t('cs.service.sub'))}
        </div>
      </div>

      {form.kind === 'git' ? (
        <>
          <div className="ob-tsec">
            <div className="ob-tsec-h">
              <span>{t('cs.addr')}</span>
              <em className="set-em">{t('cs.addr.sub')}</em>
            </div>
            {fld(
              t('cs.url'),
              <label className="ob-dinp is-md" style={{ flex: 1 }}>
                <input
                  className="mono"
                  value={form.url}
                  placeholder="https://git.example.com/group/repo.git"
                  onChange={(e) => set({ url: e.target.value })}
                />
              </label>,
            )}
            <div className="set-grid2">
              {fld(
                t('cs.login'),
                sel('token', () => undefined, [{ value: 'token', label: t('cs.login.token') }]),
              )}
              {fld(
                t('cs.token'),
                token === null && !needToken ? (
                  <div className="ob-dinp is-md mono" style={{ flex: 1 }}>
                    <span className="grow ell">{conn?.credential_hint}</span>
                    <button
                      type="button"
                      className="ob-lnk"
                      style={{ fontFamily: 'inherit' }}
                      onClick={() => setToken('')}
                    >
                      {t('cs.token.change')}
                    </button>
                  </div>
                ) : (
                  <label className="ob-dinp is-md" style={{ flex: 1 }}>
                    <input
                      className="mono"
                      type="password"
                      autoComplete="off"
                      value={token ?? ''}
                      placeholder={t('cs.token.ph')}
                      onChange={(e) => setToken(e.target.value)}
                    />
                  </label>
                ),
              )}
            </div>
            {repo?.connector_id && was.kind === 'git' ? (
              <div className="row g10">
                {state}
                <span className="grow" />
                <button
                  type="button"
                  className="ob-lnk"
                  disabled={check === 'running'}
                  onClick={() => tryNow(repo.id)}
                >
                  {t('cs.retry')}
                </button>
              </div>
            ) : null}
          </div>
          <div className="ob-tsec">
            <div className="ob-tsec-h">
              <span>{t('cs.merge')}</span>
              <em className="set-em">{t('cs.merge.sub')}</em>
            </div>
            <div className="set-grid2">
              {fld(
                t('cs.main'),
                sel(
                  branch,
                  setBranch,
                  [...new Set([branch, ...branches.map((b) => b.name)].filter(Boolean))].map(
                    (b) => ({
                      value: b,
                      label:
                        autoBranch && b === repo?.settings?.default_branch
                          ? t('cs.main.auto', { name: b })
                          : b,
                    }),
                  ),
                  true,
                ),
              )}
              {fld(
                t('cs.style'),
                sel('merge', () => undefined, [{ value: 'merge', label: t('cs.style.merge') }]),
              )}
            </div>
            {can(t('cs.who'), t('cs.who.sub'), false)}
            <div className="row g6 f12 t3">
              <WarnIcon width={13} height={13} style={{ flex: 'none' }} />
              <span>{t('cs.merge.warn')}</span>
            </div>
          </div>
        </>
      ) : (
        <>
          <div className="ob-tsec">
            <div className="ob-tsec-h">
              <span>{t('cs.which')}</span>
              <em className="set-em">{t('cs.which.sub')}</em>
              <span className="grow" />
              {p.onMarket ? (
                <button type="button" className="ob-lnk" onClick={p.onMarket}>
                  {t('cs.market')}
                </button>
              ) : null}
            </div>
            {services && !services.length ? (
              <div className="f12 t3">{t('cs.no_service')}</div>
            ) : (
              <>
                <div className="row g10">
                  <div className="grow" style={{ minWidth: 0 }}>
                    {fld(
                      t('cs.svc'),
                      sel(form.module, (v) => set({ module: v }), [
                        ...(form.module && !svc
                          ? [{ value: form.module, label: t('cs.svc.gone') }]
                          : []),
                        ...(form.module ? [] : [{ value: '', label: t('cs.svc.pick') }]),
                        ...(services ?? []).map((s) => ({
                          value: s.module_id,
                          label: t('cs.svc.opt', {
                            name: s.name,
                            who: t(s.who === 'shared' ? 'cs.who.shared' : 'cs.who.none'),
                          }),
                        })),
                      ]),
                    )}
                  </div>
                  {form.module === was.module ? state : null}
                </div>
                {fld(
                  t('cs.svc.repo'),
                  <label className="ob-dinp is-md" style={{ flex: 1 }}>
                    <input
                      className="mono"
                      value={form.remote}
                      placeholder="group/repo"
                      onChange={(e) => set({ remote: e.target.value })}
                    />
                  </label>,
                )}
              </>
            )}
          </div>
          {svc ? (
            <div className="ob-tsec">
              <div className="ob-tsec-h">
                <span>{t('cs.can')}</span>
                <em className="set-em">{t('cs.can.sub')}</em>
              </div>
              {CAN.map(([k, slots]) => {
                const by = slots.every((s) => svc.slots.includes(s));
                return can(t(`cs.can.${k}`), t(`cs.can.${k}.${by ? 'svc' : 'core'}`), by);
              })}
            </div>
          ) : null}
        </>
      )}
      {inUse ? (
        <div className="set-busy">
          <WarnIcon width={13} height={13} style={{ flex: 'none' }} />
          <span>
            {t('error.repo.in_use', {
              n: inUse.length,
              list: inUse.map((x) => `#${x}`).join(t('ob.list_sep')),
            })}
          </span>
        </div>
      ) : null}
      {error ? <div className="ob-err">{error}</div> : null}
    </Drawer>
  );
}

const hm = (iso: string) => new Date(iso).toTimeString().slice(0, 5);
