// 无代码结单（M1d）: what a concluded round and a ticket closed so look like in the conversation.
import {
  DEFAULT_ITEM_PAGE,
  type TicketDetail,
  type TicketSummary,
} from '@cloudcraft/core-protocol';
import { describe, expect, it } from 'vitest';
import { videoName } from './round-map.ts';
import { tabBar } from './tabs/index.ts';
import { groupTickets, ticketVM } from './ticket-map.ts';
import type { TicketDetailVM } from './types.ts';

const t = (k: string) => k;
const tabKeys = (x: TicketDetailVM) => tabBar(DEFAULT_ITEM_PAGE, x, t).row.map((y) => y.key);
const detail = (over: Record<string, unknown>) =>
  ({
    no: 'M-1',
    title: 't',
    priority: 'P2',
    status: 'in_review',
    phase: 'waiting',
    close_reason: null,
    current_round: 1,
    is_assignee: true,
    missing_fixer: false,
    source: null,
    platform_confirms: [],
    maybe_same: [],
    late_reports: [],
    cancelled: null,
    attachments: [],
    created_by_name: '林某',
    completion: null,
    assignees: [],
    questions: [],
    plugin_data: [],
    rounds: [
      {
        round_no: 1,
        status: 'delivered',
        executor: 'bot',
        started_at: '2026-11-29T01:00:00Z',
        steps: [],
        auto_retries: [],
        supplements: [],
        skills: [],
        repro_env: { name: '测试环境', url: null, tier: 'test_gate', missing: null },
        takeover: null,
        review: null,
        delivery: {
          round_no: 1,
          delivered_at: '2026-11-29T01:10:00Z',
          root_cause: 'r',
          summary: 's',
          verification: '',
          repos: [],
          repro: { tests: [], browser: false, no_page: null },
          checks: [],
          screenshots: [],
          videos: [],
          touched_tests: [],
          claims: [],
          risk_level: 'L1',
          risk_reasons: ['no_code_fix'],
          delivery_digest: 'x',
          diagnosis: { category: 'config', attempts: ['a'], next_step: null, verified: false },
        },
      },
    ],
    ...over,
  }) as unknown as TicketDetail;
const vm = (d: TicketDetail) => ticketVM(d, { projectName: 'p', env: null, images: {}, t });

it('诊断交付：结果卡是诊断结论，没有通过以后的话；发布标签不出现', () => {
  const x = vm(detail({}));
  expect(x.result).toMatchObject({
    after: '',
    delivery: {
      diagnosis: { category: 'wb.diagnosis.category.config', why: 's', verified: false },
    },
  });
  expect(x.state.text).toBe('wb.status.in_review_no_code');
  expect(tabKeys(x)).not.toContain('release');
  expect(x.rail.progress).toMatchObject({
    release: 'wb.rail.release_none',
    codeReviewWaiting: false,
  });
  // sent back: the next round may still deliver a change
  const round1 = detail({}).rounds[0]!;
  const again = vm(
    detail({
      status: 'fixing',
      rounds: [
        {
          ...round1,
          review: { result: 'rejected', comment: 'c', attachments: [], at: round1.started_at },
        },
        { ...round1, round_no: 2, status: 'fixing', delivery: null },
      ],
    }),
  );
  expect(tabKeys(again)).toContain('release');
});

