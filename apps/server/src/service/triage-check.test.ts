// submit_triage 专用校验的单元测试（docs/06 §16.18.5、§16.18.6、§16.18.14）：
// 覆盖每一条校验规则：project/kind/severity/assignee/labels/quote/rule_id/source/similar/missing/
// same_as_current/lockedKeys 以及模型自交 card 不一致时回退系统拼卡。
import type { UiCalls } from '@cloudcraft/ui-spec';
import { describe, expect, it } from 'vitest';
import {
  checkTriageSubmission,
  extractFoundSimilarTickets,
  extractSuggestedAssignees,
  type TriageCheckContext,
} from './triage-check.ts';

const PROJ_A = '11111111-1111-4111-8111-111111111111';
const PROJ_B = '22222222-2222-4222-8222-222222222222';
const USER_1 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const USER_2 = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const TICKET_OLD = '33333333-3333-4333-8333-333333333333';
const RULE_1 = '44444444-4444-4444-8444-444444444444';

function baseCalls(): UiCalls {
  return new Map([
    [
      'call_read',
      {
        tool: 'read_ticket',
        ok: true,
        text: '<material>{"title":"导出金额错误"}</material>\n[call id: call_read]',
      },
    ],
    [
      'call_sim',
      {
        tool: 'find_similar_tickets',
        ok: true,
        text: `<material>${JSON.stringify({
          tickets: [{ ticket_id: TICKET_OLD, ticket_no: 'M-9', title: '导出金额精度丢失' }],
        })}</material>\n[call id: call_sim]`,
      },
    ],
    [
      'call_ass',
      {
        tool: 'suggest_assignees',
        ok: true,
        text: `${JSON.stringify({
          project_id: PROJ_A,
          already_assigned: false,
          candidates: [
            { user_id: USER_1, name: '周某', reason_code: 'similar_ticket', open_tickets: 1 },
          ],
        })}\n[call id: call_ass]`,
      },
    ],
    ['call_fail', { tool: 'read_ticket', ok: false, text: 'failed' }],
    ['call_self', { tool: 'submit_triage', ok: true, text: 'self' }],
  ]);
}

function makeCtx(over: Partial<TriageCheckContext> = {}): TriageCheckContext {
  const calls = over.calls ?? baseCalls();
  return {
    calls,
    activeProjects: new Map([
      [PROJ_A, '财务系统'],
      [PROJ_B, '报表系统'],
    ]),
    configuredLabels: ['前端', '后端', '权限', '性能'],
    enabledAskKeys: new Set(['repro_steps', 'account', 'environment']),
    activeRuleIds: new Set([RULE_1]),
    ticketHasAssignee: false,
    currentValues: {
      project: PROJ_A,
      kind: 'bug',
      severity: 'P2',
      assignee: null,
      labels: [],
    },
    currentDisplay: {
      project: '财务系统',
      kind: 'Bug',
      severity: 'P2',
      assignee: null,
      labels: [],
    },
    lockedKeys: new Set(),
    rawTicketText: '导出金额错误\n点击导出后总金额少了小数点后两位，且涉及账单结算。',
    suggestedAssignees: extractSuggestedAssignees(calls),
    foundSimilarTickets: extractFoundSimilarTickets(calls),
    fieldLabels: {
      project: '项目',
      kind: '类型',
      severity: '严重程度',
      assignee: '负责人',
      labels: '标签',
    },
    kinds: new Map([
      ['bug', 'Bug'],
      ['requirement', '需求'],
    ]),
    similarTitle: '可能重复的单',
    cardTitle: '分诊',
    ...over,
  };
}

