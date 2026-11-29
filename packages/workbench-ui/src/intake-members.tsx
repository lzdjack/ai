// 设置 → 成员与身份 (06 §4.4; 01 §10.7; design PC-设置-成员与身份): the collected reports still lacking a
// fixer with their three ways out, and each member's identity in every ticket system — what intake
// matches a report's assignee against. Departments, roles and invitations come with P10.
import type {
  ConnectorRow,
  IdentityIssueRow,
  IdentityRow,
  PluginInfo,
  ResolveIdentityIssueRequest,
} from '@cloudcraft/core-protocol';
import { Avatar, Card, ScrollArea, useT } from '@cloudcraft/ui-kit';
import { useCallback, useEffect, useState } from 'react';
import { FixerDialog, type FixerWay } from './fixer-dialog.tsx';
import {
  SourceTag,
  mayDo,
  platformOf,
  roleLabel,
  type IntakeCalls,
  type Person,
} from './intake-parts.tsx';
import { errText } from './onboarding-parts.tsx';
import { useOpLog } from './oplog.tsx';
import type { SettingsCalls } from './release-config.tsx';
import { SettingsLeft, type SettingsNav } from './settings.tsx';

const ADMIN = ['ws_owner', 'ws_admin'];

export function IntakeMembers(p: {
  calls: SettingsCalls;
  intake: IntakeCalls;
  nav: SettingsNav;
  /** the signed-in user, for greying what the caller may not do */
  meId: string;
  onChanged?: () => void;
}) {
  const t = useT();
  const { calls, intake } = p;
  const [people, setPeople] = useState<Person[] | null>(null);
  const [identities, setIdentities] = useState<IdentityRow[]>([]);
  const [issues, setIssues] = useState<IdentityIssueRow[]>([]);
  const [connectors, setConnectors] = useState<ConnectorRow[]>([]);
  const [plugins, setPlugins] = useState<PluginInfo[]>([]);
  const [dialog, setDialog] = useState<{ issue: IdentityIssueRow; way: FixerWay } | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const [ps, ids, cs, pl] = await Promise.all([
        intake.people(),
        intake.identities(),
        calls.connectors(),
        calls.plugins(),
      ]);
      setIdentities(ids);
      setConnectors(cs);
      setPlugins(pl);
      setPeople(ps);
      intake.issues().then(
        (xs) => setIssues(xs.filter((x) => x.status === 'open')),
        () => setIssues([]),
      );
    } catch (e) {
      setError(errText(e));
    }
  }, [calls, intake]);
  useEffect(() => {
    void load();
  }, [load]);

  const me = people?.find((x) => x.id === p.meId);
  const sources = connectors.filter((c) => c.category === 'ticket_source');
  const connector = (id: string) => connectors.find((c) => c.id === id);
  const canBind = mayDo(me, 'core:members:manage');

  const resolve = async (body: ResolveIdentityIssueRequest) => {
    await intake.resolveIssue(dialog!.issue.id, body);
    setDialog(null);
    await load();
    p.onChanged?.();
  };
  const unbind = async (id: string) => {
    try {
      await intake.unbind(id);
      await load();
    } catch (e) {
      setError(errText(e));
    }
  };

  const way = (issue: IdentityIssueRow, w: FixerWay, label: string, cls: string) => {
    const perm = {
      bind: 'core:members:manage',
      temp: 'core:tickets:create',
      cancel: 'core:tickets:cancel',
    }[w];
    return (
      <button
        type="button"
        className={`cc-btn cc-btn-xs ${cls}`}
        style={w === 'cancel' ? { color: 'var(--ink-red)' } : undefined}
        disabled={!mayDo(me, perm)}
        onClick={() => setDialog({ issue, way: w })}
      >
        {label}
      </button>
    );
  };
  const opLog = useOpLog({ calls, onRestored: () => void load() });

  return (
    <>
      <SettingsLeft nav={p.nav} counts={{ connectors: connectors.length || '' }} />
      <main className="glass panel col grow wb-main">
        <header className="wb-head row g10">
          <div className="col grow">
            <h1>{t('ik.mem.title')}</h1>
            <div className="f12 t3" style={{ marginTop: 2 }}>
              {t('ik.mem.sub')}
            </div>
          </div>
          {opLog.button}
        </header>
        <ScrollArea style={{ flex: 1, minHeight: 0 }}>
          <div className="col g10" style={{ padding: '12px 22px 22px' }}>
            {error ? <div className="ob-err">{error}</div> : null}
            {issues.length ? (
              <Card
                style={{
                  padding: '9px 12px 6px',
                  boxShadow: '0 0 0 1.5px color-mix(in srgb, var(--orange) 45%, transparent)',
                }}
              >
                <div className="row g8" style={{ marginBottom: 4 }}>
                  <span className="ik-warn">!</span>
                  <span className="f13 w7">{t('ik.iss.title')}</span>
                  <span className="cc-tag cc-tag-o" style={{ height: 19, fontSize: 10.5 }}>
                    {issues.length}
                  </span>
                  <span className="f11 t3 grow">{t('ik.iss.sub')}</span>
                </div>
                {issues.map((x) => (
                  <div
                    key={x.id}
                    className="row g8"
                    style={{ padding: '6px 0', borderTop: '1px solid var(--hair)' }}
                  >
                    <SourceTag connector={connector(x.connector_id)} connectors={connectors} />
                    <span className="mono f12 w6">{x.ticket_no}</span>
                    <span className="f12 t2 ell grow" style={{ minWidth: 0 }}>
                      {x.external_id
                        ? t('ik.iss.who', {
                            name: x.external_display ?? x.external_id,
                            id: x.external_id,
                          })
                        : t('ik.iss.nobody')}
                    </span>
                    {x.external_id ? way(x, 'bind', t('ik.iss.bind'), 'cc-btn-pri') : null}
                    {way(x, 'temp', t('ik.iss.temp'), 'cc-btn-glass')}
                    {way(x, 'cancel', t('ik.iss.cancel'), 'cc-btn-ghost')}
                  </div>
                ))}
              </Card>
            ) : null}
            <Card style={{ padding: '10px 14px 4px' }}>
              <div className="row g8" style={{ marginBottom: 5 }}>
                <span className="wb-sec grow">{t('ik.mem.list', { n: people?.length ?? 0 })}</span>
              </div>
              {!people ? (
                <div className="f12 t3" style={{ padding: '8px 0' }}>
                  {t('set.loading')}
                </div>
              ) : (
                <table className="wb-tbl ik-mtbl">
                  <thead>
                    <tr>
                      <th>{t('ik.mem.c.name')}</th>
                      <th>{t('ik.mem.c.email')}</th>
                      {sources.map((c) => (
                        <th key={c.id}>{t('ik.mem.c.identity', { name: c.name })}</th>
                      ))}
                      <th>{t('ik.mem.c.role')}</th>
                      <th style={{ width: 70 }}>{t('ik.mem.c.status')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {people.map((m) => (
                      <tr key={m.id}>
                        <td>
                          <div className="row g6">
                            <Avatar
                              name={m.name}
                              label={m.name.slice(0, 1)}
                              size={24}
                              fontSize={10}
                            />
                            <span className="w6 ell">{m.name}</span>
                          </div>
                        </td>
                        <td className="mono f11 t2 ell">{m.email}</td>
                        {sources.map((c) => {
                          const id = identities.find(
                            (x) => x.user_id === m.id && x.connector_id === c.id,
                          );
                          return (
                            <td key={c.id} className="mono f11 t2">
                              {id ? (
                                <span className="row g6">
                                  <span className="ell" title={id.external_id}>
                                    {id.external_display || id.external_id}
                                  </span>
                                  {canBind ? (
                                    <button
                                      type="button"
                                      className="ob-lnk f11 ik-unb"
                                      onClick={() => void unbind(id.id)}
                                    >
                                      {t('ik.mem.unbind')}
                                    </button>
                                  ) : null}
                                </span>
                              ) : (
                                '—'
                              )}
                            </td>
                          );
                        })}
                        <td>
                          <span className="row g4">
                            {m.roles.map((r) =>
                              ADMIN.includes(r) ? (
                                <span
                                  key={r}
                                  className="cc-tag cc-tag-b"
                                  style={{ height: 19, fontSize: 10.5 }}
                                >
                                  {roleLabel(t, r)}
                                </span>
                              ) : r === 'proj_lead' ? (
                                <span
                                  key={r}
                                  className="cc-tag cc-tag-p"
                                  style={{ height: 19, fontSize: 10.5 }}
                                >
                                  {roleLabel(t, r)}
                                </span>
                              ) : (
                                <span key={r} className="f11 t3">
                                  {roleLabel(t, r)}
                                </span>
                              ),
                            )}
                          </span>
                        </td>
                        <td>
                          <span className="cc-tag cc-tag-g" style={{ height: 19, fontSize: 10.5 }}>
                            {t('ik.mem.active')}
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </Card>
          </div>
        </ScrollArea>
      </main>
      {opLog.drawer}
      {dialog ? (
        <FixerDialog
          issue={dialog.issue}
          platform={platformOf(connector(dialog.issue.connector_id), plugins)}
          people={people ?? []}
          identities={identities}
          me={me}
          initial={dialog.way}
          onClose={() => setDialog(null)}
          onResolve={resolve}
        />
      ) : null}
    </>
  );
}
