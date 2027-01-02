// pnpm ai:try [2 找 …]：照着「怎样算做成了」（docs/10 §1.5、§14.3）一条一条走；不写就把有的都走一遍。
// 正式的服务和 AI 工作进程，跑在临时库上，跑完删掉；用假模型，不花钱。需要 PostgreSQL（pnpm dev:up）。
// 第 1 条：不打开页面，只说话，一个 Bug 从新建走到发正式；修代码、打包这些机器做的当作做完了。
// 「找」：说一句中文，自带的操作和插件的功能都找得到，找到以后用「做操作」做，和直接叫一样。第 2 条：同一件事从页面按钮、卡上的按钮、和 AI 说话、别的程序用 SDK 各做一遍，改到的数据和留下的记录一样，只有「从哪来」
// 不同；同一次点击送两遍只做一次；要人自己填的（密码、令牌），说话和 SDK 都只准备好表单，人存了才算做。「确认」：先确认的操作没人点就不做，内容变了要重新点，连点两下只做一次；打开
// 「AI 只能看、不能改」以后 AI 做不了，按钮照常。「钥匙」：三种用途的登录钥匙各说同一句话，看谁来确认；作废以后马上不能用。「命令行」：登录、说一句、
// 要确认的、没有人看着、给程序读、退出，终端里显示什么、退出时的数字是几。「弄断」：点按钮时数据库断了、两个人同时点同一个、同时改同一处、AI 要改的刚被人改过。
// 「考试」：pnpm exam 用假模型考一遍。「插件」：清单里的例子都找得到对应的功能；停用以前问得到谁在等它，停用以后 AI 找不到它；再把例子当题目用假模型考一遍。
// 第 4 条：说一句话改页面，改好了能撤回。以后登记进清单的操作自动加进来。有一条不过，退出码是 1。
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import { once } from 'node:events';
import path from 'node:path';
import { KEPT_TABS, placedEntries } from '@cloudcraft/core-protocol';
import type { Action } from '../../src/actions/define.ts';
import { ACTIONS } from '../../src/actions/index.ts';
import { MEMORY_ACTIONS } from '../../src/ai/action-names.ts';
import { globalMay } from '../../src/ai/global-rules.ts';
import { tr } from '../../src/service/i18n.ts';
import { itemPageView } from '../../src/service/layout-service.ts';
import type { AccessKeyList, ModuleWaits } from '@cloudcraft/core-protocol';
import { connect } from '@cloudcraft/sdk';
import {
  actionBench,
  besidesCard,
  differences,
  VISITS,
  VISITS_MANIFEST,
  type ActionBench,
  type DemoSpace,
} from './action-bench.ts';
import { STAGES } from './action-stages.ts';
import { fromReportToProduction } from './action-walk.ts';
import { BROKEN } from './broken.ts';
import { computer, ENTER, type CliOptions } from './cli-bench.ts';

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

/** 要人自己填的：说话、SDK 都只准备好表单，什么都不改；人在页面上存，记的是人做的 */
async function fillIn(b: ActionBench, a: Action) {
  const e = a.examples[0]!;
  const s = await b.demoSpace(a);
  const args = b.argsOf(s, a, e);
  say(`\n「${tr(`action.${a.id}.title`)}」（${a.id}）`);
  say(`  和 AI 说：「${e.say}」`);
  const { key } = await b.newKey(s, s.userId);
  for (const [name, tell] of [
    ['说话', () => b.talk(s, s.userId, a, args)],
    ['SDK', async () => (await b.sdk(key, a, args)).refused],
  ] as const) {
    const told = await b.watching(s, tell);
    check(`${name}只准备好表单，什么都没改`, [
      ...(told.refused ? [told.refused] : []),
      ...Object.keys(told.changes),
    ]);
  }
  const [form] = await b.forms(s);
  check(`卡上写着还差哪一步：${form?.left}`, form && !form.done ? [] : ['没有表单卡']);
  for (const x of form?.fields ?? []) say(`      ${x.label}：${x.value}`);
  const no = b.refusal(
    await b.waysToPress(a)[0]!.press(s, s.userId, a, args, { key: form?.id ?? '没有卡' }),
  );
  const runs = await b.runs(s);
  check('人填好点「保存」，做成了，记的是人做的，卡变成「已保存」', [
    ...(no ? [no] : []),
    ...(runs.length === 1 && runs[0]!.client_source === 'pc_ui' ? [] : [JSON.stringify(runs)]),
    ...((await b.forms(s))[0]?.done ? [] : ['卡没变']),
  ]);
}

