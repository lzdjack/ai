// JSON 界面库的格式和零件清单（docs/06 §16.19）。格式照 json-render.dev：元素平铺在 `elements` 里，每个元素
// `type` / `props` / `children`，`root` 是根元素的编号；不装它的库。每个场合一份清单，AI 只看得到本场合的零件。
// 加一种卡只写 Skill；只有新零件才改这里（手机端还要发 App），老版本画不出的零件显示「更新 App 才能看」。
import { Type, type Static, type TSchema } from 'typebox';

/** 格式版本：零件的属性只加不改，改了就加一 */
export const UI_SPEC_VERSION = 1;

export const UI_TONES = ['default', 'blue', 'green', 'orange', 'red'] as const;
export type UiTone = (typeof UI_TONES)[number];
const Tone = Type.Union(UI_TONES.map((t) => Type.Literal(t)));

/** 卡上能点开的东西：`ticket:M-12`、`project:<编号>`、`user:<编号>` */
export const UI_REF_KINDS = ['ticket', 'project', 'user'] as const;
export type UiRefKind = (typeof UI_REF_KINDS)[number];
const Ref = Type.String({ pattern: `^(${UI_REF_KINDS.join('|')}):[^\\s]{1,80}$` });

/** 这个数字、这一条出自本回合哪次工具调用（模型看到的调用编号）；`source_tool` 由校验补上，模型给的不算 */
const Source = { source: Type.String({ minLength: 1, maxLength: 120 }) };
const SourceTool = { source_tool: Type.Optional(Type.String({ maxLength: 80 })) };

const Label = (max = 40) => Type.String({ minLength: 1, maxLength: max });

/** 按钮：按名字调一样已有的能力，参数可以绑这一条的数据（`$item.ref`，`$item.id` 是 ref 冒号后面那段） */
const Action = Type.Object(
  {
    label: Label(16),
    tool: Type.String({ minLength: 1, maxLength: 80 }),
    args: Type.Record(
      Type.String(),
      Type.Union([Type.String({ maxLength: 200 }), Type.Number(), Type.Boolean()]),
    ),
  },
  { additionalProperties: false },
);
export type UiAction = Static<typeof Action>;

const props = <P extends Record<string, TSchema>>(p: P) =>
  Type.Object(p, { additionalProperties: false });

/** card 场合的零件（AC7b）：定时结果卡、早报 */
export const CARD_PARTS = {
  card: props({ title: Type.Optional(Label(40)) }),
  stats: props({
    items: Type.Array(
      Type.Object(
        {
          label: Label(12),
          value: Type.Number(),
          tone: Type.Optional(Tone),
          ...Source,
          ...SourceTool,
        },
        { additionalProperties: false },
      ),
      { minItems: 2, maxItems: 4 },
    ),
  }),
  text: props({ text: Type.String({ minLength: 1, maxLength: 600 }), tone: Type.Optional(Tone) }),
  list: props({
    title: Type.Optional(Label(30)),
    items: Type.Array(
      Type.Object(
        {
          title: Label(80),
          sub: Type.Optional(Type.String({ maxLength: 120 })),
          ref: Type.Optional(Ref),
          tone: Type.Optional(Tone),
          ...Source,
          ...SourceTool,
        },
        { additionalProperties: false },
      ),
      { minItems: 1, maxItems: 8 },
    ),
    button: Type.Optional(Action),
  }),
  table: props({
    columns: Type.Array(Label(16), { minItems: 1, maxItems: 4 }),
    rows: Type.Array(
      Type.Array(Type.Union([Type.String({ maxLength: 60 }), Type.Number()]), { maxItems: 4 }),
      {
        minItems: 1,
        maxItems: 8,
      },
    ),
    ...Source,
    ...SourceTool,
  }),
  progress: props({
    steps: Type.Array(
      Type.Object(
        {
          label: Label(16),
          state: Type.Union([
            Type.Literal('done'),
            Type.Literal('current'),
            Type.Literal('todo'),
            Type.Literal('failed'),
          ]),
        },
        { additionalProperties: false },
      ),
      { minItems: 1, maxItems: 6 },
    ),
    ...Source,
    ...SourceTool,
  }),
  link: props({ label: Label(20), href: Type.String({ minLength: 1, maxLength: 400 }) }),
  button: Action,
} as const;

export type UiPart = keyof typeof CARD_PARTS;
export type UiProps<T extends UiPart> = Static<(typeof CARD_PARTS)[T]>;

