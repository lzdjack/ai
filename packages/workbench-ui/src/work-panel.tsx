// 打开一件任务时右边那一块（docs/10 §17.16 第 24、30、33、38 条；01 §10.28；图 PC-项目-看Bug结果、PC-项目-打开菜单、PC-项目-放大看）：
// 头上是标题和「打开」，打开过的内容排成标签，底部最多一个按钮和一个输入框。有单号的、没有单号的、还不知道放哪的都用它，里面放什么由外面给。
import type { WorkDetail, WorkRow } from '@cloudcraft/core-protocol';
import {
  ArrowUpIcon,
  ChevronDownIcon,
  ChevronLeftIcon,
  CloseIcon,
  CodeIcon,
  ExpandIcon,
  ImageIcon,
  LayersIcon,
  ListIcon,
  LoaderIcon,
  PackageIcon,
  RocketIcon,
  ScrollArea,
  SparkleIcon,
  TerminalIcon,
  useT,
  type Translate,
} from '@cloudcraft/ui-kit';
import {
  Fragment,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactElement,
  type ReactNode,
} from 'react';
import type { WorkTab } from './tabs/index.ts';
import { workText } from './work-list.tsx';

type Tone = 'b' | 't' | 'o' | 'n' | 'g';
/** 标题右边那个词：和列表里在哪一组是同一回事 */
export function workTag(r: Pick<WorkRow, 'group' | 'warn'>, t: Translate) {
  const held = r.group === 'stopped' || (r.group === 'needs_you' && r.warn);
  const tone: Tone = held
    ? r.warn
      ? 'o'
      : 'n'
    : r.group === 'needs_you'
      ? 'b'
      : r.group === 'going'
        ? 't'
        : 'g';
  return { tone, text: t(held ? 'pj.tag.stopped' : `work.group.${r.group}`) };
}

const ICON: Record<string, (p: { width: number; height: number }) => ReactElement> = {
  code: CodeIcon,
  evidence: ImageIcon,
  log: TerminalIcon,
  release: RocketIcon,
  info: ListIcon,
};

/** ↑↓ 在菜单里走 */
function step(e: KeyboardEvent<HTMLElement>) {
  if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
  e.preventDefault();
  const all = [...e.currentTarget.querySelectorAll<HTMLElement>('[role="menuitem"]')];
  const i = all.indexOf(document.activeElement as HTMLElement);
  const to = e.key === 'ArrowDown' ? i + 1 : i < 0 ? all.length - 1 : i - 1;
  all[(to + all.length) % all.length]?.focus();
}

function OpenMenu(p: {
  items: WorkTab[];
  onPick: (key: string) => void;
  /** 已经放大了就没有这一项 */
  onBig?: (() => void) | undefined;
  /** `back`：焦点回到「打开」上 */
  onClose: (back: boolean) => void;
}) {
  const t = useT();
  const box = useRef<HTMLDivElement>(null);
  const shut = useRef(p.onClose);
  shut.current = p.onClose;
  useEffect(() => {
    box.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus();
    // 点别处就收起来；点「打开」自己由它收
    const away = (e: PointerEvent) => {
      const at = e.target as Element;
      if (!box.current?.contains(at) && !at.closest('[aria-haspopup="menu"]')) shut.current(false);
    };
    document.addEventListener('pointerdown', away);
    return () => document.removeEventListener('pointerdown', away);
  }, []);
  const own = p.items.filter((x) => x.from === 'own');
  const added = p.items.filter((x) => x.from !== 'own');
  const row = (x: WorkTab) => {
    const Icon = ICON[x.key] ?? (x.from === 'team' ? LayersIcon : PackageIcon);
    return (
      <button
        key={x.key}
        type="button"
        role="menuitem"
        className="cc-menu-item"
        onPointerEnter={x.prepare}
        onFocus={x.prepare}
        onClick={() => p.onPick(x.key)}
      >
        <Icon width={15} height={15} />
        <span className="cc-mi-main">
          <span className="ell">{x.label}</span>
          {x.by ? <em className="ell">{t('pj.from_plugin', { name: x.by })}</em> : null}
        </span>
      </button>
    );
  };
  return (
    <div
      ref={box}
      className="cc-menu wp-menu"
      role="menu"
      aria-label={t('pj.open')}
      onKeyDown={(e) => {
        step(e);
        if (e.key !== 'Escape') return;
        e.preventDefault();
        p.onClose(true);
      }}
    >
      {own.map(row)}
      {added.length ? <div className="cc-menu-divider" /> : null}
      {added.map(row)}
      {p.onBig ? (
        <>
          <div className="cc-menu-divider" />
          <button type="button" role="menuitem" className="cc-menu-item" onClick={p.onBig}>
            <ExpandIcon width={15} height={15} />
            {t('pj.big')}
          </button>
        </>
      ) : null}
    </div>
  );
}

