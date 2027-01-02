// 全局 AI（docs/10 §17.16 第 8～16 条、第 45 条）：只查和分派，改代码、跑命令、开任务、合并、发布在哪一层都做不了，点过的卡
// 也放不过去；把人说的原样交给项目，那边开了几件、做得怎么样这边看得到，不多叫一次模型。
import crypto from 'node:crypto';
import type { AiSessionKind } from '@cloudcraft/core-protocol';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { ACTIONS } from '../../src/actions/index.ts';
import { runAction } from '../../src/actions/run.ts';
import { DO_ACTION } from '../../src/ai/action-names.ts';
import { ACTS, globalMay, isComputerTool } from '../../src/ai/global-rules.ts';
import { withWorkspaceTx } from '../../src/db/client.ts';
import { createTask } from '../../src/service/ai-task-service.ts';
import { computerFor } from '../../src/service/computer-service.ts';
import type { Space } from '../fixtures.ts';
import { asked, onReport, onText, type Script } from './model.ts';
import { projectBench, type ProjectBench } from './project-bench.ts';
import { newAiSession } from './seed.ts';

let b: ProjectBench;
let S: Space;
let P: Space;
/** 各自的全局 AI */
let main: string;
let mainOfP: string;
beforeAll(async () => {
  b = await projectBench('global');
  ({ S, P } = b);
  main = (await newAiSession(b.db, S, 'main')).sessionId;
  mainOfP = (await newAiSession(b.db, P, 'main')).sessionId;
});
afterEach(() => {
  onText.script = undefined;
  expect(b.errors.splice(0).slice(0, 3)).toEqual([]);
});
afterAll(() => b.stop());

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);
const ONLY = 'ai.global_only_looks';
/** 说一句平常话；模型照 `plan` 来：全局 AI 里一份，交过去的那边一份 */
async function speak(
  who: Space,
  sessionId: string,
  text: string,
  plan: { here: Script; there?: Script },
  more: object = {},
) {
  onText.script = (heard) =>
    heard.startsWith(text)
      ? heard.includes('were passed on to this project unchanged')
        ? (plan.there ?? { calls: [], say: 'heard' })
        : plan.here
      : undefined;
  await b.say(who, sessionId, { calls: [] }, { text, ...more });
  return b.settled(who, sessionId, plan.here.say!);
}
const handTo = (project: string, about?: string): Script['calls'][number] => [
  { name: 'hand_to_project', args: { project, ...(about ? { about } : {}) } },
];
const resultsOf = (d: Awaited<ReturnType<ProjectBench['read']>>) =>
  d.items.flatMap((x) => (x.kind === 'tool' ? [x] : []));
const usersOf = (d: Awaited<ReturnType<ProjectBench['read']>>) =>
  d.items.filter((x) => x.kind === 'user');
const inS = <T>(fn: Parameters<typeof withWorkspaceTx<T>>[2]) => withWorkspaceTx(b.db, S, fn);