const Binding = props({ query: Label(120), args: Type.Record(Type.String(), Type.Unknown()) });
export type LayoutBinding = Static<typeof Binding>;
const limit = Type.Integer({ minimum: 1, maximum: 8 });
export const LAYOUT_PARTS = {
  page: props({}),
  tabs: props({}),
  tab: props({ label: Label(8) }),
  group: props({ title: Type.Optional(Label(20)) }),
  cols: props({}),
  card: props({
    title: Type.Optional(Label(30)),
    note: Type.Optional(Label(30)),
    empty: Type.Optional(Label(30)),
  }),
  stats: props({
    items: Type.Array(props({ label: Label(12), tone: Type.Optional(Tone), bind: Binding }), {
      minItems: 2,
      maxItems: 4,
    }),
  }),
  list: props({
    title: Type.Optional(Label(30)),
    bind: Binding,
    title_fields: Type.Array(Label(), { minItems: 1, maxItems: 2 }),
    sub_fields: Type.Array(Label(), { maxItems: 2 }),
    limit,
    button: Type.Optional(Action),
  }),
  table: props({
    bind: Binding,
    columns: Type.Array(props({ label: Label(16), field: Label() }), { minItems: 1, maxItems: 4 }),
    limit,
  }),
  text: CARD_PARTS.text,
  link: CARD_PARTS.link,
  button: Action,
};
export type LayoutProps<K extends keyof typeof LAYOUT_PARTS> = Static<(typeof LAYOUT_PARTS)[K]>;
export const LAYOUT_LIMITS = {
  maxBytes: 16384,
  cards: 12,
  perTab: 6,
  bindings: 12,
  blocks: 4,
  tabs: 5,
  cols: 3,
} as const;

export const UI_OCCASIONS = ['card', 'layout'] as const;
export type UiOccasion = (typeof UI_OCCASIONS)[number];

export const UI_PARTS: Record<UiOccasion, Record<string, TSchema>> = {
  card: CARD_PARTS,
  layout: LAYOUT_PARTS,
};

/** 组合限制（§16.19「组合限制」），校验时查 */
export const CARD_LIMITS = {
  minBlocks: 1,
  maxBlocks: 6,
  /** 同类零件最多几个；没写的按 `sameKind` */
  perKind: { stats: 1 } as Partial<Record<UiPart, number>>,
  sameKind: 2,
  /** 整张卡的 JSON 不超过这么多字节 */
  maxBytes: 4096,
} as const;

export const UiElement = Type.Object(
  {
    type: Type.String({ minLength: 1, maxLength: 40 }),
    props: Type.Record(Type.String(), Type.Unknown()),
    children: Type.Optional(
      Type.Array(Type.String({ minLength: 1, maxLength: 40 }), { maxItems: LAYOUT_LIMITS.cards }),
    ),
  },
  { additionalProperties: false },
);
export type UiElement = Static<typeof UiElement>;

export const UiSpec = Type.Object(
  {
    root: Type.String({ minLength: 1, maxLength: 40 }),
    elements: Type.Record(Type.String({ minLength: 1, maxLength: 40 }), UiElement),
  },
  { additionalProperties: false },
);
export type UiSpec = Static<typeof UiSpec>;

/** 卡的各块，按根元素 `children` 的顺序；渲染器照这个画，不认识的类型交给它自己显示「更新 App 才能看」 */
export function blocksOf(spec: UiSpec): { id: string; el: UiElement }[] {
  const root = spec.elements[spec.root];
  return (root?.children ?? []).flatMap((id) => {
    const el = spec.elements[id];
    return el ? [{ id, el }] : [];
  });
}

/** 按钮参数里的 `$item.<字段>` 换成这一条的值，`$item.id` 是 ref 冒号后面那段（`ticket:M-12` → `M-12`）；没有的保持原样 */
export function bindArgs(args: UiAction['args'], item: Record<string, unknown>): UiAction['args'] {
  return Object.fromEntries(
    Object.entries(args).map(([k, v]) => {
      const m = typeof v === 'string' ? /^\$item\.([a-z_]+)$/.exec(v) : null;
      const ref = typeof item.ref === 'string' ? item.ref : undefined;
      const got =
        m?.[1] === 'id' && ref ? ref.slice(ref.indexOf(':') + 1) : m ? item[m[1]!] : undefined;
      return [k, typeof got === 'string' || typeof got === 'number' ? got : v];
    }),
  );
}