export interface WorkPanelProps {
  title: string;
  /** 标题下面一行：谁提的 */
  sub?: string | null;
  tag?: { tone: Tone; text: string } | null;
  /** 标题后面：插件的小标签、AI 刚改过几处 */
  badges?: ReactNode;
  onBack: () => void;
  /** 「打开」里有什么；没有 `tabs` 的没有「打开」 */
  tabs?: {
    first: WorkTab;
    menu: WorkTab[];
    /** 打开过、没关掉的 */
    opened: WorkTab[];
    on: string;
    onTab: (key: string) => void;
    onClose: (key: string) => void;
  };
  big: boolean;
  onBig: (big: boolean) => void;
  /** 标签下面通栏的一条 */
  banner?: ReactNode;
  foot?: ReactNode;
  /** 自己会滚的内容：代码改动、证据这些标签 */
  flat?: boolean | undefined;
  children: ReactNode;
}

export function WorkPanel(p: WorkPanelProps) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const { tabs, big } = p;
  const shut = (back: boolean) => {
    setOpen(false);
    if (back) button.current?.focus();
  };
  // 放大时能打开的都排成标签，不用再进菜单
  const row = tabs
    ? big
      ? [tabs.first, ...tabs.menu, ...tabs.opened.filter((x) => !tabs.menu.some(same(x)))]
      : tabs.opened.length
        ? [tabs.first, ...tabs.opened]
        : []
    : [];
  return (
    <aside
      className={`glass panel col wp${big ? ' is-big' : tabs && tabs.on !== 'chat' ? ' is-more' : ''}`}
      aria-label={p.title}
    >
      <header className="row pj-hd wp-hd">
        <button
          type="button"
          className="cc-icon-btn"
          aria-label={t('pj.back_list')}
          onClick={p.onBack}
        >
          <ChevronLeftIcon width={19} height={19} />
        </button>
        <div className="col grow" style={{ minWidth: 0 }}>
          <div className="row g8">
            <h1 className="ell" title={p.title}>
              {p.title}
            </h1>
            {p.badges}
          </div>
          {p.sub ? <div className="f12 t3 ell">{p.sub}</div> : null}
        </div>
        {p.tag ? <span className={`cc-tag cc-tag-${p.tag.tone}`}>{p.tag.text}</span> : null}
        {!tabs ? null : big ? (
          <button
            type="button"
            className="cc-icon-btn"
            aria-label={t('pj.small')}
            title={t('pj.small')}
            onClick={() => p.onBig(false)}
          >
            <CloseIcon width={17} height={17} />
          </button>
        ) : (
          <button
            ref={button}
            type="button"
            className="cc-btn cc-btn-sm cc-btn-sec"
            aria-haspopup="menu"
            aria-expanded={open}
            onClick={() => setOpen(!open)}
          >
            {t('pj.open')}
            <ChevronDownIcon width={13} height={13} />
          </button>
        )}
      </header>
      {open && tabs ? (
        <OpenMenu
          items={tabs.menu}
          onPick={(key) => {
            setOpen(false);
            tabs.onTab(key);
          }}
          onBig={() => {
            setOpen(false);
            p.onBig(true);
          }}
          onClose={shut}
        />
      ) : null}
      {tabs && row.length ? (
        <div className="wp-tabs">
          {row.map((x) => (
            <Fragment key={x.key}>
              <span className={`wp-tab${x.key === tabs.on ? ' is-on' : ''}`}>
                <button
                  type="button"
                  aria-current={x.key === tabs.on ? 'page' : undefined}
                  onPointerEnter={x.prepare}
                  onClick={() => tabs.onTab(x.key)}
                >
                  {x.label}
                </button>
                {big || x.key === tabs.first.key ? null : (
                  <button
                    type="button"
                    className="wp-x"
                    aria-label={t('pj.close_tab', { name: x.label })}
                    onClick={() => tabs.onClose(x.key)}
                  >
                    <CloseIcon width={11} height={11} />
                  </button>
                )}
              </span>
            </Fragment>
          ))}
        </div>
      ) : null}
      {p.banner}
      {/* 换标签从头看 */}
      {p.flat ? (
        <div key={tabs?.on} className="col grow wp-flat">
          {p.children}
        </div>
      ) : (
        <ScrollArea key={tabs?.on} className="grow" style={{ minHeight: 0 }}>
          <div className="col wp-body">{p.children}</div>
        </ScrollArea>
      )}
      {p.foot}
    </aside>
  );
}
const same = (a: WorkTab) => (b: WorkTab) => a.key === b.key;

