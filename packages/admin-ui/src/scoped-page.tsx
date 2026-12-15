// /admin 配置下发与锁定 (design PC-企业管理后台-配置下发与锁定; docs/06 §2.3 scoped_configs): values the
// workspace hands down to its projects. Who does each release step: a value new repositories start
// from, which projects may change or not (locked). The review levels: set only here, for every project.
// On the right, for the release item picked, what each repository has now and where it comes from.
import {
  isReleaseConfigKey,
  type ActorPolicyView,
  type Member,
  type RiskLimit,
  type ScopedConfig,
  type ScopedConfigKey,
  type ScopedConfigProject,
  type ScopedConfigRequest,
} from '@cloudcraft/core-protocol';
import {
  CheckIcon,
  ChevronDownIcon,
  CloseIcon,
  KeyIcon,
  LockIcon,
  Pick,
  ScrollArea,
  useT,
} from '@cloudcraft/ui-kit';
import { useEffect, useMemo, useState, type ReactNode } from 'react';

export interface ScopedCalls {
  update(key: string, r: ScopedConfigRequest): Promise<unknown>;
  projects(key: string): Promise<ScopedConfigProject[]>;
}

type Translate = ReturnType<typeof useT>;

const RELEASE: ScopedConfigKey[] = [
  'release.test_reviewers',
  'release.test_deployers',
  'release.retest',
  'release.main_reviewers',
  'release.prod_deployers',
];
const RISK: ScopedConfigKey[] = ['risk.l0', 'risk.l1', 'risk.high_risk_paths', 'risk.ci_paths'];
/** settings that are a list of paths, edited one per line */
const isPaths = (k: string) => k === 'risk.high_risk_paths' || k === 'risk.ci_paths';

const nameOf = (members: Map<string, Member>, id: string) => members.get(id)?.display_name ?? '?';

/** 工单的修复人 / 提单人 / 有发布权限的人 / 指定的人 (+ who) */
function policyText(t: Translate, members: Map<string, Member>, p: ActorPolicyView) {
  if (p.type !== 'users') return { v: t(`rc.p.${p.type}`), sub: '' };
  return {
    v: t('adm.cfg.users'),
    sub: (p.users ?? []).map((id) => nameOf(members, id)).join(t('ob.list_sep')),
  };
}

function valueText(t: Translate, members: Map<string, Member>, c: ScopedConfig) {
  const v = c.value ?? c.default;
  if (isReleaseConfigKey(c.key)) return policyText(t, members, v as ActorPolicyView);
  if (isPaths(c.key)) {
    const xs = v as string[];
    return {
      v:
        xs.length > 3
          ? t('adm.cfg.paths_more', { list: xs.slice(0, 3).join(t('ob.list_sep')), n: xs.length })
          : xs.join(t('ob.list_sep')),
      sub: '',
    };
  }
  const l = v as RiskLimit;
  return { v: t('adm.cfg.limit', { lines: l.lines, files: l.files }), sub: '' };
}

