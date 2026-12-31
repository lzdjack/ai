// JSON 界面库的 PC 渲染器（docs/06 §16.19）：按 ui-spec 的清单画一张卡，零件只用 `.cc-uis-*`（tokens/components.css）。
// 卡里的数据由后端校验过；这里只管画。点开引用、站内链接、按钮都交给用的地方：按钮只报「点了哪一块的哪一条」，
// 由用的地方带上引用发进主对话，按点的人走正常的调工具流程（后端从存着的卡里取工具和参数，不信前端）。
// suggestion 场合的 field 动作（采纳 / 改 / 撤销）写死在这里，不是 AI 能配的按钮，也不做 diff（06 §16.18.15 第 5 条）。
import {
  CheckBoldIcon,
  CheckIcon,
  AlertIcon,
  Seg,
  ChevronRightIcon,
  ClockIcon,
  CloseIcon,
  FlagIcon,
  LoaderIcon,
  UsersIcon,
  useT,
} from '@cloudcraft/ui-kit';
import {
  blocksOf,
  LAYOUT_CHILDREN,
  type UiElement,
  type UiFieldKey,
  type UiMissingKey,
  type UiProps,
  type UiSpec,
  type UiTone,
} from '@cloudcraft/ui-spec';
import {
  FieldsPart,
  ImagePart,
  LongText,
  type UiItemField,
  type UiItemWorld,
} from './item-parts.tsx';
import { Fragment, useEffect, useMemo, useState, type CSSProperties, type ReactNode } from 'react';

export type { UiItemField, UiItemWorld } from './item-parts.tsx';

export interface UiFieldDecision {
  action: 'applied_auto' | 'adopted' | 'changed' | 'undone';
  /** 「改」之后展示给用户的可读值 */
  displayValue?: string;
  byName?: string | null;
  at?: string;
  /** 采纳负责人后在行末补充的提示（如「已通知周某」） */
  extraNote?: string;
}

export interface UiFieldMeta {
  sameAsCurrent?: boolean;
  ruleText?: string | null;
  decision?: UiFieldDecision | null;
  /** 禁用采纳 / 改 / 撤销的原因（例如「要有分派工单的权限」或「已经开修，到工单设置里换项目」） */
  disabledReason?: string | null;
}

export interface UiFieldContext {
  byKey: Partial<Record<UiFieldKey, UiFieldMeta>>;
  busyKey?: UiFieldKey | null;
  onAdopt?: (key: UiFieldKey) => void;
  onChange?: (key: UiFieldKey) => void;
  onUndo?: (key: UiFieldKey) => void;
  /** 有改成别的的：字段下面问一句以后是不是都这样 */
  onProposeRule?: () => void;
}

export interface UiMissingContext {
  /** 把 7 个缺失项键翻译为中文短名 */
  keyLabel: (key: UiMissingKey) => string;
  /** 缺信息块下方附加状态行（已问提单人 / 待确认 / 不支持回复 / 看留言） */
  renderStatus?: (props: UiProps<'missing'>) => ReactNode;
}

export interface UiCardProps {
  spec: UiSpec;
  /** 卡自己没写标题时用这个（定时的名字 / 团队同事分诊） */
  title: string;
  /** 标题右边的灰字（照哪份 Skill 出的） */
  note?: string;
  /** 卡片左上角图标：clock（定时 / 早报）或 team（团队同事分诊卡，青绿渐变双人图标） */
  icon?: 'clock' | 'team';
  /** 卡头最右额外动作（如分诊卡的「重新分诊」） */
  headerRight?: ReactNode;
  /** 卡底说明条（.cc-uis-foot） */
  footer?: ReactNode;
  /** 点了 `ticket:M-12` 这类引用 */
  onRef?: (ref: string) => void;
  /** 点了站内地址或本回合工具结果里的地址 */
  onLink?: (href: string) => void;
  /** 点了按钮：哪一块（元素编号），列表里的是第几条 */
  onAction?: (a: { block: string; item?: number; label: string }) => void;
  /** suggestion 场合的 field 交互上下文（写死的采纳 / 改 / 撤销，不是 AI 按钮） */
  fields?: UiFieldContext;
  /** suggestion 场合的 missing 渲染上下文 */
  missing?: UiMissingContext;
  /** 填字段、图片用到的；没给就只能看 */
  item?: UiItemWorld;
  /** 填的字段存好了 */
  onSaved?: () => void;
  /** 按钮点过、还在发 */
  busy?: boolean;
}

