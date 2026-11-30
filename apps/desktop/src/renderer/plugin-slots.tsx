// What enabled plugins put into the PC shell (06 §12.2 views; design PC-插件运行态规范): their Dock
// entries and pages, the top bar's capsules, the open ticket's tabs, banner, buttons, side and
// conversation cards, the bell's confirmation cards and the 「插件设置」 drawer. Everything is read
// again when a plugin is installed, switched or set up; the open ticket's slots draw again when the
// ticket changes.
import type { Me, PluginViewItem, TicketDetail } from '@cloudcraft/core-protocol';
import { Pill } from '@cloudcraft/ui-kit';
import {
  MoreTabs,
  PLUGIN_TAB,
  PluginActions,
  PluginBanner,
  PluginCapsules,
  PluginCard,
  PluginDockItems,
  PluginDockPage,
  PluginMark,
  PluginPanel,
  PluginSettingsDrawer,
  PostedCard,
  TICKET_TABS,
  toneOf,
  useDockOrder,
  usePluginViews,
  viewKey,
  type TicketTab,
} from '@cloudcraft/workbench-ui';
import { useCallback, useMemo, useState } from 'react';
import { pluginCalls } from './api.ts';
import { aboutModules, type Live } from './live.ts';

export function usePluginSlots(o: {
  ws: string;
  me: Me;
  live: Live;
  detail: TicketDetail | null;
  tab: TicketTab;
  setTab: (t: TicketTab) => void;
}) {
  const { ws, me, live, detail, tab, setTab } = o;
  const calls = useMemo(() => pluginCalls(ws), [ws]);
  const follow = useCallback(
    (read: () => Promise<unknown>) => live.follow(read, aboutModules),
    [live],
  );
  const views = usePluginViews(calls, follow);
  const dock = useDockOrder(views.of('dock.items'), ws, me.id);
  // the open Dock page (a view key), and the plugin whose settings are open
  const [page, setPage] = useState<string | null>(null);
  const [settings, setSettings] = useState<{ v: PluginViewItem; projectId?: string } | null>(null);
  const byModule = useMemo(() => new Map(views.items.map((v) => [v.module_id, v])), [views.items]);

  const open = views.of('dock.items').find((v) => viewKey(v) === page) ?? null;
  const ticketId = detail?.id;
  const version = detail ? `${detail.id}:${detail.rev}` : undefined;
  const openSettings = (v: PluginViewItem) =>
    setSettings({ v, ...(detail ? { projectId: detail.project_id } : {}) });

  const tabViews = views.of('ticket.tabs');
  const tabOf = (key: string) => tabViews.find((v) => PLUGIN_TAB + viewKey(v) === key) ?? null;
  const onTab = tabOf(tab);

  const ticket = detail
    ? {
        tabs: tabViews
          .slice(0, TICKET_TABS)
          .map((v) => ({ key: PLUGIN_TAB + viewKey(v), label: v.title })),
        moreTabs: <MoreTabs views={tabViews.slice(TICKET_TABS)} active={tab} onPick={setTab} />,
        panel: onTab ? (
          <PluginPanel
            key={`${viewKey(onTab)}:${detail.id}`}
            calls={calls}
            v={onTab}
            scope="tab"
            ticketId={detail.id}
            version={version}
            onBack={() => setTab('chat')}
            onSettings={openSettings}
          />
        ) : null,
        banner: views
          .of('ticket.header.banner')
          .map((v) => (
            <PluginBanner
              key={viewKey(v)}
              calls={calls}
              v={v}
              ticketId={detail.id}
              version={version}
            />
          )),
        tools: views
          .of('ticket.actions')
          .map((v) => (
            <PluginActions
              key={viewKey(v)}
              calls={calls}
              v={v}
              ticketId={detail.id}
              version={version}
            />
          )),
        badges: detail.plugin_badges.map((b) => (
          <Pill key={b.module_id} tone={toneOf(b.tone)} style={{ flex: 'none' }}>
            {b.text}
          </Pill>
        )),
        timeline: (
          <>
            {detail.plugin_cards.map((c) => (
              <PostedCard key={c.id} card={c} mark={byModule.get(c.module_id)} />
            ))}
            {views.of('ticket.timeline.cards').map((v) => (
              <PluginCard
                key={viewKey(v)}
                calls={calls}
                v={v}
                ticketId={detail.id}
                version={version}
                onSettings={openSettings}
              />
            ))}
          </>
        ),
        rail: views
          .of('ticket.sidebar.cards')
          .map((v) => (
            <PluginCard
              key={viewKey(v)}
              calls={calls}
              v={v}
              ticketId={detail.id}
              version={version}
              onSettings={openSettings}
            />
          )),
      }
    : null;

  return {
    /** the Dock's plugin entries */
    dockItems: views.items.length ? (
      <PluginDockItems
        outside={dock.outside}
        folded={dock.folded}
        active={open ? page : null}
        onOpen={(v) => setPage(viewKey(v))}
        onPin={dock.pin}
      />
    ) : null,
    widgets: <PluginCapsules calls={calls} views={views.of('topbar.widgets')} />,
    /** a plugin's Dock page is open (null once its plugin is gone) */
    page: open ? (
      <PluginDockPage key={viewKey(open)} calls={calls} v={open} onSettings={openSettings} />
    ) : null,
    closePage: () => setPage(null),
    ticket,
    ticketId,
    drawer: settings ? (
      <PluginSettingsDrawer
        calls={calls}
        plugin={settings.v}
        {...(settings.projectId ? { projectId: settings.projectId } : {})}
        onClose={() => setSettings(null)}
      />
    ) : null,
    bell: {
      onDecide: calls.decide,
      pluginMark: (moduleId: string) => {
        const v = byModule.get(moduleId);
        return v ? <PluginMark item={v} size={30} /> : undefined;
      },
    },
  };
}