describe('triage-check 专用校验', () => {
  it('合格提交通过：自动拼标准分诊卡、清洗不认识的标签/quote/rule_id/similar、标记 same_as_current', () => {
    const ctx = makeCtx();
    const res = checkTriageSubmission(
      {
        summary: '账单导出 <b>金额</b> 精度丢失，建议提级并交给周某。',
        fields: [
          {
            key: 'project',
            value: PROJ_A,
            reason: '与当前项目一致',
            confidence: 'high',
            source: 'call_read',
          },
          {
            key: 'severity',
            value: 'P1',
            reason: '涉及账单金额计算错误',
            quote: '涉及账单结算',
            confidence: 'high',
            rule_id: RULE_1,
            source: 'call_read',
          },
          {
            key: 'assignee',
            value: USER_1,
            reason: '曾修复过同类金额精度问题',
            quote: '这句话原单里根本没有',
            confidence: 'medium',
            rule_id: 'not-an-active-rule',
            source: 'call_ass',
          },
          {
            key: 'labels',
            value: ['前端', '未知标签', '后端', '权限', '性能'],
            reason: '涉及前后端及权限',
            confidence: 'medium',
            source: 'call_read',
          },
        ],
        similar: [
          { ticket_id: TICKET_OLD, note: '同为金额精度问题', source: 'call_sim' },
          {
            ticket_id: '99999999-9999-4999-8999-999999999999',
            note: '模型编的单',
            source: 'call_sim',
          },
        ],
        missing: ['environment', 'account'],
      },
      ctx,
    );
    if (!res.ok) throw new Error(res.errors.join('\n'));
    expect(res.summary).toBe('账单导出 金额 精度丢失，建议提级并交给周某。');
    // project 与现值一致 → same_as_current=true
    expect(res.suggestions.find((s) => s.key === 'project')).toMatchObject({
      value: PROJ_A,
      same_as_current: true,
    });
    // severity 保留合法 quote 和生效 rule_id
    expect(res.suggestions.find((s) => s.key === 'severity')).toMatchObject({
      value: 'P1',
      quote: '涉及账单结算',
      rule_id: RULE_1,
      same_as_current: false,
    });
    // assignee 去掉编造的 quote 和非生效 rule_id，但不拒收
    const ass = res.suggestions.find((s) => s.key === 'assignee')!;
    expect(ass.value).toBe(USER_1);
    expect(ass.quote).toBeUndefined();
    expect(ass.rule_id).toBeUndefined();
    // labels 去掉未知标签，最多保留 3 个
    expect(res.suggestions.find((s) => s.key === 'labels')?.value).toEqual([
      '前端',
      '后端',
      '权限',
    ]);
    // similar 去掉没查到过的单
    expect(res.similar).toEqual([
      {
        ticket_id: TICKET_OLD,
        ticket_no: 'M-9',
        title: '导出金额精度丢失',
        note: '同为金额精度问题',
        source: 'call_sim',
      },
    ]);
    expect(res.missingKeys).toEqual(['environment', 'account']);
    // 系统自动拼出的标准卡带 suggestion root、text、4 个 field、similar list、missing
    expect(res.card.elements[res.card.root]?.type).toBe('suggestion');
    expect(res.card.elements.f_2?.props).toMatchObject({
      key: 'severity',
      current: 'P2',
      value: 'P1',
      source: 'call_read',
      source_tool: 'read_ticket',
    });
    expect(res.card.elements.missing?.props).toEqual({ keys: ['environment', 'account'] });
  });

  it('项目不在范围内、负责人不在候选里、已有负责人仍交 assignee、枚举错、source 错、关闭的 missing 项一律拒收', () => {
    const ctx = makeCtx();
    const bad = checkTriageSubmission(
      {
        summary: '测试拒收',
        fields: [
          {
            key: 'project',
            value: '00000000-0000-4000-8000-000000000000',
            reason: '错项目',
            confidence: 'high',
            source: 'call_read',
          },
          { key: 'kind', value: 'epic', reason: '错类型', confidence: 'high', source: 'call_read' },
          {
            key: 'severity',
            value: 'P9',
            reason: '错级别',
            confidence: 'high',
            source: 'call_fail',
          },
          {
            key: 'assignee',
            value: USER_2,
            reason: '自己猜的人',
            confidence: 'low',
            source: 'call_self',
          },
        ],
        similar: [],
        missing: ['error_text'],
      },
      ctx,
    );
    expect(bad.ok).toBe(false);
    if (!bad.ok) {
      expect(bad.errors).toEqual(
        expect.arrayContaining([
          expect.stringContaining('not an active project'),
          expect.stringContaining('kind must be one of'),
          expect.stringContaining('severity must be one of'),
          expect.stringContaining('call "call_fail" failed'),
          expect.stringContaining('not in suggest_assignees candidates'),
          expect.stringContaining('is not a tool call of this turn'),
          expect.stringContaining('"error_text" is turned off'),
        ]),
      );
    }

    // 已有负责人时不能交 assignee
    const hasOwner = checkTriageSubmission(
      {
        summary: '已有负责人',
        fields: [
          {
            key: 'assignee',
            value: USER_1,
            reason: '重复指派',
            confidence: 'high',
            source: 'call_ass',
          },
        ],
        similar: [],
        missing: [],
      },
      makeCtx({ ticketHasAssignee: true }),
    );
    expect(hasOwner.ok).toBe(false);
    if (!hasOwner.ok) {
      expect(hasOwner.errors[0]).toContain('already has an assignee');
    }
  });

  it('历史已处理字段（lockedKeys）自动跳过；模型自交的 card 与 fields 不一致时回退到系统拼卡', () => {
    const ctx = makeCtx({ lockedKeys: new Set(['severity']) });
    const res = checkTriageSubmission(
      {
        summary: '再次分诊',
        fields: [
          {
            key: 'severity',
            value: 'P0',
            reason: '试图改回已采纳字段',
            confidence: 'high',
            source: 'call_read',
          },
          {
            key: 'kind',
            value: 'requirement',
            reason: '实为新功能诉求',
            confidence: 'medium',
            source: 'call_read',
          },
        ],
        similar: [],
        missing: [],
        // 故意交一张值与 fields 冲突的卡（写着 bug 而不是 requirement）
        card: {
          root: 's',
          elements: {
            s: { type: 'suggestion', props: { title: '分诊' }, children: ['t', 'f1'] },
            t: { type: 'text', props: { text: '再次分诊' } },
            f1: {
              type: 'field',
              props: {
                key: 'kind',
                label: '类型',
                current: 'Bug',
                value: 'Bug',
                reason: '篡改卡面值',
                confidence: 'medium',
                source: 'call_read',
              },
            },
          },
        },
      },
      ctx,
    );
    if (!res.ok) throw new Error(res.errors.join('\n'));
    expect(res.suggestions.map((s) => s.key)).toEqual(['kind']);
    // 卡片被系统拼的标准卡替换，显示「需求」而不是被篡改的「Bug」
    expect(res.card.elements.f_1?.props).toMatchObject({ key: 'kind', value: '需求' });
  });
});