export function AdminScopedPage(p: {
  configs: ScopedConfig[];
  members: Member[];
  calls: ScopedCalls;
  /** after a save, read everything again */
  onChanged: () => void;
}) {
  const t = useT();
  const members = useMemo(() => new Map(p.members.map((m) => [m.user_id, m])), [p.members]);
  const byKey = useMemo(() => new Map(p.configs.map((c) => [c.key, c])), [p.configs]);
  const [picked, setPicked] = useState<string>(
    () => p.configs.find((c) => c.locked)?.key ?? RELEASE[0]!,
  );
  const [editing, setEditing] = useState<ScopedConfig | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const rev = p.configs[0]?.rev ?? 0;

  const save = (c: ScopedConfig, value: unknown, locked: boolean) => {
    setBusy(true);
    setError(null);
    return p.calls.update(c.key, { value, locked, rev }).then(
      () => {
        setBusy(false);
        setEditing(null);
        p.onChanged();
      },
      (e: unknown) => {
        setBusy(false);
        setError(e instanceof Error ? e.message : String(e));
      },
    );
  };

  const release = RELEASE.flatMap((k) => byKey.get(k) ?? []);
  const locked = release.filter((c) => c.locked).length;

  const valueBox = (c: ScopedConfig) => {
    const { v, sub } = valueText(t, members, c);
    const face = (
      <>
        <span className="cc-sel-val ell">{v}</span>
        {sub ? <span className="cc-sel-sub ell">{sub}</span> : null}
      </>
    );
    if (!isReleaseConfigKey(c.key))
      return (
        <button
          type="button"
          className="cc-select cc-select-sm"
          style={{ minWidth: 0, width: '100%' }}
          disabled={busy}
          onClick={() => setEditing(c)}
        >
          {face}
          <span className="cc-sel-sp" />
          <span className="cc-sel-caret">
            <ChevronDownIcon width={12} height={12} />
          </span>
        </button>
      );
    const cur = (c.value ?? c.default) as ActorPolicyView;
    const kinds = ['assignee', 'reporter', ...(c.key === 'release.retest' ? [] : ['anyone'])];
    return (
      <Pick
        value={cur.type === 'users' ? 'pick' : cur.type}
        label={t(`adm.cfg.k.${c.key}`)}
        style={{ minWidth: 0, display: 'block' }}
        disabled={busy}
        options={[
          ...kinds.map((k) => [k, t(`rc.p.${k}`)] as const),
          // always a choice: opens the people even when people are named already
          ['users', t('adm.cfg.users_pick')] as const,
        ]}
        face={face}
        onChange={(k) => {
          if (k === 'users') setEditing(c);
          else void save(c, { type: k }, c.locked);
        }}
      />
    );
  };

  const mode = (c: ScopedConfig) => (
    <div className="cc-seg cc-seg-xs" role="tablist" style={{ width: 'max-content' }}>
      {[false, true].map((lk) => (
        <span
          key={String(lk)}
          role="tab"
          aria-selected={c.locked === lk}
          className={c.locked === lk ? 'on' : undefined}
          style={lk ? { display: 'inline-flex', alignItems: 'center', gap: 4 } : undefined}
          onClick={() => {
            if (!busy && c.locked !== lk) void save(c, c.value, lk);
          }}
        >
          {lk ? <LockIcon width={11} height={11} strokeWidth={2.4} /> : null}
          {t(lk ? 'adm.cfg.lock' : 'adm.cfg.free')}
        </span>
      ))}
    </div>
  );

  const row = (c: ScopedConfig) => {
    const on = c.key === picked;
    const changed = c.uniform ? (
      <span className="f11 t3">—</span>
    ) : c.locked ? (
      <span className="f11 t3">{t('adm.cfg.all_follow')}</span>
    ) : c.changed ? (
      <button type="button" className="lnk f12 w6 adm-lnk" onClick={() => setPicked(c.key)}>
        {t('adm.cfg.n_projects', { n: c.changed })}
      </button>
    ) : (
      <span className="f11 t3">{t('adm.cfg.none')}</span>
    );
    return (
      <div
        key={c.key}
        className={`adm-cfg-tr is-row${on ? ' is-on' : ''}`}
        onClick={() => (c.uniform ? null : setPicked(c.key))}
      >
        <div className="col" style={{ minWidth: 0 }}>
          <span className="f13 w6 ell">{t(`adm.cfg.k.${c.key}`)}</span>
          <span className="f11 t3 ell">{t(`adm.cfg.k.${c.key}.sub`)}</span>
        </div>
        <div style={{ minWidth: 0 }} onClick={(e) => e.stopPropagation()}>
          {valueBox(c)}
        </div>
        <div onClick={(e) => e.stopPropagation()}>
          {c.uniform ? (
            <span className="cc-tag cc-tag-n adm-tag">{t('adm.cfg.uniform')}</span>
          ) : (
            mode(c)
          )}
        </div>
        <div style={{ textAlign: 'right' }}>{changed}</div>
      </div>
    );
  };

  const group = (title: string, sub: string, keys: ScopedConfigKey[]) => (
    <div className="col">
      <div className="row g8" style={{ padding: '10px 8px 6px' }}>
        <span className="f12 w7">{title}</span>
        <span className="f11 t3">{sub}</span>
      </div>
      {keys.flatMap((k) => byKey.get(k) ?? []).map(row)}
    </div>
  );

  const stat = (color: string, n: number, title: string, sub: string) => (
    <div className="row g10 adm-cfg-stat">
      <span className="f20 w7" style={{ color, flex: 'none' }}>
        {n}
      </span>
      <div className="col" style={{ minWidth: 0 }}>
        <span className="f12 w7 ell">{title}</span>
        <span className="f11 t3 ell">{sub}</span>
      </div>
    </div>
  );

  const pickedConfig = byKey.get(picked as ScopedConfigKey);
  return (
    <>
      <div className="row g10">
        <div className="col grow">
          <span className="f20 w7">{t('adm.nav.scoped')}</span>
          <div className="f12 t3" style={{ marginTop: 2 }}>
            {t('adm.cfg.sub')}
          </div>
        </div>
      </div>
      <div className="row g8">
        {stat('var(--ink-red)', locked, t('adm.cfg.stat_locked'), t('adm.cfg.stat_locked.sub'))}
        {stat(
          'var(--ink-blue)',
          release.length - locked,
          t('adm.cfg.stat_free'),
          t('adm.cfg.stat_free.sub'),
        )}
        <div className="row g10 adm-cfg-stat" style={{ flex: 1.35 }}>
          <KeyIcon
            width={16}
            height={16}
            strokeWidth={2.1}
            className="t3"
            style={{ flex: 'none' }}
          />
          <div className="col" style={{ minWidth: 0 }}>
            <span className="f12 w7 ell">{t('adm.cfg.secrets')}</span>
            <span className="f11 t3 ell">{t('adm.cfg.secrets.sub')}</span>
          </div>
        </div>
      </div>
      {error ? <div className="f12 adm-ink-red">{error}</div> : null}
      <div className="adm-grid adm-cfg-grid">
        <div className="adm-card">
          <div className="col" style={{ flex: 1, minHeight: 0 }}>
            <div className="adm-cfg-tr is-head f11 t3 w6">
              <span>{t('adm.cfg.col.item')}</span>
              <span>{t('adm.cfg.col.value')}</span>
              <span>{t('adm.cfg.col.mode')}</span>
              <span style={{ textAlign: 'right' }}>{t('adm.cfg.col.changed')}</span>
            </div>
            <ScrollArea style={{ flex: 1, minHeight: 0 }}>
              {group(t('adm.cfg.g.release'), t('adm.cfg.g.release.sub'), RELEASE)}
              {group(t('adm.cfg.g.risk'), t('adm.cfg.g.risk.sub'), RISK)}
            </ScrollArea>
          </div>
          <div className="f11 t3" style={{ lineHeight: 1.6, paddingTop: 6 }}>
            {t('adm.cfg.foot')}
          </div>
        </div>
        {pickedConfig ? (
          <Projects key={`${picked}:${rev}`} c={pickedConfig} calls={p.calls} members={members} />
        ) : null}
      </div>
      {editing ? (
        <ValueDialog
          c={editing}
          members={p.members}
          busy={busy}
          error={error}
          onClose={() => {
            setEditing(null);
            setError(null);
          }}
          onSave={(v) => save(editing, v, editing.locked)}
        />
      ) : null}
    </>
  );
}

