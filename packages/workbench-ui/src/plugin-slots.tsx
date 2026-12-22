// What plugins put into the PC interface (06 §12.2 `views`, §12.3 item 5; design PC-插件运行态规范):
// each slot draws the native card a plugin's `onView` answers. A view that does not answer within the
// server's limit is tried once more by itself, then only its own slot shows 「暂时打不开 · 重试」; the
// ticket, review and release around it keep working. Dock keeps 4 plugins outside and folds the rest
// into 「+N」, the top bar 2 read-only capsules.
import type {
  BadgeTone,
  CallCapabilityRequest,
  CapabilityList,
  McpToolResult,
  PluginAppResource,
  PluginViewAction,
  PluginViewContent,
  PluginViewItem,
  PluginCard as PostedCardData,
  PluginViewList,
  RenderViewResult,
} from '@cloudcraft/core-protocol';
import {
  ChevronDownIcon,
  GearIcon,
  LoaderIcon,
  Pill,
  RefreshIcon,
  WarnIcon,
  useT,
  type Tone,
} from '@cloudcraft/ui-kit';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { errText } from './onboarding-parts.tsx';
import { PluginFields, fieldArguments, fieldsFilled, type FieldValues } from './plugin-fields.tsx';
import { refusal } from './plugin-read.ts';
import type { PluginSettingsCalls } from './plugin-settings.tsx';
import { SmallDialog } from './settings-parts.tsx';

/** What the slots call (06 §12.2): the views, drawing one now and running a card's button. */
export interface PluginCalls extends PluginSettingsCalls {
  views(): Promise<PluginViewList>;
  render(moduleId: string, viewId: string, ticketId?: string): Promise<RenderViewResult>;
  /** a view's own interface (MCP Apps) */
  app(moduleId: string, viewId: string, ticketId?: string): Promise<PluginAppResource>;
  /** what the caller may do with each plugin's tools in a project */
  capabilities(projectId: string): Promise<CapabilityList>;
  callTool(moduleId: string, tool: string, body: CallCapabilityRequest): Promise<McpToolResult>;
  decide(id: string, approve: boolean): Promise<unknown>;
}

/** The SLOT_LIMITS of core-protocol, read here as numbers (01 §3.2). */
export const DOCK_OUTSIDE = 4;
export const TICKET_TABS = 2;
export const TOPBAR_CAPSULES = 2;
/** the top bar stays on screen for hours: a capsule that is down asks again this often by itself */
const CAPSULE_RETRY_MS = 30_000;

export const viewKey = (v: Pick<PluginViewItem, 'module_id' | 'view_id'>) =>
  `${v.module_id}/${v.view_id}`;
export const PLUGIN_TAB = 'plugin:';

const TONE: Record<BadgeTone, Tone> = {
  neutral: 'gray',
  info: 'blue',
  success: 'green',
  warning: 'orange',
  danger: 'red',
};
export const toneOf = (t: BadgeTone | undefined): Tone => TONE[t ?? 'neutral'];

/** The views of enabled plugins, read again whenever a plugin is installed, switched or set up. */
export function usePluginViews(
  calls: PluginCalls,
  follow: (read: () => Promise<unknown>) => () => void,
) {
  const [list, setList] = useState<{ items: PluginViewItem[]; sandboxUrl: string }>({
    items: [],
    sandboxUrl: '',
  });
  const load = useCallback(
    () =>
      calls.views().then(
        (r) => setList({ items: r.items, sandboxUrl: r.app_sandbox_url }),
        () => setList((x) => ({ ...x, items: [] })),
      ),
    [calls],
  );
  useEffect(() => follow(load), [follow, load]);
  return useMemo(() => {
    const { items, sandboxUrl } = list;
    const of = (slot: string) => items.filter((v) => v.slot === slot);
    /** sandboxUrl: where plugins' own interfaces are opened (MCP Apps) */
    return { items, of, sandboxUrl };
  }, [list]);
}