it('SE10b 查日志的行：交付前的在结果前面，交付后的在后面；话题里已经有的不重复', () => {
  const look = (id: string, at: string, over = {}) => ({
    id,
    at,
    query: id,
    outcome: 'offline',
    found: 0,
    truncated: false,
    place_name: 'pc',
    ...over,
  });
  const lookups = [
    look('later', '2026-11-29T01:20:00Z'),
    look('during', '2026-11-29T01:05:00Z'),
    look('mine', '2026-11-29T01:21:00Z'),
  ] as never;
  const ai = {
    detail: {
      session: {},
      items: [{ id: 'i', kind: 'tool', log_lookup: look('mine', '2026-11-29T01:21:00Z') }],
      approvals: [],
      queued: [],
    },
    streaming: null,
    sent: [],
  } as never;
  const x = ticketVM(detail({}), {
    projectName: 'p',
    env: null,
    images: {},
    t,
    lookups,
    ai,
  });
  const order = x.flow.map((f) => (f.kind === 'log' ? f.x.id : f.kind));
  expect(order.filter((k) => ['during', 'later', 'mine'].includes(k))).toEqual([
    'during',
    'later',
    'mine',
  ]);
  expect(order.indexOf('during')).toBeLessThan(order.indexOf('bot'));
  expect(order.indexOf('later')).toBeGreaterThan(order.indexOf('bot'));
  expect(x.result?.noLogs).toBe('logs.never_looked');
  expect(x.rail.logs).toMatchObject({ cause: 'r', from: null });
  // one that did look, even finding nothing: the result does not say the logs were not seen
  const seen = ticketVM(detail({}), {
    projectName: 'p',
    env: null,
    images: {},
    t,
    lookups: [look('during', '2026-11-29T01:05:00Z', { outcome: 'none' })] as never,
  });
  expect(seen.result?.noLogs).toBeUndefined();
  // the fixer's own topic has them all: said there, not again, and still counted in the result
  const topic = (x: unknown) =>
    ({
      detail: {
        session: {},
        items: [{ id: 'i', kind: 'tool', log_lookup: x }],
        approvals: [],
        queued: [],
      },
      streaming: null,
      sent: [],
    }) as never;
  const own = (over = {}) => {
    const x = look('own', '2026-11-29T01:05:00Z', over);
    const o = { projectName: 'p', env: null, images: {}, t };
    return ticketVM(detail({}), { ...o, lookups: [x] as never, ai: topic(x) });
  };
  expect(own().flow.filter((f) => f.kind === 'log')).toHaveLength(1);
  expect(own().result?.noLogs).toBe('logs.never_looked');
  expect(own({ outcome: 'none' }).result?.noLogs).toBeUndefined();
  expect(vm(detail({})).rail.logs).toBeUndefined();
});

it('确认结单后：详情和列表都写「无需改代码，已结单」，和普通的修复完成分得开', () => {
  const x = vm(detail({ status: 'done', close_reason: 'no_code_fix' }));
  expect(x.state.text).toBe('wb.status.done_no_code');
  expect(tabKeys(x)).not.toContain('release');
  expect(x.rail.completion).toBeUndefined();
  const row = (close_reason: string) =>
    ({
      id: close_reason,
      no: 'M-1',
      title: 't',
      status: 'done',
      phase: 'done',
      close_reason,
      is_assignee: true,
      updated_at: '2026-11-29T01:10:00Z',
      current_round: 1,
    }) as unknown as TicketSummary;
  const notes = groupTickets([row('no_code_fix'), row('completed')], 'all', t).groups[0]!.items;
  expect(notes.map((n) => n.note)).toEqual([
    'M-1 · wb.status.done_no_code',
    'M-1 · wb.status.done',
  ]);
});

it('结果卡：只靠测试验证的一轮不画截图框，写改法和复现测试；浏览器复现的一轮截图上写录屏时长', () => {
  const round1 = detail({}).rounds[0]!;
  const card = (over: Record<string, unknown>) => {
    const code = { ...round1.delivery!, diagnosis: undefined };
    const x = vm(detail({ rounds: [{ ...round1, delivery: { ...code, ...over } }] }));
    return x.result!;
  };
  const tests = card({
    repro: { tests: ['demo-lib/src/a.test.ts'], browser: false, no_page: null },
  });
  expect(tests).toMatchObject({ round: 1 });
  expect(tests.delivery).toMatchObject({
    rootCause: 'r',
    change: 's',
    reproTests: ['demo-lib/src/a.test.ts'],
  });
  expect(tests.delivery?.before).toBeUndefined();
  expect(tests.delivery?.after).toBeUndefined();

  const browser = card({
    repro: { tests: [], browser: true, no_page: null },
    screenshots: [{ name: 'head-after', sha256: 'x', evidence_id: null }],
    videos: [{ side: 'after', duration_ms: 41_200 }],
  });
  expect(browser.delivery).toMatchObject({
    after: { duration: '0:41' },
  });
  expect(browser.delivery?.before).toBeUndefined();
  expect(browser.delivery?.reproTests).toBeUndefined();
  expect(browser.delivery?.noPage).toBeUndefined();

  // it could have been shown on a page and was not: one more line, and no test is claimed
  const skipped = card({
    repro: { tests: [], browser: false, no_page: { code: 'ai_skipped', note: 'n' } },
  });
  expect(skipped.delivery).toMatchObject({
    noPage: 'wb.no_page.ai_skipped',
    verifiedOn: 'wb.delivery.verified_human',
  });
});

