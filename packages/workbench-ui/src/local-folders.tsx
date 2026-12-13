// 本机代码目录 (M3k; designs PC-步骤器-1-本机代码目录-未选 / -增减目录, 01 §15, 06 §10): the first step's
// card for folders on this computer and the drawer that adds and removes them. Shown only in a personal
// space, in a desktop client that runs this computer's executors; the app passes what the host can do.
// Saving hands the folders to this computer's Bot executor first (it works in no others), then keeps
// them as the space's kernel.local connector, which the server checks through that executor.
import { KERNEL_LOCAL, type ConnectorRow, type LocalFolder } from '@cloudcraft/core-protocol';
import {
  BranchIcon,
  CheckIcon,
  FolderIcon,
  GitIcon,
  LockIcon,
  PlusIcon,
  useT,
} from '@cloudcraft/ui-kit';
import { useEffect, useState } from 'react';
import { Drawer } from './onboarding-drawers.tsx';
import { errText, type OnboardingCalls } from './onboarding-parts.tsx';
import { ago } from './intake-parts.tsx';

/** What the desktop can do for the space's local folders (HostLocalRunner, bound to the space). */
export interface LocalFoldersAccess {
  /** this computer's name */
  computer: string;
  /** the user's home folder, to show paths as ~/… */
  home: string;
  /** this computer's Bot executor for the space; null while it is still being prepared */
  botExecutor(): Promise<string | null>;
  pickFolder(): Promise<string | null>;
  scanFolders(roots: string[]): Promise<LocalFolder[]>;
  allowFolders(roots: string[]): Promise<void>;
}

const rootsOf = (c: ConnectorRow | undefined) =>
  Array.isArray(c?.config.roots) ? (c.config.roots as unknown[]).map(String) : [];

/** ~/workspace for a folder in the home folder */
export const shortPath = (home: string, p: string) =>
  home && (p === home || p.startsWith(home + '/')) ? '~' + p.slice(home.length) : p;

const FolderMark = (p: { size: number }) => (
  <span
    className={`ob-mark${p.size > 36 ? ' ob-ic3' : ''}`}
    style={{ width: p.size, height: p.size }}
  >
    <FolderIcon width={Math.round(p.size * 0.5)} height={Math.round(p.size * 0.5)} />
  </span>
);

/** The card in step 1: dashed with 选择目录 › until folders are picked, then like a connected source. */
export function LocalFoldersCard(p: {
  local: LocalFoldersAccess;
  connector: ConnectorRow | undefined;
  onOpen: () => void;
}) {
  const t = useT();
  const roots = rootsOf(p.connector);
  const on = !!p.connector;
  // the repositories found in the folders now (识别 N 个本地仓库)
  const [found, setFound] = useState<number | null>(null);
  const key = roots.join('\n');
  const { local } = p;
  useEffect(() => {
    if (!key) return setFound(null);
    let gone = false;
    local.scanFolders(key.split('\n')).then(
      (fs) => !gone && setFound(fs.reduce((n, f) => n + f.repos.length, 0)),
      () => !gone && setFound(null),
    );
    return () => {
      gone = true;
    };
  }, [key, local]);
  return (
    <div className={`ob-ccard${on ? '' : ' is-add is-local'}`}>
      <div className="row g10">
        <FolderMark size={34} />
        <div className="grow" style={{ minWidth: 0 }}>
          <div className="row g6">
            <b className="f14">{t('ob.lf.name')}</b>
            <span className="cc-tag cc-tag-p" style={{ height: 18, fontSize: 10.5 }}>
              {t('ob.lf.badge')}
            </span>
          </div>
          <div className={`f12 t3 ell${on ? ' mono' : ''}`} style={{ marginTop: 2 }}>
            {on ? roots.map((r) => shortPath(p.local.home, r)).join(' · ') : p.local.computer}
          </div>
        </div>
        {on ? (
          p.connector!.status === 'enabled' ? (
            <span className="ob-okpill">
              <CheckIcon width={14} height={14} />
              {t('ob.lf.ok')}
            </span>
          ) : (
            <span className="ob-badpill">{t('ob.s1.disabled')}</span>
          )
        ) : null}
      </div>
      <div className="ob-cmeta">
        <BranchIcon width={13} height={13} style={{ color: 'var(--ink-blue)' }} />
        <span className="ell">{on ? t('ob.lf.meta_on') : t('ob.lf.meta')}</span>
      </div>
      <div className="ob-cfoot">
        <span>{!on ? t('ob.lf.none') : found === null ? '' : t('ob.lf.picked', { n: found })}</span>
        <button type="button" className="ob-act" onClick={p.onOpen}>
          {on ? t('ob.lf.edit') : t('ob.lf.pick')}
        </button>
      </div>
    </div>
  );
}