/** A plugin's mark: the SVG it ships, filling the tile, else its initial on a colour picked from its name. */
export function PluginMark(p: {
  item: Pick<PluginViewItem, 'icon' | 'module_name' | 'module_id'>;
  size?: number;
}) {
  let h = 0;
  for (const ch of p.item.module_id) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  const size = p.size ?? 44;
  return (
    <span
      className={`cc-dock-ic pl-ic ${p.item.icon ? 'is-img' : `pl-tone-${h % 5}`}`}
      style={{
        width: size,
        height: size,
        borderRadius: Math.round(size * 0.27),
        fontSize: Math.round(size * 0.4),
      }}
      aria-hidden
    >
      {p.item.icon ? (
        <img src={`data:image/svg+xml;utf8,${encodeURIComponent(p.item.icon)}`} alt="" />
      ) : (
        <b>{p.item.module_name.slice(0, 1).toUpperCase()}</b>
      )}
    </span>
  );
}

// ---------- drawing a view ----------

type Drawn =
  | { kind: 'loading' }
  | { kind: 'ok'; content: PluginViewContent | null }
  | { kind: 'timeout' }
  | { kind: 'failed'; message: string };

/**
 * Draws a view now and again when `version` changes. A view that times out is tried once more by
 * itself before its slot shows that it did not answer (design tile 1: 「已自动重试 1 次」). `retry` is a
 * person's: the slot says it is loading; `again` asks behind what the slot shows.
 */
export function useView(
  calls: PluginCalls,
  v: PluginViewItem,
  ticketId?: string,
  version?: unknown,
) {
  const [drawn, setDrawn] = useState<Drawn>({ kind: 'loading' });
  const [round, setRound] = useState(0);
  /** what is shown now; drawn again, it stays until the new content comes */
  const shown = useRef('');
  useEffect(() => {
    let live = true;
    const about = `${v.module_id}/${v.view_id}/${ticketId ?? ''}`;
    const again = shown.current === about;
    shown.current = about;
    setDrawn((d) => (again ? d : { kind: 'loading' }));
    const once = () => calls.render(v.module_id, v.view_id, ticketId);
    const timedOut = (e: unknown) => (e as { status?: number }).status === 504;
    once()
      .catch((e: unknown) => (timedOut(e) ? once() : Promise.reject(e)))
      .then(
        (r) => live && setDrawn({ kind: 'ok', content: r.content }),
        (e: unknown) =>
          live &&
          setDrawn(
            timedOut(e) ? { kind: 'timeout' } : { kind: 'failed', message: refusal(e).text },
          ),
      );
    return () => {
      live = false;
    };
  }, [calls, v.module_id, v.view_id, ticketId, version, round]);
  const again = useCallback(() => setRound((n) => n + 1), []);
  const retry = useCallback(() => {
    setDrawn((d) => (d.kind === 'ok' ? d : { kind: 'loading' }));
    again();
  }, [again]);
  return { drawn, retry, again };
}

