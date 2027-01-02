// 登录钥匙和 SDK（docs/10 §6.7、§9.2～§9.4）：三种用途各能做什么、谁来确认；作废马上生效；断了接着收；原文不留在任何地方。
// 程序这边用的就是 packages/sdk，经真的网络和推送。同一个操作三种用法改的一样，在 actions.int.test.ts。
import net from 'node:net';
import {
  ACTION_KEY_HEADER,
  type AccessKeyList,
  type AiBlockedList,
  type AiSessionList,
  type CreateAccessKeyRequest,
  type OpLogList,
} from '@cloudcraft/core-protocol';
import { connect, type AskEvent, type ConfirmEvent, type TurnEvent } from '@cloudcraft/sdk';
import { afterAll, afterEach, beforeAll, expect, it } from 'vitest';
import { sendBack } from '../../src/actions/item/send-back.ts';
import { moveProject } from '../../src/actions/item/triage.ts';
import { toTest } from '../../src/actions/release/to-test.ts';
import { drop } from '../../src/actions/request/follow.ts';
import { AHEAD_RULE, KEY_RULES } from '../../src/ai/role-rules.ts';
import { actionBench, type ActionBench, type DemoSpace } from './action-bench.ts';
import { asked, type Script } from './model.ts';

let b: ActionBench;
beforeAll(async () => {
  b = await actionBench();
}, 60_000);
afterEach(() => {
  expect(b.errors.splice(0).slice(0, 3)).toEqual([]);
});
afterAll(() => b?.stop());

const BACK = sendBack.examples[0]!.args as Record<string, unknown>;
const TEST = toTest.examples[0]!.args as Record<string, unknown>;
const MOVE = moveProject.examples[0]!.args as Record<string, unknown>;
/** 要先确认的一件，拿钥匙说话也能做：把没建成单的问题撤掉 */
const DROP = drop.examples[1]!.args as Record<string, unknown>;
const DROPPED = String(DROP.request);
const ITEM = { 'M-8': { title: '补卡页没反应', body: '点了提交没反应' } };
const words = (s: Script) => JSON.stringify(s);
const open = (key: string, url = b.url) => connect({ url, key });

/** 收到完；`on`：收到一件时做什么 */
async function all(turn: AsyncIterable<TurnEvent>, on?: (e: TurnEvent) => Promise<unknown> | void) {
  const got: TurnEvent[] = [];
  for await (const e of turn) {
    got.push(e);
    await on?.(e);
  }
  return got;
}
const textOf = (es: TurnEvent[]) =>
  es.reduce((t, e) => (e.type === 'text' ? (e.replace ? '' : t) + e.text : t), '');
const one = <T extends TurnEvent['type']>(es: TurnEvent[], type: T) =>
  es.filter((e): e is Extract<TurnEvent, { type: T }> => e.type === type);
const doneOf = (es: TurnEvent[]) => es.at(-1) as Extract<TurnEvent, { type: 'done' }>;

const createIn = async (s: DemoSpace, more: Partial<CreateAccessKeyRequest>) =>
  (await b.newKey(s, s.userId, more)).key;
const get = async <T>(s: DemoSpace, url: string) =>
  (await b.call(s, s.userId, 'GET', url)).body as T;
/** 本人在电脑上答等着的那张卡 */
async function ownerAnswers(s: DemoSpace, decision: 'approved' | 'denied') {
  const { rows } = await b.su.query<{ id: string }>(
    "select id from ai_approvals where workspace_id = $1 and status = 'pending'",
    [s.workspaceId],
  );
  const r = await b.call(s, s.userId, 'POST', `/ai/approvals/${rows[0]!.id}/decision`, {
    body: { decision },
  });
  expect(r.body).toMatchObject({ status: 'done' });
}