describe('全局 AI 动不了代码', () => {
  const KINDS: AiSessionKind[] = ['main', 'outside', 'routine_run'];
  const sessionOf = async (kind: AiSessionKind) =>
    kind === 'main' ? main : (await newAiSession(b.db, S, kind)).sessionId;
  const acting = () =>
    b.tools.filter((t) => isComputerTool(t.name) || ACTS.includes(t.name)).map((t) => t.name);
  const notHere = ACTIONS.filter((a) => globalMay(a) !== true);

  it('模型看不到要动手的工具；硬要调，一个都不做；不能做的操作逐个都拦，也不出卡', async () => {
    expect(acting().filter(isComputerTool).length).toBeGreaterThan(8);
    for (const kind of KINDS) {
      const id = await sessionOf(kind);
      const calls = [
        acting().map((name) => ({ name, args: {} })),
        notHere.map((a) => ({ name: DO_ACTION, args: { action: a.id, arguments: {} } })),
      ];
      await b.say(S, id, { calls, say: `tried ${kind}` });
      const d = await b.settled(S, id, `tried ${kind}`);
      const offered = asked.at(-1)!.tools;
      // 定时到点时没有人说话，没有话可以交
      expect(offered.includes('hand_to_project')).toBe(kind !== 'routine_run');
      expect(offered.filter((n) => acting().includes(n))).toEqual([]);
      const said = asked.at(-1)!.messages.filter((m) => m.startsWith('toolResult'));
      expect(said).toHaveLength(notHere.length + acting().length);
      expect(said.filter((m) => m.includes(ONLY))).toHaveLength(notHere.length);
      expect(said.filter((m) => m.includes('is not available'))).toHaveLength(acting().length);
      expect(resultsOf(d).filter((x) => x.tool!.outcome === 'done')).toEqual([]);
      expect(d.approvals).toEqual([]);
    }
    expect((await b.su.query('select 1 from ai_tasks')).rows).toEqual([]);
    expect((await b.su.query('select 1 from ai_environments')).rows).toEqual([]);
  });

  it('服务端再查一次：带着点过的卡送来的操作、直接开任务、直接借电脑，都不给', async () => {
    const host = { db: b.workerDb, vault: b.vault, plugins: undefined, evidenceDir: b.evidenceDir };
    for (const kind of KINDS) {
      const id = await sessionOf(kind);
      for (const a of notHere.filter((x) => x.level !== 'person'))
        await expect(
          runAction(
            host as never,
            { userId: S.userId, ws: S.workspaceId },
            a,
            a.examples[0]!.args as never,
            {
              key: crypto.randomUUID(),
              clientSource: 'ai',
              turn: { sessionId: id, no: 1, said: '照做', sure: true },
              confirmed: { by: S.userId, via: 'pc', card: { text: '' } as never },
            },
          ),
          `${kind} ${a.id}`,
        ).rejects.toMatchObject({ code: ONLY });
      await expect(
        inS((tx) =>
          createTask(tx, S, {
            title: 't',
            goal: 'g',
            ticket: null,
            acceptance: [],
            constraints: [],
            repoPaths: ['g/pay'],
            paths: [],
            aiNotes: null,
            parentTaskId: null,
            fromSessionId: id,
          }),
        ),
      ).rejects.toMatchObject({ code: ONLY });
      await expect(computerFor(b.db, { ...S, sessionId: id }, null)).rejects.toMatchObject({
        code: ONLY,
      });
    }
    // 项目对话能用自己的电脑，这个空间一台都没有
    expect(await computerFor(b.db, { ...S, sessionId: (await b.open(S)).id }, null)).toBeNull();
  });
});