/** A card's buttons: each runs one of the plugin's own tools; a failure shows in this card only. */
function Actions(p: {
  calls: PluginCalls;
  v: PluginViewItem;
  actions: PluginViewAction[];
  ticketId?: string;
  size?: 'xs' | 'sm';
  /** beside the tabs: more than two buttons are one, and an answer longer than a line has a dialog */
  narrow?: boolean;
  onDone?: () => void;
}) {
  const t = useT();
  const [busy, setBusy] = useState<number | null>(null);
  const [note, setNote] = useState<{ ok: boolean; text: string; of?: string } | null>(null);
  const [open, setOpen] = useState(false);
  /** the button that asks first, and what is filled in */
  const [asking, setAsking] = useState<{ i: number; values: FieldValues } | null>(null);
  const run = (a: PluginViewAction, i: number, filled?: FieldValues) => {
    setAsking(null);
    setBusy(i);
    setNote(null);
    const args = a.arguments || filled ? { ...a.arguments, ...filled } : null;
    p.calls
      .callTool(p.v.module_id, a.tool, {
        ...(p.ticketId ? { ticket_id: p.ticketId } : {}),
        ...(args ? { arguments: args } : {}),
      })
      .then(
        (r) => {
          const text = r.content
            .map((c) => c.text)
            .join('\n')
            .trim();
          setNote({
            of: a.label,
            ok: !r.isError,
            text: text || t(r.isError ? 'pl.action.failed' : 'pl.action.done'),
          });
          p.onDone?.();
        },
        (e: unknown) => setNote({ of: a.label, ok: false, text: errText(e) }),
      )
      .finally(() => setBusy(null));
  };
  const ask = asking ? p.actions[asking.i] : undefined;
  const press = (a: PluginViewAction, i: number) => {
    setOpen(false);
    if (a.fields?.length || a.confirm) setAsking({ i, values: {} });
    else run(a, i);
  };
  const long = p.narrow && note && (note.text.length > 20 || note.text.includes('\n'));
  return (
    <>
      <div className="row g8 pl-actions">
        {p.narrow && p.actions.length > 2 ? (
          <span className="own-menu">
            <button
              type="button"
              className={`cc-btn cc-btn-${p.size ?? 'sm'} cc-btn-sec`}
              disabled={busy !== null}
              aria-expanded={open}
              onClick={() => setOpen(!open)}
            >
              {busy !== null ? <LoaderIcon className="pl-spin" width={12} height={12} /> : null}
              {p.v.title}
              <ChevronDownIcon width={12} height={12} />
            </button>
            {open ? (
              <>
                <div className="ik-popscrim" onClick={() => setOpen(false)} />
                <div className="cc-menu ik-pop" style={{ right: 0, minWidth: 160 }}>
                  {p.actions.map((a, i) => (
                    <button
                      key={i}
                      type="button"
                      className="cc-menu-item"
                      onClick={() => press(a, i)}
                    >
                      {a.label}
                    </button>
                  ))}
                </div>
              </>
            ) : null}
          </span>
        ) : (
          p.actions.map((a, i) => (
            <button
              key={i}
              type="button"
              className={`cc-btn cc-btn-${p.size ?? 'sm'} ${a.primary ? 'cc-btn-pri' : 'cc-btn-sec'}`}
              disabled={busy !== null}
              onClick={() => press(a, i)}
            >
              {busy === i ? <LoaderIcon className="pl-spin" width={12} height={12} /> : null}
              {a.label}
            </button>
          ))
        )}
      </div>
      {note && long ? (
        <SmallDialog
          title={note.of ?? p.v.title}
          body={<div className={`f13 pl-answer${note.ok ? '' : ' is-bad'}`}>{note.text}</div>}
          action={t('pl.action.ok')}
          cancel={t('pl.action.cancel')}
          onClose={() => setNote(null)}
        />
      ) : note ? (
        <div className={`f12 pl-note${note.ok ? '' : ' is-bad'}`} role="status">
          {note.text}
        </div>
      ) : null}
      {ask && asking ? (
        <SmallDialog
          title={ask.label}
          body={
            <div className="col mk-dlg-body">
              {ask.confirm ? <div className="f13 t2">{ask.confirm}</div> : null}
              <PluginFields
                fields={ask.fields ?? []}
                values={asking.values}
                onChange={(values) => setAsking({ ...asking, values })}
              />
            </div>
          }
          action={t('pl.action.go')}
          cancel={t('pl.action.cancel')}
          disabled={!fieldsFilled(ask.fields ?? [], asking.values)}
          onClose={() => setAsking(null)}
          onSubmit={() => run(ask, asking.i, fieldArguments(ask.fields ?? [], asking.values))}
        />
      ) : null}
    </>
  );
}

/** The body of one native card: text, key–value rows and buttons. */
function Body(p: {
  calls: PluginCalls;
  v: PluginViewItem;
  c: PluginViewContent;
  ticketId?: string;
  onDone?: () => void;
}) {
  return (
    <>
      {p.c.text ? <div className="f13 t2 pl-text">{p.c.text}</div> : null}
      {p.c.fields?.length ? (
        <div className="pl-kvs">
          {p.c.fields.map((f, i) => (
            <div key={i} className="wb-kv">
              <span className="t2">{f.label}</span>
              <span className="f12 ell" style={{ marginLeft: 12 }}>
                {f.value}
              </span>
            </div>
          ))}
        </div>
      ) : null}
      {p.c.actions?.length ? (
        <Actions
          calls={p.calls}
          v={p.v}
          actions={p.c.actions}
          ticketId={p.ticketId}
          onDone={p.onDone}
        />
      ) : null}
    </>
  );
}

