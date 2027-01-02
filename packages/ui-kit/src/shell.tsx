// PC shell (01 §3, approved design PC-主界面): top bar 64px, icon-only Dock, three glass panels.
import { Fragment, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import projectIcon from './assets/dock-project.svg';
import releaseIcon from './assets/dock-release.svg';
import settingsIcon from './assets/dock-settings.svg';
import { useT } from './i18n.tsx';
import {
  BotIcon,
  ChevronDownIcon,
  DockAiIcon,
  DockMarketIcon,
  DockSkillsIcon,
  LogoIcon,
  SearchIcon,
  SparkleIcon,
} from './icons.tsx';
import { Avatar } from './primitives.tsx';

export const IS_MAC = /Macintosh|iPhone|iPad/.test(globalThis.navigator?.userAgent ?? '');
/** the search shortcut as the keys are named on this computer */
export const SEARCH_KEY = IS_MAC ? '⌘F' : 'Ctrl+F';

export function AppShell(p: { topBar: ReactNode; dock: ReactNode; children: ReactNode }) {
  return (
    <div className="root cc-shell">
      {p.topBar}
      <div className="cc-panels">{p.children}</div>
      {p.dock}
    </div>
  );
}

export interface StatusPillProps {
  /** what the pill is about (a source's connector id): two of them may read the same */
  id: string;
  text: string;
  /** dot colour token, e.g. var(--green); none for the Bot pill */
  dot?: string;
  warn?: boolean;
  bot?: boolean;
  /** opens what the pill is about */
  onOpen?: () => void;
}

/** the source pills the top bar shows at most (01 §3.1); the rest go behind 「+N」 */
const PILLS_OUTSIDE = 2;
/** what the search box keeps: its placeholder and the shortcut on one line */
const SEARCH_MIN = 260;

function StatusPill({
  s,
  inMenu,
  onOpen,
}: {
  s: StatusPillProps;
  inMenu?: boolean;
  onOpen?: () => void;
}) {
  const cls = `${inMenu ? 'cc-menu-item cc-status-row' : 'pill glass cc-status-pill'}${s.warn ? ' is-warn' : ''}`;
  const body = (
    <>
      {s.bot ? <BotIcon /> : <span className="dot" style={{ background: s.dot }} />}
      <span className="ell">{s.text}</span>
    </>
  );
  return onOpen ? (
    <button type="button" className={`${cls} is-link`} title={s.text} onClick={onOpen}>
      {body}
    </button>
  ) : (
    <span className={cls} title={s.text}>
      {body}
    </span>
  );
}

/** 「+N」 in the top bar: what does not fit, in a menu. `children` gets what closes it. */
export function MorePills(p: {
  count: number;
  label: string;
  warn?: boolean;
  children: (close: () => void) => ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const close = () => setOpen(false);
  return (
    <span className="cc-status-more-box">
      <button
        type="button"
        className={`pill glass cc-status-pill cc-status-more${p.warn ? ' is-warn' : ''}`}
        aria-expanded={open}
        aria-label={p.label}
        onClick={() => setOpen(!open)}
      >
        +{p.count}
        <ChevronDownIcon width={12} height={12} />
      </button>
      {open ? (
        <>
          <div className="ik-popscrim" onClick={close} />
          <div className="cc-menu ik-pop" style={{ right: 0, minWidth: 200 }}>
            {p.children(close)}
          </div>
        </>
      ) : null}
    </span>
  );
}

/**
 * How many source pills stand outside: PILLS_OUTSIDE, fewer while the search box would get less than
 * SEARCH_MIN. Counted again when the bar, the plugins' capsules or the pills change; the steps down
 * happen in layout effects, so none of them is painted. -1: with every pill folded there is still too
 * little room, and the plugins' capsules get shorter.
 */
function usePillsOutside(pills: string) {
  const bar = useRef<HTMLDivElement>(null);
  const search = useRef<HTMLDivElement>(null);
  const widgets = useRef<HTMLSpanElement>(null);
  const [fit, setFit] = useState({ outside: PILLS_OUTSIDE });
  useLayoutEffect(() => {
    // a new object each time: counting starts over even from the same number
    const again = () => setFit({ outside: PILLS_OUTSIDE });
    again();
    const seen = new ResizeObserver(again);
    if (bar.current) seen.observe(bar.current);
    if (widgets.current) seen.observe(widgets.current);
    return () => seen.disconnect();
  }, [pills]);
  useLayoutEffect(() => {
    if (fit.outside >= 0 && search.current && search.current.clientWidth < SEARCH_MIN)
      setFit({ outside: fit.outside - 1 });
  }, [fit]);
  return { bar, search, widgets, outside: fit.outside };
}

export function TopBar(p: {
  status: StatusPillProps[];
  user: { name: string; initial: string };
  /** the notification bell and its drawer, left of the avatar */
  bell?: ReactNode;
  /** the avatar with its account menu; a plain avatar without it */
  account?: ReactNode;
  /** plugins' read-only capsules (topbar.widgets), right of the status pills */
  widgets?: ReactNode;
  /** the search box that works; without it (the demo) only its picture */
  search?: ReactNode;
}) {
  const t = useT();
  const bots = p.status.filter((s) => s.bot);
  // the ones to look at first: they are the last to fold
  const sources = p.status
    .filter((s) => !s.bot)
    .sort((a, b) => Number(b.warn ?? false) - Number(a.warn ?? false));
  const fit = usePillsOutside(sources.map((s) => `${s.id} ${s.text}`).join('\n'));
  const outside = Math.max(0, fit.outside);
  const folded = sources.slice(outside);
  return (
    <div className={`row cc-topbar${fit.outside < 0 ? ' is-tight' : ''}`} ref={fit.bar}>
      <div className="row g8" style={{ width: 330, flex: 'none' }}>
        <span className="cc-brand">
          <span className="cc-logo">
            <LogoIcon />
            <SparkleIcon className="spk" />
          </span>
          <span className="cc-brand-name">
            <b>{t('app.name')}</b>
            <em>{t('app.name_latin')}</em>
          </span>
        </span>
      </div>
      <div className="grow row cc-topbar-mid" ref={fit.search}>
        {p.search ?? (
          <div className="row g8 cc-topsearch">
            <SearchIcon />
            <span className="f13 grow ell">{t('shell.search.placeholder')}</span>
            <span className="kbd">{SEARCH_KEY}</span>
          </div>
        )}
      </div>
      <div className="row g8 cc-topbar-end">
        {[...bots, ...sources.slice(0, outside)].map((s) => (
          <StatusPill key={s.id} s={s} onOpen={s.onOpen} />
        ))}
        {folded.length ? (
          <MorePills
            count={folded.length}
            label={t('shell.status.more', { count: folded.length })}
            warn={folded.some((s) => s.warn)}
          >
            {(close) =>
              folded.map((s) => (
                <StatusPill
                  key={s.id}
                  s={s}
                  inMenu
                  onOpen={
                    s.onOpen &&
                    (() => {
                      close();
                      s.onOpen!();
                    })
                  }
                />
              ))
            }
          </MorePills>
        ) : null}
        {p.widgets ? (
          <span className="row g8 cc-topbar-widgets" ref={fit.widgets}>
            {p.widgets}
          </span>
        ) : null}
        {p.bell}
        {p.account ?? (
          <Avatar name={p.user.name} label={p.user.initial} size={34} tone={6} fontSize={13} />
        )}
      </div>
    </div>
  );
}

export type DockKind = 'ai' | 'project' | 'release' | 'skills' | 'market' | 'settings';

const DOCK_ICON: Record<DockKind, () => ReactNode> = {
  ai: () => <DockAiIcon />,
  project: () => <img src={projectIcon} alt="" />,
  release: () => <img src={releaseIcon} alt="" width={24} height={24} />,
  skills: () => <DockSkillsIcon />,
  market: () => <DockMarketIcon />,
  settings: () => <img src={settingsIcon} alt="" width={24} height={24} />,
};

/** A module's Dock icon on its own, smaller (a notice in the bell drawer says where it comes from). */
export const DockTile = (p: { kind: DockKind }) => (
  <span className={`cc-dock-ic is-${p.kind} is-tile`} aria-hidden>
    {DOCK_ICON[p.kind]()}
  </span>
);

export interface DockItemProps {
  kind: DockKind;
  label: string;
  badge?: number;
}

/** Top: the global AI, a separator, the work modules; bottom: plugin market and settings. */
export function Dock(p: {
  top: DockItemProps[];
  modules: DockItemProps[];
  bottom: DockItemProps[];
  /** null: a plugin's page is open */
  active: DockKind | null;
  onSelect: (k: DockKind) => void;
  /** plugins' entries (dock.items), under the work modules */
  plugins?: ReactNode;
  /** plugins' entries whose page the core draws, right under the release module (01 §3.2) */
  pluginPages?: ReactNode;
}) {
  const t = useT();
  const item = (d: DockItemProps) => (
    <button
      key={d.kind}
      type="button"
      className={`cc-dock-item${p.active === d.kind ? ' is-on' : ''}`}
      aria-label={d.label}
      aria-current={p.active === d.kind ? 'page' : undefined}
      onClick={() => p.onSelect(d.kind)}
    >
      <span className={`cc-dock-ic is-${d.kind}`}>{DOCK_ICON[d.kind]()}</span>
      {d.badge ? <b>{d.badge}</b> : null}
    </button>
  );
  return (
    <nav className="glass cc-dock" aria-label={t('shell.dock.label')}>
      {p.top.map(item)}
      <span className="cc-dock-sep" />
      {p.modules.map((d) => (
        <Fragment key={d.kind}>
          {item(d)}
          {d.kind === 'release' ? p.pluginPages : null}
        </Fragment>
      ))}
      {p.plugins}
      <span className="grow" />
      {p.bottom.map(item)}
    </nav>
  );
}
