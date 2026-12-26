// 别的团队怎么用 (06 §12.6 第 4 条; design PC-插件市场-接入MCP-别的团队怎么用): whether other workspaces may use
// the author's service, and the notes after which they run one themselves. At least one of the two.
import { deployRunOf, type CustomPlugin, type McpDeploy } from '@cloudcraft/core-protocol';
import { CloseIcon, PlusIcon, useT } from '@cloudcraft/ui-kit';
import { HostChips } from './plugin-install.tsx';
import { Checkbox } from './review-parts.tsx';

interface EnvRow {
  name: string;
  description: string;
  secret: boolean;
}
/** The section as it is filled in; switched off, the notes typed so far stay until it is saved. */
export interface Others {
  hosted: boolean;
  own: boolean;
  run: string;
  port: string;
  env: EnvRow[];
  hosts: string[];
  notes: string;
}

export function othersOf(was: CustomPlugin['mcp']): Others {
  const d = was?.deploy;
  return {
    hosted: was?.hosted ?? true,
    own: !!d,
    run: d?.run ?? '',
    port: d?.port ? String(d.port) : '',
    env: (d?.env ?? []).map((e) => ({ ...e, secret: !!e.secret })),
    hosts: d?.hosts ?? [],
    notes: d?.notes ?? '',
  };
}

/** rows left empty are not asked of anybody */
const envOf = (o: Others) =>
  o.env
    .map((e) => ({ ...e, name: e.name.trim(), description: e.description.trim() }))
    .filter((e) => e.name || e.description);

/** The request's part. */
export function othersBody(o: Others): { hosted: boolean; deploy: McpDeploy | null } {
  if (!o.own) return { hosted: o.hosted, deploy: null };
  return {
    hosted: o.hosted,
    deploy: {
      run: o.run.trim(),
      ...(o.port.trim() ? { port: Number(o.port) } : {}),
      env: envOf(o).map(({ secret, ...e }) => ({ ...e, ...(secret ? { secret } : {}) })),
      ...(o.hosts.length ? { hosts: o.hosts } : {}),
      ...(o.notes.trim() ? { notes: o.notes.trim() } : {}),
    },
  };
}

const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** Why it cannot be saved yet, or null. */
export function othersProblem(o: Others, t: ReturnType<typeof useT>): string | null {
  if (!o.hosted && !o.own) return t('own.ot.none');
  if (!o.own) return null;
  if (!o.run.trim()) return t('own.ot.run_missing');
  if (/\s/.test(o.run.trim())) return t('own.ot.run_bad');
  const port = o.port.trim();
  if (port && !(/^\d+$/.test(port) && Number(port) >= 1 && Number(port) <= 65535))
    return t('own.ot.port_bad');
  const names = envOf(o).map((e) => e.name);
  const bad = names.find((n) => !ENV_NAME.test(n));
  if (bad !== undefined) return bad ? t('own.ot.env_bad', { name: bad }) : t('own.ot.env_unnamed');
  const twice = names.find((n, i) => names.indexOf(n) !== i);
  return twice ? t('own.ot.env_twice', { name: twice }) : null;
}

