// 通用校验（docs/06 §16.19「校验」）：按清单查，不是一个 Skill 一段代码。错误写给模型看（英文），它在同一回合里
// 照着改了重交；引用了主人看不到的东西不报错，由调用方查完可见性后用 dropRefs 去掉那几条。
import { Value } from 'typebox/value';
import {
  FORM_FIELD_TYPES,
  OCCASION_LIMITS,
  UI_PARTS,
  UiSpec,
  type OccasionLimits,
  type UiElement,
  type UiCardOccasion,
  type UiPart,
} from './spec.ts';

/** 本回合的工具调用：模型看到的调用编号 → 哪个工具、成没成、返回的文字 */
export type UiCalls = ReadonlyMap<string, { tool: string; ok: boolean; text: string }>;

export interface UiCheckInput {
  occasion: UiCardOccasion;
  calls: UiCalls;
  /** 按钮能调的工具名 */
  tools: ReadonlySet<string>;
  /** 交卡的工具自己：不能当来源 */
  self?: string;
}

export type UiCheckResult =
  { ok: true; spec: UiSpec; refs: string[] } | { ok: false; errors: string[] };

const MAX_ERRORS = 8;

export function checkSpec(raw: unknown, input: UiCheckInput): UiCheckResult {
  const errors: string[] = [];
  const fail = (e: string) => errors.length < MAX_ERRORS && errors.push(e);
  if (!Value.Check(UiSpec, raw)) {
    for (const e of [...Value.Errors(UiSpec, raw)].slice(0, MAX_ERRORS))
      fail(`${e.instancePath || '/'}: ${e.message}`);
    return { ok: false, errors };
  }
  // 先清理文字、去掉模型自己填的出处，再按清单查
  const spec = clean(structuredClone(raw)) as UiSpec;
  const parts = UI_PARTS[input.occasion];
  const limits = OCCASION_LIMITS[input.occasion];
  const root = spec.elements[spec.root];
  if (!root || root.type !== input.occasion) {
    fail(`root must be an element of type "${input.occasion}"`);
    return { ok: false, errors };
  }
  const blocks = root.children ?? [];
  if (blocks.length < limits.minBlocks || blocks.length > limits.maxBlocks)
    fail(
      `the ${input.occasion} needs ${limits.minBlocks} to ${limits.maxBlocks} blocks, got ${blocks.length}`,
    );
  const used = new Set([spec.root, ...blocks]);
  for (const id of Object.keys(spec.elements))
    if (!used.has(id))
      fail(`element "${id}" is not a child of the root; remove it or list it in children`);
  const count = new Map<string, number>();
  const fieldKeys = new Set<string>();
  const formFieldNames = new Set<string>();
  let formFieldCount = 0;
  blocks.forEach((id, i) => {
    const el = spec.elements[id];
    if (!el) return fail(`children lists "${id}", which is not in elements`);
    const at = `elements.${id}`;
    const schema = el.type === input.occasion ? undefined : parts[el.type];
    if (!schema)
      return fail(
        `${at}: unknown type "${el.type}"; use one of ${Object.keys(parts)
          .filter((k) => k !== input.occasion)
          .join(', ')}`,
      );
    if (el.children?.length) fail(`${at}: only the root has children`);
    if (!Value.Check(schema, el.props)) {
      for (const e of [...Value.Errors(schema, el.props)].slice(0, 3))
        fail(`${at}.props${e.instancePath.replaceAll('/', '.')}: ${e.message}`);
      return;
    }
    count.set(el.type, (count.get(el.type) ?? 0) + 1);
    if ((FORM_FIELD_TYPES as readonly string[]).includes(el.type)) formFieldCount += 1;
    if (el.type === 'link' && i !== blocks.length - 1) fail(`${at}: a link goes last`);
    checkBlock(el, at, input, limits, fieldKeys, formFieldNames, fail);
  });
  for (const [type, n] of count) {
    const max = limits.perKind[type as UiPart] ?? limits.sameKind;
    if (n > max) fail(`at most ${max} ${type} block${max > 1 ? 's' : ''}, got ${n}`);
  }
  if (limits.maxFormFields !== undefined && formFieldCount > limits.maxFormFields) {
    fail(`at most ${limits.maxFormFields} form fields, got ${formFieldCount}`);
  }
  const bytes = new TextEncoder().encode(JSON.stringify(spec)).length;
  if (bytes > limits.maxBytes)
    fail(`the ${input.occasion} is ${bytes} bytes; keep it under ${limits.maxBytes}`);
  if (errors.length) return { ok: false, errors };
  return { ok: true, spec, refs: refsOf(spec) };
}

type Fail = (e: string) => unknown;
type Sourced = { source: string; source_tool?: string };

