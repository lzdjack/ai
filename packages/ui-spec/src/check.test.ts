// 通用校验（docs/06 §16.19）：一张早报卡从交上来到能画——结构不对、数字没出处、出处里没有这个数、链接不在站内都被拒，
// 错在哪写给模型；文字里的标记清掉；模型自己填的出处不算，由校验补；看不到的引用去掉那一条。
import { describe, expect, it } from 'vitest';
import { checkSpec, describeParts, dropRefs, type UiCalls } from './index.ts';

const calls: UiCalls = new Map([
  [
    'call_new',
    {
      tool: 'find_tickets',
      ok: true,
      text: '{"total":3,"listed":3,"tickets":[{"ref":"ticket:M-12"}]}',
    },
  ],
  ['call_review', { tool: 'find_tickets', ok: true, text: '{"total":1}' }],
  ['call_broken', { tool: 'list_releases', ok: false, text: 'Timed out.' }],
  ['call_card', { tool: 'post_result', ok: false, text: 'rejected' }],
]);
const input = {
  occasion: 'card' as const,
  calls,
  tools: new Set(['read_ticket']),
  self: 'post_result',
};

const briefing = () => ({
  root: 'c',
  elements: {
    c: { type: 'card', props: { title: '早报' }, children: ['s', 't', 'l', 'k'] },
    s: {
      type: 'stats',
      props: {
        items: [
          { label: '新进的单', value: 3, source: 'call_new', source_tool: 'made_up' },
          { label: '等你审核', value: 1, tone: 'blue', source: 'call_review' },
        ],
      },
    },
    t: { type: 'text', props: { text: '先看 **M-12**‮，<b>它</b>等你审核。' } },
    l: {
      type: 'list',
      props: {
        items: [
          { title: 'M-12 金额显示错', ref: 'ticket:M-12', source: 'call_new' },
          { title: 'M-30 别人项目里的', ref: 'ticket:M-30', source: 'call_new' },
        ],
        button: { label: '看', tool: 'read_ticket', args: { ticket: '$item.ref' } },
      },
    },
    k: { type: 'link', props: { label: '看今天进的单', href: '/tickets' } },
  },
});