const tone = (t?: UiTone) => (t && t !== 'default' ? ` is-${t}` : '');

function formatFieldVal(v: string | string[] | null, sep: string): string {
  if (v === null) return '';
  return Array.isArray(v) ? v.join(sep) : v;
}

type BlockEntry = { id: string; el: UiElement };
type GroupedBlock = { kind: 'fields'; items: BlockEntry[] } | { kind: 'single'; item: BlockEntry };

/** 把相邻的 field 块收进同一个 `.cc-uis-fields` 容器，保持细分隔线与圆角底 */
function groupBlocks(blocks: BlockEntry[]): GroupedBlock[] {
  const out: GroupedBlock[] = [];
  for (const b of blocks) {
    const prev = out.at(-1);
    if (b.el.type === 'field') {
      if (prev?.kind === 'fields') prev.items.push(b);
      else out.push({ kind: 'fields', items: [b] });
    } else {
      out.push({ kind: 'single', item: b });
    }
  }
  return out;
}

export function UiCardBlocks(p: Omit<UiCardProps, 'title' | 'note'>) {
  const groups = groupBlocks(blocksOf(p.spec));
  const full: UiCardProps = { ...p, title: '' };
  return (
    <>
      {groups.map((g, gi) =>
        g.kind === 'fields' ? (
          <div key={`fields-${gi}`} className="cc-uis-fields">
            {g.items.map(({ id, el }) => (
              <FieldRow key={id} el={el} p={full} />
            ))}
          </div>
        ) : (
          <UiPart key={g.item.id} id={g.item.id} el={g.item.el} p={full} />
        ),
      )}
    </>
  );
}

export function UiCard(p: UiCardProps) {
  const root = p.spec.elements[p.spec.root];
  const rootTitle = (root?.props as { title?: string } | undefined)?.title;
  const title = p.icon === 'team' ? p.title : (rootTitle ?? p.title);
  const groups = groupBlocks(blocksOf(p.spec));
  return (
    <div className="cc-card cc-uis">
      <div className="cc-uis-hd">
        <span className={`cc-uis-ic${p.icon === 'team' ? ' is-team' : ''}`}>
          {p.icon === 'team' ? (
            <UsersIcon width={13} height={13} />
          ) : (
            <ClockIcon width={13} height={13} />
          )}
        </span>
        <span className="cc-uis-title">{title}</span>
        {p.note ? <span className="cc-uis-note">{p.note}</span> : null}
        {p.headerRight}
      </div>
      {groups.map((g, gi) =>
        g.kind === 'fields' ? (
          <Fragment key={`fields-${gi}`}>
            <div className="cc-uis-fields">
              {g.items.map(({ id, el }) => (
                <FieldRow key={id} el={el} p={p} />
              ))}
            </div>
            {p.fields?.onProposeRule ? <Always onOpen={p.fields.onProposeRule} /> : null}
          </Fragment>
        ) : (
          <UiPart key={g.item.id} id={g.item.id} el={g.item.el} p={p} />
        ),
      )}
      {p.footer ? <div className="cc-uis-foot">{p.footer}</div> : null}
    </div>
  );
}

/** 有改成别的的：问一句这类单以后是不是都这样分 */
function Always(p: { onOpen: () => void }) {
  const t = useT();
  return (
    <div className="cc-uis-always">
      <FlagIcon width={13} height={13} />
      <span className="grow">{t('triage.field.propose_prompt')}</span>
      <button type="button" className="cc-uis-link row g4" onClick={p.onOpen}>
        {t('triage.field.propose_link')}
        <ChevronRightIcon width={12} height={12} />
      </button>
    </div>
  );
}