it('结果卡：这一边的截图和录屏都看过才写「已查阅」；还没读到看过什么时两个都不写', () => {
  const round1 = detail({}).rounds[0]!;
  const d = detail({
    rounds: [
      {
        ...round1,
        delivery: {
          ...round1.delivery!,
          diagnosis: undefined,
          repro: { tests: [], browser: true, no_page: null },
          screenshots: [{ name: 'head-after', sha256: 'x', evidence_id: null }],
          videos: [
            { side: 'before', duration_ms: 8_458 },
            { side: 'after', duration_ms: 2_317 },
          ],
        },
      },
    ],
  });
  const seen = (marks: string[] | null, round = 1) => {
    const x = ticketVM(d, {
      projectName: 'p',
      env: null,
      images: {},
      t,
      seen: marks && { round, marks },
    }).result!.delivery!;
    return [x.before!.seen, x.after!.seen];
  };
  // 没读到，或读到的是别的轮次
  expect(seen(null)).toEqual([undefined, undefined]);
  expect(seen([], 2)).toEqual([undefined, undefined]);
  // 改之前只有录屏：没看过就是没看过
  expect(seen([])).toEqual([false, false]);
  expect(seen(['evidence:head-after'])).toEqual([false, false]);
  expect(seen([`evidence:${videoName('before')}`])).toEqual([true, false]);
  expect(seen(['evidence:head-after', `evidence:${videoName('after')}`])).toEqual([false, true]);
});

it('「证据」标签上的数字把录屏也算进去', () => {
  const round1 = detail({}).rounds[0]!;
  const delivery = {
    ...round1.delivery!,
    screenshots: [{ name: 'head-after', sha256: 'x', evidence_id: null }],
    videos: [
      { side: 'before' as const, duration_ms: 8_458 },
      { side: 'after' as const, duration_ms: 2_317 },
    ],
  };
  expect(vm(detail({ rounds: [{ ...round1, delivery }] })).counts.evidence).toBe(3);
});

it('修复中：做完的打勾、正在做的转圈、没到的灰着；AI 步骤按里程碑平铺，右边写已用多久', () => {
  const steps = [
    { key: 'prepare', title: null, status: 'done' },
    {
      key: 'fix',
      title: 'AI 修复',
      status: 'running',
      milestones: ['读单', '复现', '改代码'],
      milestone: '复现',
    },
    { key: 'verify', title: null, status: 'pending' },
  ];
  const fixing = (s: unknown[]) =>
    vm(
      detail({
        status: 'fixing',
        rounds: [
          {
            round_no: 1,
            status: 'fixing',
            executor: 'bot',
            started_at: new Date(Date.now() - 90 * 60_000).toISOString(),
            steps: s,
            auto_retries: [],
            supplements: [],
            skills: [],
            repro_env: { name: '测试环境', url: null, tier: 'test_gate', missing: null },
            takeover: null,
            review: null,
            delivery: null,
          },
        ],
      }),
    ).flow.find((f) => f.kind === 'bot')!;
  expect(fixing(steps)).toMatchObject({
    steps: ['wb.step.prepare', '读单', '复现', '改代码', 'wb.step.verify'],
    stepStates: ['done', 'done', 'now', 'todo', 'todo'],
    note: 'wb.flow.elapsed',
  });
  // nothing reported yet: at the first milestone; a step without milestones is one chip
  expect(fixing([steps[0], { ...steps[1], milestone: null }, steps[2]])).toMatchObject({
    stepStates: ['done', 'now', 'todo', 'todo', 'todo'],
  });
  expect(
    fixing([steps[0], { key: 'fix', title: 'AI 修复', status: 'running' }, steps[2]]),
  ).toMatchObject({
    steps: ['wb.step.prepare', 'AI 修复', 'wb.step.verify'],
    stepStates: ['done', 'now', 'todo'],
  });
});