/** One line in place of a slot that did not draw: 「<名字>暂时打不开 · 重试」. */
function Unavailable(p: { v: PluginViewItem; onRetry: () => void; message?: string }) {
  const t = useT();
  return (
    <div className="row g6 f12 pl-down" title={p.message}>
      <WarnIcon width={13} height={13} />
      <span className="grow ell">{t('pl.down.short', { name: p.v.title })}</span>
      <button type="button" className="ob-lnk f12 w6" onClick={p.onRetry}>
        {t('pl.retry')}
      </button>
    </div>
  );
}

/** A card in the ticket's side rail or conversation (ticket.sidebar.cards, ticket.timeline.cards). */
export function PluginCard(p: {
  calls: PluginCalls;
  v: PluginViewItem;
  ticketId?: string;
  version?: unknown;
  onSettings?: (v: PluginViewItem) => void;
}) {
  const t = useT();
  const { drawn, retry } = useView(p.calls, p.v, p.ticketId, p.version);
  if (drawn.kind === 'ok' && drawn.content === null) return null;
  return (
    <div className="card pl-card">
      <div className="row g8 pl-card-h">
        <PluginMark item={p.v} size={20} />
        <span className="f13 w7 grow ell">
          {drawn.kind === 'ok' ? (drawn.content?.title ?? p.v.title) : p.v.title}
        </span>
        {drawn.kind === 'ok' && drawn.content?.tone ? (
          <Pill tone={toneOf(drawn.content.tone)}>{t(`pl.tone.${drawn.content.tone}`)}</Pill>
        ) : null}
        {p.v.has_settings && p.onSettings ? (
          <button
            type="button"
            className="pl-gear"
            aria-label={t('pl.settings.open', { name: p.v.module_name })}
            onClick={() => p.onSettings?.(p.v)}
          >
            <GearIcon width={14} height={14} />
          </button>
        ) : null}
      </div>
      {drawn.kind === 'loading' ? (
        <div className="f12 t3">{t('set.loading')}</div>
      ) : drawn.kind === 'ok' ? (
        <Body calls={p.calls} v={p.v} c={drawn.content!} ticketId={p.ticketId} onDone={retry} />
      ) : (
        <Unavailable
          v={p.v}
          onRetry={retry}
          message={drawn.kind === 'failed' ? drawn.message : undefined}
        />
      )}
    </div>
  );
}

/** A card a plugin posted into the conversation through the Host API (postCard); readable after it is switched off. */
export function PostedCard(p: {
  card: PostedCardData;
  mark?: Pick<PluginViewItem, 'icon' | 'module_name' | 'module_id'>;
}) {
  const t = useT();
  const c = p.card;
  return (
    <div className="card pl-card pl-posted">
      <div className="row g8 pl-card-h">
        <PluginMark
          item={p.mark ?? { icon: null, module_name: c.module_name, module_id: c.module_id }}
          size={20}
        />
        <span className="f13 w7 grow ell">{c.title}</span>
        <span className="f11 t3" style={{ flex: 'none' }}>
          {c.module_name}
        </span>
      </div>
      {c.body ? <div className="f13 t2 pl-text">{c.body}</div> : null}
      {c.link ? (
        <a className="f12 wb-link" href={c.link} target="_blank" rel="noreferrer">
          {t('pl.posted.open')}
        </a>
      ) : null}
    </div>
  );
}

/** The plugin's footnote under a full-page view: 「<插件> v<版本> · 插件提供」. */
function Provided(p: { v: PluginViewItem }) {
  const t = useT();
  return (
    <div className="row g6 f12 t3 pl-provided">
      <PluginMark item={p.v} size={16} />
      {t('pl.provided', { name: p.v.module_name, version: p.v.module_version })}
    </div>
  );
}

