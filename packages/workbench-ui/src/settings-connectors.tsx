// 设置 → 连接器 (P11b; design PC-设置-连接器, 01 §10): every authorized outside system by what it is for —
// the workspace's shared connectors and, marked 仅我自己, the caller's own accounts on them. New ones and
// edits open the wizard's connector drawer; a delete can be undone for five seconds. Which platforms there
// are comes from the installed plugins only.
import type {
  CollectStatus,
  ConnectorRow,
  PersonalAccountRow,
  PluginInfo,
} from '@cloudcraft/core-protocol';
import { Card, PlusIcon, RocketIcon, ScrollArea, useT } from '@cloudcraft/ui-kit';
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { ago, type IntakeCalls } from './intake-parts.tsx';
import { AiAccessDialog } from './ai-access-dialog.tsx';
import { ConnectorDrawer } from './onboarding-drawers.tsx';
import { Mark, errText } from './onboarding-parts.tsx';
import { UndoBar, useOpLog } from './oplog.tsx';
import type { SettingsCalls } from './release-config.tsx';
import { PageHead, Pick, addressOf, type PlatformCalls } from './settings-parts.tsx';
import { SettingsLeft, type SettingsNav } from './settings.tsx';

const GROUPS = ['code', 'ticket', 'other'] as const;
type Group = (typeof GROUPS)[number];
type Scope = 'all' | 'shared' | 'mine';
const groupOf = (category: string): Group =>
  category === 'code_source' ? 'code' : category === 'ticket_source' ? 'ticket' : 'other';

