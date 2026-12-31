// The general 「插件设置」 drawer (06 §12.2 items 4–5): drawn from the plugin's
// `contributes.configuration`, one tab per level its fields belong to (空间 / 项目 / 个人, by each
// field's `scope`); a level the caller may not change shows read-only. A secret field is sealed on the
// server and never comes back: it shows that one is saved, typing replaces it, 清除 removes it.
import type {
  PluginSettingField,
  PluginSettingLevel,
  PluginSettingScope,
  PluginSettingsView,
  PluginViewItem,
  SavePluginSettingsRequest,
} from '@cloudcraft/core-protocol';
import { GearIcon, LockIcon, Seg, useT } from '@cloudcraft/ui-kit';
import { useEffect, useMemo, useState } from 'react';
import { Drawer } from './onboarding-drawers.tsx';
import { errText } from './onboarding-parts.tsx';
import { Pick as PickMenu } from './settings-parts.tsx';
import { PluginMark } from './plugin-slots.tsx';

export interface PluginSettingsCalls {
  settings(moduleId: string, projectId?: string): Promise<PluginSettingsView>;
  /** key: 对话里「差一步，你来填」那张卡的编号；没有就是平常存一次 */
  saveSettings(
    moduleId: string,
    body: SavePluginSettingsRequest,
    key?: string,
  ): Promise<PluginSettingsView>;
}

/** What a field holds in the form: text for inputs, a flag for a switch; null: a secret to clear. */
type Draft = Record<string, string | boolean | null>;

const levelOf = (v: PluginSettingsView, s: PluginSettingScope): PluginSettingLevel | null =>
  s === 'project' ? v.project : v[s];

function draftOf(fields: PluginSettingField[], l: PluginSettingLevel): Draft {
  return Object.fromEntries(
    fields.map((f) => {
      const v = l.values[f.key];
      if (f.secret) return [f.key, ''];
      if (f.type === 'boolean') return [f.key, v === true];
      return [f.key, v === undefined ? '' : String(v)];
    }),
  );
}

/** Only what changed: a key left out stays, null clears it, a secret left empty is kept. */
function changesOf(fields: PluginSettingField[], l: PluginSettingLevel, d: Draft) {
  const out: Record<string, unknown> = {};
  for (const f of fields) {
    const now = d[f.key];
    if (f.secret) {
      if (now === null) out[f.key] = null;
      else if (typeof now === 'string' && now) out[f.key] = now;
      continue;
    }
    const was = l.values[f.key];
    if (f.type === 'boolean') {
      if (now !== (was === true)) out[f.key] = now;
      continue;
    }
    const text = String(now ?? '').trim();
    if (text === (was === undefined ? '' : String(was))) continue;
    out[f.key] = text === '' ? null : f.type === 'number' ? Number(text) : text;
  }
  return out;
}