function checkBlock(
  el: UiElement,
  at: string,
  input: UiCheckInput,
  limits: OccasionLimits,
  fieldKeys: Set<string>,
  formFieldNames: Set<string>,
  fail: Fail,
) {
  const p = el.props as Record<string, unknown>;
  const source = (x: Sourced, where: string, value?: number) => {
    const c = input.calls.get(x.source);
    if (!c || c.tool === input.self)
      return fail(
        `${where}.source: "${x.source}" is not a tool call of this turn; cite the id of the call the data came from`,
      );
    if (!c.ok)
      return fail(
        `${where}.source: call "${x.source}" failed, so nothing on the card can come from it`,
      );
    if (value !== undefined && !hasNumber(c.text, value))
      return fail(
        `${where}.value: ${value} does not appear in the result of call "${x.source}" (${c.tool})`,
      );
    x.source_tool = c.tool;
  };
  const action = (a: { tool: string } | undefined, where: string) => {
    if (a && !input.tools.has(a.tool))
      fail(`${where}.tool: "${a.tool}" is not a tool a button can use`);
  };
  switch (el.type) {
    case 'stats':
      (p.items as (Sourced & { value: number })[]).forEach((x, i) =>
        source(x, `${at}.props.items.${i}`, x.value),
      );
      break;
    case 'list': {
      const items = p.items as Sourced[];
      if (limits.maxListItems !== undefined && items.length > limits.maxListItems)
        fail(`${at}.props.items: at most ${limits.maxListItems} items`);
      items.forEach((x, i) => source(x, `${at}.props.items.${i}`));
      action(p.button as { tool: string } | undefined, `${at}.props.button`);
      break;
    }
    case 'field': {
      const key = p.key as string;
      if (fieldKeys.has(key)) fail(`${at}.props.key: duplicate field "${key}"`);
      fieldKeys.add(key);
      source(p as unknown as Sourced, `${at}.props`);
      break;
    }
    case 'missing': {
      const keys = p.keys as string[];
      if (new Set(keys).size !== keys.length) fail(`${at}.props.keys: duplicate missing key`);
      break;
    }
    case 'input':
    case 'checkbox': {
      const name = p.name as string;
      if (formFieldNames.has(name)) fail(`${at}.props.name: duplicate form field "${name}"`);
      formFieldNames.add(name);
      break;
    }
    case 'select': {
      const name = p.name as string;
      if (formFieldNames.has(name)) fail(`${at}.props.name: duplicate form field "${name}"`);
      formFieldNames.add(name);
      const opts = p.options as { value: string; label: string }[];
      const seenVal = new Set<string>();
      opts.forEach((o, i) => {
        if (seenVal.has(o.value))
          fail(`${at}.props.options.${i}.value: duplicate option "${o.value}"`);
        seenVal.add(o.value);
      });
      break;
    }
    case 'table': {
      const cols = (p.columns as string[]).length;
      (p.rows as unknown[][]).forEach((r, i) => {
        if (r.length !== cols) fail(`${at}.props.rows.${i}: ${r.length} cells for ${cols} columns`);
      });
      source(p as unknown as Sourced, at);
      break;
    }
    case 'progress':
      source(p as unknown as Sourced, at);
      break;
    case 'link': {
      const href = p.href as string;
      if (!(isSitePath(href) || (/^https?:\/\//.test(href) && seen(input.calls, href))))
        fail(
          `${at}.props.href: only a path in this app ("/tickets") or an address from this turn's tool results`,
        );
      break;
    }
    case 'button':
      action(p as { tool: string }, at);
      break;
  }
}

/** 站内地址：以一个斜杠开头 */
export const isSitePath = (href: string) => /^\/(?!\/)[^\s]*$/.test(href);

const seen = (calls: UiCalls, href: string) =>
  [...calls.values()].some((c) => c.ok && c.text.includes(href));

/** 结果文字里有这个数（前后不是数字或小数点） */
function hasNumber(text: string, n: number) {
  const s = String(n).replace('.', '\\.');
  return new RegExp(`(?<![\\d.])${s}(?![\\d]|\\.\\d)`).test(text);
}

// ---------- 文字清理 ----------

/** 控制字符和改文字方向、零宽的字符（换行留着） */
const CONTROL = new RegExp(
  // eslint-disable-next-line no-control-regex -- the point is to find control characters
  '[\\u0000-\\u0009\\u000b-\\u001f\\u007f\\u200b-\\u200f\\u202a-\\u202e\\u2066-\\u2069]',
  'g',
);

/** 去掉控制字符、HTML 标签和 Markdown 标记；Markdown 链接留下文字 */
export function plain(s: string): string {
  return s
    .replace(CONTROL, '')
    .replace(/<[^>]*>/g, '')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/(\*\*|__|`+|~~)/g, '')
    .replace(/^\s{0,3}(#{1,6}|>)\s*/gm, '')
    .trim();
}

const RAW_ID_KEYS = new Set(['href', 'source', 'rule_id', 'request_id', 'key', 'name']);

function clean(x: unknown, key?: string): unknown {
  if (typeof x === 'string')
    return key && RAW_ID_KEYS.has(key) ? x.replace(CONTROL, '').trim() : plain(x);
  if (Array.isArray(x)) return x.map((v) => clean(v));
  if (x && typeof x === 'object')
    return Object.fromEntries(
      Object.entries(x)
        // 出处由校验补，模型给的不算
        .filter(([k]) => k !== 'source_tool')
        .map(([k, v]) => [k, clean(v, k)]),
    );
  return x;
}

// ---------- 看不到的引用 ----------

export function refsOf(spec: UiSpec): string[] {
  const out = new Set<string>();
  for (const el of Object.values(spec.elements))
    if (el.type === 'list')
      for (const x of (el.props.items as { ref?: string }[] | undefined) ?? [])
        if (x.ref) out.add(x.ref);
  return [...out];
}

/** 去掉引用了看不到的东西的那几条；列表空了整块去掉。返回还剩几块 */
export function dropRefs(spec: UiSpec, hidden: ReadonlySet<string>): number {
  const root = spec.elements[spec.root]!;
  for (const [id, el] of Object.entries(spec.elements)) {
    if (el.type !== 'list') continue;
    const items = (el.props.items as { ref?: string }[]).filter(
      (x) => !x.ref || !hidden.has(x.ref),
    );
    el.props.items = items;
    if (!items.length) {
      delete spec.elements[id];
      root.children = root.children?.filter((c) => c !== id);
    }
  }
  return root.children?.length ?? 0;
}
