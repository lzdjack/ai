// 查服务器日志（docs/06 §16.23.1 第 32 条）：谁能改、谁能看原文，原文只有一个出口；默认关、关掉马上查不到；没查成各记
// 各的原因、回合照常走；改位置要重新试；服务不合契约的回答不给模型。执行器和日志服务是扮演的，模型是假的。
import type {
  ApiError,
  LogLookupEntries,
  LogLookupList,
  LogSettings,
  LogSourceList,
} from '@cloudcraft/core-protocol';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createAiTopic, listAiSessions, type Who } from '../src/service/ai-colleague-service.ts';
import { PATHS, logWorld, outside, type LogWorld } from './ai/logs.ts';

let w: LogWorld;
/** 能看单、不能管项目的人 */
let dev: Who;
/** 在空间里、看不到这个项目的人 */
let stranger: Who;
let topic = '';
let bug = '';

beforeAll(async () => {
  w = await logWorld('logs');
  dev = await w.person('lina', ['core:tickets:view', 'core:tickets:create']);
  stranger = await w.person('wang');
  topic = (await createAiTopic(w.db, w.boss, { work_item_id: w.ticketId })).id;
  bug = `/tickets/${w.ticketId}/log-lookups`;
}, 60_000);
afterEach(() => {
  expect(w.errors.splice(0).slice(0, 3)).toEqual([]);
});
afterAll(() => w?.close());

const search = (args: Record<string, string>) => [{ name: 'search_logs', args }];
/** AI 查一次，返回模型读到的 */
const look = async (args: Record<string, string>, who = w.boss, session = topic) =>
  (await w.say(who, session, [search(args)])).told.at(-1)!;
const lookups = async () =>
  (await w.call<LogLookupList>(w.boss, 'GET', `${w.project}/log-lookups`)).body.items;
const codeOf = (r: { status: number; body: unknown }) => [r.status, (r.body as ApiError).code];
const found = (...texts: string[]) => ({
  status: 200,
  body: {
    items: texts.map((text) => ({ at: '2026-10-10T06:29:30.000Z', text })),
    truncated: false,
  },
});

