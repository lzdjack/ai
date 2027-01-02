// 「AI 同事」页：准备好本人的记忆、要求、动态、等确认的卡，页面上的按钮怎么点。
import type {
  AiSessionDetail,
  AiSessionList,
  CreateAccessKeyRequest,
  CreatedAccessKey,
} from '@cloudcraft/core-protocol';
import { eq, inArray } from 'drizzle-orm';
import { remember } from '../../src/actions/colleague/memory.ts';
import type { ActionHost } from '../../src/actions/define.ts';
import { runAction } from '../../src/actions/run.ts';
import {
  aiDurableSessions,
  aiFeedItems,
  aiInbox,
  aiSessions,
  memoryItems,
  sharedLessons,
} from '../../src/db/schema/index.ts';
import { enrollDevice, myComputers } from '../../src/repo/computer-repo.ts';
import { withWorkspaceTx } from '../../src/db/client.ts';
import { insertRow } from '../../src/db/write.ts';
import { createTask } from '../../src/service/ai-task-service.ts';
import { createRoutine, updateRoutine } from '../../src/service/ai-routine-service.ts';
import { rememberTx } from '../../src/service/ai-memory-service.ts';
import { createWait, DEFAULT_WAIT_SETTINGS, plannedWait } from '../../src/service/wait-service.ts';
import { reported, sorted, type Ready, type Stage } from './action-stages.ts';
import type { Script } from './model.ts';

const own = { own: true, unlogged: true } as const;

/** 拿这把钥匙记住过一件事 */
async function keyDid(x: Ready, name: string) {
  const { item } = await x.send<CreatedAccessKey>('POST', '/access-keys', {
    name,
    use: 'me',
    allowed: null,
    can_confirm: true,
    expires_in_days: 30,
    per_minute: 60,
    per_day: 5000,
  } satisfies CreateAccessKeyRequest);
  const { runId } = await runAction(
    { db: x.db } as ActionHost,
    { userId: x.s.userId, ws: x.s.workspaceId },
    remember,
    { text: '周报每周五下午发' },
    { key: crypto.randomUUID(), clientSource: 'ai', accessKey: item },
  );
  x.picked.set('做过的一件', runId);
}

