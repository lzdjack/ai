import type {
  AiRef,
  LayoutView,
  LayoutCatalog,
  LayoutDraft,
  LayoutSave,
  Member,
  LayoutPreview,
  LayoutVersions,
  LayoutSource,
  ItemPageView,
  UiSlot,
  TicketSummary,
} from '@cloudcraft/core-protocol';
import { LayersIcon, RefreshIcon, HistoryIcon, PencilIcon, useT } from '@cloudcraft/ui-kit';
import { UiLayout, type UiItemWorld } from '@cloudcraft/ui-spec-react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { AiCalls } from './ai-data.ts';
import { CardDone } from './ai-routine.tsx';
import { pressCard, type Fill } from './card-press.ts';
import type { OpLogCalls } from './oplog.tsx';
import { errText } from './onboarding-parts.tsx';

/** 看哪张单的；事项页里自己搭的标签还要说是哪一个 */
export interface LayoutAt {
  ticket?: string;
  tab?: string;
}
export interface LayoutCalls extends OpLogCalls {
  members(): Promise<Member[]>;
  catalog(slot: string): Promise<LayoutCatalog>;
  draft(id: string): Promise<LayoutDraft>;
  save(slot: string, body: LayoutSave): Promise<{ version_no: number }>;
  view(slot: string, at: LayoutAt): Promise<LayoutView>;
  /** 现在用的事项页，大家都能读 */
  itemPage(): Promise<ItemPageView>;
  source(slot: string, n?: number): Promise<LayoutSource>;
  preview(slot: string, p: LayoutPreview): Promise<LayoutView>;
  versions(slot: string, cursor?: string): Promise<LayoutVersions>;
  revert(
    slot: string,
    version_no: number,
    base_version_no: number,
  ): Promise<{ version_no: number }>;
  remove(slot: string): Promise<unknown>;
}
export type LayoutPage = {
  slot: UiSlot;
  ticket?: string;
  /** 正在搭事项页里的哪个标签 */
  tab?: string;
  page: 'board' | 'history' | 'edit';
  draft?: string;
};
export interface LayoutHost {
  calls: LayoutCalls;
  /** the signed-in user, left out of 「按谁看」 since 「自己」 already means them */
  me: string;
  /** 填字段、图片用到的 */
  item?: UiItemWorld;
  open(page: LayoutPage | null): void;
  /** page：改的是事项页，不是搭一块界面 */
  ask(name: string, page?: boolean): void;
  /** 做完了给一句话，到别处接着办的给 null */
  press(label: string, ref: AiRef): Promise<string | null>;
  onRef(ref: string): void;
  onLink(href: string): void;
  /** Leave the page; asks first when the editor has unsaved changes. */
  leave(go: () => void): void;
  /** The editor registers how it asks before leaving; null when nothing would be lost. */
  guard(ask: ((go: () => void) => void) | null): void;
}
export function useLayouts(p: {
  me: string;
  calls: LayoutCalls;
  item?: UiItemWorld;
  ai: AiCalls;
  tickets: TicketSummary[];
  goAi: (id: string, text?: string) => void;
  goTicket: (id: string) => void;
  goLink: (href: string) => void;
  /** 到这张单上写打回的意见 */
  goFill: Fill;
  /** 打开着哪一页，由用的地方存着：事项页的编辑要先知道 */
  page: LayoutPage | null;
  open: (page: LayoutPage | null) => void;
}) {
  const t = useT();
  const { page, open } = p;
  const [error, setError] = useState('');
  const asking = useRef<((go: () => void) => void) | null>(null);
  const main = async () => {
    const session = (await p.ai.sessions()).items.find((x) => x.kind === 'main');
    if (!session) throw new Error(t('ly.offline'));
    return session.id;
  };
  const host: LayoutHost = {
    calls: p.calls,
    me: p.me,
    item: p.item,
    open,
    leave: (go) => (asking.current ? asking.current(go) : go()),
    guard: (ask) => {
      asking.current = ask;
    },
    ask: (name, page) =>
      void main()
        .then((id) => {
          open(null);
          p.goAi(id, t(page ? 'ip.ask_text' : 'ly.ask_text', { name }));
        })
        .catch((e) => setError(errText(e))),
    press: (text, ref) =>
      pressCard(p.ai, ref, {
        fill: (id, action) => {
          open(null);
          p.goFill(id, action);
        },
        ask: async () => {
          const id = await main();
          await p.ai.command({
            type: 'send',
            session_id: id,
            client_msg_id: crypto.randomUUID(),
            text,
            mode: 'auto',
            refs: [ref],
          });
          open(null);
          p.goAi(id);
        },
      }),
    onRef: (ref) => {
      const ticket = p.tickets.find((x) => 'ticket:' + x.no === ref);
      if (ticket) {
        open(null);
        p.goTicket(ticket.id);
      }
    },
    onLink: (href) => {
      if (href === '/layouts/board') open({ slot: 'board', page: 'board' });
      else {
        open(null);
        p.goLink(href);
      }
    },
  };
  return { page, host, error };
}
export function useLayoutView(
  calls: LayoutCalls,
  slot: UiSlot,
  { ticket, tab }: LayoutAt = {},
  active = true,
) {
  const [n, inc] = useState(0);
  const [result, set] = useState<{ key: string; view?: LayoutView; error?: string }>();
  const t = useT();
  const key = [slot, ticket, tab, active].join(':');
  useEffect(() => {
    if (!active) {
      set(undefined);
      return;
    }
    let live = true;
    calls.view(slot, { ticket, tab }).then(
      (view) => live && set({ key, view }),
      (e) =>
        live &&
        set({ key, error: (e as { status?: number }).status === 403 ? '' : t('ly.offline') }),
    );
    return () => {
      live = false;
    };
  }, [calls, key, slot, ticket, tab, t, active, n]);
  // 重新读同一处的时候，先留着原来的：正在填的不会没了
  const here = result?.key === key ? result : undefined;
  return { view: here?.view, error: here?.error, reload: () => inc((x) => x + 1) };
}
export type ViewState = ReturnType<typeof useLayoutView>;
export type SlotProps = { host: LayoutHost; slot: UiSlot; ticket?: string; tab?: string };
export function LayoutTools({ host, slot, ticket, state }: { state: ViewState } & SlotProps) {
  const t = useT();

  const send = (page: LayoutPage['page']) => host.open({ slot, page, ticket });
  return (
    <div className="row g6">
      {slot !== 'board' && (
        <button
          className="cc-btn cc-btn-xs cc-btn-sec"
          title={t('ly.refresh')}
          aria-label={t('ly.refresh')}
          onClick={state.reload}
        >
          <RefreshIcon width={14} height={14} />
        </button>
      )}
      {state.view?.can_edit && (
        <>
          <button
            className="cc-btn cc-btn-xs cc-btn-sec"
            title={t('ly.history')}
            onClick={() => send('history')}
          >
            <HistoryIcon width={14} height={14} />
            {slot === 'board' && t('ly.history')}
          </button>
          {state.view.layout && (
            <button
              className="cc-btn cc-btn-xs cc-btn-sec"
              title={t('ly.edit')}
              onClick={() => {
                send('edit');
              }}
            >
              <PencilIcon width={14} height={14} />
              {slot === 'board' && t('ly.edit')}
            </button>
          )}
        </>
      )}
    </div>
  );
}
export function LayoutContent({
  host,
  slot,
  state,
  ticket,
  tab,
  toolbar,
}: SlotProps & { state: ViewState; toolbar?: ReactNode }) {
  const t = useT();
  const { view, error, reload } = state;
  const [busy, setBusy] = useState(false);
  const [failure, fail] = useState('');
  const [done, setDone] = useState<string | null>(null);
  if (error !== undefined)
    return error ? (
      <div className="cc-uis-fail">
        {error}
        <button className="cc-btn cc-btn-xs cc-btn-sec" onClick={reload}>
          {t('ly.retry')}
        </button>
      </div>
    ) : null;
  if (!view) return <UiLayout view={null} />;
  const layout = view.layout;
  if (!layout)
    return view.can_edit ? (
      <div className="cc-slot">
        <div className="cc-slot-hd">
          <span className="cc-slot-ic">
            <LayersIcon width={16} height={16} />
          </span>
          <b className="grow f14">{t('ly.' + slot)}</b>
          <span className="t3 f12">{t('ly.empty_slot')}</span>
        </div>
        <div className="t2 f13">{t('ly.hint.' + slot)}</div>
        <div className="row g6">
          <button
            className="cc-btn cc-btn-sm cc-btn-sec grow"
            onClick={() => host.open({ slot, page: 'edit', ticket })}
          >
            {t('ly.edit')}
          </button>
          <button
            className="cc-btn cc-btn-sm cc-btn-sec grow"
            onClick={() => host.ask(t('ly.' + slot))}
          >
            {t('ly.ask')}
          </button>
        </div>
      </div>
    ) : null;
  return (
    <>
      <UiLayout
        view={view}
        busy={busy}
        toolbar={toolbar}
        onRetry={reload}
        onRef={host.onRef}
        onLink={host.onLink}
        item={host.item}
        onSaved={reload}
        onAction={({ block, item, label }) => {
          const entries = view.spec?.elements[block]?.props.items as { ref?: string }[] | undefined;
          const item_ref = item === undefined ? undefined : entries?.[item]?.ref;
          setBusy(true);
          fail('');
          setDone(null);
          void host
            .press(label, {
              kind: 'card_action',
              layout: {
                slot,
                ticket,
                tab,
                version_no: layout.version_no,
                element: block,
                item_ref,
              },
            })
            .then((text) => {
              setDone(text);
              if (text) reload();
            })
            .catch((e) => fail(errText(e)))
            .finally(() => setBusy(false));
        }}
      />
      {done && (
        <div className="aic-slot-done">
          <CardDone text={done} />
        </div>
      )}
      {failure && <div className="cc-uis-fail">{failure}</div>}
    </>
  );
}
export function LayoutSlot(p: SlotProps) {
  const t = useT();
  const state = useLayoutView(p.host.calls, p.slot, { ticket: p.ticket });
  if (!state.view?.layout && !state.view?.can_edit && !state.error) return null;
  return (
    <section className="cc-uis-page">
      {state.view?.layout ? (
        <div className="cc-slot-hd">
          <b className="grow f14">{t('ly.' + p.slot)}</b>
          <LayoutTools {...p} state={state} />
        </div>
      ) : null}
      <LayoutContent {...p} state={state} />
      {!state.view?.layout && state.view?.can_edit && (
        <button
          className="cc-uis-link"
          onClick={() => p.host.open({ slot: p.slot, ticket: p.ticket, page: 'history' })}
        >
          {t('ly.history')}
        </button>
      )}
    </section>
  );
}
