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

/** 分诊建议的字段键（06 §16.18.6） */
export const UI_FIELD_KEYS = ['project', 'kind', 'severity', 'assignee', 'labels'] as const;
export type UiFieldKey = (typeof UI_FIELD_KEYS)[number];
const FieldKey = Type.Union([
  Type.Literal('project'),
  Type.Literal('kind'),
  Type.Literal('severity'),
  Type.Literal('assignee'),
  Type.Literal('labels'),
]);

/** 分诊建议的把握度（06 §16.18.6） */
export const UI_CONFIDENCES = ['high', 'medium', 'low'] as const;
export type UiConfidence = (typeof UI_CONFIDENCES)[number];
const Confidence = Type.Union([Type.Literal('high'), Type.Literal('medium'), Type.Literal('low')]);

/** 补充信息缺失项的 7 个键（06 §16.18.6、§16.18.8） */
export const UI_MISSING_KEYS = [
  'repro_steps',
  'account',
  'environment',
  'expected',
  'frequency',
  'screenshot',
  'error_text',
] as const;
export type UiMissingKey = (typeof UI_MISSING_KEYS)[number];
const MissingKey = Type.Union([
  Type.Literal('repro_steps'),
  Type.Literal('account'),
  Type.Literal('environment'),
  Type.Literal('expected'),
  Type.Literal('frequency'),
  Type.Literal('screenshot'),
  Type.Literal('error_text'),
]);

/** suggestion 场合的零件（AC9b，06 §16.18.6、§16.19）：card 全部 + field、missing；不做 diff；field 无 AI 按钮 */
export const SUGGESTION_PARTS = {
  suggestion: CARD_PARTS.card,
  stats: CARD_PARTS.stats,
  text: CARD_PARTS.text,
  list: CARD_PARTS.list,
  table: CARD_PARTS.table,
  progress: CARD_PARTS.progress,
  link: CARD_PARTS.link,
  button: CARD_PARTS.button,
  field: props({
    key: FieldKey,
    label: Label(20),
    current: Type.Union([
      Type.String({ maxLength: 120 }),
      Type.Array(Type.String({ maxLength: 40 }), { maxItems: 20 }),
      Type.Null(),
    ]),
    value: Type.Union([
      Type.String({ maxLength: 120 }),
      Type.Array(Type.String({ maxLength: 40 }), { maxItems: 10 }),
    ]),
    reason: Type.String({ minLength: 1, maxLength: 120 }),
    quote: Type.Optional(Type.String({ minLength: 1, maxLength: 80 })),
    confidence: Confidence,
    rule_id: Type.Optional(Type.String({ minLength: 1, maxLength: 80 })),
    ...Source,
    ...SourceTool,
  }),
  missing: props({
    keys: Type.Array(MissingKey, { minItems: 1, maxItems: 7 }),
    request_id: Type.Optional(Type.String({ minLength: 1, maxLength: 80 })),
  }),
} as const;

export const FORM_FIELD_NAME_PATTERN = '^[a-z][a-z0-9_]{0,39}$';
const FormFieldName = Type.String({ pattern: FORM_FIELD_NAME_PATTERN });

/** form 场合的零件（AC9c，06 §16.18.8、§16.19）：card 全部 + input、select、checkbox；表单字段合计 ≤6 */
export const FORM_PARTS = {
  form: props({
    title: Type.Optional(Label(40)),
    submit_label: Type.Optional(Label(20)),
    skip_label: Type.Optional(Label(20)),
  }),
  stats: CARD_PARTS.stats,
  text: CARD_PARTS.text,
  list: CARD_PARTS.list,
  table: CARD_PARTS.table,
  progress: CARD_PARTS.progress,
  link: CARD_PARTS.link,
  button: CARD_PARTS.button,
  input: props({
    name: FormFieldName,
    label: Label(60),
    placeholder: Type.Optional(Type.String({ maxLength: 100 })),
    multiline: Type.Optional(Type.Boolean()),
    max_length: Type.Optional(Type.Integer({ minimum: 1, maximum: 500 })),
    required: Type.Optional(Type.Boolean()),
    default: Type.Optional(Type.String({ maxLength: 500 })),
  }),
  select: props({
    name: FormFieldName,
    label: Label(60),
    options: Type.Array(
      Type.Object(
        {
          value: Type.String({ minLength: 1, maxLength: 120 }),
          label: Label(60),
        },
        { additionalProperties: false },
      ),
      { minItems: 1, maxItems: 30 },
    ),
    allow_other: Type.Optional(Type.Boolean()),
    other_placeholder: Type.Optional(Type.String({ maxLength: 60 })),
    required: Type.Optional(Type.Boolean()),
    default: Type.Optional(Type.String({ maxLength: 120 })),
  }),
  checkbox: props({
    name: FormFieldName,
    label: Label(60),
    default: Type.Optional(Type.Boolean()),
  }),
} as const;