function FieldRow({ el, p }: { el: UiElement; p: UiCardProps }) {
  const t = useT();
  const x = el.props as UiProps<'field'>;
  const sep = t('triage.sep');
  const meta = p.fields?.byKey[x.key];
  const dec = meta?.decision ?? null;
  const sameAsCurrent = meta?.sameAsCurrent ?? false;
  const curText = formatFieldVal(x.current, sep);
  const valText = formatFieldVal(x.value, sep);
  const showArrow = !!curText && !sameAsCurrent && curText !== valText;
  const disabledReason = meta?.disabledReason ?? null;
  const busy = !!p.busy || p.fields?.busyKey === x.key;
  const reasonTitle = [
    x.reason,
    x.quote ? t('triage.field.quote_wrap', { text: x.quote }) : '',
    meta?.ruleText ? t('triage.field.rule_tag', { text: meta.ruleText }) : '',
  ]
    .filter(Boolean)
    .join(' ');

  let actionNode: ReactNode = null;
  if (dec?.action === 'applied_auto') {
    actionNode = (
      <>
        <span className="cc-uis-done is-ok">
          <CheckIcon width={10} height={10} strokeWidth={2.8} />
          {t('triage.field.auto_applied')}
        </span>
        {p.fields?.onUndo ? (
          <button
            type="button"
            className="cc-btn cc-btn-xs cc-btn-ghost"
            disabled={busy || !!disabledReason}
            title={disabledReason ?? undefined}
            onClick={() => p.fields!.onUndo!(x.key)}
          >
            {t('triage.action.undo')}
          </button>
        ) : null}
      </>
    );
  } else if (dec?.action === 'adopted') {
    actionNode = (
      <span className="cc-uis-done is-ok">
        <CheckIcon width={10} height={10} strokeWidth={2.8} />
        {t('triage.field.adopted_by', { who: dec.byName ?? '', at: dec.at ?? '' })}
        {dec.extraNote ? <span className="t3"> · {dec.extraNote}</span> : null}
      </span>
    );
  } else if (dec?.action === 'changed') {
    actionNode = (
      <span className="cc-uis-done">
        <CheckIcon width={10} height={10} strokeWidth={2.8} />
        {t('triage.field.changed_by', {
          who: dec.byName ?? '',
          value: dec.displayValue ?? valText,
          at: dec.at ?? '',
        })}
      </span>
    );
  } else if (sameAsCurrent) {
    actionNode = (
      <span className="cc-uis-done is-ok">
        <CheckIcon width={10} height={10} strokeWidth={2.8} />
        {t('triage.field.no_change')}
      </span>
    );
  } else if (p.fields) {
    actionNode = (
      <>
        {p.fields.onAdopt ? (
          <button
            type="button"
            className="cc-btn cc-btn-xs cc-btn-pri"
            disabled={busy || !!disabledReason}
            title={disabledReason ?? undefined}
            onClick={() => p.fields!.onAdopt!(x.key)}
          >
            {t('triage.action.adopt')}
          </button>
        ) : null}
        {p.fields.onChange ? (
          <button
            type="button"
            className="cc-btn cc-btn-xs cc-btn-sec"
            disabled={busy || !!disabledReason}
            title={disabledReason ?? undefined}
            onClick={() => p.fields!.onChange!(x.key)}
          >
            {t('triage.action.change')}
          </button>
        ) : null}
      </>
    );
  }

  return (
    <Fragment>
      <div className="cc-uis-field">
        <span className="cc-uis-fk">{x.label}</span>
        <span className="cc-uis-fv">
          {showArrow ? <span className="cc-uis-was">{curText} →</span> : null}
          <b title={valText}>{valText}</b>
          {x.confidence === 'low' ? (
            <span className="cc-uis-low">{t('triage.confidence.low')}</span>
          ) : null}
        </span>
        <span className="cc-uis-why" title={reasonTitle}>
          {x.reason}
          {x.quote ? (
            <>
              {' '}
              <q>{x.quote}</q>
            </>
          ) : null}
          {meta?.ruleText ? (
            <>
              {' · '}
              <span className="t3">{t('triage.field.rule_tag', { text: meta.ruleText })}</span>
            </>
          ) : null}
        </span>
        <span className="cc-uis-fa">{actionNode}</span>
      </div>
    </Fragment>
  );
}

