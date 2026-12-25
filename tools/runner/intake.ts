// pnpm intake:try —— P7a / P7b 验收（docs/07 P7，06 §4）：真实的模拟 Jira / Tita + 连接器 + cc-sys 采集。
//   1. 演示团队的项目（复用 tickets:try 的那个）；接入模拟 Jira（已接过就复用），林某（lin.mou）关联到团队所有者
//   2. 试采预览：只查不建单
//   3. 保存触发条件（DEMO 项目、状态「AI修复」、类型 Bug），在模拟 Jira 建两张单并转到「AI修复」：
//      一张经办人林某（找得到人），一张经办人周某（没关联，进待处理）；点「立即采集」，两张都进工作台
//   4. 再采一次：同一次交付跳过，不重复建单
//      再建两张说同一个问题的单，合到一起：再采一次不另建（06 §16.22）
//   5. Tita：同一项目再接模拟 Tita（租户 t-demo），条件「前端线上问题」流转到「AI干活」节点。一张工单两个
//      负责人（林某关联了、周某没关联）：收进来记给团队所有者，周某进待处理；只在「人工处理」节点的不收；
//      流出节点再流回来：新的节点实例，原单没结所以沿用原单（不重复建单）
//   6. 不点立即采集，在 Jira 再建一张：等定时采集（默认每 2 分钟）收进来，记录从建单到出现的时间
// 只建单、不派执行器（修单见 tickets:try）。需要 pnpm dev:up；模拟服务在跑时要是带 Jira 的新代码。
import { loadConfig } from '@cloudcraft/config';
import { accountSettings, schema, signAccessToken } from '@cloudcraft/server';
import { and, count, eq, isNull } from 'drizzle-orm';
import { deployDemoEnv } from '../fixtures/env.ts';
import { withSim } from '../fixtures/lib.ts';
import { botToken, seedDemoRepos } from '../fixtures/seed.ts';
import { ensurePlugin, setupDemoProject } from './demo-project.ts';
import { fail, sec, startHarness, waitFor } from './harness.ts';

type Json = Record<string, unknown>;
const c = loadConfig();
const JIRA_TOKEN = 'jira-pat-bot-0001';
const TITA_TOKEN = 'tita-tenant-demo-0001';
const CONDITION = { projects: ['DEMO'], status: 'AI修复', issue_type: 'Bug' };