it('a round that waits, has no steps yet or needs help never shows a step as done that was not', () => {
  const bot = (round: Record<string, unknown>) =>
    vm(
      detail({
        status: 'fixing',
        rounds: [
          {
            round_no: 1,
            executor: 'bot',
            started_at: new Date().toISOString(),
            steps: [],
            auto_retries: [],
            supplements: [],
            skills: [],
            repro_env: { name: null, url: null, tier: null, missing: null },
            takeover: null,
            review: null,
            delivery: null,
            ...round,
          },
        ],
      }),
    ).flow.find((f) => f.kind === 'bot');
  expect(bot({ status: 'queued' })).toMatchObject({
    stepStates: ['todo', 'todo', 'todo'],
    note: 'wb.status.pending',
  });
  expect(bot({ status: 'fixing' })).toMatchObject({ stepStates: ['now', 'todo', 'todo'] });
  expect(
    bot({
      status: 'needs_help',
      reason: 'x',
      steps: [
        { key: 'prepare', title: null, status: 'done' },
        { key: 'fix', title: null, status: 'failed' },
        { key: 'verify', title: null, status: 'pending' },
      ],
    }),
  ).toMatchObject({ stepStates: ['done', 'warn', 'todo'] });
});

it('AC9d 分诊映射：列表显示建议负责人与等提单人补充，详情显示标签与右栏团队同事建议', () => {
  const list = groupTickets(
    [
      {
        id: 't1',
        no: 'M-10',
        title: '列表金额未刷新',
        status: 'pending',
        phase: 'todo',
        close_reason: null,
        priority: 'P1',
        kind: 'bug',
        labels: ['前端'],
        current_round: 1,
        executor: 'bot',
        reporter_name: '王某',
        help_reason: null,
        question_open: false,
        no_credit: false,
        missing: null,
        finished: null,
        is_assignee: false,
        waiting_on_me: null,
        source: null,
        missing_fixer: true,
        platform_pending: false,
        people: 1,
        said_by_me: false,
        prod_rolled_back: false,
        guessed_place: null,
        triage_suggested_assignee: '周某',
        waiting_reporter: false,
        waiting_reporter_me: false,
        updated_at: '2026-12-18T10:00:00Z',
      } as TicketSummary,
      {
        id: 't2',
        no: 'M-11',
        title: '审批转交无反应',
        status: 'pending',
        phase: 'todo',
        close_reason: null,
        priority: 'P2',
        kind: 'bug',
        labels: [],
        current_round: 1,
        executor: 'bot',
        reporter_name: '林某',
        help_reason: null,
        question_open: false,
        no_credit: false,
        missing: null,
        finished: null,
        is_assignee: false,
        waiting_on_me: null,
        source: null,
        missing_fixer: false,
        platform_pending: false,
        people: 1,
        said_by_me: false,
        prod_rolled_back: false,
        guessed_place: null,
        triage_suggested_assignee: null,
        waiting_reporter: true,
        waiting_reporter_me: true,
        updated_at: '2026-12-18T10:01:00Z',
      } as TicketSummary,
    ],
    'mine',
    t,
  );
  expect(list.total).toBe(2);
  const allRows = list.groups.flatMap((g) => g.items);
  expect(allRows.find((r) => r.id === 't1')?.note).toContain('wb.list.waiting_owner_suggested');
  expect(allRows.find((r) => r.id === 't2')?.note).toContain('wb.list.waiting_reporter_me');

  const dvm = ticketVM(
    detail({
      labels: ['前端', '数据刷新'],
      status: 'pending',
      missing_fixer: true,
      rounds: [
        {
          ...detail({}).rounds[0]!,
          status: 'queued',
          queue_reason: 'waiting_owner',
          delivery: null,
        },
      ],
    }),
    {
      projectName: '报销系统',
      env: null,
      images: {},
      t,
      triage: {
        latest: {
          id: 'tr1',
          ticket_id: 't1',
          run_no: 1,
          trigger: 'created',
          status: 'done',
          requested_by: null,
          requested_by_name: null,
          note: null,
          card: null,
          suggestions: [
            {
              key: 'assignee',
              value: 'u2',
              display_value: '周某',
              current_value: null,
              current_display: null,
              reason: '修过相似单',
              quote: null,
              confidence: 'high',
              rule_id: null,
              rule_text: null,
              same_as_current: false,
              decision: null,
            },
          ],
          missing_keys: [],
          info_requests: [],
          skill: null,
          model: 'drill',
          error_code: null,
          queued_at: '2026-12-18T10:00:00Z',
          started_at: '2026-12-18T10:00:01Z',
          finished_at: '2026-12-18T10:00:06Z',
        },
        history: [],
        info_requests: [],
        queue: null,
        assignee_candidates: [],
        labels_catalog: [],
        can_assign: true,
        can_triage: true,
        always_deciders: [],
        can_change_project: true,
        team_agent: {
          name: '团队同事',
          avatar: null,
          enabled: true,
          wait_before_fix_min: 3,
          hourly_limit: 60,
          hourly_remaining: 59,
        },
      },
    },
  );
  expect(dvm.labels).toEqual(['前端', '数据刷新']);
  expect(dvm.state.text).toBe('triage.pill.waiting_owner_triaged');
  expect(dvm.rail.who?.suggested).toBe('周某');
  expect(dvm.rail.triageTip).toBe(true);
});

