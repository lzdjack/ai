// A plugin's card in 设置 → 我的账号 (01 §10.14; 06 §2.10 personal_exec): an enabled plugin whose settings
// hold a secret of each person's own. The plugin's settings describe the form; what is saved is that
// person's level of them, sealed like any personal account and used only for what they do themselves.
import type { ModuleRow, PluginSettingField, PluginSettingsView } from '@cloudcraft/core-protocol';
import { Card, CheckBoldIcon, useT } from '@cloudcraft/ui-kit';
import { useState } from 'react';
import { errText } from './onboarding-parts.tsx';
import type { PluginSettingsCalls } from './plugin-settings.tsx';
import { PluginMark } from './plugin-slots.tsx';
import { SealedNote } from './sealed.tsx';
import { SmallDialog } from './settings-parts.tsx';

export interface PluginAccount {
  module: ModuleRow;
  view: PluginSettingsView;
}

/** One's own sign-in to the plugin's system: the secrets, and the plain text around them. */
const accountFields = (v: PluginSettingsView): PluginSettingField[] =>
  v.fields.filter((f) => f.scope === 'user' && f.type === 'string' && !f.enum);

/** The enabled plugins that take a secret of one's own. */
export async function readPluginAccounts(
  calls: PluginSettingsCalls & { modules(): Promise<{ items: ModuleRow[] }> },
): Promise<PluginAccount[]> {
  const on = (await calls.modules()).items.filter(
    (m) => m.state === 'enabled' && m.contributes.configuration,
  );
  const all = await Promise.all(
    on.map((module) =>
      calls.settings(module.id).then(
        (view) => ({ module, view }),
        () => null, // switched off in between
      ),
    ),
  );
  return all.filter((x): x is PluginAccount => !!x && accountFields(x.view).some((f) => f.secret));
}

export function PluginAccountCard(p: {
  account: PluginAccount;
  calls: PluginSettingsCalls;
  onChanged: () => void;
}) {
  const t = useT();
  const { module: m, view } = p.account;
  const fields = accountFields(view);
  const { values, secrets } = view.user;
  const has = (f: PluginSettingField) => (f.secret ? f.key in secrets : f.key in values);
  const ready = fields.every((f) => !f.secret || has(f));
  const any = fields.some(has);
  const [v, setV] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [removing, setRemoving] = useState(false);
  const typed = Object.entries(v).filter(([, x]) => x.trim());
  const filled = fields.every((f) => !f.secret || has(f) || v[f.key]?.trim());

  const put = async (next: Record<string, unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await p.calls.saveSettings(m.id, { scope: 'user', values: next });
      setV({});
      setRemoving(false);
      p.onChanged();
      return true;
    } catch (e) {
      setError(errText(e));
      return false;
    } finally {
      setBusy(false);
    }
  };
  const save = async () => {
    setSaved(await put(Object.fromEntries(typed.map(([k, x]) => [k, x.trim()]))));
  };

  return (
    <Card className="col g8" style={{ padding: '11px 14px 12px', minWidth: 0 }}>
      <div className="row g6">
        <PluginMark item={{ module_id: m.id, module_name: m.name, icon: m.icon }} size={19} />
        <span className="f13 w7 ell">{m.name}</span>
        <span className="cc-tag cc-tag-n cn-tag">{t('ac.plugin')}</span>
        <span className="grow" />
        {ready ? (
          <span className="row g4 f12 w6 st-yes">
            <CheckBoldIcon width={12} height={12} />
            {t('ac.set')}
          </span>
        ) : (
          <span className="f12 w6 st-todo">{t('ac.unset')}</span>
        )}
      </div>
      <div className="row g10" style={{ alignItems: 'flex-start' }}>
        {fields.map((f) => (
          <label key={f.key} className="col grow" style={{ minWidth: 0, gap: 4 }}>
            <span className="f12 t2 w6 ell">{f.title}</span>
            <input
              className="wb-input wb-acct-input"
              type={f.secret ? 'password' : 'text'}
              autoComplete="off"
              value={v[f.key] ?? ''}
              placeholder={
                f.secret
                  ? f.key in secrets
                    ? `•••• ${secrets[f.key]}`
                    : undefined
                  : String(values[f.key] ?? '')
              }
              onChange={(e) => {
                setV({ ...v, [f.key]: e.target.value });
                setSaved(false);
              }}
              onKeyDown={(e) => e.key === 'Enter' && typed.length && filled && !busy && void save()}
            />
          </label>
        ))}
      </div>
      <SealedNote />
      <div className="f12 t3 ell">{t(ready ? 'ac.plugin.sub' : 'ac.unset.sub')}</div>
      {error ? (
        <div className="f12 cn-bad">{error}</div>
      ) : saved ? (
        <div className="f12 st-yes">{t('pl.settings.saved')}</div>
      ) : null}
      <div className="row g8" style={{ marginTop: 'auto' }}>
        {typed.length || !ready ? (
          <button
            type="button"
            className="cc-btn cc-btn-xs cc-btn-pri"
            disabled={busy || !typed.length || !filled}
            onClick={() => void save()}
          >
            {t(busy ? 'pl.settings.saving' : 'rel.acct.save')}
          </button>
        ) : null}
        <span className="f12 t3 grow ell">{t('ac.only_you')}</span>
        {any ? (
          <button
            type="button"
            className="cc-btn cc-btn-xs cc-btn-ghost"
            style={{ color: 'var(--ink-red)' }}
            disabled={busy}
            onClick={() => setRemoving(true)}
          >
            {t('ac.remove')}
          </button>
        ) : null}
      </div>
      {removing ? (
        <SmallDialog
          title={t('ac.remove.title', { name: m.name })}
          body={
            <div className="f13 t2" style={{ marginTop: 10, lineHeight: 1.6 }}>
              {t('ac.plugin.remove')}
            </div>
          }
          action={t('ac.remove')}
          cancel={t('ob.cancel')}
          danger
          busy={busy}
          error={error}
          onClose={() => setRemoving(false)}
          onSubmit={() => void put(Object.fromEntries(fields.map((f) => [f.key, null])))}
        />
      ) : null}
    </Card>
  );
}