it('我自己用：和本人说一样；没打开「能用它确认」的，要本人在别处点；能收窄；对话和操作记录里认得出是哪把', async () => {
  const s = await b.demoSpace(drop);
  const { key, item } = await b.newKey(s, s.userId, { name: '下班脚本', can_confirm: false });
  const cc = open(key);
  const events = await all(await cc.say(b.wordsOf(drop, DROP)), async (e) => {
    if (e.type !== 'confirm') return;
    expect(e).toMatchObject({ can_answer: false, text: expect.any(String) });
    await expect(e.approve()).rejects.toMatchObject({ code: 'approval.not_allowed' });
    expect(await b.runs(s)).toEqual([]);
    await ownerAnswers(s, 'approved');
  });
  expect(one(events, 'confirm')).toHaveLength(1);
  expect(doneOf(events).actions).toEqual([{ what: expect.any(String), outcome: 'done' }]);
  expect(await b.runs(s)).toMatchObject([
    { said_via: 'sdk', key_name: '下班脚本', confirmed: true, confirmed_via: 'pc' },
  ]);
  const { items } = await get<AiSessionList>(s, '/ai/sessions');
  expect(items.find((x) => x.id === cc.session)).toMatchObject({
    kind: 'outside',
    title: '下班脚本',
  });
  const logs = await get<OpLogList>(s, '/operation-logs?limit=50');
  const hows = await Promise.all(
    logs.items.map(
      async (x) => (await get<{ how?: unknown }>(s, `/operation-logs/${x.id}/restore-preview`)).how,
    ),
  );
  expect(hows.filter(Boolean)).toContainEqual(
    expect.objectContaining({
      said_via: 'sdk',
      access_key: { name: '下班脚本', tail: item.tail },
      confirmed: { name: expect.any(String), via: 'pc' },
    }),
  );
  // 接着上次的对话说
  const again = connect({ url: b.url, key, session: cc.session! });
  expect(textOf(await all(await again.say(words({ calls: [], say: '还在这个对话里' }))))).toBe(
    '还在这个对话里',
  );
  expect(asked.at(-1)!.messages.join('\n')).toContain(DROPPED);
  expect(asked.at(-1)!.messages.join('\n')).toContain(KEY_RULES.me.text);

  // 只勾了「换项目」的，撤问题连卡都不出
  const narrow = await createIn(s, { allowed: [moveProject.id] });
  const before = await b.runs(s);
  const no = await all(await open(narrow).say(b.wordsOf(drop, DROP)));
  expect(one(no, 'confirm')).toEqual([]);
  expect(await b.runs(s)).toEqual(before);
}, 60_000);

it('拿钥匙说的只查和分派：打回、发测试都做不了，能勾的里也没有；动了单子的附带地址', async () => {
  const s = await b.demoSpace(moveProject);
  const { key } = await b.newKey(s, s.userId);
  const cc = open(key);
  for (const [a, args] of [
    [sendBack, BACK],
    [toTest, TEST],
  ] as const) {
    const no = await all(await cc.say(b.wordsOf(a, args, 'found')));
    expect(one(no, 'confirm')).toEqual([]);
    expect(asked.at(-1)!.messages.join('\n')).toContain('ai.global_only_looks');
    await expect(b.newKey(s, s.userId, { allowed: [a.id] })).rejects.toThrow(
      'access_key.bad_rules',
    );
  }
  const { choices } = await get<AccessKeyList>(s, '/access-keys');
  expect(choices.map((c) => c.id)).toContain(moveProject.id);
  expect(choices.filter((c) => /^(item|task|release)\./.test(c.id)).map((c) => c.id)).toEqual([
    moveProject.id,
  ]);
  expect(await b.runs(s)).toEqual([]);
  // 附带的地址，由系统给
  expect(one(await all(await cc.say(b.wordsOf(moveProject, MOVE))), 'card')).toEqual([
    {
      type: 'card',
      name: expect.stringContaining(String(MOVE.item)),
      link: `cloudcraft://workspaces/${s.workspaceId}/work/ticket/${s.items.get(String(MOVE.item))}`,
    },
  ]);
}, 60_000);

