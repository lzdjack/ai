import type { DeliveryView, TicketDetail } from '@cloudcraft/core-protocol';
import { expect, it } from 'vitest';
import { releaseVM, resolutionFiles } from './release-map.ts';

// what `git show --remerge-diff` prints for a merge commit that resolved one conflict
const REMERGE = `diff --git a/l.ts b/l.ts
remerge CONFLICT (content): Merge conflict in l.ts
index 8a6a9a2..a69ada4 100644
--- a/l.ts
+++ b/l.ts
@@ -1,7 +1,3 @@
 a
-<<<<<<< d895aa6 (fix)
-return list.filter(visible)
-=======
-return list.sort(byName)
->>>>>>> d20d9f7 (test)
+return list.filter(visible).sort(byName)
 z
`;

it('解冲突的改动：去掉冲突标记，删掉的行标出是本单的还是目标分支的', () => {
  expect(resolutionFiles(REMERGE)).toEqual([
    {
      path: 'l.ts',
      add: 1,
      del: 2,
      lines: [
        { kind: 'ctx', text: 'a' },
        { kind: 'del', text: 'return list.filter(visible)', side: 'ours' },
        { kind: 'del', text: 'return list.sort(byName)', side: 'theirs' },
        { kind: 'add', text: 'return list.filter(visible).sort(byName)' },
        { kind: 'ctx', text: 'z' },
      ],
    },
  ]);
  expect(resolutionFiles('')).toEqual([]);
});

const t = (k: string, p?: Record<string, string | number>) =>
  p
    ? `${k}:${Object.entries(p)
        .map(([a, b]) => `${a}=${b}`)
        .join(',')}`
    : k;

const baseTicket = (over: Record<string, unknown> = {}) =>
  ({
    id: 't1',
    no: 'M-1',
    title: 'Fix',
    status: 'approved',
    current_round: 1,
    is_assignee: true,
    assignees: [{ user_id: 'u1', display_name: '林某' }],
    completion: {
      can: true,
      prod_live: false,
      delivered: false,
      stages: { test: false, production: false },
      releasing: false,
      platform_confirmed: null,
    },
    rounds: [
      {
        round_no: 1,
        status: 'delivered',
        review: { result: 'approved', reviewer_id: 'u1', at: '2026-12-20T09:00:00Z' },
        delivery: {
          round_no: 1,
          delivered_at: '2026-12-20T08:50:00Z',
          repos: [
            { repo: 'org/app', branch: 'fix/m-1', head_sha: 'abcdef1234567890', files: ['a.ts'] },
          ],
        },
      },
    ],
    ...over,
  }) as unknown as TicketDetail;

const baseView = (over: Record<string, unknown> = {}) =>
  ({
    ticket_id: 't1',
    flow: null,
    stages: { test: false, production: false },
    nodes: [],
    merge_requests: [],
    release_tasks: [],
    test_records: [],
    approval_records: [],
    prod_gates: { code_review: true, retest: true, main_merged: false },
    can: {
      start_test: true,
      review_mr: false,
      retest: false,
      request_main: false,
      release_prod: false,
      approve: false,
      retry: null,
    },
    restart: null,
    setup_gaps: [],
    missing_accounts: [],
    environments: [],
    config: {
      provider_connector_id: 'p1',
      code_connector_id: 'c1',
      test_branch: null,
      main_branch: 'main',
      test_reviewers: { type: 'assignee' },
      main_reviewers: { type: 'assignee' },
      test_deployers: { type: 'assignee' },
      prod_deployers: { type: 'assignee' },
    },
    tester_id: null,
    barred_testers: null,
    bundles: [],
    people: { u1: '林某' },
    ...over,
  }) as unknown as DeliveryView;

it('单主干无测试无正式环境（flow 未起）：不画出测试/正式占位卡，走 trunk 视图', () => {
  const vm = releaseVM(baseView(), {
    ticket: baseTicket(),
    me: 'u1',
    accounts: [],
    connectors: [{ id: 'c1', name: '内网代码库' }],
    members: [],
    tester: null,
    t,
  });
  expect(vm.trunk).not.toBeNull();
  expect(vm.envs).toEqual([]);
  expect(vm.rail.showProd).toBe(false);
  expect(vm.trunk?.steps).toHaveLength(4);
  expect(vm.trunk?.startBtn).toEqual({ kind: 'start', label: 'rel.trunk.start_btn' });
  expect(vm.waitBanner).toBeNull();
});