await seedDemoRepos(c);
const env = await deployDemoEnv(c);
await withSim(c, async (simBase) => {
  const jiraUp = await fetch(`${simBase}/__sim/jira`)
    .then((r) => r.ok)
    .catch(() => false);
  if (!jiraUp) fail('模拟服务里没有 Jira：用新代码重启模拟服务（cd sim && npx tsx src/main.ts）');
  const h = await startHarness(c, { leaseSeconds: 30, integrations: true });
  const token = signAccessToken(accountSettings(c), h.team.user);
  const call = async (method: string, p: string, body?: unknown) => {
    const res = await fetch(`${h.server}${p}`, {
      method,
      headers: {
        authorization: `Bearer ${token}`,
        ...(body ? { 'content-type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    const json = (await res.json().catch(() => ({}))) as Json;
    if (!res.ok) throw new Error(`${method} ${p} → ${res.status} ${JSON.stringify(json)}`);
    return json;
  };
  const simPost = async (p: string, body: unknown) =>
    (await (
      await fetch(`${simBase}${p}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      })
    ).json()) as { key: string };
  const ws = `/v1/workspaces/${h.team.ws}`;
  // reads go through the owner's workspace context (row-level security)
  const T = schema.tickets;
  // what this connector collected: a connector of an earlier run to the simulator at another address
  // (127.0.0.1 before it answered on the LAN) may still collect the same reports
  const ticketOf = (key: string, connector: string) =>
    h.asOwner((tx) =>
      tx
        .select({ id: T.id, status: T.status, seq_no: T.seqNo })
        .from(T)
        .where(and(eq(T.externalKey, key), eq(T.connectorId, connector), isNull(T.deletedAt))),
    );
  const ticketCount = async () =>
    (await h.asOwner((tx) => tx.select({ n: count() }).from(T)))[0]!.n;
  const ok: string[] = [];
  try {
    // 1. project, Jira connector, lin.mou = the owner
    const { project } = await setupDemoProject({
      call,
      ws,
      simBase,
      botToken: await botToken(simBase),
      testEnvUrl: env.url,
    });
    await ensurePlugin(call, ws, 'connector-jira');
    await ensurePlugin(call, ws, 'connector-tita');
    const conns = (await call('GET', `${ws}/connectors`)).items as Json[];
    const conn =
      conns.find(
        (x) => x.plugin_id === 'connector-jira' && (x.config as Json).base_url === simBase,
      ) ??
      (await call('POST', `${ws}/connectors`, {
        plugin_id: 'connector-jira',
        name: '模拟 Jira',
        config: { base_url: simBase },
        credential: { token: JIRA_TOKEN },
      }));
    const src = conn.id as string;
    await call('POST', `${ws}/identities`, {
      user_id: h.team.user,
      connector_id: src,
      external_id: 'lin.mou',
      external_display: '林某',
    }).catch(() => null);
    const remote = (await call('GET', `${ws}/connectors/${src}/remote-projects`)).items as Json[];
    console.log(`· 模拟 Jira 已接入，看得到 ${remote.length} 个项目；林某已关联到团队所有者`);

    // 2. preview creates nothing
    const before = await ticketCount();
    const pv = await call('POST', `${ws}/connectors/${src}/triggers/preview`, {
      condition: CONDITION,
    });
    const after = await ticketCount();
    if (before !== after) fail('试采预览建了单');
    console.log(`· 试采预览：命中 ${String(pv.total)} 张（${String(pv.query_text)}），没有建单`);
    ok.push('试采预览只查不建单');

    // 3. trigger, two reports, collect now
    await call('PUT', `${ws}/connectors/${src}/triggers`, {
      project_id: project,
      condition: CONDITION,
      priority_mapping: { default: 'P2', values: { Highest: 'P0', High: 'P1' } },
      env_field_mapping: { default: 'test', values: {} },
    });
    const a = await simPost('/__sim/jira/issues', {
      project: 'DEMO',
      summary: '列表筛选后分页没有回到第一页',
      description: '在列表页按状态筛选后，分页仍停在第 3 页。',
      priority: 'High',
      assignee: 'lin.mou',
      reporter: 'wang.mou',
      status: 'AI修复',
    });
    const b = await simPost('/__sim/jira/issues', {
      project: 'DEMO',
      summary: '导出按钮在暗色模式下看不清',
      assignee: 'zhou.mou',
      reporter: 'li.na',
      status: 'AI修复',
    });
    // the run shows once finished (after its tickets): the one before, to tell this one from it
    const sources = async () =>
      ((await call('GET', `${ws}/intake/sources`)).items as Json[]).find(
        (x) => x.connector_id === src,
      )!;
    const runAt = async () => ((await sources()).last_run as Json | null)?.started_at ?? '';
    const ran = (prev: unknown) =>
      waitFor(
        '采集跑完',
        async () => {
          const at = await runAt();
          return at !== prev && at;
        },
        60_000,
      );
    const prevRun = await runAt();
    const t0 = Date.now();
    await call('POST', `${ws}/connectors/${src}/collect`);
    const [ta] = await waitFor(
      '第一张单进工作台',
      async () => {
        const r = await ticketOf(a.key, src);
        return r.length ? r : null;
      },
      60_000,
    );
    const [tb] = await waitFor(
      '第二张单进工作台',
      async () => {
        const r = await ticketOf(b.key, src);
        return r.length ? r : null;
      },
      60_000,
    );
    console.log(
      `· 立即采集：${a.key} → M-${ta!.seq_no}（${ta!.status}），${b.key} → M-${tb!.seq_no}，用时 ${sec(Date.now() - t0)}`,
    );
    const issues = (await call('GET', `${ws}/identity-issues`)).items as Json[];
    const missing = issues.find((i) => i.ticket_id === tb!.id);
    if (!missing || missing.external_id !== 'zhou.mou') fail('周某没有进待处理');
    const A = schema.ticketAssignees;
    const assigned = await h.asOwner((tx) =>
      tx.select({ user_id: A.userId }).from(A).where(eq(A.ticketId, ta!.id)),
    );
    if (assigned[0]?.user_id !== h.team.user) fail('林某的单没有记给团队所有者');
    console.log('· 找人：林某的单记给了团队所有者并通知；周某没关联，进了「成员与身份」待处理');
    ok.push('收单、找人、缺人进待处理');

    // 4. collect again: same hand-over skipped
    const lastAt = await ran(prevRun);
    await call('POST', `${ws}/connectors/${src}/collect`);
    await ran(lastAt);
    if ((await ticketOf(a.key, src)).length !== 1 || (await ticketOf(b.key, src)).length !== 1)
      fail('重复采集建了重复的单');
    console.log('· 再采一次：同一次交付跳过，没有重复建单');
    ok.push('重复采集不重复建单');

    // 4b. two reports of the same problem: one ticket, each report still followed (06 §16.22)
    const two: { key: string; id: string; no: number }[] = [];
    for (const summary of ['按部门筛选以后列表是空的', '列表选了部门就没有数据']) {
      const { key } = await simPost('/__sim/jira/issues', {
        project: 'DEMO',
        summary,
        assignee: 'lin.mou',
        status: 'AI修复',
      });
      two.push({ key, id: '', no: 0 });
    }
    await call('POST', `${ws}/connectors/${src}/collect`);
    for (const x of two) {
      const [t] = await waitFor(
        `${x.key} 进工作台`,
        async () => {
          const r = await ticketOf(x.key, src);
          return r.length ? r : null;
        },
        60_000,
      );
      Object.assign(x, { id: t!.id, no: t!.seq_no });
    }
    const [into, from] = two as [(typeof two)[0], (typeof two)[0]];
    const { rev } = await call('GET', `${ws}/tickets/${from.id}`);
    await call('POST', `${ws}/tickets/${from.id}/merge`, { into: into.id, rev });
    const R = schema.ticketRequests;
    const joined = await h.asOwner(async (tx) => {
      const [first] = await tx.select({ id: R.id }).from(R).where(eq(R.ticketId, into.id));
      return first ? tx.select({ id: R.id }).from(R).where(eq(R.joinedTo, first.id)) : [];
    });
    if (joined.length !== 1) fail('第二张原单没有合过去');
    const beforeMerged = await runAt();
    await call('POST', `${ws}/connectors/${src}/collect`);
    await ran(beforeMerged);
    if ((await ticketOf(from.key, src)).length) fail('合过去的原单再采一次又建了单');
    console.log(`· 同一个问题：${from.key} 合到 ${into.key} 的 M-${into.no}，再采一次没有另建`);
    ok.push('两张原单合成一张，再采不另建');

    // 5. Tita on the same project
    const tconn =
      conns.find(
        (x) => x.plugin_id === 'connector-tita' && (x.config as Json).base_url === simBase,
      ) ??
      (await call('POST', `${ws}/connectors`, {
        plugin_id: 'connector-tita',
        name: '模拟 Tita',
        config: { base_url: simBase, tenant_id: 't-demo' },
        credential: { token: TITA_TOKEN },
      }));
    const tsrc = tconn.id as string;
    await call('POST', `${ws}/identities`, {
      user_id: h.team.user,
      connector_id: tsrc,
      external_id: 'u-1001',
      external_display: '林某',
    }).catch(() => null);
    await call('PUT', `${ws}/connectors/${tsrc}/triggers`, {
      project_id: project,
      condition: { products: ['p-web'], node: 'AI干活' },
      priority_mapping: { default: 'P2', values: { 紧急: 'P0', 高: 'P1' } },
    });
    const titaNew = (body: Json) => simPost('/__sim/tita/work-orders', body) as Promise<Json>;
    const to = await titaNew({
      product_id: 'p-web',
      title: '工单详情页附件预览空白',
      content: '点附件缩略图，预览弹层一片空白。',
      priority: '高',
      reporter: 'u-1003',
      node: 'AI干活',
      owners: ['u-1001', 'u-1002'],
    });
    const other = await titaNew({ product_id: 'p-web', title: '只在人工处理', node: '人工处理' });
    const tSources = async () =>
      ((await call('GET', `${ws}/intake/sources`)).items as Json[]).find(
        (x) => x.connector_id === tsrc,
      )!;
    const collectTita = async () => {
      const prev = ((await tSources()).last_run as Json | null)?.started_at ?? '';
      await call('POST', `${ws}/connectors/${tsrc}/collect`);
      await waitFor(
        'Tita 采集',
        async () => {
          const r = (await tSources()).last_run as Json | null;
          return !!r && r.started_at !== prev && !!r.finished_at && r;
        },
        60_000,
      );
    };
    await collectTita();
    const [tt] = await ticketOf(String(to.no), tsrc);
    if (!tt) fail('Tita 工单没进工作台');
    if ((await ticketOf(String(other.no), tsrc)).length) fail('只在「人工处理」的 Tita 工单被收了');
    const tAssigned = await h.asOwner((tx) =>
      tx
        .select({ user_id: schema.ticketAssignees.userId })
        .from(schema.ticketAssignees)
        .where(eq(schema.ticketAssignees.ticketId, tt!.id)),
    );
    const tIssues = ((await call('GET', `${ws}/identity-issues`)).items as Json[]).filter(
      (i) => i.ticket_id === tt!.id,
    );
    if (
      tAssigned.map((x) => x.user_id).join() !== h.team.user ||
      tIssues[0]?.external_id !== 'u-1002'
    )
      fail('Tita 两个负责人没有分成「记给所有者」和「周某待处理」');
    console.log(
      `· Tita：${String(to.no)} → M-${tt!.seq_no}，林某记给团队所有者，周某进待处理；只在「人工处理」的单没收`,
    );
    await simPost(`/__sim/tita/work-orders/${String(to.no)}/node`, {
      node: '人工处理',
      owners: ['u-1001'],
    });
    await simPost(`/__sim/tita/work-orders/${String(to.no)}/node`, {
      node: 'AI干活',
      owners: ['u-1001'],
    });
    await collectTita();
    const again = await ticketOf(String(to.no), tsrc);
    if (again.length !== 1 || again[0]!.id !== tt!.id) fail('Tita 工单重新流回节点后建了新单');
    console.log('· Tita：流出节点再流回来（新的节点实例），原单没结，沿用原单');
    ok.push('Tita 按节点收单、节点实例去重');

    // 6. the scheduled pull, no button
    const c3 = await simPost('/__sim/jira/issues', {
      project: 'DEMO',
      summary: '保存草稿后标题被清空',
      assignee: 'lin.mou',
      status: 'AI修复',
    });
    const t1 = Date.now();
    console.log(`· 建了 ${c3.key}，等定时采集（每 2 分钟一次）…`);
    await waitFor(
      '定时采集收进来',
      async () => (await ticketOf(c3.key, src)).length > 0,
      5 * 60_000,
    );
    console.log(`· 定时采集：${c3.key} 在建单后 ${sec(Date.now() - t1)} 出现在工作台`);
    ok.push('5 分钟内出现在工作台');

    console.log(`\n通过：${ok.join('；')}`);
  } finally {
    await h.close();
  }
});
