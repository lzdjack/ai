// Emergency rollback in the release executor (docs/06 §7.4 item 4): what a preview shows and hides,
// an environment that is no longer what the person confirmed, a provider whose answer gets lost.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type {
  ConfigSnapshot,
  ReleaseRollback,
  RollbackDiffRow,
  StepAssignment,
} from '@cloudcraft/core-protocol';
import { sealToRunner } from '@cloudcraft/core-protocol/envelope';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { rollbackHandlers } from '../src/release/rollback-steps.ts';
import type { ReleaseStepDeps } from '../src/release/steps.ts';
import type { StepResult } from '../src/runner/loop.ts';
import { sealedOpener } from '../src/runner/sealed.ts';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-rollback-'));
const keyFile = path.join(tmp, 'release.pem');
const version = (revision: string, items: Record<string, string>): ConfigSnapshot => ({
  revision,
  version: `1.0.${revision}`,
  commit: revision.repeat(40),
  items: { 'demo-web': `1.0.${revision}`, ...items },
  own_keys: ['demo-web'],
  unpublished: [],
});
const V1 = version('1', {
  'db.password': 'old-pw',
  flag: 'off',
  url: 'http://u:pw-a@h/',
  same: 'x',
});
const V2 = version('2', {
  'db.password': 'new-pw',
  flag: 'on',
  url: 'http://u:pw-b@h/',
  same: 'x',
  json: '{"apiToken":"tk-1","n":1}',
});

let live = V2;
/** what the provider does when asked to roll back */
let onRollback: () => void = () => {};
let asked = 0;
const rollback: ReleaseRollback = {
  scopeOf: () => ({ scope: 's', keys: ['demo-web'] }),
  history: async () => [],
  snapshot: async (_c, _e, rev) =>
    rev === null ? live : ([V1, V2].find((x) => x.revision === rev) ?? null),
  rollback: async () => {
    asked++;
    onRollback();
    return { method: 'rollback', command: 'x' };
  },
};
let handlers: ReturnType<typeof rollbackHandlers>;

beforeAll(() => {
  const keys = crypto.generateKeyPairSync('x25519');
  fs.writeFileSync(keyFile, keys.privateKey.export({ type: 'pkcs8', format: 'pem' }));
  const pub = keys.publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
  const transport = {
    fetchStepSecrets: async () =>
      sealToRunner(pub, 'fp', 'secret', {
        plugin_id: 'p',
        config: {},
        credential: {},
        personal: {},
      }),
    // 数据加密 off: nothing sealed to the workspace key
    sealedKeys: async () => ({
      runner: { name: '', workspace_name: '' },
      workspace_key: null,
      personal: [],
    }),
  };
  handlers = rollbackHandlers({
    transport,
    creds: {},
    sealed: sealedOpener({ transport: transport as never, creds: {} as never, keyFile }),
    plugins: new Map([['p', { manifest: { id: 'p', category: 'release' }, rollback }]]),
  } as unknown as ReleaseStepDeps);
});
beforeEach(() => {
  live = V2;
  asked = 0;
  onRollback = () => {
    live = { ...V1, revision: '3' };
  };
});
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

const run = (action: string, config: object): Promise<StepResult> =>
  handlers[action]!(
    { config: { target: {}, provider_env: 'PRO', ...config } } as unknown as StepAssignment,
    new AbortController().signal,
  );
const back = (live_revision = '2', target_revision = '1') =>
  run('rollback_run', { target_revision, live_revision, title: 't', reason: 'r' });

describe('发布执行器里的紧急回滚', () => {
  it('预览标出主动切换和连带回退，密码和密钥的值不出执行器', async () => {
    const out = (await run('rollback_preview', { target_revision: '1' })).output!;
    expect((out.rows as RollbackDiffRow[]).map((r) => [r.key, r.kind])).toEqual([
      ['demo-web', 'own'],
      ['db.password', 'with_it'],
      ['flag', 'with_it'],
      ['json', 'with_it'],
      ['url', 'with_it'],
      ['same', 'same'],
    ]);
    expect(JSON.stringify(out)).not.toMatch(/old-pw|new-pw|pw-a|pw-b|tk-1/);
  });

  it('线上已经不是确认时的版本、目标版本没了：不动它', async () => {
    expect(await back('1')).toMatchObject({
      outcome: 'failed',
      output: { failure: 'live_changed' },
    });
    expect(await back('2', '9')).toMatchObject({
      outcome: 'failed',
      output: { failure: 'target_gone' },
    });
    expect(asked).toBe(0);
  });

  it('回滚后比整份配置；请求报错但其实已生效，以回读为准；没生效才算失败', async () => {
    expect(await back()).toMatchObject({ outcome: 'done', output: { readback: 'matched' } });

    live = V2;
    onRollback = () => {
      live = { ...V1, revision: '3', items: { ...V1.items, flag: 'on' } };
    };
    expect((await back()).output).toMatchObject({ readback: 'mismatch', readback_keys: ['flag'] });

    live = V2;
    onRollback = () => {
      live = { ...V1, revision: '3' };
      throw new Error('socket hang up');
    };
    expect(await back()).toMatchObject({ outcome: 'done', output: { readback: 'matched' } });

    live = V2;
    onRollback = () => {
      throw new Error('403 no permission');
    };
    expect(await back()).toMatchObject({ outcome: 'failed', output: { failure: 'other' } });
  });
});