/** A whole tab or Dock page that did not answer (design tile 1). */
export function DownPage(p: {
  v: PluginViewItem;
  timeout: boolean;
  message?: string;
  /** said as it is, when it is not an error of the plugin */
  why?: string;
  scope: 'tab' | 'page';
  onRetry: () => void;
  onBack?: () => void;
}) {
  const t = useT();
  return (
    <div className="col pl-downpage">
      <span className="pl-down-ic">
        <WarnIcon width={23} height={23} strokeWidth={2} />
      </span>
      <div className="pl-down-h">{t('pl.down.title', { name: p.v.title })}</div>
      <div className="f13 t2 pl-down-why">
        {p.why ??
          (p.timeout ? t('pl.down.timeout') : t('pl.down.failed', { error: p.message ?? '' }))}
        <br />
        {t(p.scope === 'tab' ? 'pl.down.tab_only' : 'pl.down.page_only')}
      </div>
      <div className="row g8" style={{ marginTop: 16 }}>
        <button type="button" className="cc-btn cc-btn-sm cc-btn-pri" onClick={p.onRetry}>
          <RefreshIcon width={13} height={13} strokeWidth={2.4} />
          {t('pl.retry')}
        </button>
        {p.onBack ? (
          <button type="button" className="cc-btn cc-btn-sm cc-btn-sec" onClick={p.onBack}>
            {t('pl.down.back')}
          </button>
        ) : null}
      </div>
      <Provided v={p.v} />
    </div>
  );
}

/** A plugin's view drawn as a whole panel: a ticket tab (ticket.tabs) or a Dock page (dock.items). */
export function PluginPanel(p: {
  calls: PluginCalls;
  v: PluginViewItem;
  scope: 'tab' | 'page';
  ticketId?: string;
  version?: unknown;
  onBack?: () => void;
  onSettings?: (v: PluginViewItem) => void;
}) {
  const t = useT();
  const { drawn, retry } = useView(p.calls, p.v, p.ticketId, p.version);
  if (drawn.kind === 'timeout' || drawn.kind === 'failed')
    return (
      <DownPage
        v={p.v}
        scope={p.scope}
        timeout={drawn.kind === 'timeout'}
        message={drawn.kind === 'failed' ? drawn.message : undefined}
        onRetry={retry}
        onBack={p.onBack}
      />
    );
  const c = drawn.kind === 'ok' ? drawn.content : null;
  return (
    <div className="col pl-panel">
      <div className="card pl-card is-page">
        <div className="row g10 pl-card-h">
          <span className="f15 w7 grow ell">{c?.title ?? p.v.title}</span>
          {c?.tone ? <Pill tone={toneOf(c.tone)}>{t(`pl.tone.${c.tone}`)}</Pill> : null}
          {p.v.has_settings && p.onSettings ? (
            <button
              type="button"
              className="pl-gear"
              aria-label={t('pl.settings.open', { name: p.v.module_name })}
              onClick={() => p.onSettings?.(p.v)}
            >
              <GearIcon width={15} height={15} />
            </button>
          ) : null}
        </div>
        {drawn.kind === 'loading' ? (
          <div className="f12 t3">{t('set.loading')}</div>
        ) : c ? (
          <Body calls={p.calls} v={p.v} c={c} ticketId={p.ticketId} onDone={retry} />
        ) : (
          <div className="f13 t3">{t('pl.empty')}</div>
        )}
      </div>
      <Provided v={p.v} />
    </div>
  );
}

/** A Dock plugin's page: a panel of its own, ⚙️ top right when it has settings. */
export function PluginDockPage(p: {
  calls: PluginCalls;
  v: PluginViewItem;
  onSettings: (v: PluginViewItem) => void;
}) {
  return (
    <main className="glass panel col grow wb-main pl-page">
      <header className="row g12 pl-page-h">
        <PluginMark item={p.v} size={36} />
        <div className="col grow" style={{ minWidth: 0 }}>
          <h1 className="ell">{p.v.title}</h1>
          <div className="f12 t3">{p.v.module_name}</div>
        </div>
      </header>
      <PluginPanel calls={p.calls} v={p.v} scope="page" onSettings={p.onSettings} />
    </main>
  );
}