/** 他先在主对话里说过这句话；页面上从这句话加要求 */
async function saidIn(x: Ready, note: string) {
  const { items } = await x.send<AiSessionList>('GET', '/ai/sessions');
  const main = items.find((s) => s.kind === 'main')!.id;
  await x.send('POST', '/ai/commands', {
    type: 'send',
    mode: 'auto',
    session_id: main,
    text: JSON.stringify({ calls: [], note, say: 'ok' } satisfies Script),
    client_msg_id: crypto.randomUUID(),
  });
  for (const end = Date.now() + 20_000; ;) {
    const d = await x.send<AiSessionDetail>('GET', `/ai/sessions/${main}`);
    if (!d.turn && !d.queued.length && d.items.at(-1)?.kind === 'assistant') {
      const said = d.items.findLast((i) => i.kind === 'user')!;
      return { session: main, entry: said.id };
    }
    if (Date.now() > end) throw new Error('the words were not answered');
    await new Promise((r) => setTimeout(r, 50));
  }
}
const WORDS = '以后都用表格列单子；先别碰数据库；回答写短一点';
/** 空间 → 他说过的那句话在哪 */
export const saidAt = new Map<string, { session_id: string; entry_id: number }>();
const spoke = async (x: Ready) => {
  const { session, entry } = await saidIn(x, WORDS);
  saidAt.set(x.s.workspaceId, { session_id: session, entry_id: entry });
};
const ruled = async (x: Ready) => {
  await spoke(x);
  for (const text of ['以后都用表格列单子', '回答写短一点'])
    await x.press('colleague.add_rule', { text, scope: 'user' });
  await pick(x, 'constraints', ['用表格列单子', '回答写短一点']);
};
/** 例子里说的几个字 → 是哪一条 */
async function pick(x: Ready, table: string, words: string[]) {
  const { rows } = await x.su.query<{ id: string; text: string }>(
    `select id, text from ${table} where workspace_id = $1 and deleted_at is null`,
    [x.s.workspaceId],
  );
  for (const w of words) x.picked.set(w, rows.find((r) => r.text.includes(w))!.id);
}
const knows = async (x: Ready) => {
  for (const text of ['负责审批中心', '每周五下午不在'])
    await x.press('colleague.remember', { text });
  await pick(x, 'memory_items', ['负责审批中心', '周五下午不在']);
};
/** 有两个定时：一个在跑，一个停着 */
const scheduled = async (x: Ready) => {
  await withWorkspaceTx(x.db, x.s, async (tx, ctx) => {
    for (const title of ['早报', '周五查发布']) {
      const { id } = await createRoutine(tx, ctx, x.s, {
        title,
        prompt: '汇总一遍',
        rule: { kind: 'daily', time: '09:00' },
        tools: ['find_tickets'],
        deliver: 'routine',
      });
      x.picked.set(title, id);
      if (title === '周五查发布') await updateRoutine(tx, ctx, x.s, id, { status: 'paused' });
    }
  });
};
/** 两条等待，登记在另一个话题里，不影响正在说话的主对话 */
const awaited = async (x: Ready) => {
  const topic = await x.send<{ id: string }>('POST', '/ai/sessions', { title: '收尾' });
  for (const [word, next] of [
    ['发测试', '把 M-8 和 M-12 发测试'],
    ['回复客户', '提醒我去回复客户'],
  ] as const) {
    const at = new Date(Date.now() + 3_600_000).toISOString();
    const w = { sessionId: topic.id, at, next, entryId: null };
    await withWorkspaceTx(x.db, x.s, async (tx) =>
      x.picked.set(
        word,
        await createWait(tx, x.s.workspaceId, w, await plannedWait(tx, w, DEFAULT_WAIT_SETTINGS)),
      ),
    );
  }
};
/** 几个没有单号的任务，都停着：开工那句当已经读过，工作进程不会去动它们 */
const jobs = async (x: Ready) => {
  await reported(x);
  // 审核通过了的单不能再并别的进来
  await x.su.query(`update tickets set status = 'fixing' where id = any($1)`, [
    [...x.items.values()],
  ]);
  for (const title of ['导出报表', '导出明细', '登录页', '注册页', '改按钮颜色'])
    await withWorkspaceTx(x.db, x.s, async (tx) => {
      const { sessionId } = await createTask(tx, x.s, {
        title,
        goal: title,
        ticket: null,
        acceptance: [],
        constraints: [],
        projectId: x.s.projectId,
        repoPaths: [],
        paths: [],
        aiNotes: null,
        parentTaskId: null,
      });
      await tx.update(aiInbox).set({ status: 'consumed' }).where(eq(aiInbox.sessionId, sessionId));
      await tx
        .update(aiDurableSessions)
        .set({ wakeAt: null })
        .where(
          inArray(
            aiDurableSessions.id,
            tx
              .select({ id: aiSessions.durableSessionId })
              .from(aiSessions)
              .where(eq(aiSessions.id, sessionId)),
          ),
        );
    });
};
/** 其中两个说过先看计划，计划写好了，等他点头 */
const planned = async (x: Ready) => {
  await jobs(x);
  for (const title of ['导出报表', '登录页']) {
    const { rows } = await x.su.query<{ session: string }>(
      `update ai_tasks set plan_first = true, plan = $2 from ai_sessions s
        where s.id = ai_tasks.session_id and s.title = $1 and ai_tasks.owner_user_id = $3
        returning ai_tasks.session_id as session`,
      [
        title,
        JSON.stringify({
          version: 1,
          at: new Date().toISOString(),
          agreed: false,
          steps: [`${title}加一列`],
          not_doing: [],
          done_when: ['页面上看得到这一列'],
          touches: [],
        }),
        x.s.userId,
      ],
    );
    x.picked.set(`${title}的会话`, rows[0]!.session);
  }
  // 点头、先停下都会叫醒任务里的 AI；这里只看操作自己改了什么，先占着不让它开工
  await x.su.query(
    `update ai_durable_sessions d set lease_owner = 'bench', lease_expires_at = now() + interval '1 hour'
      from ai_sessions s join ai_tasks t on t.session_id = s.id
      where s.durable_session_id = d.id and t.owner_user_id = $1`,
    [x.s.userId],
  );
};
/** 全队共用的几条：在用的，或者等点头的 */
const taught =
  (status: 'active' | 'pending', texts: string[], place?: string) => async (x: Ready) => {
    if (place) await sorted()(x);
    await withWorkspaceTx(x.db, x.s, async (tx, ctx) => {
      const by = { proposedBy: x.s.userId, source: 'manual', sourceTrust: 'trusted' } as const;
      const base = { status, ...by };
      for (const text of texts)
        x.picked.set(text, (await insertRow(tx, ctx, sharedLessons, { ...base, text })).id);
      if (place)
        x.picked.set(
          place,
          (
            await insertRow(tx, ctx, sharedLessons, {
              ...base,
              usedFor: 'triage',
              projectId: x.picked.get('会员中心')!,
              match: place,
              text: `提到「${place}」的单，代码在会员中心`,
            })
          ).id,
        );
    });
  };