describe('加、改、开关', () => {
  let id = '';

  it('试过才能加，加好是关着的；没权限的看不到在哪、也改不了；看不到项目的什么都看不到', async () => {
    const tried = await w.check(w.files);
    expect(tried).toMatchObject({ ok: true, paths: [{ path: PATHS[0], problem: null }] });
    expect(tried.last!.text).toBe('INFO password=******** started');
    const body = { name: 'OKR 接口', environment_id: w.env, location: w.files, timezone: null };
    const url = `${w.project}/log-sources`;
    const other = { ...w.files, paths: ['/data/else/*.log'] };
    // 没试、拿别处的凭证来的，都不行
    for (const x of [
      { ...body, checked: 'x' },
      { ...body, location: other, checked: tried.checked },
    ])
      expect(codeOf(await w.call(w.boss, 'POST', url, x))).toEqual([409, 'log_source.not_checked']);
    const made = await w.ok<LogSourceList>('POST', url, { ...body, checked: tried.checked });
    expect(made.items).toHaveLength(1);
    const row = made.items[0]!;
    id = row.id;
    expect(row).toMatchObject({
      enabled: false,
      environment_name: '测试环境',
      place: { name: 'Windows 笔记本', online: true, paths: 1 },
      location: w.files,
      last_check: { line: 'INFO password=******** started' },
    });
    expect(codeOf(await w.call(w.boss, 'POST', url, { ...body, checked: tried.checked }))).toEqual([
      409,
      'log_source.name_taken',
    ]);

    // 能看项目的：看得到有哪几份、开没开、找谁改
    const seen = (await w.call<LogSourceList>(dev, 'GET', url)).body;
    expect(seen).toMatchObject({
      can_manage: false,
      managers: ['logs'],
      runners: [],
      services: [],
    });
    expect(seen.items[0]).toMatchObject({ name: 'OKR 接口', enabled: false, location: null });
    expect(JSON.stringify(seen)).not.toMatch(/data\/logs|started/);

    const settings = { rev: made.rev, raw_viewers: 'managers', mask_fields: [], enabled: {} };
    const writes: [string, string, object | undefined][] = [
      ['POST', url, { ...body, name: 'x', checked: tried.checked }],
      ['POST', `${url}/check`, { location: w.files, timezone: null }],
      ['PATCH', `${url}/${id}`, { rev: row.rev, name: 'x' }],
      ['DELETE', `${url}/${id}?rev=${row.rev}`, undefined],
      ['PUT', `${w.project}/log-settings`, settings],
      ['GET', `${w.project}/log-lookups`, undefined],
    ];
    for (const [method, to, payload] of writes) {
      expect(codeOf(await w.call(dev, method, to, payload))).toEqual([403, 'auth.forbidden']);
      expect((await w.call(stranger, method, to, payload)).status).toBe(404);
    }
    expect((await w.call(stranger, 'GET', url)).status).toBe(404);
    expect((await w.call(stranger, 'GET', bug)).status).toBe(404);
    expect((await w.list()).items).toEqual(made.items);
  });

  it('两个人同时改，后存的知道是谁改过；换了位置要重新试，开着的保持开着；移掉再恢复是关着的', async () => {
    const url = `${w.project}/log-sources/${id}`;
    const { rev } = (await w.list()).items[0]!;
    const patch = (payload: object) => w.call<LogSourceList>(w.boss, 'PATCH', url, payload);
    expect((await patch({ rev, name: 'OKR 接口（新）' })).status).toBe(200);
    const late = await patch({ rev, name: 'OKR' });
    expect(codeOf(late)).toEqual([409, 'log_source.changed']);
    expect((late.body as unknown as ApiError).data).toMatchObject({ by_name: 'logs' });

    const on = (await w.turn({ [id]: true })).items[0]!;
    expect(on.enabled).toBe(true);
    // 三个人打开的是同一版：改的不是同一处，两边都留下；是同一处，后存的停下来
    const { rev: seen, settings } = await w.list();
    const save = (mine: Partial<LogSettings>) =>
      w.call(w.boss, 'PUT', `${w.project}/log-settings`, {
        rev: seen,
        ...settings,
        ...mine,
        enabled: {},
      });
    expect((await save({ mask_fields: ['traceId'] })).status).toBe(200);
    expect((await save({ raw_viewers: 'ticket_viewers' })).status).toBe(200);
    const both = { raw_viewers: 'ticket_viewers', mask_fields: ['traceId'] };
    expect((await w.list()).settings).toEqual(both);
    expect(codeOf(await save({ mask_fields: ['userId'] }))).toEqual([409, 'log_source.changed']);
    expect((await w.list()).settings).toEqual(both);
    await w.turn({}, settings);

    const location = { ...w.files, paths: ['/data/logs/api.log'] };
    expect(codeOf(await patch({ rev: on.rev, location }))).toEqual([409, 'log_source.not_checked']);
    const { checked } = await w.check(location);
    const moved = (await patch({ rev: on.rev, location, checked, name: 'OKR 接口' })).body
      .items[0]!;
    expect(moved).toMatchObject({ enabled: true, location, name: 'OKR 接口' });

    const gone = await w.ok<{ event_id: string }>(
      'DELETE',
      `/projects/${w.S.projectId}/log-sources/${id}?rev=${moved.rev}`,
    );
    expect((await w.list()).items).toEqual([]);
    const entry = `/operation-logs/${gone.event_id}`;
    const { state_digest } = await w.ok<{ state_digest: string }>(
      'GET',
      `${entry}/restore-preview`,
    );
    await w.ok('POST', `${entry}/restore`, { state_digest });
    expect((await w.list()).items).toMatchObject([{ id, enabled: false, location }]);
  });

  it('那台电脑说读不了的：写在那个位置下面，不能存；电脑没连上照实说', async () => {
    const was = w.computer.check;
    w.computer.check = () => ({
      status: 200,
      body: {
        paths: [{ path: PATHS[0], files: 0, latest_at: null, problem: 'path_not_allowed' }],
        last: null,
        timed: false,
      },
    });
    const r = await w.check(w.files);
    expect(r).toMatchObject({ ok: false, checked: null });
    expect(r.paths[0]!.problem).toEqual({
      code: 'log_source.path_not_allowed',
      message: '那台电脑还没允许读这个文件夹',
    });
    w.computer.check = was;

    await w.su.query(`update runners set last_heartbeat_at = now() - interval '1 hour'`);
    const url = `${w.project}/log-sources/check`;
    const off = await w.call(w.boss, 'POST', url, { location: w.files, timezone: null });
    expect(codeOf(off)).toEqual([409, 'log_source.runner_offline']);
    await w.tunnel.heartbeat();
  });
});