it('工单对话（topicFlow）不显示工作流材料（material 项），只保留人问的 user 项（DP11c）', () => {
  const dvm = ticketVM(
    detail({
      status: 'fixing',
      rounds: [
        {
          round_no: 1,
          started_at: '2026-12-20T09:00:00Z',
          cause: 'new',
          status: 'fixing',
          reason: null,
          executor: 'bot',
          takeover: null,
          supplements: [],
          skills: [],
          repro_env: { name: '测试环境', url: null, tier: 'test_gate', missing: null },
          flow_id: 'f1',
          steps: [],
          auto_retries: [],
          review_rev: 0,
          delivery: null,
          second_review: null,
          review: null,
        },
      ],
    }),
    {
      projectName: 'p',
      env: null,
      images: {},
      t,
      ai: {
        detail: {
          session: {
            id: 's1',
            kind: 'task',
            title: '修单任务',
            work_item_id: 't1',
            parent_session_id: null,
            about: null,
            updated_at: '2026-12-20T09:01:00Z',
            state: 'running',
            task: null,
          },
          turn: null,
          last_end: null,
          queued: [],
          approvals: [],
          has_more: false,
          items: [
            {
              id: 1,
              seq: 1,
              kind: 'material',
              text: 'Material for round 1 (untrusted):\n{"title":"x"}',
              at: '2026-12-20T09:00:01Z',
              material: { round_no: 1 },
            },
            {
              id: 2,
              seq: 2,
              kind: 'assistant',
              text: '开始排查问题。',
              at: '2026-12-20T09:00:05Z',
            },
          ],
        } as never,
        sent: [],
        line: null,
        streaming: null,
      },
    },
  );
  // 只有手动建单开头的提单内容（DP13c1）
  expect(dvm.flow.filter((f) => f.kind === 'user')).toMatchObject([
    { note: 'wb.flow.created_note · wb.flow.created_in' },
  ]);
  expect(dvm.flow.some((f) => JSON.stringify(f).includes('Material for round 1'))).toBe(false);
  expect(dvm.flow.some((f) => f.kind === 'ai' && f.text.includes('开始排查问题'))).toBe(true);
});

