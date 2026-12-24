// PC shell (01 §3, approved design PC-主界面): top bar 64px, icon-only Dock, three glass panels.
import { Fragment, type ReactNode } from 'react';
import chatIcon from './assets/dock-chat.svg';
import releaseIcon from './assets/dock-release.svg';
import settingsIcon from './assets/dock-settings.svg';
import { useT } from './i18n.tsx';
import {
  BotIcon,
  DockAiIcon,
  DockMarketIcon,
  DockSkillsIcon,
  LogoIcon,
  SearchIcon,
  SparkleIcon,
} from './icons.tsx';
import { Avatar } from './primitives.tsx';

/** the search shortcut as the keys are named on this computer */
const SEARCH_KEY = /Macintosh|iPhone|iPad/.test(globalThis.navigator?.userAgent ?? '')
  ? '⌘F'
  : 'Ctrl+F';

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
  text: string;
  /** dot colour token, e.g. var(--green); none for the Bot pill */
  dot?: string;
  warn?: boolean;
  bot?: boolean;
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
}) {
  const t = useT();
  return (
    <div className="row cc-topbar">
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
      <div className="grow row" style={{ justifyContent: 'center', minWidth: 0 }}>
        <div className="row g8 cc-topsearch" role="search">
          <SearchIcon />
          <span className="f13 grow">{t('shell.search.placeholder')}</span>
          <span className="kbd">{SEARCH_KEY}</span>
        </div>
      </div>
      <div className="row g8" style={{ minWidth: 330, flex: 'none', justifyContent: 'flex-end' }}>
        {p.status.map((s) => (
          <span key={s.text} className={`pill glass cc-status-pill${s.warn ? ' is-warn' : ''}`}>
            {s.bot ? <BotIcon /> : <span className="dot" style={{ background: s.dot }} />}
            {s.text}
          </span>
        ))}
        {p.widgets}
        {p.bell}
        {p.account ?? (
          <Avatar name={p.user.name} label={p.user.initial} size={34} tone={6} fontSize={13} />
        )}
      </div>
    </div>
  );
}

export type DockKind = 'ai' | 'chat' | 'release' | 'skills' | 'market' | 'settings';

const DOCK_ICON: Record<DockKind, () => ReactNode> = {
  ai: () => <DockAiIcon />,
  chat: () => <img src={chatIcon} alt="" />,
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
