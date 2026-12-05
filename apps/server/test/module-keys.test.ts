// A skin stored before skins gained a swatch and tokens is left out of the manifest in force, so the
// market list and the plugin views still answer in the current shape.
import { describe, expect, it } from 'vitest';
import { manifestOf, type ModuleEntity } from '../src/service/module-keys.ts';

const row = (themes: unknown[]) =>
  ({
    manifestJson: { id: 'p', name: 'P', version: '1.0.0', contributes: { themes } },
  }) as unknown as ModuleEntity;

const fits = { id: 'ok', name: '好', swatch: ['#FFFFFF', '#000000'], tokens: { light: {} } };

describe('manifestOf', () => {
  it('keeps the stored manifest when every skin fits', () => {
    const m = row([fits]);
    expect(manifestOf(m)).toBe(m.manifestJson);
  });

  it('leaves out skins stored without a swatch or tokens', () => {
    const m = manifestOf(
      row([{ id: 'old', name: '旧', tokens: { light: {} } }, { id: 'bare', name: '空' }, fits]),
    );
    expect(m.contributes?.themes?.map((t) => t.id)).toEqual(['ok']);
  });
});
