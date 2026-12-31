// 外观与语言（M2o-1 主题插件、M2n 多语言）：主题由插件声明、只改颜色，从预置市场的声明式条目来（M2w-4）；
// 语言记在账号上，报错按请求的语言出。
import fs from 'node:fs';
import path from 'node:path';
import type { TestPlugin } from '../../../fixtures/plugin-service/index.ts';
import { parseManifest } from '@cloudcraft/core-protocol';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.ts';
import { createDb, type Db } from '../src/db/client.ts';
import { signAccessToken } from '../src/service/auth-crypto.ts';
import type { PluginSettings } from '../src/service/plugin-event-service.ts';
import { createTestDb, type TestDb } from './db.ts';
import { seedSpace, serveTestPlugins, testAccounts, testSources, type Space } from './fixtures.ts';

const ID = 'theme-test';
/** a theme: a manifest with nothing to run */
const THEME: TestPlugin = {
  manifest: {
    id: ID,
    name: '测试主题',
    version: '1.0.0',
    contributes: {
      themes: [
        {
          id: 'high-contrast',
          name: '高对比',
          swatch: ['#E2E8F0', '#334155'],
          tokens: { light: { '--text': '#000000' }, dark: { '--text': '#FFFFFF' } },
        },
      ],
    },
  } as TestPlugin['manifest'],
};
const EN = JSON.parse(
  fs.readFileSync(path.resolve(import.meta.dirname, '../../../i18n/en-US.json'), 'utf8'),
) as Record<string, string>;

let t: TestDb;
let db: Db;
let A: Space;
let server: ReturnType<typeof buildApp>;
let stopPlugins: (() => Promise<void>) | undefined;
let owner = '';
const { settings } = testAccounts();
const sources = testSources(new Map());
const plugins: PluginSettings = {
  hostUrl: '',
  timeoutMs: 5000,
  attempts: 1,
  retrySeconds: 1,
  concurrency: 4,
  stepTimeoutMs: 5000,
  stepAttempts: 1,
};
const ws = () => `/v1/workspaces/${A.workspaceId}`;
async function call(method: string, url: string, payload?: unknown, lang = 'zh-CN') {
  const res = await server.inject({
    method: method as 'GET',
    url,
    ...(payload === undefined ? {} : { payload: payload as object }),
    headers: { authorization: `Bearer ${owner}`, 'accept-language': lang },
  });
  return { status: res.statusCode, body: res.json() as Record<string, unknown> };
}

beforeAll(async () => {
  t = await createTestDb();
  db = createDb(t.appUrl, { max: 4 });
  A = await seedSpace(db, 'look-a');
  stopPlugins = await serveTestPlugins(db, sources, [THEME]);
  server = buildApp({
    db,
    runner: { leaseSeconds: 30, pollMs: 100 },
    accounts: settings,
    sources,
    plugins,
  });
  owner = signAccessToken(settings, A.userId);
});
afterAll(async () => {
  await stopPlugins?.();
  await server?.close();
  await db?.close();
  await t?.drop();
});

describe('外观与语言', () => {
  it('主题插件装上就能选，卸掉就没了；主题只许改颜色', async () => {
    const off = await call('GET', `${ws()}/views`);
    expect(off.body.themes).toEqual([]);
    expect((await call('POST', `${ws()}/modules/${ID}/install`, { host_scopes: [] })).status).toBe(
      201,
    );
    const on = (await call('GET', `${ws()}/views`)).body.themes as {
      module_id: string;
      id: string;
    }[];
    expect(on.map((x) => `${x.module_id}/${x.id}`)).toEqual([`${ID}/high-contrast`]);
    expect((await call('DELETE', `${ws()}/modules/${ID}`)).status).toBeLessThan(300);
    expect((await call('GET', `${ws()}/views`)).body.themes).toEqual([]);

    const bad = (tokens: Record<string, string>) =>
      parseManifest({
        about: { does: '换颜色', not_for: '别的不管' },
        id: 'skin',
        name: 'Skin',
        version: '1.0.0',
        contributes: {
          themes: [
            { id: 'xx', name: 'X', swatch: ['#000000', '#FFFFFF'], tokens: { light: tokens } },
          ],
        },
      });
    expect(bad({ '--blue': '#123456' }).ok).toBe(true);
    for (const t of [
      { '--ctl-md': '50px' },
      { '--wall': 'url(https://x.test/a.png)' },
      { '--text': 'red;}body{display:none' },
    ] as Record<string, string>[])
      expect(bad(t).ok, JSON.stringify(t)).toBe(false);
  });

  it('语言和主题记在账号上；报错按请求的语言出', async () => {
    const r = await call('PATCH', '/v1/me/preferences', {
      locale: 'en-US',
      theme_id: `${ID}/high-contrast`,
    });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body).toMatchObject({ locale: 'en-US', theme_id: `${ID}/high-contrast` });
    expect((await call('PATCH', '/v1/me/preferences', { locale: 'fr-FR' })).status).toBe(400);
    expect(
      (await call('PATCH', '/v1/me/preferences', { theme_id: null })).body.theme_id,
    ).toBeNull();

    const zh = await call('GET', '/v1/workspaces/00000000-0000-4000-8000-000000000000/views');
    const en = await call(
      'GET',
      '/v1/workspaces/00000000-0000-4000-8000-000000000000/views',
      undefined,
      'en-US,en;q=0.9',
    );
    expect(en.body.code).toBe(zh.body.code);
    expect(en.body.message).toBe(EN[`error.${String(en.body.code)}`]);
    expect(en.body.message).not.toBe(zh.body.message);
  });
});