it('单主干流程但项目登记了测试分支和测试环境（flow 未起）：按服务端给的阶段走 trunk 视图，不按环境猜', () => {
  const vm = releaseVM(
    baseView({
      environments: [
        {
          id: 'e1',
          env_code: 'test',
          name: '测试环境',
          tier: 'test_gate',
          entry_url: 'https://t.example.test',
          live_version: null,
          previous_version: null,
          rolled_back: null,
        },
      ],
      config: { ...baseView().config!, test_branch: 'test' },
    }),
    {
      ticket: baseTicket(),
      me: 'u1',
      accounts: [],
      connectors: [{ id: 'c1', name: '内网代码库' }],
      members: [],
      tester: null,
      t,
    },
  );
  expect(vm.trunk?.steps).toHaveLength(4);
  expect(vm.trunk?.startBtn).toEqual({ kind: 'start', label: 'rel.trunk.start_btn' });
  expect(vm.rail.showProd).toBe(false);
});

it('单主干等发布执行器：展示 waitBanner 与橙色「等发布执行器」状态', () => {
  const vm = releaseVM(
    baseView({
      flow: { id: 'f1', round_no: 1, status: 'running' },
      nodes: [
        {
          key: 'main_mr_trial',
          node_kind: 'cr_merge',
          step: 'trial',
          stage: 'main',
          template_key: null,
          title: null,
          status: 'running',
          attempt_no: 1,
          started_at: '2026-12-20T09:00:00Z',
          finished_at: null,
          error: null,
          repo: null,
          conflict: null,
          approvers: null,
          description: null,
          wait_reason: 'no_release_runner',
        },
        {
          key: 'main_mr_open',
          node_kind: 'cr_merge',
          step: 'open',
          stage: 'main',
          template_key: null,
          title: null,
          status: 'pending',
          attempt_no: 0,
          started_at: null,
          finished_at: null,
          error: null,
          repo: null,
          conflict: null,
          approvers: null,
          description: null,
          wait_reason: null,
        },
        {
          key: 'main_mr_review',
          node_kind: 'cr_merge',
          step: 'review',
          stage: 'main',
          template_key: null,
          title: null,
          status: 'pending',
          attempt_no: 0,
          started_at: null,
          finished_at: null,
          error: null,
          repo: null,
          conflict: null,
          approvers: null,
          description: null,
          wait_reason: null,
        },
        {
          key: 'main_mr_merge',
          node_kind: 'cr_merge',
          step: 'merge',
          stage: 'main',
          template_key: null,
          title: null,
          status: 'pending',
          attempt_no: 0,
          started_at: null,
          finished_at: null,
          error: null,
          repo: null,
          conflict: null,
          approvers: null,
          description: null,
          wait_reason: null,
        },
      ],
    }),
    {
      ticket: baseTicket(),
      me: 'u1',
      accounts: [],
      members: [],
      tester: null,
      t,
    },
  );
  expect(vm.waitBanner).toMatchObject({ kind: 'no_release_runner' });
  expect(vm.pill).toEqual({ tone: 'orange', text: 'release.wait.no_release_runner_pill' });
  expect(vm.trunk?.steps[0]?.tag).toEqual({
    tone: 'orange',
    text: 'release.wait.no_release_runner_tag',
  });
});

