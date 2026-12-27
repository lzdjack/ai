// pnpm ai:try [2 找 …]：照着「怎样算做成了」（docs/10 §1.5、§14.3）一条一条走；不写就把有的都走一遍。
// 正式的服务和 AI 工作进程，跑在临时库上，跑完删掉；用假模型，不花钱。需要 PostgreSQL（pnpm dev:up）。
// 「找」：说一句中文，自带的操作和插件的功能都找得到，找到以后用「做操作」做，和直接叫一样。第 2 条：同一件事从页面按钮、卡上的按钮、和 AI 说话各做一遍，改到的数据和留下的记录一样，只有「从哪来」
// 不同；同一次点击送两遍只做一次。以后登记进清单的操作自动加进来。有一条不过，退出码是 1。
import crypto from 'node:crypto';
import type { Action } from '../../src/actions/define.ts';
import { ACTIONS } from '../../src/actions/index.ts';
import { tr } from '../../src/service/i18n.ts';
import { actionBench, differences, VISITS, type ActionBench } from './action-bench.ts';

const say = (line = '') => console.log(line);
let bad = 0;
const check = (what: string, wrong: string[]) => {
  say(`  ${wrong.length ? '✗' : '✓'} ${what}`);
  for (const w of wrong) say(`      ${w.slice(0, 400)}`);
  bad += wrong.length ? 1 : 0;
};

const FROM: Record<string, string> = {
  pc_ui: '电脑页面',
  mobile_ui: '手机页面',
  ai: '通过 AI 同事',
};

async function sameEitherWay(b: ActionBench, a: Action) {
  const e = a.examples[0]!;
  const args = e.args as Record<string, unknown>;
  say(`\n「${tr(`action.${a.id}.title`)}」（${a.id}）`);
  const talked = await b.demoSpace();
  say(`  和 AI 说：「${e.say}」`);
  const byTalk = await b.watching(talked, () => b.talk(talked, talked.userId, a, args));
  check('说话做成了', byTalk.refused ? [byTalk.refused] : []);
  say(`      改到的数据：${Object.keys(byTalk.changes).join('、')}`);
  for (const { name, press } of b.waysToPress(a)) {
    const s = await b.demoSpace();
    const o = {
      key: crypto.randomUUID(),
      client: name === '卡上的按钮' ? 'mobile' : 'pc',
    } as const;
    const pressed = await b.watching(s, async () =>
      b.refusal(await press(s, s.userId, a, args, o)),
    );
    check(`${name}做成了，改到的数据、留下的记录和说话一样`, [
      ...(pressed.refused ? [pressed.refused] : []),
      ...differences(pressed.changes, byTalk.changes),
    ]);
    const again = await b.watching(s, async () => b.refusal(await press(s, s.userId, a, args, o)));
    const runs = await b.runs(s);
    check(`${name}同一次点击又送来一遍，没有再做`, [
      ...(again.refused ? [again.refused] : []),
      ...Object.keys(again.changes),
      ...(runs.length === 1 ? [] : [`做了 ${runs.length} 次`]),
    ]);
    say(`      记录上写着从哪来：${runs.map((r) => FROM[r.client_source]).join('、')}`);
  }
  const [r] = await b.runs(talked);
  check(
    `说话做的，记录上写着「${FROM[r?.client_source ?? ''] ?? '没记'}」、照哪句话做的`,
    r?.client_source === 'ai' && r.words && r.said_via === 'pc' ? [] : [JSON.stringify(r)],
  );
}

async function findAndDo(b: ActionBench) {
  const s = await b.demoSpace();
  await b.installVisits(s);
  for (const [text, id] of [
    ...ACTIONS.flatMap((a) => a.examples.map((e) => [e.say, a.id] as const)),
    ['这张单没修好，退回去再修一遍', 'item.send_back'],
    ['把王总的回访时间改到下周三', `${VISITS}.move`],
    ['看看这周有哪些回访', `${VISITS}.list`],
  ] as const) {
    const found = await b.find(s, s.userId, text);
    check(`「${text}」→ ${id}`, found[0] === id ? [] : [`找到的是：${found.join('、') || '没有'}`]);
  }
  const theirs = (await b.find(s, s.viewer, '把王总的回访时间改到下周三')).includes(
    `${VISITS}.move`,
  );
  check('没有「改回访」权限的人找不到它', theirs ? ['找到了'] : []);
  for (const a of ACTIONS) {
    const args = a.examples[0]!.args as Record<string, unknown>;
    const [one, two] = [await b.demoSpace(), await b.demoSpace()];
    const direct = await b.watching(one, () => b.talk(one, one.userId, a, args));
    const found = await b.watching(two, () => b.talk(two, two.userId, a, args, { as: 'found' }));
    check(`「${tr(`action.${a.id}.title`)}」找到以后再做，和直接做改的一样`, [
      ...(found.refused ? [found.refused] : []),
      ...differences(found.changes, direct.changes),
    ]);
  }
}

const STEPS: Record<string, { title: string; run(b: ActionBench): Promise<void> }> = {
  找: { title: '说一句话找到能做的事', run: findAndDo },
  2: {
    title: '三种用法一样（现在比按钮和说话，SDK 做好后加进来）',
    async run(b) {
      for (const a of ACTIONS) await sameEitherWay(b, a);
    },
  },
};

const wanted = process.argv.slice(2);
const unknown = wanted.filter((x) => !STEPS[x]);
if (unknown.length) {
  console.error(`✗ 还没有这一条：${unknown.join('、')}；现在有：${Object.keys(STEPS).join('、')}`);
  process.exit(1);
}
const b = await actionBench();
try {
  for (const [no, step] of Object.entries(STEPS)) {
    if (wanted.length && !wanted.includes(no)) continue;
    say(`\n${no === '找' ? '' : `第 ${no} 条 `}${step.title}`);
    await step.run(b);
  }
  check('AI 工作进程没有出错', b.errors.map(String));
} finally {
  await b.stop();
}
say(bad ? `\n✗ ${bad} 处不对` : '\n✓ 都对');
process.exit(bad ? 1 : 0);