export function SettingsConnectors(p: {
  calls: SettingsCalls;
  platform: PlatformCalls;
  intake: IntakeCalls;
  nav: SettingsNav;
  /** the first-run wizard, at its connectors step */
  onOpenWizard: () => void;
  /** the plugin market, where a newer version of a connector's plugin is */
  onMarket?: () => void;
  onChanged?: () => void;
}) {
  const t = useT();
  const { calls, platform, intake } = p;
  const [connectors, setConnectors] = useState<ConnectorRow[] | null>(null);
  const [plugins, setPlugins] = useState<PluginInfo[]>([]);
  const [accounts, setAccounts] = useState<PersonalAccountRow[]>([]);
  const [sources, setSources] = useState<CollectStatus[]>([]);
  const [filter, setFilter] = useState<'all' | Group>('all');
  const [scope, setScope] = useState<Scope>('all');
  const [drawer, setDrawer] = useState<{ id?: string; plugin?: string } | null>(null);
  /** the connector whose 「AI 能看哪些代码」 is open */
  const [access, setAccess] = useState<string | null>(null);
  const [undo, setUndo] = useState<{ eventId: string; what: string } | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const [cs, pl] = await Promise.all([calls.connectors(), calls.plugins()]);
      setPlugins(pl);
      setConnectors(cs);
      platform.accounts().then(setAccounts, () => setAccounts([]));
      intake.sources().then(setSources, () => setSources([]));
    } catch (e) {
      setError(errText(e));
    }
  }, [calls, platform, intake]);
  useEffect(() => {
    void load();
  }, [load]);
  const changed = () => {
    void load();
    p.onChanged?.();
  };
  const opLog = useOpLog({ calls, onRestored: changed });

  const all = connectors ?? [];
  const mine = accounts.filter((a) => a.account);
  const inGroup = (g: Group) => ({
    shared: scope === 'mine' ? [] : all.filter((c) => groupOf(c.category) === g),
    mine: scope === 'shared' ? [] : mine.filter((a) => groupOf(a.category) === g),
  });
  const count = (g: Group) => {
    const x = inGroup(g);
    return x.shared.length + x.mine.length;
  };
  const total = GROUPS.reduce((n, g) => n + count(g), 0);
  const pluginOf = (id: string) => plugins.find((x) => x.id === id);
  const unused = plugins.filter((x) => !all.some((c) => c.plugin_id === x.id));
  const accessOf = access ? all.find((c) => c.id === access) : undefined;
  const editing = drawer?.id ? all.find((c) => c.id === drawer.id) : undefined;

  const card = (o: {
    key: string;
    plugin?: PluginInfo;
    name: string;
    tag: ReactNode;
    address?: string;
    state: ReactNode;
    detail: ReactNode;
    foot: string;
    action: ReactNode;
    failed?: boolean;
  }) => (
    <div key={o.key} className={`cn-card${o.failed ? ' is-bad' : ''}`}>
      <div className="row g10">
        <Mark plugin={o.plugin} name={o.name} size={34} />
        <div className="grow" style={{ minWidth: 0 }}>
          <div className="row g6">
            <b className="f13 ell">{o.name}</b>
            {o.tag}
          </div>
          {o.address ? (
            <div className="mono f11 t3 ell" style={{ marginTop: 2 }}>
              {o.address}
            </div>
          ) : null}
        </div>
        {o.state}
      </div>
      <div className={`f12 ell ${o.failed ? 'cn-bad' : 't2'}`}>{o.detail}</div>
      <div className="cn-ft">
        <span className="ell">{o.foot}</span>
        <span className="cn-act">{o.action}</span>
      </div>
    </div>
  );

  const shared = (c: ConnectorRow) => {
    const g = groupOf(c.category);
    const s = sources.find((x) => x.connector_id === c.id);
    const off = c.status === 'disabled';
    const bad = !off && !!c.auth_failed;
    const cut = s?.last_ok_at
      ? Math.floor((Date.now() - new Date(s.last_ok_at).getTime()) / 60_000)
      : null;
    const u = c.usage;
    const token = <span className="mono">{c.credential_hint}</span>;
    return card({
      key: c.id,
      plugin: pluginOf(c.plugin_id),
      name: c.name,
      tag: <span className="cc-tag cc-tag-n cn-tag">{t('ik.cd.shared')}</span>,
      address: addressOf(c.config),
      state: off ? (
        <span className="cc-tag cc-tag-n">{t('cn.off')}</span>
      ) : bad ? (
        <span className="cc-tag cc-tag-r">{t('cn.expired')}</span>
      ) : (
        <span className="cc-tag cc-tag-g">{t('cn.ok')}</span>
      ),
      failed: bad,
      detail: bad ? (
        <>
          {cut === null ? t('cn.cut_never') : t('cn.cut', { min: cut })}
          {s?.last_run?.error ? (
            <span className="mono"> {s.last_run.error.split('\n')[0]}</span>
          ) : null}
        </>
      ) : off ? (
        t('cn.off.note')
      ) : g === 'ticket' ? (
        s ? (
          t('cn.ticket', {
            min: Math.round(s.poll_interval_sec / 60),
            n: u?.triggers ?? 0,
          })
        ) : (
          t('cn.ticket.none')
        )
      ) : g === 'code' ? (
        <>
          {t('cn.token')} {token}
          {t('cn.code', { n: u?.repos ?? 0 })}
        </>
      ) : (
        <>
          {t('cn.token')} {token}
          {u?.release_configs ? t('cn.release', { n: u.release_configs }) : null}
        </>
      ),
      foot: bad
        ? t('cn.foot.bad')
        : g === 'ticket' && s?.last_ok_at
          ? t('cn.foot.sync', { ago: ago(t, s.last_ok_at) })
          : u?.projects
            ? t('cn.foot.projects', { n: u.projects })
            : t('cn.foot.unused'),
      action: bad ? (
        <button
          type="button"
          className="cc-btn cc-btn-xs cc-btn-pri"
          onClick={() => setDrawer({ id: c.id })}
        >
          {t('ik.src.renew')}
        </button>
      ) : (
        <span className="row g12">
          {c.ai_access && !off ? (
            <button type="button" className="ob-lnk w6" onClick={() => setAccess(c.id)}>
              {t('cn.ai.open')}
            </button>
          ) : null}
          <button type="button" className="ob-lnk w6" onClick={() => setDrawer({ id: c.id })}>
            {t(g === 'ticket' ? 'cn.edit.ticket' : 'cn.edit')}
          </button>
        </span>
      ),
    });
  };
  const own = (a: PersonalAccountRow) =>
    card({
      key: `me-${a.connector_id}`,
      plugin: pluginOf(a.plugin_id),
      name: a.connector_name,
      tag: <span className="cc-tag cc-tag-o cn-tag">{t('cn.mine')}</span>,
      address: addressOf(all.find((c) => c.id === a.connector_id)?.config),
      state: <span className="cc-tag cc-tag-g">{t('cn.set')}</span>,
      detail: (
        <>
          {t('cn.mine.who')} <span className="mono">{a.account!.identity ?? a.account!.hint}</span>
          {t(a.category === 'code_source' ? 'cn.mine.merge' : 'cn.mine.release')}
        </>
      ),
      foot: t('cn.mine.at', { at: ago(t, a.account!.updated_at) }),
      action: (
        <button type="button" className="ob-lnk w6" onClick={() => p.nav.onNav?.('accounts')}>
          {t('cn.mine.edit')}
        </button>
      ),
    });

  return (
    <>
      <SettingsLeft nav={p.nav} />
      <main className="glass panel col grow wb-main">
        <PageHead title={t('set.nav.connectors')} sub={t('cn.sub')}>
          {opLog.button}
          <button
            type="button"
            className="cc-btn cc-btn-md cc-btn-pri"
            disabled={!plugins.length}
            onClick={() => setDrawer({})}
          >
            <PlusIcon width={14} height={14} strokeWidth={2.4} />
            {t('cn.new')}
          </button>
        </PageHead>
        <ScrollArea style={{ flex: 1, minHeight: 0 }}>
          <div className="col g10" style={{ padding: '14px 22px 22px' }}>
            {error ? <div className="ob-err">{error}</div> : null}
            {!connectors ? (
              error ? null : (
                <div className="f13 t3">{t('set.loading')}</div>
              )
            ) : (
              <>
                <div className="row g8">
                  {(['all', ...GROUPS] as const).map((g) => (
                    <button
                      key={g}
                      type="button"
                      className={`cn-fc${filter === g ? ' is-on' : ''}`}
                      aria-pressed={filter === g}
                      onClick={() => setFilter(g)}
                    >
                      {t(`cn.f.${g}`)}
                      <em>{g === 'all' ? total : count(g)}</em>
                    </button>
                  ))}
                  <span className="grow" />
                  <Pick
                    value={scope}
                    prefix={t('cn.scope')}
                    options={(['all', 'shared', 'mine'] as const).map(
                      (s) => [s, t(`cn.scope.${s}`)] as const,
                    )}
                    onChange={setScope}
                  />
                </div>
                {GROUPS.filter((g) => filter === 'all' || filter === g).map((g) => {
                  const x = inGroup(g);
                  const more = g === 'other' && scope !== 'mine';
                  if (!x.shared.length && !x.mine.length && !more && filter === 'all') return null;
                  return (
                    <div key={g} className="col g10">
                      <div className="row g8" style={{ marginTop: 4 }}>
                        <b className="f13 w7">{t(`cn.g.${g}`)}</b>
                        <span className="f12 t3">{t(`cn.g.${g}.sub`)}</span>
                      </div>
                      {x.shared.length || x.mine.length || more ? (
                        <div className="cn-grid">
                          {x.shared.map(shared)}
                          {x.mine.map(own)}
                          {more ? (
                            <div className="cn-card is-dash">
                              <div className="row g6">
                                <PlusIcon
                                  width={15}
                                  height={15}
                                  strokeWidth={2.4}
                                  style={{ color: 'var(--ink-blue)' }}
                                />
                                <b className="f13">{t('cn.more')}</b>
                              </div>
                              <div className="f12 t3" style={{ lineHeight: 1.5 }}>
                                {t(unused.length ? 'cn.more.sub' : 'cn.more.none')}
                              </div>
                              <div className="row g6" style={{ marginTop: 2, flexWrap: 'wrap' }}>
                                {(unused.length ? unused : plugins).map((x) => (
                                  <button
                                    key={x.id}
                                    type="button"
                                    className="cc-tag cc-tag-n cn-add"
                                    onClick={() => setDrawer({ plugin: x.id })}
                                  >
                                    {x.name}
                                  </button>
                                ))}
                              </div>
                            </div>
                          ) : null}
                        </div>
                      ) : (
                        <div className="f12 t3">{t('cn.empty')}</div>
                      )}
                    </div>
                  );
                })}
              </>
            )}
          </div>
        </ScrollArea>
        {undo ? (
          <UndoBar
            key={undo.eventId}
            calls={calls}
            eventId={undo.eventId}
            what={undo.what}
            onDone={(undone) => {
              setUndo(null);
              opLog.refresh();
              if (undone) changed();
            }}
          />
        ) : null}
      </main>
      <aside className="glass panel col g12 wb-rail">
        <Card className="cn-hint" style={{ padding: '12px 14px' }}>
          <div className="row g6">
            <RocketIcon width={14} height={14} style={{ color: 'var(--ink-blue)' }} />
            <span className="f13 w7 grow">{t('cn.wizard')}</span>
          </div>
          <div className="f12 t2" style={{ marginTop: 6, lineHeight: 1.6 }}>
            {t('cn.wizard.sub')}
          </div>
          <button
            type="button"
            className="cc-btn cc-btn-sm cc-btn-pri"
            style={{ width: '100%', justifyContent: 'center', marginTop: 10 }}
            onClick={p.onOpenWizard}
          >
            {t('cn.wizard.go')}
          </button>
        </Card>
        <Card style={{ padding: '12px 14px' }}>
          <div className="wb-mini">{t('cn.where')}</div>
          <div className="f12 t3" style={{ margin: '4px 0 2px' }}>
            {t('cn.where.sub')}
          </div>
          {(
            [
              ['code', 'g'],
              ['ticket', 'b'],
              ['release', 'o'],
              ['notify', 'p'],
            ] as const
          ).map(([k, tone]) => (
            <div key={k} className="row g8 f12 t2 cn-where">
              <span className={`cc-tag cc-tag-${tone}`}>{t(`cn.where.${k}`)}</span>
              <span>{t(`cn.where.${k}.d`)}</span>
            </div>
          ))}
        </Card>
        <Card style={{ padding: '12px 14px' }}>
          <div className="wb-mini">{t('cn.mine.note')}</div>
          <div className="f12 t2" style={{ marginTop: 6, lineHeight: 1.6 }}>
            {t('cn.mine.note.sub')}
          </div>
        </Card>
      </aside>
      {drawer && (editing || !drawer.id) ? (
        <ConnectorDrawer
          calls={calls}
          plugins={plugins}
          initialPlugin={
            drawer.plugin ??
            (filter === 'all' ? undefined : plugins.find((x) => groupOf(x.category) === filter)?.id)
          }
          connector={editing}
          onClose={() => setDrawer(null)}
          onTouched={changed}
          onMarket={p.onMarket}
          onSaved={() => {
            setDrawer(null);
            changed();
          }}
          onDeleted={(_, eventId) => {
            if (editing) setUndo({ eventId, what: `${t('ol.type.connectors')} ${editing.name}` });
            opLog.refresh();
            setDrawer(null);
            changed();
          }}
        />
      ) : null}
      {accessOf?.ai_access ? (
        <AiAccessDialog
          calls={calls}
          connector={accessOf}
          access={accessOf.ai_access}
          onClose={() => {
            setAccess(null);
            // someone else may have changed it meanwhile: opened again, it shows what is there now
            changed();
          }}
          onSaved={() => {
            setAccess(null);
            opLog.refresh();
            changed();
          }}
        />
      ) : null}
      {opLog.drawer}
    </>
  );
}