export function OthersFields(p: { value: Others; onChange: (v: Others) => void }) {
  const t = useT();
  const o = p.value;
  const set = (v: Partial<Others>) => p.onChange({ ...o, ...v });
  const setEnv = (i: number, v: Partial<EnvRow>) =>
    set({ env: o.env.map((e, n) => (n === i ? { ...e, ...v } : e)) });
  const problem = othersProblem(o, t);
  const way = (key: 'hosted' | 'own') => (
    <div className="row g12 own-tool">
      <div className="col grow" style={{ minWidth: 0, gap: 2 }}>
        <span className="f13 w6">{t(`own.ot.${key}`)}</span>
        <span className="f12 t3" style={{ lineHeight: 1.5 }}>
          {t(`own.ot.${key}_sub`)}
        </span>
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={o[key]}
        aria-label={t(`own.ot.${key}`)}
        className={`cc-switch${o[key] ? ' on' : ''}`}
        style={{ flex: 'none' }}
        onClick={() => set({ [key]: !o[key] })}
      />
    </div>
  );
  return (
    <div>
      <div className="row" style={{ paddingBottom: 6 }}>
        <span className="mk-sec grow">{t('own.ot.title')}</span>
        <span className="f12 t3">{t('own.ot.sub')}</span>
      </div>
      {way('hosted')}
      {way('own')}
      {o.own ? (
        <div className="col own-dep">
          <div>
            <div className="row g12">
              <div className="grow" style={{ minWidth: 0 }}>
                <div className="ob-flab">
                  {t('own.ot.run')}
                  <span>{t('own.ot.run_hint')}</span>
                </div>
                <label className="ob-dinp">
                  <input
                    className="mono"
                    value={o.run}
                    maxLength={300}
                    spellCheck={false}
                    placeholder={t('own.ot.run_ph')}
                    aria-label={t('own.ot.run')}
                    onChange={(e) => set({ run: e.target.value })}
                  />
                  {o.run.trim() ? (
                    <span className="cc-tag cc-tag-n">
                      {t(`own.ot.run.${deployRunOf(o.run.trim())}`)}
                    </span>
                  ) : null}
                </label>
              </div>
              <div className="own-dep-port">
                <div className="ob-flab">{t('own.ot.port')}</div>
                <label className="ob-dinp">
                  <input
                    className="mono"
                    inputMode="numeric"
                    value={o.port}
                    maxLength={5}
                    placeholder="8080"
                    aria-label={t('own.ot.port')}
                    onChange={(e) => set({ port: e.target.value })}
                  />
                </label>
              </div>
            </div>
            <div className="f12 t3 own-dep-hint">{t('own.ot.port_hint')}</div>
          </div>
          <div>
            <div className="ob-flab">
              {t('own.ot.env')}
              <span>{t('own.ot.env_hint')}</span>
            </div>
            <div className="col g8">
              {o.env.map((e, i) => (
                <div key={i} className="row g8">
                  <label className="ob-dinp own-dep-name">
                    <input
                      className="mono"
                      value={e.name}
                      maxLength={64}
                      spellCheck={false}
                      placeholder="API_TOKEN"
                      aria-label={t('own.ot.env_name')}
                      onChange={(x) => setEnv(i, { name: x.target.value })}
                    />
                  </label>
                  <label className="ob-dinp grow">
                    <input
                      value={e.description}
                      maxLength={200}
                      placeholder={t('own.ot.env_desc')}
                      aria-label={t('own.ot.env_desc')}
                      onChange={(x) => setEnv(i, { description: x.target.value })}
                    />
                  </label>
                  <Checkbox
                    on={e.secret}
                    label={t('mk.cfg.secret')}
                    onChange={(secret) => setEnv(i, { secret })}
                  />
                  <button
                    type="button"
                    className="mk-host-x own-dep-x"
                    aria-label={t('own.ot.env_remove', { name: e.name })}
                    onClick={() => set({ env: o.env.filter((_, n) => n !== i) })}
                  >
                    <CloseIcon width={13} height={13} />
                  </button>
                </div>
              ))}
              {o.env.length < 30 ? (
                <div className="row">
                  <button
                    type="button"
                    className="cc-chip"
                    onClick={() =>
                      set({ env: [...o.env, { name: '', description: '', secret: false }] })
                    }
                  >
                    <PlusIcon width={12} height={12} />
                    {t('own.ot.env_add')}
                  </button>
                </div>
              ) : null}
            </div>
          </div>
          <div>
            <div className="ob-flab">
              {t('mk.svc.hosts_title')}
              <span>{t('own.ot.hosts_hint')}</span>
            </div>
            <HostChips value={o.hosts} onChange={(hosts) => set({ hosts })} />
          </div>
          <div>
            <div className="ob-flab">
              {t('own.ot.notes')}
              <span>{t('own.ot.notes_hint')}</span>
            </div>
            <textarea
              className="cc-textarea own-dep-notes"
              value={o.notes}
              maxLength={2000}
              aria-label={t('own.ot.notes')}
              onChange={(e) => set({ notes: e.target.value })}
            />
          </div>
        </div>
      ) : null}
      {problem ? (
        <div className="f12 mk-failed-text own-dep-hint" role="status">
          {problem}
        </div>
      ) : null}
    </div>
  );
}