const kept = taught('active', ['导出走异步任务'], '优惠券');
const waiting = taught('pending', ['发版前要跑回归', '排班表按周分表']);
const LESSONS = `select jsonb_build_array(text, status, match, project_id, deleted_at is null) as row
  from shared_lessons where workspace_id = $1 and deleted_at is null order by text`;
/** 全队记着的，和每张单在哪个项目 */
const TAUGHT = `${LESSONS.replace(' order by text', '')} union all
  select jsonb_build_array(seq_no, project_id) from tickets
  where workspace_id = $1 and deleted_at is null order by 1`;
const ROUTINES = `select jsonb_build_array(title, prompt, rule, deliver, status, pause_reason,
    next_at) as row
  from schedules where workspace_id = $1 and deleted_at is null order by title`;
const MEMORIES = `select jsonb_build_array(text, status, share, source_trust) as row
  from memory_items where workspace_id = $1 and deleted_at is null order by text`;
const RULES = `select jsonb_build_array(text, scope, session_id, expires_at) as row
  from constraints where workspace_id = $1 and deleted_at is null order by text`;

export const COLLEAGUE_STAGES: Record<string, Stage> = {
  'colleague.remember': {
    ...own,
    press: async ({ args }) => ({ url: '/ai/memories', body: { text: args.text } }),
    now: MEMORIES,
  },
  'colleague.edit_memory': {
    ...own,
    ready: knows,
    press: async ({ args, id }) => ({
      method: 'PATCH',
      url: `/ai/memories/${id(args.memory)}`,
      body: { text: args.text },
    }),
    now: MEMORIES,
  },
  'colleague.confirm_memory': {
    ...own,
    async ready(x) {
      const texts = ['发版前要跑冒烟', '日志在三号机'];
      await withWorkspaceTx(x.db, x.s, async (tx) => {
        for (const text of texts)
          await rememberTx(tx, x.s, { text, about: { of: 'me' }, sessionId: null, tainted: true });
      });
      await pick(x, 'memory_items', texts);
    },
    press: async ({ args, id }) => ({ url: `/ai/memories/${id(args.memory)}/confirm` }),
  },
  'colleague.forget': {
    ...own,
    ready: knows,
    press: async ({ args, id }) => ({
      method: 'DELETE',
      url: `/ai/memories/${id(args.memory)}`,
    }),
    now: MEMORIES,
  },
  'colleague.add_rule': {
    ...own,
    ready: spoke,
    press: async ({ args, s }) => ({
      url: '/ai/constraints',
      body: {
        ...args,
        ...saidAt.get(s.workspaceId),
      },
    }),
    now: RULES,
  },
  'colleague.edit_rule': {
    ...own,
    ready: ruled,
    press: async ({ args, id }) => ({
      method: 'PATCH',
      url: `/ai/constraints/${id(args.rule)}`,
      body: { scope: args.scope ?? 'user', expires_at: args.expires_at ?? null },
    }),
    now: RULES,
  },
  'colleague.delete_rule': {
    ...own,
    ready: ruled,
    press: async ({ args, id }) => ({
      method: 'DELETE',
      url: `/ai/constraints/${id(args.rule)}`,
    }),
  },
  'colleague.read_feed': {
    ...own,
    async ready(x) {
      await withWorkspaceTx(x.db, x.s, async (tx, ctx) => {
        for (const title of ['早上的汇总', '有 2 张单等你审核']) {
          const row = await insertRow(tx, ctx, aiFeedItems, {
            userId: x.s.userId,
            kind: 'proactive',
            sourceKey: title,
            title,
          });
          x.picked.set(title, row.id);
        }
      });
    },
    press: async ({ args, id }) => ({
      url: args.item ? `/ai/feed/${id(args.item)}/read` : '/ai/feed/read-all',
    }),
  },
  'colleague.send_card': {
    own: true,
    async ready(x) {
      // 放在另一个话题里，不影响正在说话的主对话
      const topic = await x.send<{ id: string }>('POST', '/ai/sessions', { title: '收尾' });
      for (const [i, what] of ['删掉示例执行器', '合入 M-8'].entries()) {
        const { rows } = await x.su.query<{ id: string }>(
          `insert into ai_approvals (workspace_id, durable_session_id, call_key, session_id, tool_name,
             action_digest, system_description, risk_level, tier, policy_version, origin, expires_at, created_at)
           select workspace_id, durable_session_id, $2, id, 'do_action', $2, $3, 'low', 'workspace', '1',
             'foreground', now() + interval '1 day', now() - make_interval(mins => $4)
             from ai_sessions where workspace_id = $1 and id = $5
           returning id`,
          [x.s.workspaceId, String(i + 1), what, 10 - i, topic.id],
        );
        x.picked.set(what, rows[0]!.id);
      }
    },
    press: async ({ args, id }) => ({
      url: `/ai/approvals/${id(args.card ?? '合入 M-8')}/send-to-pc`,
    }),
  },
  'colleague.new_topic': {
    ...own,
    // 话题是说话自己的记录，这里不比；开出来的话题另外有测试看
    asks: true,
    press: async ({ args }) => ({ url: '/ai/sessions', body: args }),
  },
  // 页面上没有「建定时」的按钮，只能说
  'colleague.create_routine': {
    ...own,
    no_button: true,
    press: async () => null,
  },
  'colleague.edit_routine': {
    ...own,
    ready: scheduled,
    press: async ({ args, id }) =>
      args.status
        ? {
            method: 'PATCH',
            url: `/ai/routines/${id(args.routine)}`,
            body: { status: args.status },
          }
        : null,
    now: ROUTINES,
  },
  'colleague.delete_routine': {
    ...own,
    ready: scheduled,
    press: async ({ args, id }) => ({
      method: 'DELETE',
      url: `/ai/routines/${id(args.routine)}`,
    }),
  },
  // 只能在对话里说；要等的单子他得看得见
  'colleague.wait': { ...own, no_button: true, press: async () => null },
  'colleague.cancel_wait': {
    ...own,
    ready: awaited,
    press: async ({ args, id }) => ({ method: 'DELETE', url: `/ai/waits/${id(args.wait)}` }),
  },
  // 只能在对话里说；哪件停掉、代码怎么保住，merge.int.test.ts 里有
  'task.merge': {
    ...own,
    ready: jobs,
    no_button: true,
    press: async () => null,
  },
  'task.agree_plan': {
    ...own,
    ready: planned,
    press: async ({ args, id }) => ({
      url: `/ai/sessions/${id(`${args.task as string}的会话`)}/plan/agree`,
      body: { version: args.version },
    }),
  },
  // 只能在对话里说；真的拦没拦住，plan.int.test.ts 里有
  'task.plan_first': {
    ...own,
    ready: planned,
    no_button: true,
    press: async () => null,
  },
  'colleague.proactive': {
    ...own,
    press: async ({ args }) => ({ method: 'PATCH', url: '/ai/proactive', body: args }),
  },
  'colleague.teach': {
    own: true,
    from: 'new',
    async ready(x) {
      await sorted()(x);
      // 还没开始修的，原地就能换
      await x.su.query(`update tickets set status = 'pending' where id = any($1)`, [
        [...x.items.values()],
      ]);
      await x.su.query(
        `update rounds set status = 'queued', queue_reason = 'waiting_triage' where ticket_id = any($1)`,
        [[...x.items.values()]],
      );
    },
    press: async ({ args, picked, id }) => {
      const { ticket, lesson } = args as {
        ticket?: { ref: string; project: string };
        lesson?: { text: string };
      };
      // 两件一起说的，页面上是两个按钮
      if (ticket && lesson) return null;
      return ticket
        ? {
            url: `/tickets/${id(ticket.ref)}/project`,
            body: { project_id: picked.get(ticket.project) },
          }
        : { url: '/lessons', body: { text: lesson!.text } };
    },
    now: TAUGHT,
  },
  'colleague.edit_lesson': {
    ready: kept,
    press: async ({ args, id }) => ({
      method: 'PATCH',
      url: `/lessons/${id(args.lesson)}`,
      body: { rev: 0, ...(args.match ? { match: args.match } : { text: args.text }) },
    }),
    now: LESSONS,
  },
  'colleague.delete_lesson': {
    ready: kept,
    press: async ({ args, id }) => ({
      method: 'DELETE',
      url: `/lessons/${id(args.lesson)}?rev=0`,
    }),
  },
  'colleague.approve_lesson': {
    ready: waiting,
    press: async ({ args, id }) => ({
      url: `/lessons/${id(args.lesson)}/approve`,
      body: { rev: 0, ...(args.text ? { text: args.text } : {}) },
    }),
  },
  'colleague.reject_lesson': {
    ready: waiting,
    press: async ({ args, id }) => ({
      url: `/lessons/${id(args.lesson)}/reject`,
      body: { rev: 0, ...(args.reason ? { reason: args.reason } : {}) },
    }),
  },
  'colleague.share_memories': {
    own: true,
    async ready(x) {
      await withWorkspaceTx(x.db, x.s, async (tx, ctx) => {
        for (const text of ['导出走异步任务', '测试环境周三重置']) {
          const m = await insertRow(tx, ctx, memoryItems, {
            ownerUserId: x.s.userId,
            text,
            share: 'suggested',
            sourceTrust: 'trusted',
          });
          x.picked.set(text, m.id);
        }
      });
    },
    press: async ({ args, id }) => ({
      url: '/lessons/from-memories',
      body: {
        items: (args.items as { memory: string; text?: string }[]).map(({ memory, text }) => ({
          memory_id: id(memory),
          rev: 0,
          ...(text ? { text } : {}),
        })),
      },
    }),
  },
  'colleague.connect_computer': {
    ...own,
    press: async () => ({ url: '/ai/computers/device-code' }),
  },
  'colleague.remove_computer': {
    ...own,
    ready: (x) =>
      withWorkspaceTx(x.db, x.s, async (tx) => {
        const { workspaceId, userId } = x.s;
        await enrollDevice(tx, { workspaceId, userId, fpr: 'f'.repeat(64), isolation: 'sandbox' });
        x.picked.set('我的电脑', (await myComputers(tx, userId))[0]!.id);
      }),
    press: async ({ id }) => ({ method: 'DELETE', url: `/ai/computers/${id('我的电脑')}` }),
  },
  'colleague.check_now': { ...own, press: async () => ({ url: '/ai/proactive/run' }) },
  'colleague.undo': { ...own, after_others: true, no_button: true, press: async () => null },
  'colleague.undo_all': {
    ...own,
    after_others: true,
    ready: (x) => keyDid(x, '值班脚本'),
    press: async ({ picked }) => ({
      url: '/action-runs/undo',
      body: { runs: [picked.get('做过的一件')] },
    }),
  },
};