/** ticket.header.banner: a strip under the tabs, no room at all while it has nothing to say. */
export function PluginBanner(p: {
  calls: PluginCalls;
  v: PluginViewItem;
  ticketId: string;
  version?: unknown;
}) {
  const { drawn, retry } = useView(p.calls, p.v, p.ticketId, p.version);
  if (drawn.kind === 'loading' || (drawn.kind === 'ok' && !drawn.content)) return null;
  if (drawn.kind !== 'ok')
    return (
      <div className="pl-banner is-down">
        <Unavailable v={p.v} onRetry={retry} />
      </div>
    );
  const c = drawn.content!;
  return (
    <div className={`row g8 pl-banner is-${c.tone ?? 'neutral'}`}>
      <PluginMark item={p.v} size={18} />
      <span className="f12 grow ell">
        {c.title ? <b>{c.title} · </b> : null}
        {c.text}
      </span>
      {c.actions?.length ? (
        <Actions
          calls={p.calls}
          v={p.v}
          actions={c.actions}
          ticketId={p.ticketId}
          size="xs"
          onDone={retry}
        />
      ) : null}
    </div>
  );
}

/** ticket.actions: the buttons a plugin offers on the ticket, right of the tabs. */
export function PluginActions(p: {
  calls: PluginCalls;
  v: PluginViewItem;
  ticketId: string;
  version?: unknown;
}) {
  const { drawn, retry } = useView(p.calls, p.v, p.ticketId, p.version);
  if (drawn.kind === 'loading' || (drawn.kind === 'ok' && !drawn.content?.actions?.length))
    return null;
  if (drawn.kind !== 'ok') return <Unavailable v={p.v} onRetry={retry} />;
  return (
    <span className="pl-ticket-actions">
      <Actions
        calls={p.calls}
        v={p.v}
        actions={drawn.content!.actions!}
        ticketId={p.ticketId}
        size="xs"
        narrow
        onDone={retry}
      />
    </span>
  );
}

// ---------- the top bar: two read-only capsules, the rest behind 「+N」 ----------

function Capsule(p: {
  calls: PluginCalls;
  v: PluginViewItem;
  inMenu?: boolean;
  onOpen?: (v: PluginViewItem) => void;
}) {
  const t = useT();
  const { drawn, retry, again } = useView(p.calls, p.v);
  const down = drawn.kind === 'timeout' || drawn.kind === 'failed';
  // each answer is a new `drawn`: still down, it waits once more
  useEffect(() => {
    if (!down) return;
    const timer = setTimeout(again, CAPSULE_RETRY_MS);
    return () => clearTimeout(timer);
  }, [down, drawn, again]);
  const c = drawn.kind === 'ok' ? drawn.content : null;
  if (drawn.kind === 'ok' && !c) return null;
  const text = down
    ? t('pl.down.capsule', { name: p.v.title })
    : drawn.kind === 'loading'
      ? p.v.title
      : (c?.text ?? c?.title ?? p.v.title);
  return (
    <button
      type="button"
      className={`${p.inMenu ? 'cc-menu-item pl-capsule-row' : 'pill glass cc-status-pill pl-capsule'} is-${down ? 'warning' : (c?.tone ?? 'neutral')}${p.onOpen ? ' is-link' : ''}`}
      title={down ? t('pl.retry') : p.v.module_name}
      onClick={down ? retry : p.onOpen && (() => p.onOpen!(p.v))}
    >
      {p.v.glyph ? (
        <img
          className="pl-capsule-glyph"
          src={`data:image/svg+xml;utf8,${encodeURIComponent(p.v.glyph)}`}
          alt=""
          width={14}
          height={14}
        />
      ) : (
        <PluginMark item={p.v} size={16} />
      )}
      <span className="ell">{text}</span>
    </button>
  );
}

