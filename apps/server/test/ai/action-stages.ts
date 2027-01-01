// 每个操作在演示空间里的两件事：单子怎么到能做这件事的那一步，页面上的按钮怎么点（docs/10 §14.2）。
// 新登记一个操作，在这里加一行。
import crypto from 'node:crypto';
import type {
  DeliveryCard,
  DeliveryView,
  RequestView,
  SecondReview,
  TicketDetail,
} from '@cloudcraft/core-protocol';
import { eq } from 'drizzle-orm';
import type pg from 'pg';
import { type ActorCtx, type Db, type Tx, withWorkspaceTx } from '../../src/db/client.ts';
import {
  connectors,
  environments,
  flowInstances,
  infoRequests,
  mergeRequests,
  nodeRuns,
  platformConfirms,
  projects,
  releaseTasks,
  repos,
  repoTargets,
  requestFiles,
  reviews,
  testRecords,
  ticketRequests,
  triageResults,
  verifyRuns,
} from '../../src/db/schema/index.ts';
import type { StoredTriageSuggestion } from '../../src/db/schema/triage.ts';
import { insertRow } from '../../src/db/write.ts';
import { stopIn, takeOverIn } from '../../src/service/takeover-service.ts';
import type { Plan, PlanNode } from '../../src/orchestrator/advance.ts';
import type { Space } from '../fixtures.ts';
import { MEMBER_STAGES } from './members-bench.ts';
import { COLLEAGUE_STAGES } from './colleague-bench.ts';
import { ME_STAGES } from './me-bench.ts';
import { PLUGIN_STAGES } from './plugins-bench.ts';
import { SETTINGS_STAGES } from './settings-bench.ts';
import { SKILL_STAGES } from './skills-bench.ts';

export type Args = Record<string, unknown>;

/** 演示空间准备好了，单子也建好了，还没到这个操作能做的那一步 */
export interface Ready {
  s: Space;
  /** 这个空间的短名字；从它起的名字，两个演示空间比的时候算一样 */
  slug: string;
  db: Db;
  su: pg.Pool;
  /** 例子里的单号 → 编号 */
  items: Map<string, string>;
  /** 例子里说到的名字 → 编号；页面上点的是哪一条，也记在这里 */
  picked: Map<string, string>;
  /** 加一位能看单子的人 */
  person(name: string): Promise<string>;
  /** 空间的主人先在页面上做一件别的事 */
  press(action: string, args: Args): Promise<void>;
  /** 在页面上做一件不是操作的事；`as`：谁，不写就是空间的主人 */
  send<T>(method: 'GET' | Press['method'], url: string, body?: object, as?: string): Promise<T>;
}
/** 页面打开着，准备点按钮 */
export interface PageAt {
  s: Space;
  args: Args;
  picked: Map<string, string>;
  /** 单号、下拉框里选的那一项 → 编号 */
  id(name: unknown): string;
  /** 页面打开时读到的 */
  get<T>(url: string): Promise<T>;
}
export interface Press {
  method?: 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  /** 不属于哪个空间的从 /v1 写起 */
  url: string;
  body?: object;
  file?: { name: string; bytes: Buffer };
}
export interface Stage {
  /** 单子从哪一步开始准备：修好了等审核（不写就是它）、正在修、刚建好还没开始 */
  from?: 'in_review' | 'fixing' | 'new';
  ready?(x: Ready): Promise<void>;
  /** 例子里写不死的参数，说话的时候一起给 */
  more?(picked: Map<string, string>): Args;
  /** 页面上的按钮；这个例子页面上没有对应的按钮就是 null */
  press(x: PageAt): Promise<Press | null>;
  /** 页面上没有这个按钮，只能说 */
  no_button?: true;
  /** 看得见单子的人都能做：只有看不见的人做不了 */
  anyone?: true;
  /** 本人自己的事：空间里的人都能做，只动自己的；不在这个空间的人做不了 */
  own?: true;
  /** 只改本人的标记或者排队的活，没有要记进操作记录的数据；或者记在了别的空间里 */
  unlogged?: true;
  /** 要有一个答得上话的日志服务 */
  log_service?: true;
  /** 要有一个能接进来的 MCP 服务、一个放插件清单的仓库 */
  plugin_services?: true;
  /** 没接邮件的部署才做得了；整个测试台一起换，和要邮件的不能同时做 */
  no_mail?: true;
  /** 只问一下，除了记一笔什么都不改 */
  asks?: true;
  /** 做成的回答只给一次的：同一个编号再来，说的是哪个原因 */
  once?: string;
  /** 只认这次对话里先做过的事：不能单独拿出来一个个试，有自己的测试 */
  after_others?: true;
  /** 「AI 只能看」打开时，页面上的按钮也做不了 */
  held?: true;
  /** 做完能撤回的：查它改的东西现在是什么样，$1 是空间；不写就看各项设置 */
  now?: string;
}

