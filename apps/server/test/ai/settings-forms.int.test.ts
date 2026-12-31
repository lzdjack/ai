// 要人自己填最后一步的另外几个：登记执行器、连接平台、换模型服务，和换回服务器自带的模型。
import { expect, it } from 'vitest';
import {
  backupModel,
  modelService,
  noBackupModel,
  serverModel,
} from '../../src/actions/settings/ai.ts';
import { connectPlatform } from '../../src/actions/settings/connectors.ts';
import { addRunner } from '../../src/actions/settings/runners.ts';
import { checkActions, useBench } from './action-checks.ts';

const bench = useBench();
checkActions([addRunner, connectPlatform, modelService, serverModel, backupModel, noBackupModel]);

it('安装命令里的令牌只在按钮的回答里：做过的记录、数据库里都没有', async () => {
  const b = bench();
  const s = await b.demoSpace(addRunner);
  const r = await b.call(s, s.userId, 'POST', '/runners', { body: { name: '新的', role: 'bot' } });
  const { token } = r.body as { token: string };
  expect(token.length).toBeGreaterThan(30);
  const { rows } = await b.su.query<{ all: string }>(
    `select (select string_agg(r::text, '') from action_runs r where workspace_id = $1) ||
            (select string_agg(e::text, '') from events e where workspace_id = $1) as all`,
    [s.workspaceId],
  );
  expect(rows[0]!.all).toContain('新的');
  expect(rows[0]!.all).not.toContain(token);
}, 60_000);

it('没有这种平台、没有这项设置的，说清楚有哪些，不出表单；连不上的不存', async () => {
  const b = bench();
  const s = await b.demoSpace(connectPlatform);
  const say = (args: object) => b.talk(s, s.userId, connectPlatform, args as never);
  expect(await say({ platform: '没这个' })).toBe('connector.platform_not_found');
  expect(await say({ platform: 'Demo' })).toBe('connector.platform_ambiguous');
  expect(await say({ platform: 'Demo tickets', config: { nope: 1 } })).toBe(
    'connector.setting_unknown',
  );
  expect(await b.forms(s)).toEqual([]);
  const saved = await b.watching(s, async () =>
    b.refusal(
      await b.call(s, s.userId, 'POST', '/connectors', {
        body: {
          plugin_id: 'demo-tickets',
          name: '连不上的',
          config: { base_url: 'http://down.test' },
          credential: { token: 'x' },
        },
      }),
    ),
  );
  expect(saved).toEqual({ refused: 'connector.verify_failed', changes: {} });
}, 60_000);

it('只换模型名不用重新填密钥；换地址不填密钥的不收；已经是服务器自带的不能再换回', async () => {
  const b = bench();
  const s = await b.demoSpace(serverModel);
  const put = async (gateway: object | null) => {
    const now = await b.call(s, s.userId, 'GET', '/ai-settings');
    const { rev } = now.body as { rev: number };
    const body = { rev, gateway };
    return b.refusal(await b.call(s, s.userId, 'PUT', '/ai-settings/gateway', { body }));
  };
  const own = { api: 'openai-completions', base_url: 'https://own.example.com/v1' };
  expect(await put({ ...own, model: 'model-next' })).toBeNull();
  expect(await put({ ...own, base_url: 'https://other.example.com', model: 'model-next' })).toBe(
    'ai.key_required',
  );
  expect(await put(null)).toBeNull();
  expect(await b.talk(s, s.userId, serverModel, {})).toBe('ai.server_model_already');
}, 60_000);