it('合并请求展示源分支→目标分支与动态连接器名，绝不露出 external_iid base64', () => {
  const vm = releaseVM(
    baseView({
      flow: { id: 'f1', round_no: 1, status: 'done' },
      prod_gates: { code_review: true, retest: true, main_merged: true },
      nodes: [
        {
          key: 'main_mr_trial',
          node_kind: 'cr_merge',
          step: 'trial',
          stage: 'main',
          template_key: null,
          title: null,
          status: 'done',
          attempt_no: 1,
          started_at: '2026-12-20T09:00:00Z',
          finished_at: '2026-12-20T09:00:10Z',
          error: null,
          repo: null,
          conflict: null,
          approvers: null,
          description: null,
          wait_reason: null,
        },
        {
          key: 'main_mr_open',
          node_kind: 'cr_merge',
          step: 'open',
          stage: 'main',
          template_key: null,
          title: null,
          status: 'done',
          attempt_no: 1,
          started_at: '2026-12-20T09:00:10Z',
          finished_at: '2026-12-20T09:00:15Z',
          error: null,
          repo: null,
          conflict: null,
          approvers: null,
          description: null,
          wait_reason: null,
        },
        {
          key: 'main_mr_review',
          node_kind: 'cr_merge',
          step: 'review',
          stage: 'main',
          template_key: null,
          title: null,
          status: 'done',
          attempt_no: 1,
          started_at: '2026-12-20T09:00:15Z',
          finished_at: '2026-12-20T09:01:00Z',
          error: null,
          repo: null,
          conflict: null,
          approvers: null,
          description: null,
          wait_reason: null,
        },
        {
          key: 'main_mr_merge',
          node_kind: 'cr_merge',
          step: 'merge',
          stage: 'main',
          template_key: null,
          title: null,
          status: 'done',
          attempt_no: 1,
          started_at: '2026-12-20T09:01:00Z',
          finished_at: '2026-12-20T09:01:10Z',
          error: null,
          repo: null,
          conflict: null,
          approvers: null,
          description: null,
          wait_reason: null,
        },
      ],
      merge_requests: [
        {
          id: 'mr1',
          direction: 'to_main',
          repo: 'org/app',
          external_iid: 'WyJmaXgvMSIsIm1haW4iXQ==',
          web_url: 'https://git.example.com/org/app/-/merge_requests/12',
          source_branch: 'fix/m-1',
          target_branch: 'main',
          head_sha: 'abcdef1234567890',
          merge_sha: '1234567890abcdef',
          state: 'merged',
          reviewer_id: 'u1',
          merged_by: 'u1',
          comment: null,
          created_at: '2026-12-20T09:00:15Z',
        },
      ],
    }),
    {
      ticket: baseTicket({
        completion: {
          can: true,
          prod_live: false,
          delivered: true,
          stages: { test: false, production: false },
          releasing: false,
          platform_confirmed: null,
        },
      }),
      me: 'u1',
      accounts: [],
      connectors: [{ id: 'c1', name: '自建代码仓' }],
      members: [],
      tester: null,
      t,
    },
  );
  const serialized = JSON.stringify(vm);
  expect(serialized).not.toContain('WyJmaXgvMSIsIm1haW4iXQ==');
  expect(serialized).not.toContain('GitLab');
  expect(vm.trunk?.mr).toEqual({
    pair: 'fix/m-1 → main',
    url: 'https://git.example.com/org/app/-/merge_requests/12',
    openLabel: 'rel.mr.open_in:platform=自建代码仓',
  });
  expect(vm.trunk?.rail.merged).toBe(true);
});