/** What each repository has now for the release item picked, and where it comes from. */
function Projects(p: { c: ScopedConfig; calls: ScopedCalls; members: Map<string, Member> }) {
  const t = useT();
  const [rows, setRows] = useState<ScopedConfigProject[] | null>(null);
  useEffect(() => {
    let live = true;
    p.calls.projects(p.c.key).then(
      (r) => live && setRows(r),
      () => live && setRows([]),
    );
    return () => {
      live = false;
    };
  }, [p.calls, p.c.key]);
  const text = (v: unknown) => {
    const x = policyText(t, p.members, v as ActorPolicyView);
    return x.sub ? `${x.v} · ${x.sub}` : x.v;
  };
  const multi = new Set(
    (rows ?? [])
      .filter((r, i, a) => a.findIndex((x) => x.project_id === r.project_id) !== i)
      .map((r) => r.project_id),
  );
  return (
    <div className="adm-card is-wide">
      <div className="col">
        <span className="f16 w7">{t('adm.cfg.prj')}</span>
        <span className="f11 t3" style={{ marginTop: 3 }}>
          {t('adm.cfg.k.' + p.c.key)} · {t(`adm.cfg.k.${p.c.key}.sub`)}
        </span>
      </div>
      {p.c.locked ? (
        <div className="row g8 adm-callout is-deny">
          <LockIcon width={14} height={14} strokeWidth={2.2} className="adm-ink-red" />
          <div className="f12 t2" style={{ lineHeight: 1.55 }}>
            {t('adm.cfg.locked_a')}
            <b style={{ color: 'inherit' }}>{t('adm.cfg.locked_b')}</b>
            {t('adm.cfg.locked_c')}
          </div>
        </div>
      ) : null}
      <ScrollArea style={{ flex: 1, minHeight: 0 }}>
        {(rows ?? []).map((r) => {
          const tag: [string, string] =
            r.source === 'own'
              ? ['cc-tag-o', t('adm.cfg.src.own')]
              : r.source === 'locked' && r.saved
                ? ['cc-tag-b', t('adm.cfg.src.locked')]
                : ['cc-tag-n', t('adm.cfg.src.follow')];
          const note: ReactNode =
            r.source === 'locked' && r.saved ? (
              <span className="f11 adm-ink-orange ell">
                {t('adm.cfg.was', { v: text(r.saved) })}
              </span>
            ) : r.source === 'own' ? (
              <span className="f11 t3 ell">{t('adm.cfg.own_note')}</span>
            ) : (
              <span className="f11 t3 ell">
                {t(p.c.locked ? 'adm.cfg.same' : 'adm.cfg.follow_note')}
              </span>
            );
          return (
            <div key={`${r.project_id}:${r.repo_path}`} className="row g10 adm-cfg-prj">
              <div className="col" style={{ width: 96, flex: 'none', minWidth: 0 }}>
                <span className="f13 w6 ell">{r.project_name}</span>
                {multi.has(r.project_id) ? (
                  <span className="f11 t3 mono ell">{r.repo_path}</span>
                ) : null}
              </div>
              <div className="col grow" style={{ minWidth: 0 }}>
                <span className="f12 ell">{text(r.value)}</span>
                {note}
              </div>
              <span className={`cc-tag ${tag[0]} adm-tag`} style={{ flex: 'none' }}>
                {tag[1]}
              </span>
            </div>
          );
        })}
        {rows && rows.length === 0 ? (
          <div className="f12 t3" style={{ padding: '18px 0' }}>
            {t('adm.cfg.prj_empty')}
          </div>
        ) : null}
      </ScrollArea>
      <div className="f11 t3" style={{ lineHeight: 1.6 }}>
        {t('adm.cfg.prj_foot')}
      </div>
    </div>
  );
}