/** 工单页上的按钮：先看到这张单 */
export const onTicket =
  (press: (t: TicketDetail, x: PageAt) => Press | null): Stage['press'] =>
  async (x) =>
    press(await x.get<TicketDetail>(`/tickets/${x.id(x.args.item)}`), x);

const onlyLook = { asks: true, no_button: true, press: async () => null } satisfies Stage;

const inSpace = (x: Pick<Ready, 'db' | 's'>, act: (tx: Tx, ctx: ActorCtx) => Promise<void>) =>
  withWorkspaceTx(x.db, x.s, act);
const roundIds = async (x: Ready) =>
  (
    await x.su.query<{ id: string; ticket_id: string }>(
      'select id, ticket_id from rounds where ticket_id = any($1)',
      [[...x.items.values()]],
    )
  ).rows;
const setTickets = (x: Ready, set: string, more: unknown[] = []) =>
  x.su.query(`update tickets set ${set} where id = any($1)`, [[...x.items.values()], ...more]);
const lastRound = (t: TicketDetail) => t.rounds.at(-1)!;
const review = (t: TicketDetail) => ({
  round_no: lastRound(t).round_no,
  delivery_digest: lastRound(t).delivery?.delivery_digest ?? '',
  review_rev: lastRound(t).review_rev,
});

/** 审核通过了，还没开始发 */
async function approved(x: Ready) {
  await setTickets(x, "status = 'approved'");
  const rounds = await roundIds(x);
  await inSpace(x, async (tx, ctx) => {
    for (const r of rounds)
      await insertRow(tx, ctx, reviews, {
        projectId: x.s.projectId,
        roundId: r.id,
        deliveryDigest: 'digest-1',
        reviewRev: 0,
        result: 'approved',
        reviewerId: x.s.userId,
      });
  });
}

/** 分诊给过建议；`suggest`：每张单建议了什么 */
export const sorted =
  (suggest?: (no: string, x: Ready) => StoredTriageSuggestion[]) =>
  async (x: Ready): Promise<void> => {
    x.picked.set('王敏', await x.person('王敏'));
    await inSpace(x, async (tx, ctx) => {
      for (const [i, name] of ['会员中心', '运营后台'].entries()) {
        const p = await insertRow(tx, ctx, projects, { name, slug: `other-${i}` });
        const repo = await insertRow(tx, ctx, repos, {
          sourceType: 'local',
          path: `demo/other-${i}`,
          cloneUrl: `file:///nowhere/other-${i}.git`,
          defaultBranch: 'main',
        });
        await insertRow(tx, ctx, repoTargets, {
          projectId: p.id,
          repoId: repo.id,
          probeState: 'done',
          autoDetectedMeta: {
            default_branch: 'main',
            build_command: 'pnpm build',
            asset_url_patterns: [],
          },
        });
        x.picked.set(name, p.id);
      }
      for (const [no, ticketId] of x.items) {
        const r = await insertRow(tx, ctx, triageResults, {
          ticketId,
          runNo: 1,
          trigger: 'created',
          status: 'done',
          suggestions: suggest?.(no, x) ?? [],
          finishedAt: new Date(),
        });
        x.picked.set(`result:${no}`, r.id);
      }
    });
  };

/** AI 同事问了提单人两件事，走到哪一步 */
const question =
  (status: string, channel: string, keys: string[]) =>
  async (x: Ready): Promise<void> => {
    await sorted()(x);
    await inSpace(x, async (tx, ctx) => {
      for (const [no, ticketId] of x.items) {
        const q = await insertRow(tx, ctx, infoRequests, {
          ticketId,
          triageResultId: x.picked.get(`result:${no}`)!,
          keys,
          channel,
          status,
          body: '请补充一下',
        });
        x.picked.set(`question:${no}`, q.id);
      }
    });
  };