async function sameEitherWay(b: ActionBench, a: Action) {
  if (a.level === 'person') return fillIn(b, a);
  const e = a.examples[0]!;
  const args = (s: DemoSpace) => b.argsOf(s, a, e);
  say(`\n「${tr(`action.${a.id}.title`)}」（${a.id}）`);
  const talked = await b.demoSpace(a);
  say(`  和 AI 说：「${e.say}」`);
  const byTalk = await b.watching(talked, () => b.talk(talked, talked.userId, a, args(talked)));
  check('说话做成了', byTalk.refused ? [byTalk.refused] : []);
  say(`      改到的数据：${Object.keys(byTalk.changes).join('、')}`);
  for (const { name, press } of b.waysToPress(a)) {
    const s = await b.demoSpace(a);
    if (!name.startsWith('卡上') && !(await b.onPage(s, a, args(s)))) {
      say(`  页面上没有和这句话对应的按钮，不比`);
      continue;
    }
    const o = {
      key: crypto.randomUUID(),
      client: name === '卡上的按钮' ? 'mobile' : 'pc',
    } as const;
    const pressed = await b.watching(s, async () =>
      b.refusal(await press(s, s.userId, a, args(s), o)),
    );
    check(`${name}做成了，改到的数据、留下的记录和说话一样`, [
      ...(pressed.refused ? [pressed.refused] : []),
      ...besidesCard(differences(byTalk.changes, pressed.changes)),
    ]);
    const again = await b.watching(s, async () =>
      b.refusal(await press(s, s.userId, a, args(s), o)),
    );
    const runs = await b.runs(s);
    check(`${name}同一次点击又送来一遍，没有再做`, [
      ...(again.refused ? [again.refused] : []),
      ...Object.keys(again.changes),
      ...(runs.length === 1 ? [] : [`做了 ${runs.length} 次`]),
    ]);
    say(`      记录上写着从哪来：${runs.map((r) => FROM[r.client_source]).join('、')}`);
  }
  const s = await b.demoSpace(a);
  const { key } = await b.newKey(s, s.userId);
  const bySdk = await b.watching(s, async () => (await b.sdk(key, a, args(s))).refused);
  if (!globalMay(a))
    check('SDK 做不了（只查和分派），什么都没改', [
      ...(bySdk.refused === 'ai.global_only_looks' ? [] : [String(bySdk.refused)]),
      ...Object.keys(bySdk.changes),
    ]);
  else {
    check('SDK 做成了，改到的数据、留下的记录和说话一样', [
      ...(bySdk.refused ? [bySdk.refused] : []),
      ...differences(byTalk.changes, bySdk.changes),
    ]);
    const [k] = await b.runs(s);
    check(
      `SDK 做的，记录上写着用哪把钥匙说的（${k?.key_name}）`,
      k?.said_via === 'sdk' && k.key_name ? [] : [JSON.stringify(k)],
    );
  }
  const [r] = await b.runs(talked);
  check(
    `说话做的，记录上写着「${FROM[r?.client_source ?? ''] ?? '没记'}」、照哪句话做的`,
    r?.client_source === 'ai' && r.words && r.said_via === 'pc' ? [] : [JSON.stringify(r)],
  );
}

/** 能单独拿出来试的；撤回要这次对话里先做过别的 */
const ALONE = ACTIONS.filter((a) => !STAGES[a.id]!.after_others);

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
  for (const a of ALONE) {
    const args = (s: DemoSpace) => b.argsOf(s, a, a.examples[0]!);
    const [one, two] = [await b.demoSpace(a), await b.demoSpace(a)];
    const direct = await b.watching(one, () => b.talk(one, one.userId, a, args(one)));
    const found = await b.watching(two, () =>
      b.talk(two, two.userId, a, args(two), { as: 'found' }),
    );
    check(`「${tr(`action.${a.id}.title`)}」找到以后再做，和直接做改的一样`, [
      ...(found.refused ? [found.refused] : []),
      ...differences(found.changes, direct.changes),
    ]);
  }
}