/** Named people for a release item, the two size limits, or the high-risk paths. */
function ValueDialog(p: {
  c: ScopedConfig;
  members: Member[];
  busy: boolean;
  error: string | null;
  onClose: () => void;
  onSave: (v: unknown) => void;
}) {
  const t = useT();
  const cur = p.c.value ?? p.c.default;
  const release = isReleaseConfigKey(p.c.key);
  const [users, setUsers] = useState<string[]>(() =>
    release && (cur as ActorPolicyView).type === 'users'
      ? ((cur as ActorPolicyView).users ?? [])
      : [],
  );
  const lim = cur as RiskLimit;
  const [lines, setLines] = useState(() => (release ? '' : String(lim.lines ?? '')));
  const [files, setFiles] = useState(() => (release ? '' : String(lim.files ?? '')));
  const [paths, setPaths] = useState(() => (isPaths(p.c.key) ? (cur as string[]).join('\n') : ''));
  const list = paths
    .split(/[\n,，、]/)
    .map((s) => s.trim())
    .filter(Boolean);
  const value = (): unknown =>
    release
      ? { type: 'users', users }
      : isPaths(p.c.key)
        ? list
        : { lines: Number(lines), files: Number(files) };
  const ok = release
    ? users.length > 0
    : isPaths(p.c.key)
      ? list.length > 0
      : Number(lines) >= 1 && Number(files) >= 1;
  const num = (label: string, v: string, set: (s: string) => void) => (
    <div className="cc-field" style={{ minWidth: 0 }}>
      <div className="cc-field-hd">{label}</div>
      <label className="cc-select">
        <input
          className="cc-sel-val mono"
          inputMode="numeric"
          value={v}
          aria-label={label}
          onChange={(e) => set(e.target.value.replace(/\D/g, ''))}
        />
      </label>
    </div>
  );
  return (
    <>
      <div className="cc-scrim" onClick={p.onClose} />
      <div className="cc-dialog adm-dlg" role="dialog" aria-modal="true">
        <div className="cc-drawer-hd">
          <div className="col grow">
            <div className="f17 w7">{t(`adm.cfg.k.${p.c.key}`)}</div>
            <div className="f12 t3" style={{ marginTop: 2 }}>
              {t(`adm.cfg.k.${p.c.key}.sub`)}
            </div>
          </div>
          <button
            type="button"
            className="cc-close"
            aria-label={t('adm.pol.dlg.cancel')}
            onClick={p.onClose}
          >
            <CloseIcon width={15} height={15} />
          </button>
        </div>
        <div className="cc-drawer-bd" style={{ gap: 14 }}>
          {release ? (
            <div className="cc-field">
              <div className="cc-field-hd">{t('adm.cfg.dlg.people')}</div>
              <ScrollArea style={{ maxHeight: 260 }}>
                {p.members
                  .filter((m) => m.status !== 'disabled')
                  .map((m) => {
                    const on = users.includes(m.user_id);
                    return (
                      <label key={m.user_id} className="row g8 adm-cfg-person">
                        <input
                          type="checkbox"
                          checked={on}
                          onChange={() =>
                            setUsers((u) =>
                              on ? u.filter((x) => x !== m.user_id) : [...u, m.user_id],
                            )
                          }
                        />
                        <span className="f13">{m.display_name}</span>
                        <span className="f11 t3 mono ell">{m.email}</span>
                      </label>
                    );
                  })}
              </ScrollArea>
            </div>
          ) : isPaths(p.c.key) ? (
            <div className="cc-field">
              <div className="cc-field-hd">
                <span>{t('adm.cfg.dlg.paths')}</span>
                <span className="cc-field-hint">{t('adm.cfg.dlg.paths_hint')}</span>
              </div>
              <textarea
                className="cc-textarea mono"
                rows={7}
                value={paths}
                aria-label={t('adm.cfg.dlg.paths')}
                onChange={(e) => setPaths(e.target.value)}
              />
            </div>
          ) : (
            <div className="adm-dlg-2" style={{ gridTemplateColumns: '1fr 1fr' }}>
              {num(t('adm.cfg.dlg.lines'), lines, setLines)}
              {num(t('adm.cfg.dlg.files'), files, setFiles)}
            </div>
          )}
          {p.error ? <div className="f12 adm-ink-red">{p.error}</div> : null}
        </div>
        <div className="cc-drawer-ft">
          {p.c.value !== null ? (
            <button
              type="button"
              className="cc-btn cc-btn-sm cc-btn-ghost"
              disabled={p.busy}
              onClick={() => p.onSave(null)}
            >
              {t('adm.cfg.dlg.reset')}
            </button>
          ) : null}
          <button
            type="button"
            className="cc-btn cc-btn-sm cc-btn-glass"
            style={{ marginLeft: 'auto' }}
            onClick={p.onClose}
          >
            {t('adm.pol.dlg.cancel')}
          </button>
          <button
            type="button"
            className="cc-btn cc-btn-sm cc-btn-pri"
            disabled={p.busy || !ok}
            onClick={() => p.onSave(value())}
          >
            <CheckIcon width={13} height={13} strokeWidth={2.6} />
            {t('adm.cfg.dlg.save')}
          </button>
        </div>
      </div>
    </>
  );
}