/** 每张单都是从一个提上来的问题建的 */
export const reported = (x: Ready) =>
  inSpace(x, async (tx, ctx) => {
    for (const [no, ticketId] of x.items)
      await insertRow(tx, ctx, ticketRequests, {
        origin: 'manual',
        status: 'ticketed',
        text: `示例 ${no} 点了没反应`,
        createdBy: x.s.userId,
        ticketId,
      });
  });

/** 提上来、还没建成单的两个问题：「补卡」是最近提的那个 */
const open =
  (row: Pick<typeof ticketRequests.$inferInsert, 'status' | 'reason' | 'place' | 'question'>) =>
  async (x: Ready) => {
    for (const [name, text] of [
      ['导出乱码', '报表导出乱码'],
      ['补卡', '补卡页点了提交没反应'],
    ] as const) {
      const r = await withWorkspaceTx(x.db, x.s, (tx, ctx) =>
        insertRow(tx, ctx, ticketRequests, {
          origin: 'manual',
          text,
          createdBy: x.s.userId,
          scopeUserId: x.s.userId,
          ...row,
        }),
      );
      x.picked.set(`request:${name}`, r.id);
      x.picked.set('request:', r.id);
    }
  };
const notFound = open({ status: 'waiting', reason: 'not_found' });
/** 问题卡上的按钮；页面上的项目是从下拉框里选的 */
const onRequest =
  (what: string): Stage['press'] =>
  async (x) => {
    const { request, project, ...rest } = x.args;
    const id = x.picked.get(`request:${(request as string | undefined) ?? ''}`)!;
    const { rev } = await x.get<RequestView>(`/requests/${id}`);
    return what
      ? {
          url: `/requests/${id}/${what}`,
          body: { ...rest, rev, ...(project ? { place: x.id(project) } : {}) },
        }
      : { method: 'DELETE', url: `/requests/${id}?rev=${rev}` };
  };
/** 单子上本人提的那个问题。`mine`：是另一个人先提的，本人的合在一起修 */
const onItsRequest = (joined: (no: string) => boolean) => async (x: Ready) => {
  const first = await x.person('王敏');
  for (const [no, ticketId] of x.items)
    await inSpace(x, async (tx, ctx) => {
      const add = (row: Partial<typeof ticketRequests.$inferInsert>) =>
        insertRow(tx, ctx, ticketRequests, {
          origin: 'manual',
          status: 'ticketed',
          text: `示例 ${no} 点了没反应`,
          createdBy: x.s.userId,
          ticketId,
          ...row,
        });
      const r = joined(no)
        ? await add({
            status: 'joined',
            ticketId: null,
            joinedTo: (await add({ createdBy: first })).id,
            same: { by: 'person', at: '2026-12-01T02:00:00.000Z', user_id: first },
          })
        : await add({});
      x.picked.set(`request:${no}`, r.id);
    });
};

/** 单子是从别的平台收来的 */
async function collected(x: Ready, keys: Record<string, string>) {
  await inSpace(x, async (tx, ctx) => {
    const c = await insertRow(tx, ctx, connectors, {
      name: '示例平台',
      pluginId: 'demo-source',
      category: 'ticket_source',
    });
    x.picked.set('connector', c.id);
  });
  for (const [no, id] of x.items)
    await x.su.query(
      `update tickets set source_type = 'connector', connector_id = $2, external_id = $3, external_key = $4 where id = $1`,
      [id, x.picked.get('connector'), `ext-${no}`, keys[no] ?? `REQ-${no}`],
    );
}

/** 另一个模型看过这一轮改动 */
const secondLook = (second: Omit<SecondReview, 'at'>) => async (x: Ready) => {
  const rounds = await roundIds(x);
  await inSpace(x, async (tx, ctx) => {
    for (const r of rounds)
      await insertRow(tx, ctx, verifyRuns, {
        projectId: x.s.projectId,
        roundId: r.id,
        verdict: {},
        passed: true,
        secondReview: { ...second, at: '2026-12-01T02:00:00.000Z' },
      });
  });
};
const doubt = (id: string, text: string) => ({
  id,
  doubt: text,
  basis: '看了改动',
  location: null,
});

const eachRunning =
  (act: (tx: Tx, ctx: ActorCtx, x: Ready, id: string) => Promise<unknown>) => (x: Ready) =>
    inSpace(x, async (tx, ctx) => {
      for (const id of x.items.values()) await act(tx, ctx, x, id);
    });