it('给我的 AI 用：它说的不算本人说的，改东西出卡给本人；挑出来的直接做；记忆默认不给', async () => {
  const s = await b.demoSpace(moveProject);
  const key = await createIn(s, { use: 'my_ai' });
  const denied = await all(await open(key).say(b.wordsOf(moveProject, MOVE)), async (e) => {
    if (e.type !== 'confirm') return;
    expect(e.can_answer).toBe(false);
    await expect(e.approve()).rejects.toMatchObject({ code: 'approval.not_allowed' });
    await ownerAnswers(s, 'denied');
  });
  expect(one(denied, 'confirm')).toHaveLength(1);
  expect(doneOf(denied).actions).toEqual([{ what: expect.any(String), outcome: 'not_run' }]);
  expect(await b.runs(s)).toEqual([]);
  expect(asked.at(-1)!.tools).toContain('new_ticket');
  for (const x of ['search_history', 'recall', 'remember'])
    expect(asked.at(-1)!.tools).not.toContain(x);

  const free = await createIn(s, { use: 'my_ai', no_ask: [moveProject.id], use_memory: true });
  const did = await all(await open(free).say(b.wordsOf(moveProject, MOVE)));
  expect(one(did, 'confirm')).toEqual([]);
  expect(doneOf(did).actions).toEqual([{ what: expect.any(String), outcome: 'done' }]);
  expect(await b.runs(s)).toMatchObject([{ confirmed: false, said_via: 'sdk' }]);
  expect(asked.at(-1)!.tools).toContain('remember');
  expect(asked.at(-1)!.messages.join('\n')).toContain(KEY_RULES.my_ai.text);

  // 要先确认的操作不能放进「不用问我」；它也不能有「能用它确认」
  for (const bad of [
    { use: 'my_ai', no_ask: [drop.id] },
    { use: 'my_ai', can_confirm: true },
    { use: 'others', allowed: null },
    { use: 'others', allowed: [moveProject.id], use_memory: true },
    { use: 'me', allowed: ['no.such'] },
  ] as Partial<CreateAccessKeyRequest>[])
    await expect(b.newKey(s, s.userId, bad), JSON.stringify(bad)).rejects.toThrow(
      'access_key.bad_rules',
    );
}, 60_000);

it('给别人用：只有勾上的几件；要主人点头的先记下来、告诉主人，他放行以后再说一次才做', async () => {
  const s = await b.demoSpace(drop, ITEM);
  const key = await createIn(s, { name: '官网反馈', use: 'others', allowed: [drop.id] });
  const dropIt = `${b.wordsOf(drop, DROP)}\n\nM-8`;
  const cc = open(key);
  const later = await all(await cc.say(dropIt));
  expect(one(later, 'confirm')).toEqual([]);
  expect(one(later, 'card')).toEqual([]);
  expect(doneOf(later).actions).toEqual([{ what: expect.any(String), outcome: 'later' }]);
  expect(asked.at(-1)!.messages.join('\n')).toContain(KEY_RULES.others.text);
  // 没勾「查工单」：话里写了单号，也不把单子里写的带给它
  expect(asked.at(-1)!.text).toContain('M-8');
  expect(asked.at(-1)!.messages.join('\n')).not.toContain(AHEAD_RULE.text);
  expect(asked.at(-1)!.tools.sort()).toEqual(['ask_person', 'do_action', 'find_action']);
  expect(await b.runs(s)).toEqual([]);
  // 再说一遍不会记第二条
  expect(doneOf(await all(await cc.say(dropIt))).actions).toMatchObject([{ outcome: 'later' }]);
  const blocked = (await get<AiBlockedList>(s, '/ai-guard/blocked')).items.filter(
    (x) => x.kind === 'later',
  );
  expect(blocked).toHaveLength(1);
  // 给人看的是要动的那一件，不是操作的编号
  expect(blocked[0]!.detail).toContain(DROPPED);
  const notes = () =>
    b.su.query(
      "select body, read_at is not null as read from notifications where workspace_id = $1 and user_id = $2 and event_type = 'ai_later'",
      [s.workspaceId, s.userId],
    );
  expect((await notes()).rows).toEqual([
    { body: expect.stringContaining('官网反馈'), read: false },
  ]);

  // 没勾的：不在工具里，硬叫也不做，也不说为什么
  for (const [a, args] of [[moveProject, MOVE]] as const) {
    const no = await all(await cc.say(b.wordsOf(a, args, 'found')));
    expect(doneOf(no).actions).toEqual([]);
  }
  // 没勾「查工单」的不能指着单子说
  await expect(cc.say('你好', { about: 'M-8' })).rejects.toMatchObject({
    code: 'ai.ref_not_found',
  });

  const r = await b.call(s, s.userId, 'POST', `/ai-guard/blocked/${blocked[0]!.id}/release`, {
    body: {},
  });
  expect(r.status).toBe(200);
  expect((await notes()).rows).toMatchObject([{ read: true }]);
  const did = await all(await cc.say(dropIt));
  expect(doneOf(did).actions).toMatchObject([{ outcome: 'done' }]);
  expect(asked.at(-1)!.messages.join('\n')).toContain(`Done: ${drop.id} `);
  // 放行也是一个操作，记在主人名下
  expect((await b.runs(s)).filter((x) => x.action === drop.id)).toMatchObject([
    { key_name: '官网反馈', said_via: 'sdk', confirmed: true, confirmed_via: 'pc' },
  ]);
}, 60_000);