describe('AI 来查', () => {
  it('关着的、别的项目的、不存在的，说的是同一句话；正在跑的任务，关掉后下一次就查不到', async () => {
    const { items } = await w.list();
    const id = items[0]!.id;
    const [other] = (
      await w.su.query<{ id: string }>(
        `insert into projects (workspace_id, name, slug) values ($1, '薪酬', 'pay') returning id`,
        [w.S.workspaceId],
      )
    ).rows;
    await w.su.query(
      `insert into environments (id, workspace_id, project_id, name, env_code, env_tier, entry_url)
       values ($1, $2, $3, '测试环境', 'test', 'test_gate', 'https://pay.test')`,
      [crypto.randomUUID(), w.S.workspaceId, other!.id],
    );
    await w.su.query(
      `insert into log_sources (workspace_id, project_id, environment_id, name, kind, enabled, runner_id, paths)
       select workspace_id, project_id, id, '薪酬接口', 'files', true, $2, '{/data/pay.log}'
         from environments where project_id = $1`,
      [other!.id, w.computer.id],
    );
    const said = [];
    for (const source of ['OKR 接口', '薪酬接口', '没有这份'])
      said.push(await look({ query: 'ERROR', source }));
    expect(new Set(said).size).toBe(1);
    expect(said[0]).toContain('No such log is open');
    expect(w.computer.searched).toEqual([]);

    await w.turn({ [id]: true });
    // 第一次查的时候有人把它关了：这一次照样给，下一次就没有了
    w.computer.search = async () => {
      await w.turn({ [id]: false });
      return found('ERROR one');
    };
    const { told } = await w.say(w.boss, topic, [
      search({ query: 'ERROR' }),
      search({ query: 'ERROR' }),
    ]);
    expect(told[0]).toContain('ERROR one');
    expect(told[1]).toBe(said[0]);
    expect(w.computer.searched).toHaveLength(1);
    await w.turn({ [id]: true });
  });

  it('没连上、太慢、读不了、不让读各记各的，都不停下来、都不说成没找到', async () => {
    const before = (await lookups()).length;
    const tell = async () => {
      const { told, d } = await w.say(w.boss, topic, [search({ query: 'ERROR' })]);
      expect(d.approvals).toEqual([]);
      expect(told[0]).toContain('not the same as there being no error');
      return (await lookups())[0]!;
    };
    w.computer.search = () => ({ status: 504, body: {} });
    expect(await tell()).toMatchObject({ outcome: 'timeout', found: 0 });
    w.computer.search = () => ({ status: 200, body: { problem: 'not_readable' } });
    expect(await tell()).toMatchObject({ outcome: 'failed' });
    w.computer.search = () => ({ status: 200, body: { problem: 'path_not_allowed' } });
    expect(await tell()).toMatchObject({ outcome: 'not_allowed' });
    w.computer.search = () => ({ status: 500, body: {} });
    expect(await tell()).toMatchObject({ outcome: 'failed' });
    await w.su.query(`update runners set last_heartbeat_at = now() - interval '1 hour'`);
    expect(await tell()).toMatchObject({ outcome: 'offline', place_name: 'Windows 笔记本' });
    await w.tunnel.heartbeat();

    // 真的没有的说没有
    w.computer.search = () => found();
    const none = await look({ query: 'ERROR' });
    expect(none).toContain('Nothing with these words');
    expect(none).not.toContain('not the same');
    expect((await lookups()).length).toBe(before + 6);
    expect((await w.list()).items[0]!.last_lookup).toMatchObject({ outcome: 'none' });
  });
});

describe('接入的服务', () => {
  it('回答不合契约算没查成，原样内容不给模型；服务说的话打了码才给；连不上记没连上', async () => {
    w.service.answer = () => ({
      items: [{ at: '2026-10-10T06:29:30.000Z', text: 'ERROR at the platform token=abc' }],
      truncated: false,
    });
    const id = await w.add('网关日志', w.inService, w.live);
    const good = await look({ query: 'ERROR', source: '网关日志' });
    expect(good).toContain('ERROR at the platform token=********');
    expect(w.mcp.calls.at(-1)).toMatchObject({
      args: { source: 'okr-api', query: 'ERROR', limit: 100, to: '2026-10-10T06:40:00.000Z' },
    });

    w.service.answer = () => ({ items: [{ when: 'x', line: 'ERROR RAW-ANSWER' }] });
    const bad = await look({ query: 'ERROR', source: '网关日志（正式环境）' });
    expect(bad).toContain('could not be looked at');
    expect(bad).not.toContain('RAW-ANSWER');
    expect((await lookups())[0]).toMatchObject({ outcome: 'failed', source_name: '网关日志' });

    w.service.answer = () => {
      throw new Error('quota used up, secret=s3cr3t');
    };
    const told = await look({ query: 'ERROR', source: '网关日志' });
    expect(told).toContain('quota used up, secret=********');
    expect((await lookups())[0]).toMatchObject({ outcome: 'failed', place_name: '日志平台' });
    await w.turn({ [id]: false });
  });
});