function UiPart({ id, el, p }: { id: string; el: UiElement; p: UiCardProps }) {
  const t = useT();
  switch (el.type) {
    case 'stats': {
      const x = el.props as UiProps<'stats'>;
      return (
        <div className="cc-uis-stats">
          {x.items.map((s, i) => (
            <div key={i} className="cc-uis-stat">
              <span className={`cc-uis-n${tone(s.tone)}`}>{s.value}</span>
              <span className="cc-uis-l">{s.label}</span>
            </div>
          ))}
        </div>
      );
    }
    case 'text': {
      const x = el.props as UiProps<'text'>;
      return <div className={`cc-uis-text${tone(x.tone)}`}>{x.text}</div>;
    }
    case 'list': {
      const x = el.props as UiProps<'list'>;
      return (
        <div className="col g6">
          {x.title ? <span className="cc-uis-sub">{x.title}</span> : null}
          <div className="cc-uis-list">
            {x.items.map((r, i) => {
              const name = (
                <span className="cc-uis-row-t">
                  <span className={tone(r.tone).trim() || undefined}>{r.title}</span>
                  {r.sub ? <span>{r.sub}</span> : null}
                </span>
              );
              return (
                <div key={i} className="cc-uis-row">
                  {r.ref && p.onRef ? (
                    <button
                      type="button"
                      className="cc-uis-open grow"
                      onClick={() => p.onRef!(r.ref!)}
                    >
                      {name}
                    </button>
                  ) : (
                    name
                  )}
                  {x.button && p.onAction ? (
                    <button
                      type="button"
                      className="cc-btn cc-btn-xs cc-btn-sec"
                      disabled={p.busy}
                      onClick={() => p.onAction!({ block: id, item: i, label: x.button!.label })}
                    >
                      {x.button.label}
                    </button>
                  ) : null}
                </div>
              );
            })}
          </div>
        </div>
      );
    }
    case 'table': {
      const x = el.props as UiProps<'table'>;
      return (
        <table className="cc-table">
          <thead>
            <tr>
              {x.columns.map((c, i) => (
                <th key={i}>{c}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {x.rows.map((r, i) => (
              <tr key={i}>
                {x.columns.map((_, j) => (
                  <td key={j}>{r[j] ?? ''}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      );
    }
    case 'progress': {
      // 和任务卡的步骤条同一个样子：做完打勾、走到这一步、没过打叉、没到空着；走到过的连线是绿的
      const x = el.props as UiProps<'progress'>;
      return (
        <div className="cc-uis-steps">
          {x.steps.map((s, i) => (
            <Fragment key={i}>
              {i ? <span className={`cc-uis-bar${s.state === 'todo' ? '' : ' is-ok'}`} /> : null}
              <span className={`cc-uis-step is-${s.state}`}>
                <span className="cc-uis-ck">
                  {s.state === 'done' ? (
                    <CheckIcon width={11} height={11} strokeWidth={2.6} />
                  ) : s.state === 'current' ? (
                    <LoaderIcon width={11} height={11} />
                  ) : s.state === 'failed' ? (
                    <CloseIcon width={10} height={10} />
                  ) : null}
                </span>
                {s.label}
              </span>
            </Fragment>
          ))}
        </div>
      );
    }
    case 'link': {
      const x = el.props as UiProps<'link'>;
      return p.onLink ? (
        <button type="button" className="cc-uis-link row g4" onClick={() => p.onLink!(x.href)}>
          {x.label}
          <ChevronRightIcon width={12} height={12} />
        </button>
      ) : null;
    }
    case 'button': {
      const x = el.props as UiProps<'button'>;
      return p.onAction ? (
        <button
          type="button"
          className="cc-btn cc-btn-sm cc-btn-sec cc-uis-act"
          disabled={p.busy}
          onClick={() => p.onAction!({ block: id, label: x.label })}
        >
          {x.label}
        </button>
      ) : null;
    }
    case 'fields':
      return (
        <FieldsPart
          data={el.props as { result_id: string | null; ticket_id: string; items: UiItemField[] }}
          {...(p.item ? { world: p.item } : {})}
          {...(p.onSaved ? { onSaved: p.onSaved } : {})}
        />
      );
    case 'image':
      return (
        <ImagePart
          items={(el.props as { items: { id: string; name: string }[] }).items}
          {...(p.item ? { world: p.item } : {})}
        />
      );
    case 'longtext':
      return <LongText text={String(el.props.text ?? '')} />;
    case 'missing': {
      const x = el.props as UiProps<'missing'>;
      const keyLabel = p.missing?.keyLabel ?? ((k: UiMissingKey) => k);
      return (
        <div className="cc-uis-miss">
          <span className="f13 w6" style={{ color: 'var(--ink-orange)' }}>
            {t('triage.missing.title', { n: x.keys.length })}
          </span>
          <div className="cc-uis-chips">
            {x.keys.map((k) => (
              <span key={k} className="cc-tag cc-tag-o">
                {keyLabel(k)}
              </span>
            ))}
          </div>
          {p.missing?.renderStatus ? p.missing.renderStatus(x) : null}
        </div>
      );
    }
    default:
      return <div className="cc-uis-old">{t('uis.old')}</div>;
  }
}

// ---------- form 场合（AC9c / AC9d 补充信息表单卡，tokens/components.css 12.3） ----------

const OTHER_SENTINEL = '__cc_other__';

export interface UiFormCardProps {
  spec: UiSpec;
  title: string;
  note?: string;
  footer?: ReactNode;
  icon?: 'clock' | 'team';
  /** 只读态（已提交或非提单人查看） */
  readOnly?: boolean;
  /** 已有答案回填 */
  initialAnswers?: Record<string, string | boolean>;
  busy?: boolean;
  error?: string | null;
  onSubmit?: (answers: Record<string, string | boolean>) => Promise<void> | void;
  onSkip?: () => Promise<void> | void;
}

export function UiFormCard(p: UiFormCardProps) {
  const t = useT();
  const root = p.spec.elements[p.spec.root];
  const rootProps = (root?.props ?? {}) as UiProps<'form'>;
  const title = rootProps.title ?? p.title;
  const blocks = useMemo(() => blocksOf(p.spec), [p.spec]);

  const initialState = useMemo(() => {
    const vals: Record<string, string | boolean> = {};
    const others: Record<string, string> = {};
    for (const { el } of blocks) {
      if (el.type === 'input') {
        const x = el.props as UiProps<'input'>;
        const init = p.initialAnswers?.[x.name];
        vals[x.name] = typeof init === 'string' ? init : (x.default ?? '');
      } else if (el.type === 'select') {
        const x = el.props as UiProps<'select'>;
        const init = p.initialAnswers?.[x.name];
        const str = typeof init === 'string' ? init : (x.default ?? '');
        const matches = x.options.some((o) => o.value === str);
        if (str && !matches && x.allow_other) {
          vals[x.name] = OTHER_SENTINEL;
          others[x.name] = str;
        } else {
          vals[x.name] = str;
          others[x.name] = '';
        }
      } else if (el.type === 'checkbox') {
        const x = el.props as UiProps<'checkbox'>;
        const init = p.initialAnswers?.[x.name];
        vals[x.name] = typeof init === 'boolean' ? init : (x.default ?? false);
      }
    }
    return { vals, others };
  }, [blocks, p.initialAnswers]);

  const [values, setValues] = useState<Record<string, string | boolean>>(initialState.vals);
  const [others, setOthers] = useState<Record<string, string>>(initialState.others);
  const [localError, setLocalError] = useState<string | null>(null);

  useEffect(() => {
    setValues(initialState.vals);
    setOthers(initialState.others);
    setLocalError(null);
  }, [initialState]);

  const submit = () => {
    if (p.readOnly || p.busy || !p.onSubmit) return;
    const out: Record<string, string | boolean> = {};
    for (const { el } of blocks) {
      if (el.type === 'input') {
        const x = el.props as UiProps<'input'>;
        const v = String(values[x.name] ?? '').trim();
        if (x.required && !v) {
          setLocalError(t('triage.form.required'));
          return;
        }
        if (v) out[x.name] = v.slice(0, x.max_length ?? 500);
      } else if (el.type === 'select') {
        const x = el.props as UiProps<'select'>;
        const raw = String(values[x.name] ?? '');
        if (raw === OTHER_SENTINEL) {
          const custom = (others[x.name] ?? '').trim();
          if (x.required && !custom) {
            setLocalError(t('triage.form.other_required'));
            return;
          }
          if (custom) out[x.name] = custom.slice(0, 500);
        } else {
          if (x.required && !raw) {
            setLocalError(t('triage.form.required'));
            return;
          }
          if (raw) out[x.name] = raw;
        }
      } else if (el.type === 'checkbox') {
        const x = el.props as UiProps<'checkbox'>;
        out[x.name] = Boolean(values[x.name]);
      }
    }
    setLocalError(null);
    void p.onSubmit(out);
  };

  const errMsg = p.error ?? localError;

  return (
    <div className="cc-card cc-uis">
      <div className="cc-uis-hd">
        <span className={`cc-uis-ic${p.icon === 'clock' ? '' : ' is-team'}`}>
          {p.icon === 'clock' ? (
            <ClockIcon width={13} height={13} />
          ) : (
            <UsersIcon width={13} height={13} />
          )}
        </span>
        <span className="cc-uis-title">{title}</span>
        {p.note ? <span className="cc-uis-note">{p.note}</span> : null}
      </div>
      <div className="cc-uis-form">
        {blocks.map(({ id, el }) => {
          if (el.type === 'input') {
            const x = el.props as UiProps<'input'>;
            const val = String(values[x.name] ?? '');
            const maxLen = x.max_length ?? 500;
            return (
              <div key={id} className="cc-uis-q1">
                <label className="cc-uis-ql" htmlFor={`uis-in-${id}`}>
                  {x.label}
                  {x.required ? (
                    <span style={{ color: 'var(--ink-red)', marginLeft: 3 }}>*</span>
                  ) : null}
                </label>
                {x.multiline ? (
                  <textarea
                    id={`uis-in-${id}`}
                    className="cc-input"
                    rows={3}
                    maxLength={maxLen}
                    disabled={p.readOnly || p.busy}
                    placeholder={x.placeholder}
                    value={val}
                    style={{ height: 'auto', padding: '8px 10px', lineHeight: 1.5 }}
                    onChange={(e) => setValues((cur) => ({ ...cur, [x.name]: e.target.value }))}
                  />
                ) : (
                  <input
                    id={`uis-in-${id}`}
                    className="cc-input"
                    type="text"
                    maxLength={maxLen}
                    disabled={p.readOnly || p.busy}
                    placeholder={x.placeholder}
                    value={val}
                    onChange={(e) => setValues((cur) => ({ ...cur, [x.name]: e.target.value }))}
                  />
                )}
              </div>
            );
          }
          if (el.type === 'select') {
            const x = el.props as UiProps<'select'>;
            const val = String(values[x.name] ?? '');
            return (
              <div key={id} className="cc-uis-q1">
                <label className="cc-uis-ql" htmlFor={`uis-sel-${id}`}>
                  {x.label}
                  {x.required ? (
                    <span style={{ color: 'var(--ink-red)', marginLeft: 3 }}>*</span>
                  ) : null}
                </label>
                <select
                  id={`uis-sel-${id}`}
                  className="cc-select"
                  disabled={p.readOnly || p.busy}
                  value={val}
                  onChange={(e) => setValues((cur) => ({ ...cur, [x.name]: e.target.value }))}
                >
                  <option value="">{t('triage.form.choose')}</option>
                  {x.options.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                  {x.allow_other ? (
                    <option value={OTHER_SENTINEL}>
                      {x.other_placeholder || t('triage.form.other')}
                    </option>
                  ) : null}
                </select>
                {x.allow_other && val === OTHER_SENTINEL ? (
                  <input
                    className="cc-input"
                    type="text"
                    maxLength={500}
                    disabled={p.readOnly || p.busy}
                    placeholder={x.other_placeholder || t('triage.form.other')}
                    value={others[x.name] ?? ''}
                    onChange={(e) => setOthers((cur) => ({ ...cur, [x.name]: e.target.value }))}
                  />
                ) : null}
              </div>
            );
          }
          if (el.type === 'checkbox') {
            const x = el.props as UiProps<'checkbox'>;
            const checked = Boolean(values[x.name]);
            return (
              <div key={id} className="cc-uis-q1">
                <div className="row g8">
                  <button
                    type="button"
                    role="checkbox"
                    aria-checked={checked}
                    aria-label={x.label}
                    disabled={p.readOnly || p.busy}
                    className={`cc-checkbox${checked ? ' is-checked' : ''}${p.readOnly || p.busy ? ' is-disabled' : ''}`}
                    onClick={() => setValues((cur) => ({ ...cur, [x.name]: !checked }))}
                  >
                    {checked ? <CheckBoldIcon width={11} height={11} /> : null}
                  </button>
                  <span className="cc-uis-ql">{x.label}</span>
                </div>
              </div>
            );
          }
          return <UiPart key={id} id={id} el={el} p={{ spec: p.spec, title }} />;
        })}
        {errMsg ? (
          <div className="f12" style={{ color: 'var(--ink-red)' }}>
            {errMsg}
          </div>
        ) : null}
        {!p.readOnly && (p.onSubmit || p.onSkip) ? (
          <div className="row g8" style={{ paddingTop: 2 }}>
            {p.onSubmit ? (
              <button
                type="button"
                className="cc-btn cc-btn-sm cc-btn-pri"
                disabled={p.busy}
                onClick={submit}
              >
                {rootProps.submit_label ?? t('triage.form.submit')}
              </button>
            ) : null}
            {p.onSkip ? (
              <button
                type="button"
                className="cc-btn cc-btn-sm cc-btn-sec"
                disabled={p.busy}
                onClick={() => void p.onSkip!()}
              >
                {rootProps.skip_label ?? t('triage.form.skip')}
              </button>
            ) : null}
          </div>
        ) : null}
      </div>
      {p.footer ? <div className="cc-uis-foot">{p.footer}</div> : null}
    </div>
  );
}

type LayoutProps = Pick<
  UiCardProps,
  'onAction' | 'onLink' | 'onRef' | 'busy' | 'item' | 'onSaved'
> & {
  view: { spec: UiSpec | null } | null;
  onRetry?: () => void;
  toolbar?: ReactNode;
  mobile?: boolean;
};
export function UiLayout({ view, onRetry, toolbar, mobile, ...handlers }: LayoutProps) {
  const t = useT();
  const [selected, select] = useState('');
  const spec = view?.spec;
  if (!view)
    return (
      <div className="cc-card cc-uis cc-uis-load">
        {[1, 0.86, 0.72].map((n) => (
          <div key={n} className="cc-skeleton" style={{ width: n * 100 + '%' }} />
        ))}
      </div>
    );
  if (!spec) return null;
  const elements = spec.elements;
  const root = elements[spec.root];
  const tabs = elements[root?.children?.[0] ?? ''];
  const keys = tabs?.type === 'tabs' ? (tabs.children ?? []) : [];
  const current = keys.includes(selected) ? selected : keys[0];
  const unknown = <div className="cc-uis-old">{t('uis.old')}</div>;
  function draw(id: string): ReactNode {
    const el = elements[id];
    if (!el) return unknown;
    const children = el.children ?? [];
    const { title, note, empty, state } = el.props as Record<string, string>;
    const content = () => children.map((k) => <Fragment key={k}>{draw(k)}</Fragment>);
    switch (el.type) {
      case 'page':
      case 'tab':
        return content();
      case 'group':
        return (
          <div className="cc-uis-group">
            {title && <div className="cc-uis-group-t">{title}</div>}
            {content()}
          </div>
        );
      case 'cols':
        return (
          <div
            className="cc-uis-cols"
            style={{ '--cols': mobile ? 1 : children.length } as CSSProperties}
          >
            {content()}
          </div>
        );
      case 'card':
        return (
          <div className="cc-card cc-uis is-fill" style={{ width: '100%', alignSelf: 'stretch' }}>
            {(title || note) && (
              <div className="cc-uis-hd">
                <span className="cc-uis-title">{title}</span>
                <span className="cc-uis-note">{note}</span>
              </div>
            )}
            {children.some((k) => !LAYOUT_CHILDREN.card!.includes(elements[k]?.type ?? '')) ? (
              unknown
            ) : state === 'failed' ? (
              <div className="cc-uis-fail">
                <AlertIcon width={16} height={16} />
                <span className="grow">{t('ly.failed')}</span>
                {onRetry && (
                  <button className="cc-btn cc-btn-xs cc-btn-sec" onClick={onRetry}>
                    {t('ly.retry')}
                  </button>
                )}
              </div>
            ) : state === 'empty' ? (
              <div className="cc-uis-empty">
                {empty ||
                  t(
                    children.length && children.every((k) => elements[k]?.type === 'image')
                      ? 'uis.no_images'
                      : 'ly.empty',
                  )}
              </div>
            ) : (
              children.map((k) => (
                <UiPart
                  key={k}
                  id={k}
                  el={elements[k]!}
                  p={{ spec: spec!, title: '', ...handlers }}
                />
              ))
            )}
          </div>
        );
      default:
        return unknown;
    }
  }
  return (
    <div className="cc-uis-page">
      {current || toolbar ? (
        <div className="row g8">
          {current && (
            <Seg
              size="xs"
              value={current}
              onChange={select}
              items={keys.map((key) => ({ key, label: String(elements[key]?.props.label ?? '') }))}
            />
          )}
          <div className="grow" />
          {toolbar}
        </div>
      ) : null}
      {draw(current ?? spec.root)}
    </div>
  );
}