/** 一句话都发不出去、也没有按钮时不占地方 */
export function WorkFoot(p: {
  note: string | null;
  /** 那一个按钮；没有按钮时只写在等谁 */
  main?: {
    label: string;
    icon?: ReactNode;
    quiet?: boolean;
    disabled?: boolean;
    run: () => void;
  } | null;
  busy: boolean;
  /** 刚才那一下没成，为什么 */
  error: string | null;
  say?: {
    /** 在说哪一件 */
    no: string | null;
    hint: string;
    /** 这句话还指着哪里 */
    refs?: ReactNode;
    /** 存下了才清掉输入框 */
    onSend: (text: string) => Promise<unknown>;
  } | null;
  /** 开口说不了话时写为什么 */
  sendError: (e: unknown) => string;
  /** AI 改过这件任务几次；正写到一半时说一声，写的还在 */
  edits?: number;
  /** 上面改了一半、还没交出去 */
  changing?: boolean;
}) {
  const t = useT();
  const { main, say } = p;
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const error = failed ?? p.error;
  const writing = !!text.trim() || !!p.changing;
  const [touched, setTouched] = useState(false);
  useEffect(() => {
    if (p.edits && writing) setTouched(true);
    // 只看新改的一次：改完才开始写的不算
  }, [p.edits]);
  useEffect(() => {
    if (!writing) setTouched(false);
  }, [writing]);
  if (!p.note && !main && !say && !error) return null;
  const ready = !!text.trim() && !sending;
  const send = () => {
    if (!say || !ready) return;
    setSending(true);
    setFailed(null);
    say
      .onSend(text.trim())
      .then(
        () => setText(''),
        (e: unknown) => setFailed(p.sendError(e)),
      )
      .finally(() => setSending(false));
  };
  return (
    <div className="wp-foot">
      {p.note || main ? (
        <div className="wp-do">
          <span className="grow">{p.note}</span>
          {main ? (
            <button
              type="button"
              className={`cc-btn cc-btn-md cc-btn-${main.quiet ? 'sec' : 'pri'}`}
              disabled={p.busy || main.disabled}
              onClick={main.run}
            >
              {p.busy ? <LoaderIcon width={13} height={13} className="aic-spin" /> : main.icon}
              {main.label}
            </button>
          ) : null}
        </div>
      ) : null}
      {error ? (
        <div className="f12 aic-err" role="alert">
          {error}
        </div>
      ) : null}
      {touched ? (
        <div className="row g6 f12 t3 wp-touched" role="status">
          <SparkleIcon width={12} height={12} />
          {t('wb.ai.touched')}
        </div>
      ) : null}
      {say ? (
        <>
          {say.refs}
          <form
            className="wp-box"
            onSubmit={(e) => {
              e.preventDefault();
              send();
            }}
          >
            {say.no ? <span className="wp-no mono">{say.no}</span> : <span />}
            <input
              value={text}
              maxLength={100_000}
              aria-label={say.hint}
              placeholder={say.hint}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => {
                // 输入法里选字的回车不算发送
                if (e.key === 'Enter' && e.nativeEvent.isComposing) e.preventDefault();
              }}
            />
            <button type="submit" className="aic-send" aria-label={t('aic.send')} disabled={!ready}>
              <ArrowUpIcon width={17} height={17} strokeWidth={2.4} />
            </button>
          </form>
        </>
      ) : null}
    </div>
  );
}

/** 底部按钮旁边那句、输入框里的提示；时间按看的人的时区写 */
export const footText = (d: WorkDetail, t: Translate) => ({
  note: d.foot.note && workText(d.foot.note, t),
  hint: d.say && workText(d.say.hint, t),
});