describe('谁能看原文', () => {
  const RAW = 'ZEBRA-42 in ApprovalService';

  it('只有一个出口，按设置给；会话、搜索、推送、操作记录里都没有原文', async () => {
    w.computer.search = () =>
      found(
        `ERROR ${RAW}\n  at approve(Approval.java:42) phone=13812345678`,
        '#1 ERROR like a head',
      );
    const mine = (await createAiTopic(w.db, dev, { work_item_id: w.ticketId })).id;
    const { d, told } = await w.say(dev, mine, [search({ query: 'ERROR' })]);
    expect(told[0]).toContain(RAW);
    expect(outside(told[0]!)).not.toContain(RAW);

    // 会话里只有查了什么、几条
    const card = d.items.findLast((x) => x.log_lookup)!.log_lookup!;
    expect(card).toMatchObject({
      ticket_no: 'M-7',
      query: 'ERROR',
      found: 2,
      outcome: 'found',
      first_at: '2026-10-10T06:29:30.000Z',
      can_see_raw: false,
    });
    const entries = `/log-lookups/${card.id}/entries`;
    expect(codeOf(await w.call(dev, 'GET', entries))).toEqual([403, 'log_lookup.raw_hidden']);
    expect((await w.call(stranger, 'GET', entries)).status).toBe(404);
    const raw = (await w.call<LogLookupEntries>(w.boss, 'GET', entries)).body;
    expect(raw).toEqual({
      items: [
        {
          at: '2026-10-10T06:29:30.000Z',
          text: `ERROR ${RAW}\n  at approve(Approval.java:42) phone=138****5678`,
        },
        { at: '2026-10-10T06:29:30.000Z', text: '#1 ERROR like a head' },
      ],
      truncated: false,
    });

    // 换成「能看这张单的人」：马上能看，看不到项目的照旧不能
    await w.turn({}, { raw_viewers: 'ticket_viewers' });
    expect((await w.call<LogLookupEntries>(dev, 'GET', entries)).body.items).toEqual(raw.items);
    const onTicket = (await w.call<LogLookupList>(dev, 'GET', bug)).body.items[0]!;
    expect(onTicket).toMatchObject({ id: card.id, can_see_raw: true });
    expect((await w.call(stranger, 'GET', entries)).status).toBe(404);
    await w.turn({}, { raw_viewers: 'managers' });
    expect((await w.call(dev, 'GET', entries)).status).toBe(403);

    // 别的地方都没有
    const answers = [
      await w.read(dev, mine),
      await listAiSessions(w.db, dev),
      (await w.call(w.boss, 'GET', `/search?q=ZEBRA-42`)).body,
      (await w.call(w.boss, 'GET', '/operation-logs')).body,
      (await w.call(w.boss, 'GET', `${w.project}/log-lookups`)).body,
      (await w.call(w.boss, 'GET', bug)).body,
      await w.list(),
    ];
    expect(JSON.stringify(answers)).not.toContain('ZEBRA-42 in');
    const history = await w.say(dev, mine, [
      [{ name: 'search_history', args: { query: 'ApprovalService' } }],
    ]);
    expect(history.told[0]).not.toContain('ZEBRA-42');
    // 整个库里，除了会话记录自己，哪张表都没有
    const { rows } = await w.su.query<{ t: string }>(
      `select c.relname as t from pg_class c join pg_namespace n on n.oid = c.relnamespace
        where n.nspname = 'public' and c.relkind in ('r', 'p') and not c.relispartition`,
    );
    const holding = [];
    for (const { t } of rows)
      if (
        (await w.su.query(`select 1 from "${t}" x where x::text like '%ZEBRA-42%' limit 1`))
          .rowCount
      )
        holding.push(t);
    expect(holding).toEqual(['ai_record_entries']);
  });
});