describe('界面 JSON 的通用校验', () => {
  it('能画的卡：清掉标记、补上出处，看不到的那条去掉', () => {
    const r = checkSpec(briefing(), input);
    if (!r.ok) throw new Error(r.errors.join('\n'));
    expect(r.spec.elements.t!.props.text).toBe('先看 M-12，它等你审核。');
    expect(r.spec.elements.s!.props.items).toMatchObject([
      { source: 'call_new', source_tool: 'find_tickets' },
      { source: 'call_review', source_tool: 'find_tickets' },
    ]);
    expect(r.refs).toEqual(['ticket:M-12', 'ticket:M-30']);
    expect(dropRefs(r.spec, new Set(['ticket:M-30']))).toBe(4);
    expect(r.spec.elements.l!.props.items).toHaveLength(1);
    // 整块都看不到，这一块就没了
    expect(dropRefs(r.spec, new Set(['ticket:M-12']))).toBe(3);
    expect(r.spec.root && r.spec.elements.c!.children).toEqual(['s', 't', 'k']);
  });

  it('交得不对就拒收，错在哪一处写给模型', () => {
    const bad = briefing();
    bad.elements.s.props.items[0]!.value = 7; // 出处里没有 7
    bad.elements.s.props.items[1]!.source = 'call_broken'; // 那次没成功
    bad.elements.l.props.items[0]!.source = 'call_card'; // 交卡自己不算来源
    bad.elements.l.props.button.tool = 'merge_ticket'; // 按钮不能调的
    bad.elements.k.props.href = 'https://evil.example.com';
    const r = checkSpec(bad, input);
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.errors).toEqual([
      'elements.s.props.items.0.value: 7 does not appear in the result of call "call_new" (find_tickets)',
      'elements.s.props.items.1.source: call "call_broken" failed, so nothing on the card can come from it',
      expect.stringContaining(
        'elements.l.props.items.0.source: "call_card" is not a tool call of this turn',
      ),
      'elements.l.props.button.tool: "merge_ticket" is not a tool a button can use',
      expect.stringContaining('elements.k.props.href: only a path in this app'),
    ]);

    // 结构：不认识的零件、链接没放最后、两个 stats、多出来没用上的元素
    const shape = briefing() as {
      root: string;
      elements: Record<string, { type: string; props: object; children?: string[] }>;
    };
    shape.elements.c!.children = ['k', 's', 's2', 'x'];
    shape.elements.s2 = shape.elements.s!;
    shape.elements.x = { type: 'chart', props: {} };
    shape.elements.orphan = { type: 'text', props: { text: 'hi' } };
    const s = checkSpec(shape, input);
    expect(!s.ok && s.errors).toEqual(
      expect.arrayContaining([
        'element "t" is not a child of the root; remove it or list it in children',
        expect.stringContaining('elements.x: unknown type "chart"'),
        'elements.k: a link goes last',
        'at most 1 stats block, got 2',
      ]),
    );
    expect(checkSpec({ root: 'c' }, input)).toMatchObject({ ok: false });
  });

  it('给 AI 的说明按清单生成，只有本场合的零件', () => {
    const d = describeParts('card');
    expect(d).toContain('- stats: a row of 2 to 4 numbers');
    expect(d).toContain(
      'items: [{label: string(<=12), value: number, tone?: "default"|"blue"|"green"|"orange"|"red", source: string(<=120)}] (2-4)',
    );
    expect(d).not.toContain('source_tool');
    expect(d).not.toContain('- field:');

    const s = describeParts('suggestion');
    expect(s).toContain('- field:');
    expect(s).toContain('- missing:');
    expect(s).not.toContain('- diff:');
    expect(s).toContain('6144 bytes');
  });

  it('suggestion 场合：校验 field、missing、组合限制、拒绝 diff 和非法来源', () => {
    const triageCalls: UiCalls = new Map([
      ['c_read', { tool: 'read_ticket', ok: true, text: 'ticket body' }],
      ['c_sim', { tool: 'find_similar_tickets', ok: true, text: 'similar' }],
      ['c_ass', { tool: 'suggest_assignees', ok: true, text: 'assignees' }],
      ['c_fail', { tool: 'read_ticket', ok: false, text: 'err' }],
    ]);
    const suggestionInput = {
      occasion: 'suggestion' as const,
      calls: triageCalls,
      tools: new Set<string>(),
      self: 'submit_triage',
    };
    const valid = {
      root: 's',
      elements: {
        s: { type: 'suggestion', props: { title: '分诊' }, children: ['t', 'f1', 'f2', 'l', 'm'] },
        t: { type: 'text', props: { text: '疑似 <b>权限</b> 导致列表为空。' } },
        f1: {
          type: 'field',
          props: {
            key: 'severity',
            label: '严重程度',
            current: 'P2',
            value: 'P1',
            reason: '影响 **主流程**',
            quote: '提交后报错 500',
            confidence: 'high',
            rule_id: 'rule-1',
            source: 'c_read',
            source_tool: 'spoofed',
          },
        },
        f2: {
          type: 'field',
          props: {
            key: 'labels',
            label: '标签',
            current: [],
            value: ['前端', '权限'],
            reason: '权限校验异常',
            confidence: 'medium',
            source: 'c_read',
          },
        },
        l: {
          type: 'list',
          props: {
            title: '可能重复的单',
            items: [{ title: 'M-9 旧单', sub: '同类报错', ref: 'ticket:M-9', source: 'c_sim' }],
          },
        },
        m: { type: 'missing', props: { keys: ['repro_steps', 'environment'] } },
      },
    };
    const ok = checkSpec(valid, suggestionInput);
    if (!ok.ok) throw new Error(ok.errors.join('\n'));
    expect(ok.spec.elements.t!.props.text).toBe('疑似 权限 导致列表为空。');
    expect(ok.spec.elements.f1!.props).toMatchObject({
      reason: '影响 主流程',
      source: 'c_read',
      source_tool: 'read_ticket',
      rule_id: 'rule-1',
    });
    expect(ok.refs).toEqual(['ticket:M-9']);

    // diff 零件不存在、field 不收按钮、field 不能重复 key、list 超过 3 条、来源失败都拒收
    const bad = {
      root: 's',
      elements: {
        s: {
          type: 'suggestion',
          props: {},
          children: ['d', 'f1', 'f2', 'l', 'm'],
        },
        d: { type: 'diff', props: {} },
        f1: {
          type: 'field',
          props: {
            key: 'severity',
            label: '严重程度',
            current: 'P2',
            value: 'P1',
            reason: '原因',
            confidence: 'high',
            source: 'c_fail',
          },
        },
        f2: {
          type: 'field',
          props: {
            key: 'severity',
            label: '严重程度',
            current: 'P2',
            value: 'P0',
            reason: '重复字段',
            confidence: 'low',
            source: 'c_read',
          },
        },
        l: {
          type: 'list',
          props: {
            items: [
              { title: '1', source: 'c_sim' },
              { title: '2', source: 'c_sim' },
              { title: '3', source: 'c_sim' },
              { title: '4', source: 'c_sim' },
            ],
          },
        },
        m: { type: 'missing', props: { keys: ['account', 'account'] } },
      },
    };
    const res = checkSpec(bad, suggestionInput);
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.errors).toEqual(
        expect.arrayContaining([
          expect.stringContaining('unknown type "diff"'),
          expect.stringContaining('call "c_fail" failed'),
          expect.stringContaining('duplicate field "severity"'),
          expect.stringContaining('at most 3 items'),
          expect.stringContaining('duplicate missing key'),
        ]),
      );
    }

    // field 附带未知动作属性被 TypeBox additionalProperties:false 拒收
    const withButton = {
      root: 's',
      elements: {
        s: { type: 'suggestion', props: {}, children: ['f1'] },
        f1: {
          type: 'field',
          props: {
            key: 'kind',
            label: '类型',
            current: 'bug',
            value: 'requirement',
            reason: '需求',
            confidence: 'high',
            source: 'c_read',
            button: { label: '点我', tool: 'read_ticket', args: {} },
          },
        },
      },
    };
    expect(checkSpec(withButton, suggestionInput).ok).toBe(false);
  });

  it('form 场合：校验 input、select、checkbox、字段上限 6 个与防重复', () => {
    const formInput = {
      occasion: 'form' as const,
      calls: new Map() as UiCalls,
      tools: new Set<string>(),
    };
    const valid = {
      root: 'f',
      elements: {
        f: {
          type: 'form',
          props: { title: '补充信息', submit_label: '提交', skip_label: '先跳过' },
          children: ['intro', 'f_steps', 'f_acc', 'f_chk'],
        },
        intro: { type: 'text', props: { text: '请补充 <b>2 项</b> 信息' } },
        f_steps: {
          type: 'input',
          props: {
            name: 'repro_steps',
            label: '能说一下复现步骤吗？',
            multiline: true,
            max_length: 500,
          },
        },
        f_acc: {
          type: 'select',
          props: {
            name: 'account',
            label: '用的是哪个账号？',
            options: [
              { value: 'test_admin', label: '测试管理员 (test_admin)' },
              { value: 'test_user', label: '普通测试号 (test_user)' },
            ],
            allow_other: true,
            other_placeholder: '别的，写上',
          },
        },
        f_chk: {
          type: 'checkbox',
          props: { name: 'can_repro', label: '每次必现', default: false },
        },
      },
    };
    const ok = checkSpec(valid, formInput);
    if (!ok.ok) throw new Error(ok.errors.join('\n'));
    expect(ok.spec.elements.intro!.props.text).toBe('请补充 2 项 信息');
    expect(ok.spec.elements.f_steps!.props.name).toBe('repro_steps');

    const desc = describeParts('form');
    expect(desc).toContain('- input:');
    expect(desc).toContain('- select:');
    expect(desc).toContain('- checkbox:');
    expect(desc).toContain('at most 6 form fields total');

    // 超过 6 个表单字段、重复 name、重复 select 选项、max_length > 500 全部拒收
    const over = {
      root: 'f',
      elements: {
        f: {
          type: 'form',
          props: {},
          children: ['a', 'b', 'c', 'd', 'e', 'g', 'h'],
        },
        a: { type: 'input', props: { name: 'k1', label: '1' } },
        b: { type: 'input', props: { name: 'k2', label: '2' } },
        c: { type: 'input', props: { name: 'k3', label: '3' } },
        d: { type: 'input', props: { name: 'k4', label: '4' } },
        e: { type: 'checkbox', props: { name: 'k5', label: '5' } },
        g: { type: 'checkbox', props: { name: 'k6', label: '6' } },
        h: {
          type: 'select',
          props: {
            name: 'k6',
            label: '7',
            options: [
              { value: 'x', label: 'A' },
              { value: 'x', label: 'B' },
            ],
          },
        },
      },
    };
    const bad = checkSpec(over, formInput);
    expect(bad.ok).toBe(false);
    if (!bad.ok) {
      expect(bad.errors).toEqual(
        expect.arrayContaining([
          expect.stringContaining('duplicate form field "k6"'),
          expect.stringContaining('duplicate option "x"'),
          expect.stringContaining('at most 6 form fields, got 7'),
        ]),
      );
    }

    const tooLong = {
      root: 'f',
      elements: {
        f: { type: 'form', props: {}, children: ['i1'] },
        i1: { type: 'input', props: { name: 'repro_steps', label: '步骤', max_length: 501 } },
      },
    };
    expect(checkSpec(tooLong, formInput).ok).toBe(false);
  });
});