it('作废马上生效：正在收的断开、等着的确认作废、再来就是没登录；原文哪里都没留下', async () => {
  const s = await b.demoSpace(drop);
  const { key, item } = await b.newKey(s, s.userId);
  expect((await get<AccessKeyList>(s, '/access-keys')).items).toMatchObject([
    { id: item.id, state: 'active', tail: key.slice(-4) },
  ]);
  const cc = open(key);
  let card: ConfirmEvent | undefined;
  const at = Date.now();
  await expect(
    all(await cc.say(b.wordsOf(drop, DROP)), async (e) => {
      if (e.type !== 'confirm') return;
      card = e;
      const ended = await b.call(s, s.userId, 'DELETE', `/access-keys/${item.id}`);
      expect(ended.status).toBe(204);
    }),
  ).rejects.toMatchObject({ code: 'auth.unauthenticated', status: 401 });
  expect(Date.now() - at).toBeLessThan(15_000);
  await expect(card!.approve()).rejects.toMatchObject({ status: 401 });
  await expect(cc.say('还在吗')).rejects.toMatchObject({ status: 401 });
  await b.until('the card is voided', async () => {
    const { rows } = await b.su.query('select status from ai_approvals where workspace_id = $1', [
      s.workspaceId,
    ]);
    return rows[0].status === 'voided';
  });
  expect(await b.runs(s)).toEqual([]);
  expect((await get<AccessKeyList>(s, '/access-keys')).items).toEqual([]);

  const { rows: tables } = await b.su.query<{ name: string }>(
    "select quote_ident(relname) as name from pg_class where relnamespace = 'public'::regnamespace and relkind = 'r'",
  );
  const { rows: kept } = await b.su.query(
    tables
      .map((x) => `select '${x.name}' as t from ${x.name} x where to_jsonb(x)::text like $1`)
      .join(' union all '),
    [`%${key.slice(5)}%`],
  );
  expect(kept).toEqual([]);

  // 过期的、很久没用的，和作废的一样
  for (const set of [
    "expires_at = now() - interval '1 second'",
    "last_used_at = now() - interval '91 days'",
  ]) {
    const k = await b.newKey(s, s.userId);
    await b.su.query(`update access_keys set ${set} where id = $1`, [k.item.id]);
    await expect(open(k.key).say('你好'), set).rejects.toMatchObject({ status: 401 });
  }
}, 60_000);