async function confirmAndLook(b: ActionBench) {
  for (const a of ALONE) {
    const e = a.examples[0]!;
    say(`\n「${tr(`action.${a.id}.title`)}」（${a.id}）`);
    const s = await b.demoSpace(a);
    const args = b.argsOf(s, a, e);
    if (a.level === 'confirm') {
      const card = await b.cardFor(s, a, args);
      say(`  确认卡：${card.text}`);
      for (const f of card.fields) say(`      ${f.label}：${f.value}`);
      const byAi = async (given: typeof card | null) =>
        (await b.rerun(s, a, args, crypto.randomUUID(), b.waysToTalk(a)[0]!, given)).text;
      const alone = await byAi(null);
      check('没人点「同意」，AI 自己做不了', alone.includes('action.not_confirmed') ? [] : [alone]);
      const stale = await byAi({ ...card, text: `${card.text}！` });
      check('点过以后内容变了，不做', stale.includes('action.card_changed') ? [] : [stale]);
      const other = await b.demoSpace(a);
      const no = await b.talk(other, other.userId, a, b.argsOf(other, a, e));
      const runs = await b.runs(other);
      check('人连点两下「同意」，只做一次', [
        ...(no ? [no] : []),
        ...(runs.length === 1 ? [] : [`做了 ${runs.length} 次`]),
      ]);
    }
    await b.lookOnly(s, true);
    const looked = await b.watching(s, () => b.talk(s, s.userId, a, args));
    if (a.level === 'person')
      check('打开「AI 只能看、不能改」，AI 只准备表单，什么都没改', [
        ...(looked.refused ? [looked.refused] : []),
        ...Object.keys(looked.changes),
      ]);
    else
      check('打开「AI 只能看、不能改」，和 AI 说了也不做', [
        ...(looked.refused === 'ai.read_only' ? [] : [looked.refused ?? '做成了']),
        ...((await b.runs(s)).length ? ['留下了记录'] : []),
      ]);
    // 只能说、页面上没有按钮的，到这里就看完了
    const [way] = b.waysToPress(a);
    if (!way) continue;
    const { name, press } = way;
    const no = b.refusal(await press(s, s.userId, a, args));
    // 放行 AI 被拦下的动作，等于让 AI 去改
    if (b.held(a))
      check(`${name}也做不了，先关掉「只能看」`, no === 'ai.read_only' ? [] : [no ?? '做成了']);
    else check(`${name}照常能做`, no ? [no] : []);
  }
}

/** 拿一把钥匙说一句，本人在电脑上点「同意」；说清楚每一步 */
async function threeKeys(b: ActionBench) {
  // 拿钥匙说的只查和分派，别的连勾都勾不上（docs/10 §17.16 第 8、9 条）
  for (const a of ALONE.filter((x) => globalMay(x))) {
    say(`\n「${tr(`action.${a.id}.title`)}」（${a.id}）`);
    for (const [use, name] of [
      ['me', '我自己用'],
      ['my_ai', '给我的 AI 用'],
      ['others', '给别人用'],
    ] as const) {
      const s = await b.demoSpace(a);
      const { key } = await b.newKey(s, s.userId, {
        name,
        use,
        can_confirm: false,
        allowed: use === 'others' ? [a.id] : null,
        // 没打开「让它用我的记忆」的碰不到记忆和要求（10.4），那种在 colleague-memory.int 里测
        use_memory: use === 'my_ai' && MEMORY_ACTIONS.includes(a.id),
      });
      const outcomes: string[] = [];
      let asked = 0;
      for await (const e of await connect({ url: b.url, key }).say(
        b.wordsOf(a, b.argsOf(s, a, a.examples[0]!)),
      )) {
        if (e.type === 'confirm') {
          asked++;
          const self = await e.approve().then(
            () => '钥匙自己点成了',
            () => null,
          );
          if (self) outcomes.push(self);
          const { rows } = await b.su.query<{ id: string }>(
            "select id from ai_approvals where workspace_id = $1 and status = 'pending'",
            [s.workspaceId],
          );
          await b.call(s, s.userId, 'POST', `/ai/approvals/${rows[0]!.id}/decision`, {
            body: { decision: 'approved' },
          });
        }
        if (e.type === 'done') outcomes.push(...e.actions.map((x) => x.outcome));
      }
      const confirms = a.level === 'confirm';
      const [cards, end, what] =
        a.level === 'person'
          ? [0, '', '只准备表单，等人在页面上填']
          : use === 'others'
            ? [0, confirms ? 'later' : 'done', confirms ? '没做，记下来等本人看' : '勾上的，直接做']
            : use === 'my_ai' || confirms
              ? [1, 'done', '出卡给本人，本人点了才做']
              : [0, 'done', '直接做'];
      check(`${name}：${what}`, [
        ...(asked === cards ? [] : [`出了 ${asked} 张卡`]),
        ...(outcomes.join() === end ? [] : [`结果是：${outcomes.join('、') || '没有'}`]),
        ...((await b.runs(s)).length === (end === 'done' ? 1 : 0) ? [] : ['做的次数不对']),
      ]);
    }
  }
  const s = await b.demoSpace();
  const { key, item } = await b.newKey(s, s.userId);
  await b.call(s, s.userId, 'DELETE', `/access-keys/${item.id}`);
  const no = await connect({ url: b.url, key })
    .say('还在吗')
    .then(
      () => '还能说话',
      (e: { status?: number }) => (e.status === 401 ? null : String(e)),
    );
  check('作废以后马上不能用', no ? [no] : []);
}

