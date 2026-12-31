// 「AI 同事」页：准备好本人的记忆、要求、动态、等确认的卡，页面上的按钮怎么点。
import type { AiSessionDetail, AiSessionList } from '@cloudcraft/core-protocol';
import { aiFeedItems } from '../../src/db/schema/index.ts';
import { withWorkspaceTx } from '../../src/db/client.ts';
import { insertRow } from '../../src/db/write.ts';
import { createRoutine, updateRoutine } from '../../src/service/ai-routine-service.ts';
import { rememberTx } from '../../src/service/ai-memory-service.ts';
import type { Ready, Stage } from './action-stages.ts';
import type { Script } from './model.ts';

const own = { own: true, unlogged: true } as const;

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
  'colleague.proactive': {
    ...own,
    press: async ({ args }) => ({ method: 'PATCH', url: '/ai/proactive', body: args }),
  },
  'colleague.check_now': { ...own, press: async () => ({ url: '/ai/proactive/run' }) },
};