it('只认说话要用的几个接口，别的都是没登录；说得太快、一天说满了先不接', async () => {
  const s = await b.demoSpace();
  const { key } = await b.newKey(s, s.userId, { per_minute: 2, per_day: 3 });
  const as = (method: string, path: string) =>
    fetch(b.url + path, {
      method,
      headers: { authorization: `Bearer ${key}`, [ACTION_KEY_HEADER]: 'k' },
    }).then((r) => r.status);
  const w = `/v1/workspaces/${s.workspaceId}`;
  for (const [method, path] of [
    ['GET', '/v1/me'],
    ['GET', `${w}/tickets`],
    ['GET', `${w}/tickets/${s.items.get('M-8')}`],
    ['GET', `${w}/access-keys`],
    ['GET', `${w}/ai/sessions`],
    ['GET', `${w}/ai-guard`],
    ['GET', `${w}/actions`],
    ['GET', `${w}/operation-logs`],
    ['GET', `${w}/notifications`],
  ] as const)
    expect(await as(method, path), path).toBe(401);
  // 本人别的对话，它看不见
  const main = (await get<AiSessionList>(s, '/ai/sessions')).items[0]!;
  expect(await as('GET', `${w}/ai/sessions/${main.id}`)).toBe(404);
  const other = await b.demoSpace();
  expect(await as('GET', `/v1/workspaces/${other.workspaceId}/ai/sessions/${main.id}`)).toBe(404);

  const cc = open(key);
  for (let i = 0; i < 2; i++) await all(await cc.say(words({ calls: [], say: '好' })));
  await expect(cc.say('第三句')).rejects.toMatchObject({
    code: 'access_key.too_fast',
    status: 429,
  });
  const earlier = () =>
    b.su.query(
      "update ai_inbox set created_at = created_at - interval '2 minutes' where channel = 'sdk'",
    );
  await earlier();
  await all(await cc.say(words({ calls: [], say: '好' })));
  await earlier();
  await expect(cc.say('第四句')).rejects.toMatchObject({ code: 'access_key.day_full' });
}, 60_000);

it('断线能接着收：回答到一半断了几次，字不少也不重', async () => {
  const s = await b.demoSpace();
  const { hostname, port } = new URL(b.url);
  const sockets = new Set<net.Socket>();
  const proxy = net.createServer((from) => {
    const to = net.connect(Number(port), hostname);
    for (const [x, y] of [
      [from, to],
      [to, from],
    ] as const) {
      sockets.add(x);
      x.on('error', () => {});
      x.on('close', () => (sockets.delete(x), y.destroy()));
      x.pipe(y);
    }
  });
  await new Promise<void>((ok) => proxy.listen(0, '127.0.0.1', ok));
  const cut = () => sockets.forEach((x) => x.destroy());
  try {
    const url = `http://127.0.0.1:${(proxy.address() as net.AddressInfo).port}`;
    const say = Array.from({ length: 1500 }, (_, i) => `第${i}句。`).join('');
    const cc = open(await createIn(s, {}), url);
    let cuts = 0;
    const got = await all(await cc.say(words({ calls: [], say })), (e) => {
      if (e.type === 'text' && cuts < 3 && ++cuts) cut();
    });
    expect(cuts).toBe(3);
    expect(textOf(got)).toBe(say);
    expect(doneOf(got)).toEqual({ type: 'done', reason: null, actions: [] });
  } finally {
    cut();
    await new Promise((ok) => proxy.close(ok));
  }
}, 60_000);

it('AI 缺内容会问，答了接着做；带上日志；喊停就停；念出来的那种另有说法', async () => {
  const s = await b.demoSpace(drop, ITEM);
  const key = await createIn(s, {});
  const cc = open(key);
  const got = await all(
    await cc.say(
      words({
        calls: [
          [
            {
              name: 'ask_person',
              args: {
                question: '哪个系统？',
                options: ['考勤系统', '订单系统'],
                blocked: 'only_person',
              },
            },
          ],
        ],
        say: '等你说。',
      }),
      { files: [{ name: 'app.log', data: 'ERROR 登录失败' }], about: 'M-8' },
    ),
    async (e) => {
      if (e.type === 'ask') await (e as AskEvent).answer(words({ calls: [], say: '知道了。' }));
    },
  );
  expect(one(got, 'ask')).toMatchObject([
    { text: '哪个系统？', options: ['考勤系统', '订单系统'] },
  ]);
  expect(textOf(got)).toBe('等你说。\n\n知道了。');
  expect(one(got, 'done')).toHaveLength(1);
  expect(asked.at(-1)!.messages.join('\n')).toContain('ERROR 登录失败');
  expect(asked.at(-1)!.messages.join('\n')).toContain('shows plain text only');

  const voice = connect({ url: b.url, key, show: 'voice' });
  const turn = await voice.say(b.wordsOf(drop, DROP));
  const stopped = await all(turn, (e) => (e.type === 'confirm' ? turn.stop() : undefined));
  expect(doneOf(stopped)).toMatchObject({ reason: 'stopped' });
  expect(asked.at(-1)!.messages.join('\n')).toContain('reads your answer aloud');
  expect(await b.runs(s)).toEqual([]);
}, 60_000);