const takenOver = eachRunning((tx, ctx, x, id) => takeOverIn(tx, ctx, x.s.userId, id, 'fix/mine'));

const PNG = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.alloc(64, 1),
]);
/** 人在对话里发过的一张图 */
async function sentPicture(x: Ready) {
  await inSpace(x, async (tx, ctx) => {
    const f = await insertRow(tx, ctx, requestFiles, {
      uploadedBy: x.s.userId,
      name: '截图.png',
      sha256: crypto.createHash('sha256').update(PNG).digest('hex'),
      contentType: 'image/png',
      sizeBytes: PNG.length,
    });
    x.picked.set('picture', f.id);
  });
}

/** 正式环境已经生效的单；别的只发到了测试 */
async function live(x: Ready, nos: string[]) {
  const rounds = await roundIds(x);
  const { rows } = await x.su.query<{ id: string }>(
    'select id from repos where workspace_id = $1',
    [x.s.workspaceId],
  );
  await inSpace(x, async (tx, ctx) => {
    const [had] = await tx.select().from(environments).where(eq(environments.envCode, 'prod'));
    const env =
      had ??
      (await insertRow(tx, ctx, environments, {
        projectId: x.s.projectId,
        envCode: 'prod',
        name: '正式环境',
        envTier: 'production',
        entryUrl: 'http://prod.test/',
        sortOrder: 0,
      }));
    for (const no of nos.filter((n) => x.items.has(n)))
      await insertRow(tx, ctx, releaseTasks, {
        projectId: x.s.projectId,
        seqNo: Number(no.slice(2)),
        ticketId: x.items.get(no)!,
        roundId: rounds.find((r) => r.ticket_id === x.items.get(no))!.id,
        repoId: rows[0]!.id,
        environmentId: env.id,
        sourceBranch: `fix/main/${no}`,
        status: 'effective',
      });
  });
}

/** 工单页的按钮：地址后半段和要带的内容 */
const page =
  (path: string, body?: (t: TicketDetail, args: Args) => object) =>
  (t: TicketDetail, { args }: PageAt): Press => ({
    url: `/tickets/${t.id}/${path}`,
    ...(body ? { body: body(t, args) } : {}),
  });
const without = (args: Args, ...keys: string[]) =>
  Object.fromEntries(Object.entries(args).filter(([k]) => k !== 'item' && !keys.includes(k)));
const rest = (_t: TicketDetail, args: Args) => without(args);
const ask =
  (path: string, body?: (args: Args) => object) =>
  (t: TicketDetail, { args, picked }: PageAt): Press => ({
    url: `/tickets/${t.id}/info-requests/${picked.get(`question:${t.no}`)}/${path}`,
    ...(body ? { body: body(args) } : {}),
  });
const triageField = (
  t: TicketDetail,
  picked: Map<string, string>,
  field: unknown,
  path: string,
  body?: object,
): Press => ({
  url: `/tickets/${t.id}/triage/${picked.get(`result:${t.no}`)}/fields/${String(field)}/${path}`,
  ...(body ? { body } : {}),
});

/** 改的几项现在是什么 */
const FIELDS_NOW = `select jsonb_build_array(t.seq_no, t.project_id, t.kind, t.priority, t.labels,
    (select jsonb_agg(a.user_id order by a.user_id) from ticket_assignees a
      where a.ticket_id = t.id and a.deleted_at is null)) as row
  from tickets t where t.workspace_id = $1 order by t.seq_no`;

const HEAD = 'a'.repeat(40);
/**
 * 发布真的开始了，前面几步都做完，停在这一步：`waiting_human` 等人，`failed` 失败了等重试。`plan` 把流程改成这个操作
 * 要的样子
 */
type At = { status?: 'waiting_human' | 'failed'; plan?: (nodes: PlanNode[]) => PlanNode[] };
const releasing =
  (at: string, o: At = {}) =>
  async (x: Ready): Promise<void> => {
    for (const no of x.items.keys()) await x.press('release.to_test', { item: no });
    await releaseAt(x, at, o);
  };