it('只合回主分支、改了两个仓：逐仓显示各自的审核人和进度，四步跟着正在合的那个仓', () => {
  const units: [string, string, string[]][] = [
    ['org/lib', 'u1', ['done', 'done', 'done', 'done']],
    ['org/app', 'u2', ['done', 'done', 'waiting_human', 'pending']],
  ];
  const nodes = units.flatMap(([repo, reviewer, status]) =>
    ['trial', 'open', 'review', 'merge'].map((step, i) => ({
      key: `main_mr_${step}@${repo}`,
      node_kind: 'cr_merge',
      step,
      stage: 'main',
      template_key: 'main_merge',
      title: null,
      status: status[i],
      attempt_no: 1,
      started_at: null,
      finished_at: null,
      error: null,
      repo,
      conflict: null,
      approvers: step === 'review' ? { type: 'users', users: [reviewer] } : null,
      description: null,
      wait_reason: null,
    })),
  );
  const mr = (repo: string, state: string, reviewer: string | null) => ({
    id: repo,
    direction: 'to_main',
    repo,
    external_iid: null,
    web_url: `http://git.test/${repo}`,
    source_branch: 'fix/m-1',
    target_branch: 'main',
    head_sha: 'abcdef1234567890',
    merge_sha: null,
    state,
    reviewer_id: reviewer,
    merged_by: null,
    comment: null,
    created_at: '2026-12-20T09:00:00Z',
  });
  const vm = releaseVM(
    baseView({
      flow: { id: 'f1', round_no: 1, status: 'running' },
      nodes,
      merge_requests: [mr('org/lib', 'merged', 'u1'), mr('org/app', 'open', null)],
      people: { u1: '林某', u2: '赵某' },
    }),
    {
      ticket: baseTicket(),
      me: 'u1',
      accounts: [],
      connectors: [{ id: 'c1', name: '内网代码库' }],
      members: [],
      tester: null,
      t,
    },
  );
  expect(vm.trunk?.repos).toEqual([
    {
      name: 'lib',
      sub: 'rel.trunk.step_review_ok:who=林某',
      tag: { tone: 'green', text: 'rel.trunk.pill_merged' },
      url: 'http://git.test/org/lib',
    },
    {
      name: 'app',
      sub: 'rel.trunk.repo_reviewers:who=赵某',
      tag: { tone: 'orange', text: 'rel.review.wait' },
      url: 'http://git.test/org/app',
    },
  ]);
  // one repository in is not the end
  expect(vm.trunk?.rail.merged).toBe(false);
  expect(vm.trunk?.steps.map((s) => s.tone)).toEqual(['ok', 'ok', 'you', 'wait']);
  expect(vm.trunk?.steps[2]?.sub).toBe('rel.sub.waiting_review_branch:who=赵某');
});

const opts = (ticket: TicketDetail) => ({
  ticket,
  me: 'u1',
  accounts: [],
  members: [],
  tester: null,
  t,
});

it('有测试段、还缺测试分支和测试环境：发布按钮点不了，写明缺什么；设好了就不写', () => {
  const stages = { test: true, production: true };
  const can = { ...baseView().can, start_test: false };
  const side = (over: Record<string, unknown>) => {
    const s = releaseVM(baseView({ stages, ...over }), opts(baseTicket())).side;
    return s.kind === 'tester' ? s.start : null;
  };
  expect(side({ can, setup_gaps: ['no_test_branch', 'no_test_environment'] })).toMatchObject({
    enabled: false,
    missing:
      'rel.setup.missing:list=rel.setup.no_test_branchrel.setup.seprel.setup.no_test_environment',
  });
  expect(side({})).toMatchObject({ enabled: true, missing: null });
});

it('执行日志没有内容时按走到哪写：没开始、进行中、停下来了、已经完成', () => {
  const flow = (status: string) => ({ id: 'f1', round_no: 1, status });
  const empty = (over: Record<string, unknown>, ticket = baseTicket()) =>
    releaseVM(baseView(over), opts(ticket)).rail.logEmpty;
  expect(empty({})).toBe('rel.log.empty');
  expect(empty({ flow: flow('running') })).toBe('rel.log.empty_running');
  expect(empty({ flow: flow('cancelled') })).toBe('rel.log.empty_ended');
  expect(empty({ flow: flow('done') })).toBe('rel.log.empty_done');
  const merged = { code_review: true, retest: true, main_merged: true };
  expect(empty({ flow: flow('running'), prod_gates: merged })).toBe('rel.log.empty_done');
  // 有发正式的流程，合回主分支还不算完
  expect(
    empty({
      flow: flow('running'),
      prod_gates: merged,
      stages: { test: true, production: true },
    }),
  ).toBe('rel.log.empty_running');
});

it('审核时间不是今天的带上日期', () => {
  const at = new Date();
  at.setHours(9, 5, 0, 0);
  const meta = (days: number) => {
    const d = new Date(at);
    d.setDate(d.getDate() - days);
    const ticket = baseTicket();
    ticket.rounds[0]!.review!.at = d.toISOString();
    return releaseVM(baseView({ stages: { test: true, production: true } }), opts(ticket)).meta;
  };
  expect(meta(0)).toContain('at=09:05,');
  expect(meta(1)).toContain('at=wb.time.yesterday:hm=09:05,');
  expect(meta(9)).toMatch(/at=\d\d-\d\d 09:05,/);
});