/** `onOpen`: a capsule's click opens its plugin's page */
export function PluginCapsules(p: {
  calls: PluginCalls;
  views: PluginViewItem[];
  onOpen?: (v: PluginViewItem) => void;
}) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const out = p.views.slice(0, TOPBAR_CAPSULES);
  const rest = p.views.slice(TOPBAR_CAPSULES);
  return (
    <>
      {out.map((v) => (
        <Capsule key={viewKey(v)} calls={p.calls} v={v} onOpen={p.onOpen} />
      ))}
      {rest.length ? (
        <span style={{ position: 'relative' }}>
          <button
            type="button"
            className="pill glass cc-status-pill pl-capsule-more"
            aria-expanded={open}
            aria-label={t('pl.capsule.more', { count: rest.length })}
            onClick={() => setOpen(!open)}
          >
            +{rest.length}
            <ChevronDownIcon width={12} height={12} />
          </button>
          {open ? (
            <>
              <div className="ik-popscrim" onClick={() => setOpen(false)} />
              <div className="cc-menu ik-pop" style={{ right: 0, minWidth: 200 }}>
                {rest.map((v) => (
                  <Capsule
                    key={viewKey(v)}
                    calls={p.calls}
                    v={v}
                    inMenu
                    onOpen={
                      p.onOpen &&
                      ((x) => {
                        setOpen(false);
                        p.onOpen!(x);
                      })
                    }
                  />
                ))}
              </div>
            </>
          ) : null}
        </span>
      ) : null}
    </>
  );
}

// ---------- the Dock: four plugins outside, the rest in 「+N」 ----------

const pinsKey = (ws: string, userId: string) => `cc.dock.pins.${ws}.${userId}`;

/** Which plugins stand outside: the ones a person dragged out first, then the rest in order. */
export function useDockOrder(views: PluginViewItem[], ws: string, userId: string) {
  const [pins, setPins] = useState<string[]>(() => {
    try {
      return JSON.parse(localStorage.getItem(pinsKey(ws, userId)) ?? '[]') as string[];
    } catch {
      return [];
    }
  });
  const ordered = useMemo(() => {
    const byKey = new Map(views.map((v) => [viewKey(v), v]));
    const first = pins.flatMap((k) => (byKey.has(k) ? [byKey.get(k)!] : []));
    return [...first, ...views.filter((v) => !pins.includes(viewKey(v)))];
  }, [views, pins]);
  const pin = useCallback(
    (key: string) => {
      const outside = ordered
        .slice(0, DOCK_OUTSIDE)
        .map(viewKey)
        .filter((k) => k !== key);
      // the one dragged out goes first; the last one outside makes room
      const next = [key, ...outside.slice(0, DOCK_OUTSIDE - 1)];
      setPins(next);
      localStorage.setItem(pinsKey(ws, userId), JSON.stringify(next));
    },
    [ordered, ws, userId],
  );
  return { outside: ordered.slice(0, DOCK_OUTSIDE), folded: ordered.slice(DOCK_OUTSIDE), pin };
}

const DRAG = 'application/x-cc-plugin-view';

function DockEntry(p: { v: PluginViewItem; on: boolean; onOpen: (v: PluginViewItem) => void }) {
  return (
    <button
      type="button"
      className={`cc-dock-item${p.on ? ' is-on' : ''}`}
      aria-label={p.v.title}
      title={p.v.title}
      aria-current={p.on ? 'page' : undefined}
      onClick={() => p.onOpen(p.v)}
    >
      <PluginMark item={p.v} />
    </button>
  );
}

/** The entries that stand with the core modules, in their place (rollback beside 发布). */
export function PluginDockPages(p: {
  views: PluginViewItem[];
  active: string | null;
  onOpen: (v: PluginViewItem) => void;
}) {
  return p.views.map((v) => (
    <DockEntry key={viewKey(v)} v={v} on={p.active === viewKey(v)} onOpen={p.onOpen} />
  ));
}