/** 发布走到了 `at` 这一步：前面几步（执行器打包、合并、部署）都当作做完了 */
export async function releaseAt(
  x: Pick<Ready, 's' | 'db' | 'su' | 'items' | 'picked'>,
  at: string,
  o: At = {},
): Promise<void> {
  const { rows } = await x.su.query<{
    id: string;
    plan: Plan;
    ticket_id: string;
    round_id: string;
  }>(
    "select id, plan, ticket_id, round_id from flow_instances where kind = 'delivery' and ticket_id = any($1)",
    [[...x.items.values()]],
  );
  await x.su.query('delete from work_items where workspace_id = $1', [x.s.workspaceId]);
  await inSpace(x, async (tx, ctx) => {
    for (const f of rows) {
      const nodes = o.plan?.(f.plan.nodes) ?? f.plan.nodes;
      await tx.delete(nodeRuns).where(eq(nodeRuns.flowInstanceId, f.id));
      await tx
        .update(flowInstances)
        .set({ plan: { ...f.plan, nodes } })
        .where(eq(flowInstances.id, f.id));
      const upTo = nodes.findIndex((n) => n.key === at);
      const scope = { projectId: x.s.projectId, ticketId: f.ticket_id, roundId: f.round_id };
      for (const [i, n] of nodes.slice(0, upTo + 1).entries()) {
        const last = i === upTo;
        const run = await insertRow(tx, ctx, nodeRuns, {
          projectId: x.s.projectId,
          flowInstanceId: f.id,
          nodeKey: n.key,
          nodeKind: n.node_kind!,
          status: last ? (o.status ?? 'waiting_human') : n.skip ? 'skipped' : 'done',
          errorRaw: last && o.status === 'failed' ? '打包机磁盘满了' : null,
        });
        if (last && n.key.endsWith('_mr_review'))
          await insertRow(tx, ctx, mergeRequests, {
            ...scope,
            repoId: x.picked.get('demo/web')!,
            flowInstanceId: f.id,
            nodeRunId: run.id,
            direction: n.key.startsWith('main_') ? 'to_main' : 'to_env',
            externalIid: n.key.startsWith('main_') ? '8' : '7',
            sourceBranch: 'fix/main/demo',
            targetBranch: n.key.startsWith('main_') ? 'main' : 'test',
            headSha: HEAD,
          });
      }
      const tests = await tx
        .update(releaseTasks)
        .set({ version: '1.2.0', status: 'effective_pending_retest' })
        .where(eq(releaseTasks.flowInstanceId, f.id))
        .returning();
      const retest = nodes.findIndex((n) => n.key === 'retest');
      for (const r of tests)
        await tx.delete(testRecords).where(eq(testRecords.releaseTaskId, r.id));
      if (upTo >= retest)
        for (const r of tests)
          await insertRow(tx, ctx, testRecords, {
            projectId: x.s.projectId,
            releaseTaskId: r.id,
            version: r.version,
            testerId: x.s.userId,
            result: upTo > retest ? 'passed' : 'pending',
          });
    }
  });
}
/** 一步等人点的，插在复测后面 */
const afterRetest =
  (key: string, title: string, node_kind: string, config: object) => (nodes: PlanNode[]) => {
    const at = nodes.findIndex((n) => n.key === 'retest') + 1;
    return [
      ...nodes.slice(0, at),
      { key, kind: 'human' as const, node_kind, title, config: { ...config } },
      ...nodes.slice(at),
    ];
  };
/** 发布的按钮：和打开页面时看到的那次发布 */
const onRelease =
  (path: string, body?: (d: DeliveryView, args: Args) => object): Stage['press'] =>
  async (x) => {
    const url = `/tickets/${x.id(x.args.item)}/delivery`;
    const d = await x.get<DeliveryView>(url);
    return { url: `${url}/${path}`, ...(body ? { body: body(d, without(x.args)) } : {}) };
  };
const mergeReview = (decision: string) =>
  onRelease('merge-review', (_d, args) => ({ decision, expected_head_sha: HEAD, ...args }));