/** 在一台电脑上把命令行的几种用法走一遍；终端里的样子原样打出来 */
async function commandLine(b: ActionBench) {
  const a = ACTIONS.find((x) => x.level === 'confirm' && globalMay(x))!;
  const s = await b.demoSpace(a);
  const pc = computer(b, s);
  const words = b.wordsOf(a, b.argsOf(s, a, a.examples[0]!));
  const go = async (what: string, argv: string[], exit: number, o: CliOptions = {}) => {
    const r = await pc.cli(argv, o);
    for (const line of `${r.err}${r.out}`.trim().split('\n')) say(`      ${line}`);
    check(`${what}，退出时是 ${exit}`, r.exit === exit ? [] : [`是 ${r.exit}`]);
    return r;
  };
  try {
    await go('没登录', ['你好'], 3);
    await go('登录，本人在浏览器里点了同意', ['login', '--url', b.url], 0);
    const left = await go('没有人看着，不替人点', ['--json', words], 2);
    check('标准输出只有一行结果，这时什么都没做', [
      ...(left.out.trim().split('\n').length === 1 ? [] : ['不止一行']),
      ...((await b.runs(s)).length ? ['做了'] : []),
    ]);
    await go('喊停', ['stop'], 0);
    await go('有人看着，按 n 不做', [words], 1, { keys: [['n 不做：', `n${ENTER}`]] });
    await go('按 y 才做', [words], 0, { keys: [['n 不做：', `y${ENTER}`]] });
    check('一共只做了一次', (await b.runs(s)).length === 1 ? [] : ['次数不对']);
    await go('退出登录', ['logout'], 0);
    const { body } = await b.call(s, s.userId, 'GET', '/access-keys');
    check('钥匙在服务器上也没了', (body as AccessKeyList).items.length ? ['还在'] : []);
  } finally {
    pc.done();
  }
}

async function noPage(b: ActionBench) {
  const { steps, runs } = await fromReportToProduction(b);
  for (const [i, x] of steps.entries())
    check(`「${x.say}」→ ${tr(`action.${x.action}.title`)}`, [
      ...(x.refused ? [x.refused] : []),
      ...(runs[i]?.client_source === 'ai' && runs[i].words ? [] : ['没记着是照哪句话做的']),
    ]);
}

