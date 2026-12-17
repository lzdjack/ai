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
  });
});