export const STAGES: Record<string, Stage> = {
  ...SETTINGS_STAGES,
  ...MEMBER_STAGES,
  ...PLUGIN_STAGES,
  ...SKILL_STAGES,
  ...ME_STAGES,
  ...COLLEAGUE_STAGES,
  'item.send_back': {
    press: onTicket(
      page('review', (t, args) => ({
        decision: 'reject',
        comment: args.comment,
        ...review(t),
      })),
    ),
  },
  'item.approve': {
    async ready(x) {
      for (const [no, id] of x.items)
        if (no === 'M-3')
          await x.su.query(
            `update rounds set delivery_payload = jsonb_set(delivery_payload, '{checks}', $2)
              where ticket_id = $1`,
            [
              id,
              JSON.stringify([{ key: 'typecheck', ok: false } as DeliveryCard['checks'][number]]),
            ],
          );
    },
    press: onTicket(
      page('review', (t, args) => ({ decision: 'approve', ...without(args), ...review(t) })),
    ),
  },
  'item.retry': {
    from: 'fixing',
    async ready(x) {
      await setTickets(x, "status = 'needs_help'");
      await x.su.query(
        "update rounds set status = 'needs_help', help_reason = 'step_failed' where ticket_id = any($1)",
        [[...x.items.values()]],
      );
    },
    press: onTicket(page('retry', rest)),
  },
  'item.reopen': {
    async ready(x) {
      await approved(x);
      // 交付之后项目换过流程：改动不变也能按新的再走一遍
      await x.su.query(
        `update rounds set workflow_template_version_id = null where ticket_id = any($1)`,
        [[...x.items.values()]],
      );
      await x.su.query(
        `insert into node_runs (workspace_id, project_id, flow_instance_id, node_key, node_kind, status)
         select f.workspace_id, f.project_id, f.id, n ->> 'key', 'ai_agent', 'done'
           from flow_instances f, jsonb_array_elements(f.plan -> 'nodes') n
          where f.ticket_id = any($1) and n ->> 'node_kind' = 'ai_agent'`,
        [[...x.items.values()]],
      );
    },
    press: onTicket(
      page('reopen', (t, args) => ({ round_no: lastRound(t).round_no, ...without(args) })),
    ),
  },
  'item.stop': { from: 'fixing', press: onTicket(page('stop')) },
  'item.restart': {
    from: 'fixing',
    ready: eachRunning((tx, ctx, x, id) => stopIn(tx, ctx, x.s.userId, id)),
    press: onTicket(page('restart')),
  },
  'item.take_over': {
    now: `select jsonb_build_array(t.seq_no, t.status, r.taken_over_by) as row
      from tickets t join rounds r on r.ticket_id = t.id and r.round_no = t.current_round
     where t.workspace_id = $1 order by t.seq_no`,
    from: 'fixing',
    press: onTicket(page('takeover')),
  },
  'item.give_back': { from: 'fixing', ready: takenOver, press: onTicket(page('takeover/cancel')) },
  'item.hand_in': {
    from: 'fixing',
    ready: takenOver,
    press: onTicket(page('self-delivery', rest)),
  },
  'item.complete': {
    async ready(x) {
      await approved(x);
      await live(
        x,
        ['M-8', 'M-21'].filter((no) => x.items.has(no)),
      );
    },
    press: onTicket(page('complete', rest)),
  },
  'item.platform_done': {
    async ready(x) {
      await approved(x);
      await collected(x, { 'M-12': 'OKR-412' });
      await inSpace(x, async (tx, ctx) => {
        for (const [no, ticketId] of x.items)
          await insertRow(tx, ctx, platformConfirms, {
            projectId: x.s.projectId,
            ticketId,
            connectorId: x.picked.get('connector')!,
            externalId: `ext-${no}`,
          });
      });
    },
    press: onTicket(
      page('platform-confirm', (t) => ({
        external_id: t.platform_confirms[0]!.external_id,
      })),
    ),
  },
  'item.recall_decide': {
    async ready(x) {
      await collected(x, {});
      await setTickets(x, "source_recalled_at = now(), source_recall_kind = 'recalled'");
    },
    press: onTicket(page('source-recall', rest)),
  },
  'item.merge': {
    // 两张都在等审核的不能合成一件做
    from: 'fixing',
    ready: reported,
    // 合成一件做只能在对话里说
    press: onTicket((t, { args, id }) =>
      args.how === 'together'
        ? null
        : { url: `/tickets/${t.id}/merge`, body: { into: id(args.into), rev: t.rev } },
    ),
  },
  'item.not_same': {
    ready: reported,
    press: onTicket((t, { args, id }) => ({
      url: `/tickets/${t.id}/not-same`,
      body: { ticket_id: id(args.other), rev: t.rev },
    })),
  },
  'item.answer': {
    from: 'new',
    ready: question('sent', 'in_app', ['account', 'repro_steps', 'expected']),
    press: onTicket(ask('answer', ({ answers }) => ({ answers }))),
  },
  'item.send_question': {
    from: 'new',
    ready: question('pending_confirm', 'in_app', ['account', 'expected']),
    press: onTicket(ask('confirm')),
  },
  'item.skip_question': {
    from: 'new',
    ready: question('sent', 'in_app', ['account', 'expected']),
    press: onTicket(ask('skip')),
  },
  'item.resend_question': {
    from: 'new',
    ready: question('failed', 'source_comment', ['account', 'expected']),
    press: onTicket(ask('resend')),
  },
  'item.retriage': {
    from: 'new',
    async ready(x) {
      await sorted()(x);
      await x.su.query(
        `update ai_agent_profiles set settings = settings || '{"enabled": true}'
          where workspace_id = $1 and kind = 'team'`,
        [x.s.workspaceId],
      );
    },
    press: onTicket(page('triage/retriage', rest)),
  },
  'item.adopt': {
    now: FIELDS_NOW,
    from: 'new',
    async ready(x) {
      await sorted((_no, y) => [
        {
          key: 'assignee',
          value: y.picked.get('王敏')!,
          reason: '上次就是王敏修的',
          confidence: 'high',
          previous: null,
        },
        { key: 'severity', value: 'P1', reason: '影响下单', confidence: 'high', previous: 'P2' },
      ])(x);
      // 还没有负责人，才有建议可以采纳
      await x.su.query('delete from ticket_assignees where ticket_id = any($1)', [
        [...x.items.values()],
      ]);
    },
    press: onTicket((t, { args, picked }) => triageField(t, picked, args.field, 'adopt')),
  },
  'item.change': {
    now: FIELDS_NOW,
    from: 'new',
    ready: sorted(),
    press: onTicket((t, { args, picked }) =>
      triageField(t, picked, args.field, 'change', {
        value: picked.get(String(args.value)) ?? args.value,
      }),
    ),
  },
  'item.move_project': {
    now: FIELDS_NOW,
    from: 'new',
    async ready(x) {
      await sorted()(x);
      // 还在等分诊，没开始修，才能换项目
      await setTickets(x, "status = 'pending'");
      await x.su.query(
        "update rounds set status = 'queued', queue_reason = 'waiting_triage' where ticket_id = any($1)",
        [[...x.items.values()]],
      );
    },
    press: onTicket((t, { args, picked }) =>
      triageField(t, picked, 'project', 'change', { value: picked.get(String(args.project)) }),
    ),
  },
  'item.undo': {
    from: 'new',
    async ready(x) {
      await sorted()(x);
      for (const [no, field, value] of [
        ['M-12', 'assignee', '王敏'],
        ['M-3', 'severity', 'P1'],
        ['M-8', 'severity', 'P1'],
      ])
        if (x.items.has(no!)) await x.press('item.change', { item: no, field, value });
    },
    press: onTicket((t, { args, picked }) =>
      args.field ? triageField(t, picked, args.field, 'undo') : null,
    ),
  },
  'item.add_attachment': {
    now: `select jsonb_build_array(e.round_id, e.name) as row from evidences e
     where e.workspace_id = $1 and e.kind = 'attachment' and e.deleted_at is null order by 1`,
    ready: sentPicture,
    more: (picked) => ({ files: [picked.get('picture')] }),
    press: onTicket((t) => ({
      url: `/tickets/${t.id}/attachments`,
      file: { name: '截图.png', bytes: PNG },
    })),
    anyone: true,
  },
  'item.mark_seen': {
    async ready(x) {
      await x.su.query(
        `update rounds set delivery_payload = jsonb_set(delivery_payload, '{screenshots}', $2)
          where ticket_id = any($1)`,
        [[...x.items.values()], JSON.stringify([{ name: 'after-1.png', sha256: 'c'.repeat(64) }])],
      );
    },
    press: onTicket((t, x) => ({
      ...page(`rounds/${lastRound(t).round_no}/marks`, rest)(t, x),
      method: 'PUT',
    })),
    anyone: true,
    unlogged: true,
  },
  'item.mark_doubt': {
    ready: secondLook({
      status: 'done',
      model: 'other',
      error: null,
      findings: [doubt('d1', '没考虑断网'), doubt('d2', '重复点会提交两次')],
    }),
    press: onTicket((t, x) => ({
      ...page(
        `rounds/${lastRound(t).round_no}/second-review/findings/${String(x.args.doubt)}`,
        (_t, a) => ({ mark: a.mark }),
      )(t, x),
      method: 'PUT',
    })),
    unlogged: true,
  },
  'item.recheck': {
    ready: secondLook({ status: 'failed', model: 'other', error: 'timeout', findings: [] }),
    press: onTicket((t, x) => page(`rounds/${lastRound(t).round_no}/second-review/retry`)(t, x)),
    unlogged: true,
  },
  'request.new': { press: async ({ args }) => ({ url: '/requests', body: args }) },
  'request.answer': {
    ready: async (x) => (await sorted()(x), notFound(x)),
    press: onRequest('answer'),
  },
  'request.attach_repo': {
    ready: open({
      status: 'waiting',
      reason: 'not_connected',
      place: {
        project_id: null,
        by: 'ai',
        sure: true,
        attach: {
          step: 'repo',
          connector_id: crypto.randomUUID(),
          remote_id: '7',
          path: 'demo/api',
          found: {
            sure: true,
            fields: {},
            session_id: 'demo',
            turn: null,
            calls: [],
            began_at: '2026-12-01T02:00:00.000Z',
            took_sec: 1,
          },
        },
      },
    }),
    press: onRequest('attach-repo'),
  },
  'request.not_here': {
    from: 'fixing',
    async ready(x) {
      await sorted()(x);
      await onItsRequest(() => false)(x);
    },
    press: onRequest('not-here'),
  },
  'request.restart': { ready: notFound, press: onRequest('restart') },
  // 一张是和别人说的合在一起修的，一张是修完了还没好
  'request.split': {
    async ready(x) {
      await onItsRequest((no) => no === 'M-8')(x);
      await x.su.query("update tickets set status = 'done' where id = $1", [x.items.get('M-12')]);
    },
    press: onRequest('split'),
  },
  'request.hand_over': {
    async ready(x) {
      await x.su.query(
        `insert into role_bindings (workspace_id, user_id, role_id, scope_type)
         select workspace_id, $2, role_id, scope_type from role_bindings
          where workspace_id = $1 and user_id = $3 and scope_type = 'workspace' and role_id is not null`,
        [x.s.workspaceId, await x.person('王敏'), x.s.userId],
      );
      await notFound(x);
    },
    press: onRequest('hand-over'),
  },
  'request.drop': { ready: notFound, press: onRequest('') },
  'release.to_test': {
    press: onTicket((t, { args, picked }) => ({
      url: `/tickets/${t.id}/delivery/test`,
      body: {
        round_no: lastRound(t).round_no,
        ...(args.environment ? { environment_id: picked.get(String(args.environment)) } : {}),
        ...(args.tester ? { tester_id: picked.get(String(args.tester)) } : {}),
      },
    })),
  },
  'release.approve_merge': { ready: releasing('test_mr_review'), press: mergeReview('approve') },
  'release.reject_merge': { ready: releasing('test_mr_review'), press: mergeReview('reject') },
  'release.retest': {
    ready: releasing('retest'),
    press: onRelease('retest', (d, args) => ({
      release_task_id: d.release_tasks[0]!.id,
      ...args,
    })),
  },
  'release.approve': {
    ready: releasing('gate_lead', {
      plan: afterRetest('gate_lead', '负责人放行', 'human_gate', {
        stage: 'approval',
        step: 'approve',
        approvers: { type: 'anyone' },
      }),
    }),
    press: onRelease('approval', (_d, args) => args),
  },
  'release.merge_main': {
    ready: releasing('main_request', {
      plan: (nodes) =>
        afterRetest('main_request', '合回主分支', 'cr_merge', { stage: 'main', step: 'request' })(
          nodes.filter((n) => n.key !== 'main_request'),
        ),
    }),
    press: onRelease('main'),
  },
  'release.to_production': { ready: releasing('prod_request'), press: onRelease('production') },
  'release.retry': {
    ready: releasing('test_build', { status: 'failed' }),
    press: onRelease('retry', () => ({ node_key: 'test_build' })),
  },
  'item.send_to_pc': { press: onTicket(page('send-to-pc')), anyone: true },
  // 打开、筛选是在自己屏幕上做的，页面上没有发给服务端的按钮
  'page.open': { ...onlyLook, own: true },
  'page.open_item': { ...onlyLook, anyone: true },
  'page.filter': { ...onlyLook, own: true },
};
