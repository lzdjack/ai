// JSON 界面库的 PC 渲染器（docs/06 §16.19）：按 ui-spec 的清单画一张卡，零件只用 `.cc-uis-*`（tokens/components.css）。
// 卡里的数据由后端校验过；这里只管画。点开引用、站内链接、按钮都交给用的地方：按钮只报「点了哪一块的哪一条」，
// 由用的地方带上引用发进主对话，按点的人走正常的调工具流程（后端从存着的卡里取工具和参数，不信前端）。
import {
  CheckIcon,
  AlertIcon,
  Seg,
  ChevronRightIcon,
  ClockIcon,
  CloseIcon,
  LoaderIcon,
  useT,
} from '@cloudcraft/ui-kit';
import {
  blocksOf,
  type UiElement,
  type UiProps,
  type UiSpec,
  type UiTone,
} from '@cloudcraft/ui-spec';
import { Fragment, useState, type CSSProperties, type ReactNode } from 'react';

export interface UiCardProps {
  spec: UiSpec;
  /** 卡自己没写标题时用这个（定时的名字） */
  title: string;
  /** 标题右边的灰字（照哪份 Skill 出的） */
  note?: string;
  /** 点了 `ticket:M-12` 这类引用 */
  onRef?: (ref: string) => void;
  /** 点了站内地址或本回合工具结果里的地址 */
  onLink?: (href: string) => void;
  /** 点了按钮：哪一块（元素编号），列表里的是第几条 */
  onAction?: (a: { block: string; item?: number; label: string }) => void;
  /** 按钮点过、还在发 */
  busy?: boolean;
}

const tone = (t?: UiTone) => (t && t !== 'default' ? ` is-${t}` : '');

export function UiCardBlocks(p: Omit<UiCardProps, 'title' | 'note'>) {
  return (
    <>
      {blocksOf(p.spec).map(({ id, el }) => (
        <UiPart key={id} id={id} el={el} p={{ ...p, title: '' }} />
      ))}
    </>
  );
}

export function UiCard(p: UiCardProps) {
  const root = p.spec.elements[p.spec.root];
  const title = (root?.props as { title?: string } | undefined)?.title ?? p.title;
  return (
    <div className="cc-card cc-uis">
      <div className="cc-uis-hd">
        <span className="cc-uis-ic">
          <ClockIcon width={13} height={13} />
        </span>
        <span className="cc-uis-title">{title}</span>
        {p.note ? <span className="cc-uis-note">{p.note}</span> : null}
      </div>
      {blocksOf(p.spec).map(({ id, el }) => (
        <UiPart key={id} id={id} el={el} p={p} />
      ))}
    </div>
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
    default:
      return <div className="cc-uis-old">{t('uis.old')}</div>;
  }
}

type LayoutProps = Pick<UiCardProps, 'onAction' | 'onLink' | 'onRef' | 'busy'> & {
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
            {children.some(
              (k) =>
                !['text', 'stats', 'list', 'table', 'link', 'button'].includes(
                  elements[k]?.type ?? '',
                ),
            ) ? (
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
              <div className="cc-uis-empty">{empty || t('ly.empty')}</div>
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