export const FORM_FIELD_TYPES = ['input', 'select', 'checkbox'] as const;

export type UiPart =
  keyof typeof CARD_PARTS | keyof typeof SUGGESTION_PARTS | keyof typeof FORM_PARTS;
export type UiProps<T extends UiPart> = T extends keyof typeof CARD_PARTS
  ? Static<(typeof CARD_PARTS)[T]>
  : T extends keyof typeof SUGGESTION_PARTS
    ? Static<(typeof SUGGESTION_PARTS)[T]>
    : T extends keyof typeof FORM_PARTS
      ? Static<(typeof FORM_PARTS)[T]>
      : never;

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
  /** 这件事的字段，能直接改；`key` 是字段的编号，哪些能放由目录说了算 */
  fields: props({
    fields: Type.Array(props({ key: Label(100), name: Type.Optional(Label(20)) }), {
      minItems: 1,
      maxItems: 8,
    }),
  }),
  /** 这件事带的图片：原单里的，或者 AI 截的 */
  image: props({ from: Type.Enum(['report', 'evidence']) }),
  /** 自己写的，或者这件事的原文 */
  longtext: props({
    text: Type.Optional(Type.String({ minLength: 1, maxLength: 4000 })),
    from: Type.Optional(Type.Enum(['report'])),
  }),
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

/** 场合：card（AC7b）、suggestion（AC9b）、form（AC9c）、layout（AC10） */
export const UI_OCCASIONS = ['card', 'suggestion', 'form', 'layout'] as const;
export type UiOccasion = (typeof UI_OCCASIONS)[number];

export const UI_PARTS: Record<UiOccasion, Record<string, TSchema>> = {
  card: CARD_PARTS,
  suggestion: SUGGESTION_PARTS,
  form: FORM_PARTS,
  layout: LAYOUT_PARTS,
};

/** 按卡片校验的场合；layout 有自己的校验（layout.ts、LAYOUT_LIMITS） */
export type UiCardOccasion = Exclude<UiOccasion, 'layout'>;

export interface OccasionLimits {
  minBlocks: number;
  maxBlocks: number;
  perKind: Partial<Record<UiPart, number>>;
  sameKind: number;
  maxListItems?: number;
  /** form 场合：input / select / checkbox 合计最多几个 */
  maxFormFields?: number;
  maxBytes: number;
}

/** 组合限制（§16.19「组合限制」），校验时查 */
export const CARD_LIMITS: OccasionLimits = {
  minBlocks: 1,
  maxBlocks: 6,
  /** 同类零件最多几个；没写的按 `sameKind` */
  perKind: { stats: 1 },
  sameKind: 2,
  /** 整张卡的 JSON 不超过这么多字节 */
  maxBytes: 4096,
};

/** suggestion 场合组合限制（06 §16.18.6）：text 1 段、field ≤5、相似单 list ≤1 且 ≤3 条、missing ≤1、整张 ≤6 KB */
export const SUGGESTION_LIMITS: OccasionLimits = {
  minBlocks: 1,
  maxBlocks: 8,
  perKind: { text: 1, field: 5, list: 1, missing: 1, stats: 1 },
  sameKind: 2,
  maxListItems: 3,
  maxBytes: 6144,
};

/** form 场合组合限制（06 §16.19）：表单字段（input/select/checkbox）合计 ≤6，整张 ≤6 KB */
export const FORM_LIMITS: OccasionLimits = {
  minBlocks: 1,
  maxBlocks: 8,
  perKind: { stats: 1, text: 2, input: 6, select: 6, checkbox: 6 },
  sameKind: 2,
  maxFormFields: 6,
  maxBytes: 6144,
};

export const OCCASION_LIMITS: Record<UiCardOccasion, OccasionLimits> = {
  card: CARD_LIMITS,
  suggestion: SUGGESTION_LIMITS,
  form: FORM_LIMITS,
};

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