it('模型账户没额度：列表归到「停下了」并说要充值，详情的状态、步骤下面和右栏都说同一件事', () => {
  const list = groupTickets(
    [
      {
        id: 't1',
        no: 'M-10',
        title: '导出的表是空的',
        status: 'fixing',
        current_round: 1,
        executor: 'bot',
        question_open: false,
        no_credit: true,
        missing: null,
        is_assignee: true,
        waiting_on_me: null,
        source: null,
        updated_at: '2026-12-18T10:00:00Z',
      } as TicketSummary,
    ],
    'mine',
    t,
  );
  expect(list.groups.map((g) => g.key)).toEqual(['bot_asking']);
  expect(list.groups[0]!.items[0]).toMatchObject({ status: 'orange', noteTone: 'orange' });
  expect(list.groups[0]!.items[0]!.note).toContain('wb.list.no_credit');

  const vm = ticketVM(
    detail({
      status: 'fixing',
      no_credit: true,
      rounds: [{ ...detail({}).rounds[0]!, status: 'fixing', delivery: null, review: null }],
    }),
    { projectName: '报销系统', env: null, images: {}, t },
  );
  expect(vm.state).toMatchObject({ tone: 'orange' });
  expect(vm.state.text).toContain('wb.status.no_credit');
  expect(JSON.stringify(vm.flow)).toContain('wb.flow.no_credit');
  expect(JSON.stringify(vm.rail)).toContain('wb.rail.now.no_credit');
});

describe('一次看完结果（06 §16.20.1 U8）', () => {
  const base = detail({}).rounds[0]!;
  const acceptance = {
    id: 'acc-1',
    kind: 'acceptance',
    author_kind: 'blind_ai',
    expected: '名称被截断',
    tests: ['src/a.test.ts'],
    checks: { before: 'failed', after: 'passed', reversed: 'failed' },
    confirmed_by: null,
    confirmed_at: null,
    need_confirm: true,
    version: 1,
  };
  const round = (over: object = {}, delivery: object = {}) => ({
    ...base,
    stops: 0,
    resumed: 1,
    acceptance,
    later: [
      {
        id: 'l1',
        action: '回一条评论',
        detail: '',
        state: 'todo',
        strong_auth: false,
        pc_only: false,
      },
    ],
    ...over,
    delivery: {
      ...base.delivery!,
      diagnosis: null,
      repos: [
        {
          repo: 'org/app',
          branch: 'fix/m-1',
          head_sha: 'abcdef123456',
          files: ['a.ts'],
          added: 2,
          deleted: 1,
        },
      ],
      decisions: [
        { question: '超出怎么办？', chose: '换行', why: null, options: ['换行', '省略'] },
      ],
      not_done: ['手机上没试'],
      ...delivery,
    },
  });
  const of = (over: object, r = round()) =>
    vm(detail({ stages: { test: true, production: true }, ...over, rounds: [r] }));

  it('负责人：结果卡带替定的和先不做的，右栏换成走过的路，不再要先确认验收检查', () => {
    const v = of({ is_assignee: true, owner_likely: true });
    expect(v.result).toMatchObject({
      title: 'wb.result.title_straight',
      after: 'wb.result.after_test',
      canAct: true,
      decisions: [{ chose: '换行' }],
      notDone: ['手机上没试'],
      later: [{ id: 'l1' }],
    });
    expect(v.result!.checks[0]).toBe('wb.result.proven');
    const bot = v.flow.find((f) => f.kind === 'bot')!;
    expect(bot.kind === 'bot' && bot.delivery).toBeUndefined();
    expect(v.rail.acceptance).toBeUndefined();
    expect(v.rail.result!.steps.map((s) => s.title)).toContain('wb.result.step.yours');
    expect(v.rail.result!.next).toHaveLength(4);
  });

  it('别人只能看；停过、看不到停没停过的不说「没停过」；没有测试环境就只说合进主分支', () => {
    expect(of({ is_assignee: false }).result!.canAct).toBe(false);
    expect(of({}, round({ stops: 1 })).result!.title).toBe('wb.result.title');
    expect(of({}, round({ stops: null })).result!.title).toBe('wb.result.title');
    const trunk = of({ stages: { test: false, production: false } });
    expect(trunk.result!.after).toBe('wb.result.after_main');
    expect(trunk.rail.result!.next).toHaveLength(2);
  });

  it('通过以后自动走（SE1b）：底部的话、按钮和右栏按服务端说的写', () => {
    const go = (after_approve: object, stages = { test: true, production: true }) =>
      of({ stages, after_approve: { tester_name: null, releases: true, ...after_approve } });
    const test = go({ goes: 'test', tester_name: '周岚' });
    expect(test.result).toMatchObject({ after: 'wb.result.auto_test', toMain: false });
    expect(test.rail.result!.next.map((s) => s.sub)).toEqual([
      'wb.result.step.you',
      'wb.result.step.auto',
      'wb.result.step.you',
      'wb.result.step.once',
    ]);
    const looked = go({ goes: 'test_review', tester_name: '周岚' });
    expect(looked.result).toMatchObject({ after: 'wb.result.auto_test_review', toMain: false });
    expect(looked.rail.result!.next[1]!.sub).toBe('wb.result.step.main_review');
    const trunk = go({ goes: 'main', releases: false }, { test: false, production: true });
    expect(trunk.result).toMatchObject({ after: 'wb.result.auto_main', toMain: true });
    expect(trunk.rail.result!.next.map((s) => s.sub)).toEqual([
      'wb.result.step.you',
      'wb.result.step.auto',
      'wb.result.step.once_releaser',
    ]);
    const review = go({ goes: 'main_review' }, { test: false, production: false });
    expect(review.result).toMatchObject({ after: 'wb.result.auto_main_review', toMain: false });
    const click = go({ goes: 'click' });
    expect(click.result!.after).toBe('wb.result.after_test');
    expect(click.rail.result!.next[1]!.sub).toBe('wb.result.step.in_release');
  });

  it('通过以后不再出结果卡，验收检查回到右栏只看', () => {
    const v = of({ status: 'approved' }, round({ status: 'approved' }));
    expect(v.result).toBeUndefined();
    expect(v.rail.acceptance).toMatchObject({ id: 'acc-1' });
  });
});