/** 增减目录: the folders, the repositories found in each, and how they are used. */
export function LocalFoldersDrawer(p: {
  local: LocalFoldersAccess;
  calls: OnboardingCalls;
  connector: ConnectorRow | undefined;
  onClose: () => void;
  onSaved: (c: ConnectorRow) => void;
}) {
  const t = useT();
  const [roots, setRoots] = useState<string[]>(() => rootsOf(p.connector));
  const [found, setFound] = useState<Record<string, LocalFolder>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { local } = p;

  useEffect(() => {
    const missing = roots.filter((r) => !found[r]);
    if (!missing.length) return;
    let gone = false;
    local.scanFolders(missing).then(
      (fs) =>
        !gone && setFound((x) => ({ ...x, ...Object.fromEntries(fs.map((f) => [f.root, f])) })),
      (e) => !gone && setError(errText(e)),
    );
    return () => {
      gone = true;
    };
  }, [roots, found, local]);

  const add = async () => {
    setError(null);
    try {
      const r = await local.pickFolder();
      if (r && !roots.includes(r)) setRoots((xs) => [...xs, r]);
    } catch (e) {
      setError(errText(e));
    }
  };
  const count = roots.reduce((n, r) => n + (found[r]?.repos.length ?? 0), 0);
  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      const runner = await local.botExecutor();
      if (!runner) throw new Error(t('ob.lf.not_ready'));
      // the executor first: the server checks the folders through it
      await local.allowFolders(roots);
      const config = { runner_id: runner, computer: local.computer, roots };
      p.onSaved(
        p.connector
          ? await p.calls.updateConnector(p.connector.id, { rev: p.connector.rev, config })
          : await p.calls.createConnector({
              plugin_id: KERNEL_LOCAL,
              name: t('ob.lf.name'),
              config,
              credential: {},
            }),
      );
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy(false);
    }
  };

  const folder = (r: string) => {
    const f = found[r];
    const self = f?.repos.length === 1 && f.repos[0]!.path === r;
    const status = !f
      ? t('ob.lf.scanning')
      : self
        ? t('ob.lf.is_repo')
        : f.repos.length
          ? t('ob.lf.found', { n: f.repos.length })
          : t('ob.lf.no_repo');
    return (
      <div key={r} className="ob-droot">
        <div className="ob-droot-h">
          <FolderIcon width={16} height={16} style={{ color: 'var(--ink-blue)', flex: 'none' }} />
          <span className="p mono ell grow">{shortPath(local.home, r)}</span>
          <span className={`n${f && !f.repos.length ? ' warn' : ''}`}>{status}</span>
          <button
            type="button"
            className="ob-drm"
            disabled={busy}
            onClick={() => setRoots((xs) => xs.filter((x) => x !== r))}
          >
            {t('ob.lf.remove')}
          </button>
        </div>
        {f && !self
          ? f.repos.map((x) => (
              <div key={x.path} className="ob-drepo">
                <GitIcon width={14} height={14} style={{ color: 'var(--text-3)', flex: 'none' }} />
                <span className="mono ell grow">{x.path.slice(r.length + 1) || x.name}</span>
                {x.branch ? (
                  <span className="b">
                    <BranchIcon width={11} height={11} /> {x.branch}
                  </span>
                ) : null}
                {x.last_commit_at ? (
                  <span className="b">{t('ob.lf.last', { when: ago(t, x.last_commit_at) })}</span>
                ) : null}
              </div>
            ))
          : null}
      </div>
    );
  };

  return (
    <Drawer
      icon={<FolderMark size={40} />}
      title={<div style={{ fontSize: 18, fontWeight: 800 }}>{t('ob.lf.name')}</div>}
      sub={t('ob.lf.sub', { computer: local.computer })}
      onClose={p.onClose}
      footer={
        <>
          <button type="button" className="cc-btn cc-btn-lg cc-btn-sec" onClick={p.onClose}>
            {t('ob.cancel')}
          </button>
          <span className="grow" />
          <span className="f12 t3">{t('ob.lf.save_hint')}</span>
          <button
            type="button"
            className="cc-btn cc-btn-lg cc-btn-pri"
            disabled={busy || !roots.length}
            onClick={() => void save()}
          >
            {busy ? t('ob.s1.rec.working') : t('ob.lf.save', { n: count })}
          </button>
        </>
      }
    >
      <div>
        <div className="ob-flab">
          {t('ob.lf.folders')}
          <span>{t('ob.lf.folders_sub')}</span>
        </div>
        <div className="col" style={{ gap: 9 }}>
          {roots.map(folder)}
        </div>
        <div className="row g10" style={{ marginTop: roots.length ? 10 : 0 }}>
          <button
            type="button"
            className="cc-btn cc-btn-md cc-btn-glass"
            disabled={busy}
            onClick={() => void add()}
          >
            <PlusIcon width={14} height={14} style={{ color: 'var(--ink-blue)' }} />
            {t('ob.lf.add')}
          </button>
          <span className="f12 t3">{t('ob.lf.add_hint')}</span>
        </div>
      </div>
      <div className="ob-dhow">
        <div className="ob-dhow-r">
          <LockIcon width={14} height={14} />
          <span>
            <b>{t('ob.lf.how1.title')}</b>
            {t('ob.lf.how1.body')}
          </span>
        </div>
        <div className="ob-dhow-r">
          <BranchIcon width={14} height={14} />
          <span>
            <b>{t('ob.lf.how2.title')}</b>
            {t('ob.lf.how2.body')}
            <span className="mono">fix/okr/M-12</span>
          </span>
        </div>
        <div className="ob-dhow-r">
          <CheckIcon width={14} height={14} />
          <span>
            <b>{t('ob.lf.how3.title')}</b>
            {t('ob.lf.how3.body')}
          </span>
        </div>
      </div>
      {error ? <div className="ob-err">{error}</div> : null}
    </Drawer>
  );
}