export function PluginSettingsDrawer(p: {
  calls: PluginSettingsCalls;
  plugin: Pick<PluginViewItem, 'module_id' | 'module_name' | 'icon'>;
  /** the project a ticket belongs to: its level shows too */
  projectId?: string;
  /** 从对话里的卡打开的：先停在要填的那一层，存好就关上 */
  start?: { key: string; scope: PluginSettingScope; onSaved: () => void };
  onClose: () => void;
}) {
  const t = useT();
  const [view, setView] = useState<PluginSettingsView | null>(null);
  const [scope, setScope] = useState<PluginSettingScope>('workspace');
  const [draft, setDraft] = useState<Draft>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    let live = true;
    p.calls.settings(p.plugin.module_id, p.projectId).then(
      (v) => {
        if (!live) return;
        setView(v);
        // the first level the caller may change, else the first there is
        const scopes = scopesOf(v);
        setScope(
          scopes.find((s) => s === p.start?.scope) ??
            scopes.find((s) => levelOf(v, s)?.editable) ??
            scopes[0] ??
            'workspace',
        );
      },
      (e: unknown) => live && setError(errText(e)),
    );
    return () => {
      live = false;
    };
  }, [p.calls, p.plugin.module_id, p.projectId, p.start?.scope]);

  const fields = useMemo(() => view?.fields.filter((f) => f.scope === scope) ?? [], [view, scope]);
  const level = view ? levelOf(view, scope) : null;
  useEffect(() => {
    if (level) setDraft(draftOf(fields, level));
  }, [fields, level]);

  const changes = level ? changesOf(fields, level, draft) : {};
  const dirty = Object.keys(changes).length > 0;
  const save = () => {
    if (!view || !level || !dirty || busy) return;
    setBusy(true);
    setError(null);
    p.calls
      .saveSettings(
        p.plugin.module_id,
        {
          scope,
          ...(scope === 'project' && p.projectId ? { project_id: p.projectId } : {}),
          values: changes,
          was: Object.fromEntries(
            fields.filter((f) => !f.secret).map((f) => [f.key, level.values[f.key] ?? null]),
          ),
        },
        p.start?.key,
      )
      // read again with the project: the answer to a save carries only the level saved
      .then(() => p.calls.settings(p.plugin.module_id, p.projectId))
      .then(
        (v) => {
          setView(v);
          setSaved(true);
          p.start?.onSaved();
        },
        (e: unknown) => setError(errText(e)),
      )
      .finally(() => setBusy(false));
  };

  const set = (k: string, v: string | boolean | null) => {
    setDraft({ ...draft, [k]: v });
    setSaved(false);
  };
  const scopes = view ? scopesOf(view) : [];
  const readOnly = !level?.editable;

  const input = (f: PluginSettingField) => {
    const v = draft[f.key];
    if (f.type === 'boolean')
      return (
        <button
          type="button"
          role="switch"
          aria-checked={v === true}
          aria-label={f.title}
          className="cc-switch"
          disabled={readOnly}
          onClick={() => set(f.key, v !== true)}
        />
      );
    if (f.enum)
      return (
        <PickMenu
          value={typeof v === 'string' ? v : ''}
          options={[['', t('pl.settings.unset')] as const, ...f.enum.map((o) => [o, o] as const)]}
          className="cc-select-lg"
          disabled={readOnly}
          label={f.title}
          style={{ display: 'block' }}
          onChange={(o) => set(f.key, o)}
        />
      );
    const hint = level?.secrets[f.key];
    const stored = f.secret && hint !== undefined;
    // kept for the address the service was at: never sent, filled in again (06 §12.7 第 8 条)
    const stale = f.secret && !!level?.stale.includes(f.key);
    return (
      <div className="row g10">
        <label className="ob-dinp grow">
          {f.secret ? <LockIcon width={15} height={15} /> : null}
          <input
            className={f.secret || f.type === 'number' ? 'mono' : undefined}
            type={f.secret ? 'password' : f.type === 'number' ? 'number' : 'text'}
            autoComplete="off"
            disabled={readOnly || v === null}
            value={typeof v === 'string' ? v : ''}
            placeholder={
              v === null
                ? t('pl.settings.cleared')
                : stale
                  ? t('pl.settings.stale')
                  : stored
                    ? t('pl.settings.keep', { hint: hint ? `···${hint}` : '' })
                    : undefined
            }
            onChange={(e) => set(f.key, e.target.value)}
          />
        </label>
        {stored && !readOnly ? (
          <button
            type="button"
            className="cc-btn cc-btn-lg cc-btn-sec"
            onClick={() => set(f.key, v === null ? '' : null)}
          >
            {v === null ? t('pl.settings.undo_clear') : t('pl.settings.clear')}
          </button>
        ) : null}
      </div>
    );
  };

  return (
    <Drawer
      icon={<PluginMark item={p.plugin} size={40} />}
      title={
        <div className="row g8">
          <span className="ell" style={{ fontSize: 17, fontWeight: 800 }}>
            {t('pl.settings.title', { name: p.plugin.module_name })}
          </span>
        </div>
      }
      sub={t('pl.settings.sub')}
      width={520}
      onClose={p.onClose}
      footer={
        <>
          {saved ? <span className="f12 t3">{t('pl.settings.saved')}</span> : null}
          <span className="grow" />
          <button type="button" className="cc-btn cc-btn-lg cc-btn-sec" onClick={p.onClose}>
            {t('ob.close')}
          </button>
          {readOnly ? null : (
            <button
              type="button"
              className="cc-btn cc-btn-lg cc-btn-pri"
              disabled={!dirty || busy}
              onClick={save}
            >
              {busy ? t('pl.settings.saving') : t('pl.settings.save')}
            </button>
          )}
        </>
      }
    >
      {scopes.length > 1 ? (
        <Seg
          value={scope}
          onChange={(x) => {
            setScope(x);
            setSaved(false);
            setError(null);
          }}
          items={scopes.map((s) => ({ key: s, label: t(`pl.settings.scope.${s}`) }))}
        />
      ) : null}
      {!view ? (
        error ? null : (
          <div className="f12 t3">{t('set.loading')}</div>
        )
      ) : scopes.length === 0 ? (
        <div className="col pl-settings-empty">
          <GearIcon width={22} height={22} />
          <span className="f13 t2">{t('pl.settings.none')}</span>
        </div>
      ) : (
        <>
          <div className="f12 t3">{t(`pl.settings.scope_hint.${scope}`)}</div>
          {readOnly ? (
            <div className="ob-vbox f12 t2">{t(`pl.settings.readonly.${scope}`)}</div>
          ) : null}
          {fields.map((f) => (
            <div key={f.key}>
              <div className="ob-flab">
                {f.title}
                {f.required ? <i className="cc-field-req">*</i> : null}
                {f.description ? <span>{f.description}</span> : null}
              </div>
              {input(f)}
            </div>
          ))}
        </>
      )}
      {error ? <div className="ob-err">{error}</div> : null}
    </Drawer>
  );
}

/** The levels that have fields, in a fixed order; the project only when one was asked for. */
function scopesOf(v: PluginSettingsView): PluginSettingScope[] {
  return (['workspace', 'project', 'user'] as const).filter(
    (s) => v.fields.some((f) => f.scope === s) && levelOf(v, s) !== null,
  );
}