describe('交给项目', () => {
  it('那边收到的和原话一字不差，图片也在；同一回合再交不交两次；那边开了两件，这边列两件', async () => {
    const up = await b.server.inject({
      method: 'POST',
      url: `/v1/workspaces/${S.workspaceId}/request-files?name=shot.png`,
      payload: PNG,
      headers: { ...b.headers(S), 'content-type': 'image/png' },
    });
    const fileId = (up.json() as { id: string }).id;
    const words = '工资条  金额不对，\n还有导出少了一列 <b>部门</b>';
    const d = await speak(
      S,
      main,
      words,
      {
        here: { calls: [handTo('薪酬', '工资条'), handTo('薪酬')], say: 'handed' },
        there: {
          calls: [
            [
              { name: 'new_ticket', args: { text: '工资条金额不对', file_ids: [fileId] } },
              { name: 'new_ticket', args: { text: '导出少了一列部门' } },
            ],
          ],
          say: 'opened',
        },
      },
      { refs: [{ kind: 'file', file_id: fileId }] },
    );
    const there = (await b.open(S, b.other)).id;
    const seen = await b.settled(S, there, 'opened');
    expect(usersOf(seen)).toHaveLength(1);
    expect(usersOf(seen)[0]).toMatchObject({
      text: words,
      refs: [{ kind: 'file', file_id: fileId, title: 'shot.png' }],
      handed_from: { kind: 'main', session_id: main, about: '工资条' },
    });
    const heard = asked.findLast((x) => x.text.includes('were passed on'))!.text;
    expect(heard.startsWith(words)).toBe(true);
    expect((await b.su.query('select about from ai_handoffs')).rows).toEqual([{ about: '工资条' }]);
    expect(
      resultsOf(d)
        .slice(-2)
        .map((x) => x.handoff?.project.name),
    ).toEqual(['薪酬', '薪酬']);

    const now = resultsOf(await b.read(S, main)).at(-1)!.handoff!;
    expect(now).toMatchObject({ session_id: there, project: { id: b.other } });
    expect(now.items.map((x) => x.title).sort()).toEqual(['导出少了一列部门', '工资条金额不对']);
  });

  it('那边做完：细说在那边，这边由系统写一行，没有多叫一次模型', async () => {
    const there = (await b.open(S, b.other)).id;
    await b.su.query("update tickets set status = 'in_review' where title = '工资条金额不对'");
    const models = asked.filter((x) => !x.text.startsWith('<system_note>')).length;
    const before = (await b.read(S, main)).items.length;
    await b.until('the line', async () => {
      await b.scan();
      return (await b.read(S, main)).items.some((x) => x.kind === 'report');
    });
    await b.settled(S, there, 'told');
    const d = await b.read(S, main);
    expect(d.turn).toBeNull();
    expect(d.items).toHaveLength(before + 1);
    expect(d.items.at(-1)!.report).toMatchObject({
      brief: true,
      project: { id: b.other, name: '薪酬', session_id: there },
      items: [{ title: '工资条金额不对', state: 'ready' }],
    });
    expect(asked.filter((x) => !x.text.startsWith('<system_note>'))).toHaveLength(models);
    expect(asked.filter((x) => x.text.startsWith('<system_note>\nReport:'))).toHaveLength(1);
    await b.scan();
    expect((await b.read(S, main)).items).toHaveLength(before + 1);
  });

  it('没说过的不能交；没权限的项目和不存在的说同一句话，名字不说出来', async () => {
    // 等到时间开的回合里没有人说话
    await b.su.query(
      `insert into commitments (workspace_id, session_id, kind, next, target, due_at)
       values ($1, $2, 'time', '看一眼', '{}', now())`,
      [S.workspaceId, main],
    );
    const had = (await b.su.query('select count(*)::int as n from ai_handoffs')).rows[0].n;
    const usual = onReport.script;
    onReport.script = { calls: [handTo('考勤')], say: 'nobody said it' };
    await b.scan();
    await b.settled(S, main, 'nobody said it');
    onReport.script = usual;
    expect(asked.at(-1)!.messages.at(-1)).toContain('ai.handoff_not_said');
    const now = (await b.su.query('select count(*)::int as n from ai_handoffs')).rows[0].n;
    expect(now).toBe(had);

    await speak(P, mainOfP, '改一下工资条', {
      here: { calls: [handTo('薪酬'), handTo('没有这个')], say: 'no such' },
    });
    const no = asked
      .at(-1)!
      .messages.filter((m) => m.startsWith('toolResult'))
      .map((m) => m.replaceAll('薪酬', 'X').replaceAll('没有这个', 'X'));
    expect(no).toHaveLength(2);
    expect(no[0]).toBe(no[1]);
    expect(no[0]).toContain('考勤');
  });

  it('一回合最多交给五个项目', async () => {
    const names = ['甲', '乙', '丙', '丁', '戊', '己'];
    for (const [i, name] of names.entries())
      await b.su.query('insert into projects (workspace_id, name, slug) values ($1, $2, $3)', [
        S.workspaceId,
        name,
        `many-${i}`,
      ]);
    await speak(S, main, '这几个项目都升级一下', {
      here: { calls: [names.flatMap((x) => handTo(x))], say: 'many' },
    });
    // 交过去的几个项目也在问模型，谁最后不一定：认这边有交接结果的那一次
    const said = asked
      .findLast((x) => x.messages.some((m) => m.includes('ai.handoff_too_many')))!
      .messages.filter((m) => m.startsWith('toolResult'))
      .slice(-6);
    expect(said.filter((m) => m.includes('Handed to the project'))).toHaveLength(5);
    expect(said.filter((m) => m.includes('ai.handoff_too_many'))).toHaveLength(1);
    await b.su.query("update projects set deleted_at = now() where slug like 'many-%'");
  });

  it('看不出项目的：找到了进对的项目，那边留一份原话，不叫模型；找不到的这边问放哪', async () => {
    const there = (await b.open(S, b.other)).id;
    const count = usersOf(await b.read(S, there)).length;
    await speak(S, main, '扣款那里算错了，还有一个说不清', {
      here: {
        calls: [
          [{ name: 'new_ticket', args: { text: '扣款算错了' } }],
          [{ name: 'new_ticket', args: { text: '一个说不清的' } }],
        ],
        say: 'looking',
      },
    });
    const { rows } = await b.su.query(
      "select id, text, status from ticket_requests where text in ('扣款算错了', '一个说不清的') order by created_at",
    );
    expect(rows.map((r) => r.status)).toEqual(['finding', 'finding']);
    const ticket = crypto.randomUUID();
    await b.su.query(
      `insert into tickets (id, workspace_id, project_id, title, status, seq_no, current_round)
       values ($1, $2, $3, '扣款算错了', 'fixing', 901, 1)`,
      [ticket, S.workspaceId, b.other],
    );
    await b.su.query(
      "update ticket_requests set status = 'ticketed', ticket_id = $2 where id = $1",
      [rows[0].id, ticket],
    );
    await b.su.query(
      "update ticket_requests set status = 'waiting', reason = 'not_found' where id = $1",
      [rows[1].id],
    );
    const models = asked.length;
    await b.until('the copy', async () => {
      await b.scan();
      return usersOf(await b.read(S, there)).length === count + 1;
    });
    const copy = usersOf(await b.read(S, there)).at(-1)!;
    expect(copy).toMatchObject({
      text: '扣款那里算错了，还有一个说不清',
      recorded: true,
      handed_from: { kind: 'main' },
    });
    expect((await b.read(S, there)).turn).toBeNull();
    const asks = (await b.read(S, main)).items.findLast((x) => x.kind === 'report')!.report!;
    expect(asks).toMatchObject({
      brief: true,
      items: [{ title: '一个说不清的', state: 'asking' }],
    });
    expect(asked).toHaveLength(models);
    const { rows: watch } = await b.su.query(
      `select session_id, closed_at is null as open from ai_opened_items where ref_id = $1`,
      [rows[0].id],
    );
    expect(watch).toEqual(
      expect.arrayContaining([
        { session_id: main, open: false },
        { session_id: there, open: true },
      ]),
    );
  });
});

describe('在一个项目里问别的项目', () => {
  it('有权限的查得到；没权限的查不到，连名字也不说', async () => {
    await b.su.query(
      `insert into tickets (workspace_id, project_id, title, status, seq_no, current_round)
       values ($1, $2, '奖金少发了', 'pending', 902, 1)`,
      [S.workspaceId, b.other],
    );
    const look: Script = {
      calls: [
        [
          { name: 'find_tickets', args: { text: '奖金' } },
          { name: 'list_code_places', args: {} },
        ],
      ],
      say: 'looked',
    };
    const here = (await b.open(S)).id;
    await b.say(S, here, look);
    await b.settled(S, here, 'looked');
    const mine = asked.at(-1)!.messages.join('\n');
    expect(mine).toContain('奖金少发了');
    expect(mine).toContain('g/pay');
    const theirs = (await b.open(P)).id;
    await b.say(P, theirs, look);
    await b.settled(P, theirs, 'looked');
    const all = [...asked.at(-1)!.messages, asked.at(-1)!.system].join('\n');
    expect(all).not.toContain('奖金少发了');
    expect(all).not.toContain('薪酬');
    expect(all).not.toContain('g/pay');
  });
});