/** 「把证据放到第一个，执行日志收起来」：页面马上变，存成新的一版；撤回以后和原来一样；没有权限的人改不了 */
async function sayThePage(b: ActionBench) {
  const a = ACTIONS.find((x) => x.id === 'layout.arrange')!;
  const s = await b.demoSpace(a);
  const see = async () => {
    const v = await itemPageView({ db: b.db, userId: s.userId, ws: s.workspaceId });
    const shown = placedEntries(v.page.tabs, KEPT_TABS, []).map((x) => x.id);
    return { no: v.layout?.version_no ?? 0, shown: shown.join(' ') };
  };
  const args = {
    changes: [
      { where: 'tabs', do: 'move', what: '证据', to: 'first' },
      { where: 'tabs', do: 'remove', what: '执行日志' },
    ],
  };
  const was = await see();
  say(`  原来的标签：${was.shown}`);
  const refused = await b.talk(s, s.userId, a, args as never);
  const now = await see();
  say(`  说完以后：${now.shown}`);
  check('说一句「把证据放到第一个，执行日志收起来」，页面马上变', [
    ...(refused ? [refused] : []),
    ...(now.shown.startsWith('evidence') ? [] : ['证据不在第一个']),
    ...(now.shown.split(' ').includes('log') ? ['执行日志还在'] : []),
    ...(now.no === was.no + 1 ? [] : [`是第 ${now.no} 版`]),
  ]);
  const [run] = await b.runs(s);
  const left = run ? await b.undo(s, s.userId, run.id) : '没有留下记录';
  const back = await see();
  check('撤回以后和原来一样', [
    ...(left ? [left] : []),
    ...(back.shown === was.shown ? [] : [back.shown]),
  ]);
}

/** 跑另一个程序，看它退出时的数字 */
async function exam(what: string, ...args: string[]) {
  const p = spawn(
    process.execPath,
    [...process.execArgv, path.join(import.meta.dirname, 'exam.ts'), ...args],
    { stdio: 'inherit' },
  );
  const [code] = (await once(p, 'close')) as [number | null];
  check(what, code === 0 ? [] : [`退出时的数字是 ${code}`]);
}

async function plugins(b: ActionBench) {
  const s = await b.demoSpace();
  await b.installVisits(s);
  for (const c of VISITS_MANIFEST.contributes.capabilities)
    for (const e of c.examples) {
      const found = await b.find(s, s.userId, e.say);
      const id = `${VISITS}.${c.name}`;
      check(
        `「${e.say}」→ ${id}`,
        found[0] === id ? [] : [`找到的是：${found.join('、') || '没有'}`],
      );
    }
  const waits = await b.call(s, s.userId, 'GET', `/modules/${VISITS}/waits`);
  check(
    '停用以前问得到有几个事项在等它',
    (waits.body as ModuleWaits).total === 0 ? [] : [JSON.stringify(waits.body)],
  );
  await b.call(s, s.userId, 'PUT', `/modules/${VISITS}/state`, { body: { state: 'disabled' } });
  const still = await b.find(s, s.userId, '张工的回访约在哪天');
  check('停用以后，AI 找不到它的功能', still.some((x) => x.startsWith(`${VISITS}.`)) ? still : []);
  await exam('清单里的例子，考试程序都判得对（假模型）', '--plugin');
}

const STEPS: Record<string, { title: string; run(b: ActionBench): Promise<void> }> = {
  1: { title: '不打开页面，只说话，一个 Bug 从新建走到发正式', run: noPage },
  找: { title: '说一句话找到能做的事', run: findAndDo },
  2: {
    title: '按钮、和 AI 说话、SDK 三种用法一样',
    async run(b) {
      for (const a of ALONE) await sameEitherWay(b, a);
    },
  },
  4: { title: '说一句话改页面，能撤回', run: sayThePage },
  确认: { title: '先确认的要人点；AI 只能看、不能改', run: confirmAndLook },
  钥匙: { title: '三种用途的登录钥匙：谁来确认，作废马上生效', run: threeKeys },
  命令行: { title: '在终端里用：谁来确认，退出时的数字', run: commandLine },
  弄断: {
    title: '故意弄断、两边同时改（docs/10 §13.4、§14.4）',
    async run(b) {
      for (const run of Object.values(BROKEN))
        for (const [what, wrong] of await run(b)) check(what, wrong);
    },
  },
  考试: {
    title: '把题库考一遍（假模型）',
    run: () => exam('假模型全过'),
  },
  插件: { title: '插件的功能照说明找得到，停用以前说清楚谁在等', run: plugins },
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
    say(`\n${/^\d/.test(no) ? `第 ${no} 条 ` : ''}${step.title}`);
    await step.run(b);
  }
  check('AI 工作进程没有出错', b.errors.map(String));
} finally {
  await b.stop();
}
say(bad ? `\n✗ ${bad} 处不对` : '\n✓ 都对');
process.exit(bad ? 1 : 0);