it('复测通过以后只有一个按钮（SE1b）：说明合回主分支一起做，点过以后按正式这一段走', () => {
  const node = (key: string, stage: string, status: string) => ({ key, stage, status });
  const flow = (asked: string) =>
    releaseVM(
      baseView({
        flow: { id: 'f1', round_no: 1, status: 'running' },
        stages: { test: true, production: true },
        nodes: [
          node('test_mr_merge', 'test', 'done'),
          node('retest', 'retest', 'done'),
          node('prod_request', 'production', asked),
          node('main_mr_trial', 'main', 'pending'),
          node('prod_build', 'production', 'pending'),
        ],
        can: { ...baseView().can, start_test: false, release_prod: asked === 'waiting_human' },
      }),
      { ...opts(baseTicket()), stage: 'production' },
    );
  const before = flow('waiting_human');
  expect(before.pill).toEqual({ tone: 'orange', text: 'rel.pill.release_you' });
  expect(before.rail.mainRequest).toBeUndefined();
  expect(before.rail.gates.find((g) => g.main)).toMatchObject({
    label: 'rel.gate.main_with_prod',
    ok: false,
  });
  // nobody is asked to review the merge before the click, so no step says it waits for one
  expect(before.steps[0]!.sub).toBe('rel.sub.with_prod');
  expect(JSON.stringify(before.table)).toContain('rel.what.mr_with_prod');
  expect(flow('done').rail.gates.find((g) => g.main)!.label).toBe('rel.gate.main_merged');
});

const pluginNode = (over: object) => ({
  key: 'notify',
  node_kind: 'plugin_step',
  step: null,
  stage: 'main',
  template_key: null,
  title: '通知客户',
  status: 'running',
  attempt_no: 1,
  started_at: '2026-12-20T09:00:00Z',
  finished_at: null,
  error: null,
  repo: null,
  conflict: null,
  description: null,
  wait_reason: null,
  asks: null,
  ...over,
});
const vmOf = (view: Record<string, unknown>) =>
  releaseVM(baseView(view), {
    ticket: baseTicket(),
    me: 'u1',
    accounts: [],
    connectors: [{ id: 'c1', name: '内网代码库' }],
    members: [],
    tester: null,
    t,
  });

it('插件那一步在等人点确认卡（AL6b）：写清等谁、点什么，没有按钮', () => {
  const vm = vmOf({
    flow: { id: 'f1', round_no: 1, status: 'running' },
    people: { u1: '林某', u2: '王敏' },
    nodes: [pluginNode({ asks: { plugin: '客户回访', title: '约回访', user_ids: ['u2'] } })],
  });
  expect(vm.waitBanner).toMatchObject({
    title: 'release.plugin.asks:who=王敏',
    body: 'release.plugin.asks_sub:plugin=客户回访,title=约回访',
    retry: null,
    asks: true,
  });
  for (const pill of [vm.pill, vm.trunk!.pill])
    expect(pill).toEqual({ tone: 'orange', text: 'release.plugin.asks_pill' });
});

it('发布失败：能重试的才有按钮，不能的写去找谁；插件那一步和普通的一步一个样（AL6b）', () => {
  const failed = (node: object, retry: string | null) =>
    vmOf({
      flow: { id: 'f1', round_no: 1, status: 'running' },
      nodes: [node],
      can: { ...baseView().can, retry },
    });
  const plugin = pluginNode({ status: 'failed', error: 'plugin_unsure:客户回访' });
  expect(failed(plugin, 'notify').waitBanner).toMatchObject({ retry: 'notify' });
  const merge = pluginNode({
    key: 'main_mr_merge',
    node_kind: 'cr_merge',
    step: 'merge',
    status: 'failed',
  });
  for (const node of [plugin, merge]) {
    const { waitBanner, trunk } = failed(node, null);
    expect(trunk!.pill.tone).toBe('red');
    for (const said of [waitBanner!.title, trunk!.pill.text]) expect(said).not.toMatch(/step=$/);
    expect(waitBanner).toMatchObject({ retry: null });
    expect(waitBanner!.body).toContain('rel.retry.no_right');
  }
  // who may retry it sees its button, and nothing in the way
  expect(failed(merge, 'main_mr_merge').waitBanner).toBeNull();
});
