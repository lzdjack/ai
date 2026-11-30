// 「二、已安装的连接器和插件带来的权限」 of 角色与权限 (01 §10.7, 06 §12.2; design PC-设置-角色与权限): one card
// per installed plugin that registers permissions, whichever they are. A disabled plugin's card is
// greyed out and keeps what was granted; a plugin that is not installed shows nothing. A permission an
// upgrade added or raised can't be granted before it is reviewed in 插件市场.
import { isReadKey, type ModuleRow } from '@cloudcraft/core-protocol';
import { useT } from '@cloudcraft/ui-kit';
import { PluginMark } from './plugin-slots.tsx';

export const roleGroups = (ms: ModuleRow[]) =>
  ms.filter((m) => (m.state === 'enabled' || m.state === 'disabled') && m.permissions.length > 0);

export function RolePlugins(p: {
  modules: ModuleRow[];
  /** the keys switched on */
  on: ReadonlySet<string>;
  /** may change roles at all */
  canManage: boolean;
  onSwitch: (key: string, on: boolean) => void;
  onMarket: () => void;
}) {
  const t = useT();
  const groups = roleGroups(p.modules);
  if (!groups.length) return null;
  return (
    <>
      <div className="grp-lbl">{t('org.ext.title')}</div>
      <div className="pgrid">
        {groups.map((m) => {
          const off = m.state === 'disabled';
          const pending = !off && m.permissions.some((k) => k.pending);
          return (
            <div key={m.id} className={`pcard${off ? ' is-dim' : ''}`}>
              <div className="ph0">
                <PluginMark
                  item={{ module_id: m.id, module_name: m.name, icon: m.icon }}
                  size={16}
                />
                <span className="grow ell">{m.name}</span>
                <span className={`cc-tag org-chip ${off ? 'cc-tag-o' : 'cc-tag-g'}`}>
                  {t(off ? 'org.ext.off' : 'org.ext.on')}
                </span>
              </div>
              {m.permissions.map((k) => {
                const on = p.on.has(k.key);
                const may =
                  p.canManage && !off && (m.manage.allowed || k.gate.allowed) && (on || !k.pending);
                return (
                  <div key={k.key} className="row g8 org-perm">
                    <div className="col grow" style={{ minWidth: 0 }}>
                      <span className="row g6" style={{ minWidth: 0 }}>
                        <span className="f12 w6 ell">{k.name}</span>
                        {k.risk_level === 'high' ? (
                          <span className="cc-tag cc-tag-r org-chip">{t('org.ext.high')}</span>
                        ) : null}
                      </span>
                      <span className="f11 t3 ell">
                        {t(
                          off
                            ? 'org.ext.off_sub'
                            : k.pending
                              ? 'org.ext.pending_sub'
                              : k.risk_level === 'high'
                                ? 'org.ext.high_sub'
                                : isReadKey(k.key)
                                  ? 'org.ext.read_sub'
                                  : 'org.ext.use_sub',
                        )}
                      </span>
                    </div>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={on}
                      aria-label={k.name}
                      className="cc-switch"
                      disabled={!may}
                      onClick={() => p.onSwitch(k.key, !on)}
                    />
                  </div>
                );
              })}
              {off || pending ? (
                <div className="row g8 f11 org-perm">
                  <span className="t3 grow">
                    {t(off ? 'org.ext.off_foot' : 'org.ext.pending_foot')}
                  </span>
                  <button type="button" className="ob-lnk f11 w6" onClick={p.onMarket}>
                    {t(off ? 'org.ext.enable' : 'org.ext.review')}
                  </button>
                </div>
              ) : null}
            </div>
          );
        })}
      </div>
    </>
  );
}
