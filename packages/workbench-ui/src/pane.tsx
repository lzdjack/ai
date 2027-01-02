// 全局 AI 和项目右边那一块（docs/10 §17.16 第 28、30、31 条；图 PC-全局AI、PC-全局AI-资料、PC-项目-资料）：「任务」「资料」两个标签。窗口窄于 1000
// 时平时收着，点对话头上的「任务」盖在对话上面，左上角能返回。
import { ChevronLeftIcon, ScrollArea, Seg, useT } from '@cloudcraft/ui-kit';
import { useState, type ReactNode } from 'react';

export function usePane() {
  const t = useT();
  const [tab, setTab] = useState<'tasks' | 'files'>('tasks');
  const [open, setOpen] = useState(false);
  return {
    tab,
    setTab,
    open,
    close: () => setOpen(false),
    /** 窄窗口时放在对话头上 */
    button: (
      <button
        type="button"
        className="cc-btn cc-btn-sm cc-btn-sec pj-narrow"
        aria-expanded={open}
        onClick={() => setOpen(true)}
      >
        {t('pj.tasks')}
      </button>
    ),
  };
}

export function SidePane(p: {
  pane: ReturnType<typeof usePane>;
  /** 「任务」标签右边的按钮 */
  extra?: ReactNode;
  tasks: ReactNode;
  files: ReactNode;
}) {
  const t = useT();
  const { tab, setTab, open, close } = p.pane;
  return (
    <aside
      className={`glass panel col pj-side${open ? ' is-open' : ''}`}
      aria-label={t(`pj.${tab}`)}
      onKeyDown={(e) => {
        if (e.key !== 'Escape' || !open || e.defaultPrevented) return;
        e.preventDefault();
        close();
      }}
    >
      <header className="row g8 pj-hd">
        <button
          type="button"
          className="cc-icon-btn pj-narrow"
          aria-label={t('pj.back_chat')}
          onClick={close}
        >
          <ChevronLeftIcon width={19} height={19} />
        </button>
        <Seg
          size="sm"
          value={tab}
          onChange={setTab}
          items={[
            { key: 'tasks', label: t('pj.tasks') },
            { key: 'files', label: t('pj.files') },
          ]}
        />
        <span className="grow" />
        {tab === 'tasks' ? p.extra : null}
      </header>
      <ScrollArea className="grow" style={{ minHeight: 0 }}>
        <div className="pj-side-bd">{tab === 'tasks' ? p.tasks : p.files}</div>
      </ScrollArea>
    </aside>
  );
}

/** 「资料」里的一段：名字、右边的按钮、内容 */
export function Group(p: {
  title: string;
  act?: { name: string; run: () => void } | undefined;
  children: ReactNode;
}) {
  return (
    <section>
      <div className="wk-gh">
        <span className="grow">{p.title}</span>
        {p.act ? (
          <button type="button" className="cc-btn cc-btn-xs cc-btn-ghost" onClick={p.act.run}>
            {p.act.name}
          </button>
        ) : null}
      </div>
      {p.children}
    </section>
  );
}

/** 「资料」里的一行 */
export function Item(p: { icon: ReactNode; name: string; sub: string; onOpen?: () => void }) {
  const body = (
    <>
      {p.icon}
      <span className="col grow" style={{ minWidth: 0 }}>
        <span className="w6 ell">{p.name}</span>
        <span className="f12 t3 ell">{p.sub}</span>
      </span>
    </>
  );
  return p.onOpen ? (
    <button type="button" className="row g12 pj-item" onClick={p.onOpen}>
      {body}
    </button>
  ) : (
    <div className="row g12 pj-item">{body}</div>
  );
}

/** 一句话都还没说过时：一个标题、一句话、几个现成的 */
export function Hello(p: { title: string; sub: string; children?: ReactNode }) {
  return (
    <div className="col g8 pj-hello">
      <div className="w7">{p.title}</div>
      <div className="f14 t2">{p.sub}</div>
      <div className="row g8 wk-wrap">{p.children}</div>
    </div>
  );
}
