// 模拟 Jira 场景测试：令牌认证、JQL 子集（含 CHANGED TO … AFTER）、变更历史、流转、故障注入的报文格式。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildSim } from '../index.ts';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-sim-jira-'));
let app: Awaited<ReturnType<typeof buildSim>>;
let base = '';
const auth = { Authorization: 'Bearer jira-pat-bot-0001' };

async function req(
  method: string,
  url: string,
  body?: unknown,
  headers: Record<string, string> = auth,
) {
  const res = await fetch(`${base}${url}`, {
    method,
    headers: { ...headers, ...(body ? { 'content-type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}
const search = async (jql: string) =>
  (await req('GET', `/rest/api/2/search?jql=${encodeURIComponent(jql)}&expand=changelog`)).body as {
    total: number;
    issues: {
      key: string;
      changelog: { histories: { id: string; items: { toString: string }[] }[] };
    }[];
  };
// JQL 里的时间按账号的时区（上海）写
const minute = (at: Date) => {
  const d = new Date(at.getTime() + 8 * 3600_000);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}/${p(d.getUTCMonth() + 1)}/${p(d.getUTCDate())} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}`;
};

beforeAll(async () => {
  app = await buildSim({ dataDir: tmp });
  await app.listen({ port: 0, host: '127.0.0.1' });
  base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
});
afterAll(async () => {
  await app.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe('模拟 Jira', () => {
  it('令牌认证、项目列表', async () => {
    expect((await req('GET', '/rest/api/2/myself', undefined, {})).status).toBe(401);
    const basic = (pair: string) => ({
      Authorization: `Basic ${Buffer.from(pair).toString('base64')}`,
    });
    const me = (pair: string) => req('GET', '/rest/api/2/myself', undefined, basic(pair));
    expect((await me('bot-jira:jira-pass-0001')).body.name).toBe('bot-jira');
    expect((await me('bot-jira:wrong')).status).toBe(401);
    // an account without a password can't sign in with an empty one
    expect((await me('lin.mou:')).status).toBe(401);
    expect((await req('GET', '/rest/api/2/myself')).body.name).toBe('bot-jira');
    const projects = (await req('GET', '/rest/api/2/project')).body as { key: string }[];
    expect(projects.map((p) => p.key)).toContain('DEMO');
  });

  it('JQL 按状态收单，变更历史给出交付标识，进出过目标状态的单能查出来', async () => {
    const before = new Date(Date.now() - 60_000);
    const a = (
      await req('POST', '/__sim/jira/issues', {
        project: 'DEMO',
        summary: '按钮点了没反应',
        assignee: 'lin.mou',
        reporter: 'wang.mou',
        status: 'AI修复',
      })
    ).body as { key: string };
    const b = (await req('POST', '/__sim/jira/issues', { project: 'API', summary: '接口超时' }))
      .body as {
      key: string;
    };
    const now = await search('project in (DEMO, API) AND status = "AI修复" AND issuetype = "Bug"');
    expect(now.issues.map((i) => i.key)).toEqual([a.key]);
    const h = now.issues[0]!.changelog.histories.at(-1)!;
    expect(h.items[0]!.toString).toBe('AI修复');

    // 进了又出：当前状态查不到，CHANGED TO … AFTER 查得到
    await req('POST', `/__sim/jira/issues/${b.key}/status`, { status: 'AI修复' });
    await req('POST', `/__sim/jira/issues/${b.key}/status`, { status: '处理中' });
    const gone = await search(
      `project = API AND status CHANGED TO "AI修复" AFTER "${minute(before)}" AND status != "AI修复"`,
    );
    expect(gone.issues.map((i) => i.key)).toEqual([b.key]);
    expect((await search(`updated >= "${minute(new Date(Date.now() + 120_000))}"`)).total).toBe(0);
    expect(
      (await req('GET', `/rest/api/2/search?jql=${encodeURIComponent('foo ~ bar')}`)).status,
    ).toBe(400);

    // 内置状态：页面上是译名，JQL 只认原名和编号，变更记录里是原名
    const doing = await search('project = API AND status = "In Progress"');
    expect(doing.issues.map((i) => i.key)).toEqual([b.key]);
    expect(doing.issues[0]!.changelog.histories.at(-1)!.items[0]!.toString).toBe('In Progress');
    expect((await search('project = API AND status in (3)')).total).toBe(1);
    expect(
      (await req('GET', `/rest/api/2/search?jql=${encodeURIComponent('status = "处理中"')}`))
        .status,
    ).toBe(400);

    // 再次交给 AI：新的一条变更历史
    await req('POST', `/__sim/jira/issues/${b.key}/status`, { status: 'AI修复' });
    const again = await search(`key = ${b.key}`);
    expect(
      again.issues[0]!.changelog.histories.filter((x) => x.items[0]!.toString === 'AI修复'),
    ).toHaveLength(2);
  });

  it('流转接口与故障注入用 Jira 的报文格式', async () => {
    const i = (await req('POST', '/__sim/jira/issues', { project: 'DEMO', summary: 'x' })).body as {
      key: string;
    };
    const tr = (await req('GET', `/rest/api/2/issue/${i.key}/transitions`)).body as {
      transitions: { id: string; name: string }[];
    };
    const ai = tr.transitions.find((x) => x.name === 'AI修复')!;
    expect(
      (await req('POST', `/rest/api/2/issue/${i.key}/transitions`, { transition: { id: ai.id } }))
        .status,
    ).toBe(204);
    expect((await req('GET', `/rest/api/2/issue/${i.key}`)).body.fields.status.name).toBe('AI修复');

    await req('POST', '/__sim/faults', { module: 'jira', kind: 'unauthorized', times: 1 });
    const r = await req('GET', '/rest/api/2/myself');
    expect(r).toEqual({ status: 401, body: { errorMessages: ['401 Unauthorized'], errors: {} } });
  });

  it('评论接口支持发评论、读取与控制台模拟提单人回复', async () => {
    const issue = (
      await req('POST', '/__sim/jira/issues', {
        project: 'DEMO',
        summary: '缺复现步骤',
        reporter: 'wang.mou',
        status: 'AI修复',
      })
    ).body as { id: string; key: string };

    expect(
      (await req('POST', `/rest/api/2/issue/${issue.id}/comment`, { body: 'hi' }, {})).status,
    ).toBe(401);
    expect(
      (await req('POST', `/rest/api/2/issue/${issue.id}/comment`, { body: '   ' })).status,
    ).toBe(400);
    expect((await req('POST', '/rest/api/2/issue/NO-999/comment', { body: 'hi' })).status).toBe(
      404,
    );

    const posted = await req('POST', `/rest/api/2/issue/${issue.id}/comment`, {
      body: '1. 请提供复现步骤',
    });
    expect(posted.status).toBe(201);
    expect(posted.body.author.key).toBe('bot-jira');
    expect(posted.body.body).toBe('1. 请提供复现步骤');

    const reply = await req('POST', `/__sim/jira/issues/${issue.key}/comments`, {
      body: '点保存按钮就会白屏',
    });
    expect(reply.status).toBe(201);
    expect(reply.body.author.key).toBe('wang.mou');

    const listed = await req('GET', `/rest/api/2/issue/${issue.id}/comment`);
    expect(listed.status).toBe(200);
    expect(listed.body.total).toBe(2);
    expect(listed.body.comments.map((c: { body: string }) => c.body)).toEqual([
      '1. 请提供复现步骤',
      '点保存按钮就会白屏',
    ]);

    const got = await req('GET', `/rest/api/2/issue/${issue.id}`);
    expect(got.body.fields.comment.total).toBe(2);
  });

  it('自定义字段：列字段和选项、每种类型的值、没填、改值、改选项名、删字段', async () => {
    const add = async (name: string, kind: string, options?: object[]) =>
      (await req('POST', '/__sim/jira/fields', { name, kind, ...(options ? { options } : {}) }))
        .body as { id: string; options: { id: string; children?: { id: string }[] }[] };
    const module = await add('所属模块', 'select', [{ value: '支付' }, { value: '营销' }]);
    const tags = await add('影响端', 'multiselect', [{ value: '安卓' }, { value: '苹果' }]);
    const area = await add('地区', 'cascading', [{ value: '华东', children: ['上海', '杭州'] }]);
    const count = await add('影响人数', 'number');
    const owner = await add('业务负责人', 'user');

    const fields = (await req('GET', '/rest/api/2/field')).body as {
      id: string;
      custom: boolean;
      schema: { type: string; custom?: string };
    }[];
    expect(fields.find((f) => f.id === 'summary')!.custom).toBe(false);
    expect(fields.find((f) => f.id === module.id)).toMatchObject({
      name: '所属模块',
      custom: true,
      schema: {
        type: 'option',
        custom: 'com.atlassian.jira.plugin.system.customfieldtypes:select',
      },
    });
    const meta = (
      await req(
        'GET',
        '/rest/api/2/issue/createmeta?projectKeys=DEMO&expand=projects.issuetypes.fields',
      )
    ).body.projects;
    expect(meta).toHaveLength(1);
    expect(meta[0].issuetypes[0].fields[area.id].allowedValues[0]).toMatchObject({
      value: '华东',
      children: [{ value: '上海' }, { value: '杭州' }],
    });
    expect(meta[0].issuetypes[0].fields[count.id].allowedValues).toBeUndefined();

    const made = await req('POST', '/__sim/jira/issues', {
      project: 'DEMO',
      summary: '带自定义字段的单',
      custom: {
        [module.id]: module.options[0]!.id,
        [tags.id]: tags.options.map((o) => o.id),
        [area.id]: [area.options[0]!.id, area.options[0]!.children![1]!.id],
        [count.id]: 12,
        [owner.id]: 'li.na',
      },
    });
    const get = async () =>
      (await req('GET', `/rest/api/2/issue/${made.body.key}`)).body.fields as Record<string, never>;
    expect(await get()).toMatchObject({
      [module.id]: { value: '支付', id: module.options[0]!.id },
      [tags.id]: [{ value: '安卓' }, { value: '苹果' }],
      [area.id]: { value: '华东', child: { value: '杭州' } },
      [count.id]: 12,
      [owner.id]: { key: 'li.na', displayName: '李娜' },
    });
    const patch = (custom: object) =>
      req('PATCH', `/__sim/jira/issues/${made.body.key}`, { custom });
    expect((await patch({ [module.id]: 'nope' })).status).toBe(400);
    await patch({ [module.id]: null, [tags.id]: [tags.options[1]!.id] });
    await req('PATCH', `/__sim/jira/fields/${tags.id}/options/${tags.options[1]!.id}`, {
      value: 'iOS',
    });
    const after = await get();
    expect(after[module.id]).toBeNull();
    expect(after[tags.id]).toEqual([expect.objectContaining({ value: 'iOS' })]);
    await req('DELETE', `/__sim/jira/fields/${count.id}`);
    expect(count.id in (await get())).toBe(false);
  });
});