export function PluginDockItems(p: {
  outside: PluginViewItem[];
  folded: PluginViewItem[];
  active: string | null;
  onOpen: (v: PluginViewItem) => void;
  onPin: (key: string) => void;
}) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [over, setOver] = useState(false);
  // a padded grid: the empty places say there is room
  const places = Math.max(3, Math.ceil(p.folded.length / 3) * 3);
  return (
    <div
      className={`col pl-dock${over ? ' is-drop' : ''}`}
      onDragOver={(e) => {
        if (!e.dataTransfer.types.includes(DRAG)) return;
        e.preventDefault();
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        const key = e.dataTransfer.getData(DRAG);
        setOver(false);
        if (!key) return;
        e.preventDefault();
        p.onPin(key);
        setOpen(false);
      }}
    >
      {p.outside.map((v) => (
        <DockEntry key={viewKey(v)} v={v} on={p.active === viewKey(v)} onOpen={p.onOpen} />
      ))}
      {p.folded.length ? (
        <span style={{ position: 'relative' }}>
          <button
            type="button"
            className={`cc-dock-item${p.folded.some((v) => viewKey(v) === p.active) ? ' is-on' : ''}`}
            aria-label={t('pl.dock.more', { count: p.folded.length })}
            aria-expanded={open}
            onClick={() => setOpen(!open)}
          >
            <span className="cc-dock-ic pl-fold">
              {p.folded.slice(0, 4).map((v) => (
                <PluginMark key={viewKey(v)} item={v} size={12} />
              ))}
            </span>
            <b className="pl-fold-n">+{p.folded.length}</b>
          </button>
          {open ? (
            <>
              <div className="ik-popscrim" onClick={() => setOpen(false)} />
              <div className="pl-fold-pop" role="dialog" aria-label={t('pl.dock.more_title')}>
                <div className="row g6" style={{ padding: '0 4px 8px' }}>
                  <span className="f13 w7 grow">{t('pl.dock.more_title')}</span>
                  <span className="f11 t3">{p.folded.length}</span>
                </div>
                <div className="pl-fold-grid">
                  {Array.from({ length: places }, (_, i) => {
                    const v = p.folded[i];
                    if (!v)
                      return (
                        <span key={`empty-${i}`} className="pl-fold-it">
                          <span className="pl-fold-slot" />
                          {t('pl.dock.empty')}
                        </span>
                      );
                    return (
                      <button
                        key={viewKey(v)}
                        type="button"
                        className="pl-fold-it"
                        draggable
                        onDragStart={(e) => e.dataTransfer.setData(DRAG, viewKey(v))}
                        onClick={() => {
                          setOpen(false);
                          p.onOpen(v);
                        }}
                      >
                        <PluginMark item={v} />
                        <span className="ell" style={{ maxWidth: 72 }}>
                          {v.title}
                        </span>
                      </button>
                    );
                  })}
                </div>
                <div className="f11 t3 pl-fold-tip">
                  {t('pl.dock.tip', { count: DOCK_OUTSIDE })}
                </div>
              </div>
            </>
          ) : null}
        </span>
      ) : null}
    </div>
  );
}

/** Plugin tabs past the second, in a menu at the end of the tab row. */
export function MoreTabs(p: {
  views: PluginViewItem[];
  active: string;
  onPick: (key: string) => void;
}): ReactNode {
  const t = useT();
  const [open, setOpen] = useState(false);
  if (!p.views.length) return null;
  const on = p.views.find((v) => PLUGIN_TAB + viewKey(v) === p.active);
  return (
    <span style={{ position: 'relative', marginLeft: 6 }}>
      <button
        type="button"
        className={`cc-btn cc-btn-xs cc-btn-ghost pl-moretabs${on ? ' is-on' : ''}`}
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        {on ? on.title : t('pl.tabs.more', { count: p.views.length })}
        <ChevronDownIcon width={12} height={12} />
      </button>
      {open ? (
        <>
          <div className="ik-popscrim" onClick={() => setOpen(false)} />
          <div className="cc-menu ik-pop" style={{ left: 0, minWidth: 160 }}>
            {p.views.map((v) => (
              <button
                key={viewKey(v)}
                type="button"
                className={`cc-menu-item${on === v ? ' is-selected' : ''}`}
                onClick={() => {
                  setOpen(false);
                  p.onPick(PLUGIN_TAB + viewKey(v));
                }}
              >
                {v.title}
              </button>
            ))}
          </div>
        </>
      ) : null}
    </span>
  );
}
