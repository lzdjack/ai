// What a plugin's button or flow step is given: plain values, drawn from the fields it declares.
import type { PluginActionField } from '@cloudcraft/core-protocol';
import { useT } from '@cloudcraft/ui-kit';
import { Pick } from './settings-parts.tsx';

export type FieldValues = Record<string, unknown>;

const shown = (v: unknown) => (typeof v === 'string' || typeof v === 'number' ? String(v) : '');

/** Whether every required field has a value. */
export const fieldsFilled = (fields: PluginActionField[], v: FieldValues) =>
  fields.every((f) => !f.required || f.type === 'boolean' || shown(v[f.name]).trim() !== '');

/** Filled-in values as a call takes them: numbers as numbers, nothing for what was left empty. */
export function fieldArguments(fields: PluginActionField[], v: FieldValues): FieldValues {
  const out: FieldValues = {};
  for (const f of fields) {
    const raw = v[f.name];
    if (f.type === 'boolean') {
      if (raw !== undefined) out[f.name] = raw === true;
      continue;
    }
    const text = shown(raw);
    if (!text.trim()) continue;
    // as typed while it is not a whole number yet (`1.`), or a text of a flow's step
    const n = Number(text);
    out[f.name] = f.type === 'number' && String(n) === text ? n : text;
  }
  return out;
}

export function PluginFields(p: {
  fields: PluginActionField[];
  values: FieldValues;
  disabled?: boolean;
  onChange: (v: FieldValues) => void;
}) {
  const t = useT();
  const put = (name: string, v: unknown) => p.onChange({ ...p.values, [name]: v });
  return (
    <>
      {p.fields.map((f) =>
        f.type === 'boolean' ? (
          <div key={f.name} className="row g10 pl-field">
            <span className="col grow" style={{ minWidth: 0 }}>
              <span className="f13 w6">{f.title}</span>
              {f.hint ? <span className="f12 t3">{f.hint}</span> : null}
            </span>
            <button
              type="button"
              role="switch"
              aria-checked={p.values[f.name] === true}
              aria-label={f.title}
              className="cc-switch"
              disabled={p.disabled}
              onClick={() => put(f.name, p.values[f.name] !== true)}
            />
          </div>
        ) : (
          <div key={f.name} className="pl-field">
            <div className="ob-flab">
              {f.title}
              {f.required ? <b className="cc-field-req">*</b> : null}
              {f.hint ? <span className="ell">{f.hint}</span> : null}
            </div>
            {f.options?.length ? (
              <Pick
                value={shown(p.values[f.name])}
                options={[
                  ['', t('pl.action.pick')] as const,
                  ...f.options.map((o) => [o, o] as const),
                ]}
                label={f.title}
                disabled={p.disabled}
                style={{ display: 'block' }}
                onChange={(v) => put(f.name, v)}
              />
            ) : (
              <label className="ob-dinp is-md">
                <input
                  value={shown(p.values[f.name])}
                  maxLength={2000}
                  disabled={p.disabled}
                  inputMode={f.type === 'number' ? 'decimal' : undefined}
                  aria-label={f.title}
                  onChange={(e) => put(f.name, e.target.value)}
                />
              </label>
            )}
          </div>
        ),
      )}
    </>
  );
}