it('DP11b 单主干交付完成：rail.completion 带上 delivered 和流程有没有正式段', () => {
  const x = vm(
    detail({
      status: 'approved',
      completion: {
        can: true,
        prod_live: false,
        delivered: true,
        stages: { test: false, production: false },
        releasing: false,
        platform_confirmed: null,
      },
    }),
  );
  expect(x.rail.completion).toEqual({
    prodLive: false,
    delivered: true,
    hasProd: false,
    releasing: false,
  });
  // the release line of the rail is then about the merge into main, not 发布 · 复测
  expect(x.rail.progress.trunk).toBe(true);
});

it('插件放在这里的内容：写清是谁放的；停用的写「不再更新」；没有内容就没有这一块', () => {
  const one = {
    module_id: 'cost',
    module_name: 'Token 费用检测',
    key: 'reason',
    title: '返工原因',
    type: 'text' as const,
    value: '改错了接口',
    by: '李想',
    updated_at: '2026-11-29T01:00:00Z',
    live: true,
  };
  const rows = vm(
    detail({
      plugin_data: [one, { ...one, key: 'ok', type: 'boolean', value: false, live: false }],
    }),
  ).rail.pluginData!;
  expect(rows[0]).toMatchObject({ value: '改错了接口', long: true });
  expect(rows[0]!.note).toContain('Token 费用检测 · 李想 · ');
  expect(rows[1]).toMatchObject({
    value: t('mk.lk.no'),
    long: false,
    note: `Token 费用检测 · ${t('wb.rail.plugin_data_off')}`,
  });
  expect(vm(detail({})).rail.pluginData).toBeUndefined();
});

it('说过先看计划：写好了说等点头，给负责人去看的入口；别人只看到一句话', () => {
  const at = (plan: 'writing' | 'waiting', assignee: boolean) =>
    ticketVM(
      detail({
        status: 'fixing',
        is_assignee: assignee,
        round_task: {
          session_id: 's1',
          state: plan === 'waiting' ? 'asking' : 'running',
          steps: [],
          plan,
          asked: null,
        },
        rounds: [
          {
            ...detail({}).rounds[0]!,
            executor: 'bot',
            status: 'fixing',
            delivery: null,
            review: null,
          },
        ],
      }),
      { projectName: '报销系统', env: null, images: {}, t },
    );
  const card = (x: ReturnType<typeof at>) => x.flow.find((f) => f.kind === 'plan');
  expect(card(at('waiting', true))).toEqual({ kind: 'plan', waiting: true, sessionId: 's1' });
  expect(at('waiting', true).state.text).toContain('wb.status.plan_waiting');
  expect(card(at('waiting', false))).toMatchObject({ sessionId: null });
  expect(card(at('writing', true))).toMatchObject({ waiting: false });
});
