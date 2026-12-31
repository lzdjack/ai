// 框架自己报的 4xx（07 §2「契约与命名」）：按原状态码回，是调用方写错了，不进错误日志。
import type { ApiError } from '@cloudcraft/core-protocol';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { buildApp } from '../src/app.ts';
import { createDb, type Db } from '../src/db/client.ts';
import { RevConflictError } from '../src/db/write.ts';
import { createTestDb, type TestDb } from './db.ts';
import { testAccounts, testSources } from './fixtures.ts';

let t: TestDb;
let db: Db;
let app: ReturnType<typeof buildApp>;
const logged: unknown[] = [];

beforeAll(async () => {
  t = await createTestDb();
  db = createDb(t.appUrl, { max: 2 });
  app = buildApp({
    db,
    runner: { leaseSeconds: 30, pollMs: 100 },
    accounts: testAccounts().settings,
    sources: testSources(new Map()),
  });
  app.addHook('onRequest', async (req) => {
    vi.spyOn(req.log, 'error').mockImplementation((...a: unknown[]) => void logged.push(a[0]));
  });
  app.post('/boom', () => {
    throw new Error('boom');
  });
  app.post('/stale', () => {
    throw new RevConflictError(7);
  });
});
afterAll(async () => {
  await app?.close();
  await db?.close();
  await t?.drop();
});

describe('框架自己报的 4xx', () => {
  const post = async (url: string, type: string, payload: string) => {
    const r = await app.inject({ method: 'POST', url, headers: { 'content-type': type }, payload });
    return [r.statusCode, r.json<ApiError>().code];
  };

  it('坏 JSON 回 400、不认识的格式回 415，都不写错误日志；自己的错照旧 500 并写日志', async () => {
    expect(await post('/boom', 'application/json', '{"a":')).toEqual([
      400,
      'common.invalid_request',
    ]);
    expect(await post('/boom', 'application/json', '')).toEqual([400, 'common.invalid_request']);
    expect(await post('/boom', 'application/x-nope', 'x')).toEqual([415, 'common.invalid_request']);
    expect(logged).toEqual([]);
    expect(await post('/boom', 'application/json', '{}')).toEqual([500, 'common.internal']);
    expect(logged).toHaveLength(1);
  });
});

describe('保存冲突', () => {
  it('回 409 和现在的 rev，文案按请求的语言', async () => {
    const post = async (lang?: string) => {
      const r = await app.inject({
        method: 'POST',
        url: '/stale',
        headers: lang ? { 'accept-language': lang } : {},
      });
      expect(r.statusCode).toBe(409);
      const { message, ...rest } = r.json<ApiError>();
      expect(rest).toEqual({ code: 'common.rev_conflict', data: { rev: 7, by: null, at: null } });
      return message;
    };
    expect(await post('zh-CN')).toMatch(/^刚被别人改过/);
    expect(await post()).toMatch(/^刚被别人改过/);
    expect(await post('en-US')).toMatch(/^Someone else just changed this/);
  });
});
