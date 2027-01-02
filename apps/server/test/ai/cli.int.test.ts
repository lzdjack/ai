// 命令行（docs/10 §9.5）：登录防冒领、钥匙只在本人手里、8 种用法、四种退出时的数字。经真的网络和推送，假模型。
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { cliLoginNumber, type AccessKeyList, type CliLogin } from '@cloudcraft/core-protocol';
import { afterAll, afterEach, beforeAll, expect, it } from 'vitest';
import { moveProject } from '../../src/actions/item/triage.ts';
import { drop } from '../../src/actions/request/follow.ts';
import { actionBench, type ActionBench, type DemoSpace } from './action-bench.ts';
import { asksIn, comeBack, computer, CTRL_C, ENTER } from './cli-bench.ts';
import { asked, type Script } from './model.ts';

let b: ActionBench;
const computers: ReturnType<typeof computer>[] = [];
beforeAll(async () => {
  b = await actionBench();
}, 60_000);
afterEach(() => {
  expect(b.errors.splice(0).slice(0, 3)).toEqual([]);
});
afterAll(async () => {
  for (const c of computers) c.done();
  await b?.stop();
});

// 拿钥匙说的只查和分派（docs/10 §17.16 第 8 条），用两件它做得了的：直接做的，和要先确认的
const MOVE = moveProject.examples[0]!.args as Record<string, unknown>;
const DROP = drop.examples[1]!.args as Record<string, unknown>;
const words = (s: Script) => JSON.stringify(s);
const answer = (say: string) => words({ calls: [], say });
const question = words({
  calls: [
    [
      {
        name: 'ask_person',
        args: { question: '哪个系统？', options: ['考勤系统', '订单系统'], blocked: 'only_person' },
      },
    ],
  ],
  say: '等你说。',
});
const computerOf = (s: DemoSpace) => {
  const c = computer(b, s);
  computers.push(c);
  return c;
};
async function signedIn(ready?: Parameters<ActionBench['demoSpace']>[0]) {
  const s = await b.demoSpace(ready);
  const c = computerOf(s);
  expect((await c.login()).exit).toBe(0);
  return { s, ...c };
}
const keysOf = async (s: DemoSpace) =>
  ((await b.call(s, s.userId, 'GET', '/access-keys')).body as AccessKeyList).items;
const exchange = (body: object) =>
  fetch(`${b.url}/v1/auth/cli/exchange`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });

it('登录：看清楚再同意；短码只用一次，别人拿到也换不走；钥匙不进地址，存在只有本人能读的文件里', async () => {
  const s = await b.demoSpace();
  const c = computerOf(s);
  let opened = '';
  let code = '';
  const r = await c.cli(['login', '--url', `${b.url}/some/page`], {
    browse: async (url) => {
      opened = url;
      const { port, state, challenge } = asksIn(url);
      code = await c.agree(url);
      // 别的网页、别的程序乱撞本机的端口：不理，也不影响真的那一次
      for (const q of [`code=${code}&state=${'x'.repeat(32)}`, `code=${code}`, 'error=cancelled'])
        expect((await comeBack(port, q)).status).toBe(400);
      expect(r2(await comeBack(port, { code, state }))).toEqual([302, `${b.url}/cli-login#done`]);
      expect(cliLoginNumber(challenge)).toMatch(/^[0-9A-F]{3}-[0-9A-F]{3}$/);
    },
  });
  expect(r.exit).toBe(0);
  expect(r.err).toContain(cliLoginNumber(asksIn(opened).challenge));
  const { key, url } = c.saved();
  expect(url).toBe(b.url);
  for (const x of [opened, r.out, r.err]) expect(x).not.toContain(key.slice(5));
  const mode = (f: string) => fs.statSync(path.join(c.home, f)).mode & 0o777;
  expect([mode('.'), mode('login.json')]).toEqual([0o700, 0o600]);
  expect(await keysOf(s)).toMatchObject([
    { name: expect.stringMatching(/^命令行 · ./), use: 'me', can_confirm: true },
  ]);
  // 用过的短码
  expect((await exchange({ code, verifier: 'v'.repeat(43) })).status).toBe(401);

  // 截到短码、拿不出那串随机字的：换不到，短码也跟着作废，命令行这次没登录
  const stolen = await computerOf(s).cli(['login', '--url', b.url], {
    browse: async (page) => {
      const q = asksIn(page);
      const got = await c.agree(page);
      expect((await exchange({ code: got, verifier: 'v'.repeat(43) })).status).toBe(401);
      expect(r2(await comeBack(q.port, { code: got, state: q.state }))[1]).toMatch(/#failed$/);
    },
  });
  expect(stolen.exit).toBe(1);
  // 过期的短码；本人点了取消
  const late = await computerOf(s).cli(['login', '--url', b.url], {
    browse: async (page) => {
      const q = asksIn(page);
      const got = await c.agree(page);
      await b.su.query(
        "update ws_tickets set expires_at = now() - interval '1 second' where channel = 'cli_login'",
      );
      await comeBack(q.port, { code: got, state: q.state });
    },
  });
  expect(late.exit).toBe(1);
  const no = await computerOf(s).cli(['login', '--url', b.url], {
    browse: (page) =>
      comeBack(asksIn(page).port, { error: 'cancelled', state: asksIn(page).state }),
  });
  expect(no).toMatchObject({ exit: 1, err: expect.stringContaining('取消') });
  expect(await keysOf(s)).toHaveLength(1);
}, 60_000);
const r2 = (r: Response) => [r.status, r.headers.get('location')];

it('同意只能本人登录着点，拿钥匙点不了；钥匙只能作废自己', async () => {
  const { s, saved } = await signedIn();
  const { key: other, item } = await b.newKey(s, s.userId);
  const by = (key: string, method: string, url: string, body?: object) =>
    fetch(`${b.url}/v1${url}`, {
      method,
      headers: {
        authorization: `Bearer ${key}`,
        ...(body ? { 'content-type': 'application/json' } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    }).then((r) => r.status);
  const ws = `/workspaces/${s.workspaceId}`;
  const { key } = saved();
  expect(
    await by(key, 'POST', `${ws}/access-keys/cli-login`, {
      challenge: 'c'.repeat(43),
      device: 'x',
    }),
  ).toBe(401);
  expect(await by(key, 'DELETE', `${ws}/access-keys/${item.id}`)).toBe(401);
  expect(await by(key, 'DELETE', '/access-key')).toBe(204);
  expect(await by(key, 'DELETE', '/access-key')).toBe(401);
  expect(await by(other, 'GET', '/access-key')).toBe(200);
}, 60_000);

it('换一个云匠登录：旧钥匙只发给旧地址作废；退出要服务器作废了才删；没登录是 3', async () => {
  const { s, cli, saved, home, login } = await signedIn();
  const first = saved().key;
  const again = await login();
  expect(again).toMatchObject({ exit: 0 });
  expect(again.err).not.toContain('没能作废');
  expect(await keysOf(s)).toHaveLength(1);
  const second = saved().key;
  expect(second).not.toBe(first);

  // 另一个地址：记下它收到过什么
  const got: string[] = [];
  const elsewhere = http.createServer((req, res) => {
    got.push(`${req.method} ${req.url} ${req.headers.authorization ?? ''}`);
    res.setHeader('content-type', 'application/json');
    res.end(
      JSON.stringify({
        key: 'cck_elsewhere',
        workspace_name: '别处\u001b[2J',
        expires_at: new Date().toISOString(),
      } satisfies CliLogin),
    );
  });
  await new Promise<void>((up) => elsewhere.listen(0, '127.0.0.1', up));
  const there = `http://127.0.0.1:${(elsewhere.address() as AddressInfo).port}`;
  const moved = await cli(['login', '--url', there], {
    browse: (page) => comeBack(asksIn(page).port, { code: 'x', state: asksIn(page).state }),
  });
  expect(moved.exit).toBe(0);
  expect(moved.out).not.toContain('\u001b');
  expect(got).toEqual(['POST /v1/auth/cli/exchange ']);
  expect(await keysOf(s)).toEqual([]);
  elsewhere.closeAllConnections();
  await new Promise((over) => elsewhere.close(over));

  // 连不上就没退成，钥匙还留着
  const file = path.join(home, 'login.json');
  expect(await cli(['logout'])).toMatchObject({ exit: 1 });
  expect(fs.existsSync(file)).toBe(true);
  expect(await cli([answer('在')])).toMatchObject({ exit: 1, out: '' });

  const { s: s2, ...c } = await signedIn();
  expect(await c.cli(['logout'])).toMatchObject({ exit: 0 });
  expect(fs.readdirSync(c.home)).toEqual([]);
  expect(await keysOf(s2)).toEqual([]);
  for (const argv of [['logout'], ['stop'], ['你好'], ['-c', '你好']])
    expect((await c.cli(argv)).exit, argv.join(' ')).toBe(3);
  // 在页面上作废的，也是没登录
  await c.login();
  const [k] = await keysOf(s2);
  await b.call(s2, s2.userId, 'DELETE', `/access-keys/${k!.id}`);
  const dead = await c.cli(['--json', '你好']);
  expect(dead.exit).toBe(3);
  expect(JSON.parse(dead.out)).toMatchObject({
    ok: false,
    exit: 3,
    error: { code: expect.any(String) },
  });
  expect((await c.cli(['logout'])).exit).toBe(0);
}, 60_000);

it('说一句、接着说、带文件、一直聊、喊停；写错了是 1', async () => {
  const { s, cli, home } = await signedIn(moveProject);
  const did = await cli([b.wordsOf(moveProject, MOVE)]);
  expect(did).toMatchObject({ exit: 0, out: expect.stringMatching(/✓ 做成了：.*M-/) });
  expect(await b.runs(s)).toMatchObject([{ said_via: 'sdk', confirmed: false }]);
  // 没有这张单，做不成
  expect((await cli([b.wordsOf(moveProject, { ...MOVE, item: 'M-999' })])).exit).toBe(1);

  const log = path.join(home, 'error.log');
  fs.writeFileSync(log, 'ERROR 登录失败');
  expect(await cli(['-c', '--file', log, answer('看过了')])).toMatchObject({
    exit: 0,
    out: '看过了\n',
  });
  expect(asked.at(-1)!.messages.join('\n')).toContain('ERROR 登录失败');
  expect(asked.at(-1)!.messages.join('\n')).toContain(moveProject.id);
  const before = asked.at(-1)!.messages.length;
  await cli([answer('新话题')]);
  expect(asked.at(-1)!.messages.length).toBeLessThan(before);

  // 一直聊：同一个话题，问了就答，Ctrl+C 走
  const chat = await cli([], {
    keys: [
      ['> ', `${answer('第一句')}${ENTER}`],
      [/第一句\n[^]*> /, `${question}${ENTER}`],
      ['直接说：', `2${ENTER}`],
      [/> $/, CTRL_C],
    ],
  });
  expect(chat).toMatchObject({ exit: 0, unpressed: 0 });
  expect(asked.at(-1)!.messages.join('\n')).toContain('第一句');
  await b.until('the answer to be read', async () =>
    asked.at(-1)!.messages.join('\n').includes('user: 订单系统'),
  );

  // 从另一个窗口喊停；没有在做的也算停了
  expect(await cli(['stop'])).toMatchObject({ exit: 0, err: expect.stringContaining('没有') });
  const w = await signedIn(drop);
  const waiting = w.cli(['--wait', b.wordsOf(drop, DROP)]);
  await b.until('the card', async () => {
    const { rows } = await b.su.query('select 1 from ai_approvals where workspace_id = $1', [
      w.s.workspaceId,
    ]);
    return rows.length > 0;
  });
  expect(await w.cli(['stop'])).toMatchObject({
    exit: 0,
    err: expect.stringContaining('已经喊停'),
  });
  expect(await waiting).toMatchObject({ exit: 1, err: expect.stringContaining('停下了') });
  expect(await b.runs(w.s)).toEqual([]);

  for (const argv of [
    [],
    ['--nope', 'x'],
    ['--url', b.url, 'x'],
    ['login', '--json'],
    ['--file', path.join(home, 'none.log'), 'x'],
  ])
    expect((await cli(argv)).exit, argv.join(' ')).toBe(1);
  expect(await cli(['--help'])).toMatchObject({ exit: 0, out: expect.stringContaining('logout') });
  // 上一次的话题没了
  fs.writeFileSync(path.join(home, 'last.json'), JSON.stringify({ session: s.workspaceId }));
  expect(await cli(['-c', 'x'])).toMatchObject({ exit: 1, err: expect.stringContaining('找不到') });
}, 90_000);

it('要确认的：有人看着才问，按 y 才做；没有人看着不替人点，退出 2；--wait 等本人在别处点', async () => {
  const say = b.wordsOf(drop, DROP);
  const cardOf = async (s: DemoSpace) =>
    (
      await b.su.query<{ id: string }>(
        "select id from ai_approvals where workspace_id = $1 and status = 'pending'",
        [s.workspaceId],
      )
    ).rows[0]?.id;
  const ownerSays = async (s: DemoSpace, decision: 'approved' | 'denied') =>
    b.call(
      s,
      s.userId,
      'POST',
      `/ai/approvals/${await b.until('the card', () => cardOf(s))}/decision`,
      { body: { decision } },
    );

  // 按别的键再问一次；提前按的 y 不算
  const yes = await signedIn(drop);
  const did = await yes.cli([say], {
    keys: [
      ['n 不做：', ENTER],
      ['n 不做：', `x${ENTER}`],
      ['n 不做：', `y${ENTER}`],
    ],
  });
  expect(did).toMatchObject({ exit: 0, unpressed: 0 });
  expect(await b.runs(yes.s)).toMatchObject([{ said_via: 'sdk', confirmed: true }]);
  // 已经撤掉了：一开始就做不成，没有卡，也不能算做成
  expect(await yes.cli([say])).toMatchObject({
    exit: 1,
    out: expect.stringContaining('– 没有做'),
  });

  const no = await signedIn(drop);
  expect((await no.cli([say], { keys: [['n 不做：', `n${ENTER}`]] })).exit).toBe(1);
  expect(await b.runs(no.s)).toEqual([]);

  const { s, cli } = await signedIn(drop);
  const left = await cli(['--json', say]);
  expect(left.exit).toBe(2);
  expect(JSON.parse(left.out)).toMatchObject({
    ok: false,
    exit: 2,
    waiting: { type: 'confirm', text: expect.any(String) },
    error: null,
  });
  expect(await b.runs(s)).toEqual([]);
  // 退出以后本人在手机上点，照样做
  await ownerSays(s, 'approved');
  await b.until('it to be done', async () => (await b.runs(s)).length === 1);

  const w = await signedIn(drop);
  const waited = w.cli(['--json', '--wait', say]);
  await ownerSays(w.s, 'approved');
  const { exit, out, err } = await waited;
  expect(exit).toBe(0);
  // 标准输出只有一行结果，进度都在标准错误
  expect(out.trim().split('\n')).toHaveLength(1);
  expect(JSON.parse(out)).toMatchObject({
    ok: true,
    actions: [{ outcome: 'done' }],
    links: [],
  });
  expect(err).not.toBe('');

  // 正在问的时候，本人在手机上点了
  const e = await signedIn(drop);
  const both = await e.cli([say], { keys: [['n 不做：', () => ownerSays(e.s, 'approved')]] });
  expect(both).toMatchObject({ exit: 0, err: expect.stringContaining('别处') });

  // 问的时候按 Ctrl+C：不做，停下
  const c = await signedIn(drop);
  expect((await c.cli([say], { keys: [['n 不做：', CTRL_C]] })).exit).toBe(1);
  expect(await b.runs(c.s)).toEqual([]);
}, 120_000);

it('缺内容没有人答是 2；云匠给的字去掉控制字符，--json 里一个字不丢', async () => {
  const { cli } = await signedIn();
  const asks = await cli(['--json', question]);
  expect(asks.exit).toBe(2);
  expect(JSON.parse(asks.out)).toMatchObject({
    text: '等你说。',
    waiting: { type: 'ask', text: '哪个系统？', options: ['考勤系统', '订单系统'] },
  });
  const evil = '好\u001b[2J\u009b31m\u202e的\u0007\r没了';
  const shown = await cli([answer(evil)]);
  expect(shown).toMatchObject({ exit: 0, out: '好[2J31m的没了\n' });
  const { out } = await cli(['--json', answer(evil)]);
  // eslint-disable-next-line no-control-regex -- 要找的就是控制字符
  expect(out).not.toMatch(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u202e]/);
  expect(JSON.parse(out)).toMatchObject({ text: evil });
  // 英文终端
  expect((await cli(['--help'], { env: { LANG: 'en_US.UTF-8' } })).out).toContain('Exit codes');
}, 60_000);
