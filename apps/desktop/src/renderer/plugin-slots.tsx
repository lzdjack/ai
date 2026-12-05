// What enabled plugins put into the PC shell (06 §12.2 views; design PC-插件运行态规范): their Dock
// entries and pages, the top bar's capsules, the open ticket's tabs, banner, buttons, side and
// conversation cards, the bell's confirmation cards and the 「插件设置」 drawer. Everything is read
// again when a plugin is installed, switched or set up; the open ticket's slots draw again when the
// ticket changes.
import type {
  AppPlace,
  Me,
  NotificationItem,
  PluginViewItem,
  TicketDetail,
} from '@cloudcraft/core-protocol';
import { extPluginOf } from '@cloudcraft/core-protocol';
import { Pill } from '@cloudcraft/ui-kit';
import {
  MoreTabs,
  PluginAppFrame,
  PLUGIN_TAB,
  PluginActions,
  PluginBanner,
  PluginCapsules,
  PluginCard,
  PluginDockItems,
  PluginDockPages,
  PluginDockPage,
  PluginMark,
  PluginPanel,
  PluginSettingsDrawer,
  PostedCard,
  TICKET_TABS,
  TokenCostCapsule,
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
  projects: { id: string; name: string }[];
  onAccounts: () => void;
  onRunners: () => void;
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
  // what that page opens on (a notice's subject, a rollback from the release page)
  const [focus, setFocus] = useState<string | null>(null);
  const [settings, setSettings] = useState<{ v: PluginViewItem; projectId?: string } | null>(null);
  const byModule = useMemo(() => new Map(views.items.map((v) => [v.module_id, v])), [views.items]);

  const open = views.of('dock.items').find((v) => viewKey(v) === page) ?? null;
  const ticketId = detail?.id;
  const version = detail ? `${detail.id}:${detail.rev}` : undefined;
  const openPage = (v: PluginViewItem, on: string | null = null) => {
    setPage(viewKey(v));
    setFocus(on);
  };
  const openSettings = (v: PluginViewItem) =>
    setSettings({ v, ...(detail ? { projectId: detail.project_id } : {}) });
  const openPlace = (to: AppPlace) => (to === 'accounts' ? o.onAccounts() : o.onRunners());

  const tabViews = views.of('ticket.tabs');
  const tabOf = (key: string) => tabViews.find((v) => PLUGIN_TAB + viewKey(v) === key) ?? null;
  const onTab = tabOf(tab);

  const ticket = detail
    ? {
        tabs: tabViews
          .slice(0, TICKET_TABS)
          .map((v) => ({ key: PLUGIN_TAB + viewKey(v), label: v.title })),
        moreTabs: <MoreTabs views={tabViews.slice(TICKET_TABS)} active={tab} onPick={setTab} />,
        panel: onTab?.ui ? (
          <PluginAppFrame
            key={`${viewKey(onTab)}:${detail.id}`}
            calls={calls}
            v={onTab}
            sandboxUrl={views.sandboxUrl}
            projects={o.projects.filter((x) => x.id === detail.project_id)}
            ticket={{ id: detail.id, no: detail.no }}
            onSettings={openSettings}
            onPlace={openPlace}
          />
        ) : onTab ? (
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
        outside={dock.outside.filter((v) => !v.page)}
        folded={dock.folded}
        active={open ? page : null}
        onOpen={openPage}
        onPin={dock.pin}
      />
    ) : null,
    /** those that stand with the core's modules: their page is the core's */
    dockPages: (
      <PluginDockPages
        views={dock.outside.filter((v) => v.page)}
        active={open ? page : null}
        onOpen={openPage}
      />
    ),
    widgets: (
      <>
        {views
          .of('topbar.widgets')
          .filter((v) => v.page === 'token_cost')
          .map((v) => {
            // its Dock page: the same plugin's Dock entry
            const to = views.of('dock.items').find((x) => x.module_id === v.module_id);
            return (
              <TokenCostCapsule
                key={viewKey(v)}
                calls={calls}
                v={v}
                projects={o.projects}
                onOpen={() => (to ? openPage(to) : undefined)}
              />
            );
          })}
        <PluginCapsules calls={calls} views={views.of('topbar.widgets').filter((v) => !v.page)} />
      </>
    ),
    /** a plugin's Dock page is open (null once its plugin is gone) */
    page: !open ? null : open.ui ? (
      <div key={viewKey(open)} className="col grow pl-app-page">
        <PluginAppFrame
          calls={calls}
          v={open}
          sandboxUrl={views.sandboxUrl}
          projects={o.projects}
          focus={focus}
          onSettings={openSettings}
          onPlace={openPlace}
        />
      </div>
    ) : (
      <PluginDockPage key={viewKey(open)} calls={calls} v={open} onSettings={openSettings} />
    ),
    closePage: () => setPage(null),
    /**
     * the emergency rollback page on one rollback: the Dock page of the plugin that rolls back through
     * the Host API (by what it may do, not by its name); null while no such plugin is on
     */
    openRollback: (() => {
      const v = views
        .of('dock.items')
        .find((x) => x.ui && x.host_scopes.includes('releases.rollback'));
      return v ? (id: string) => openPage(v, id) : null;
    })(),
    /** the page of the plugin a notice comes from, on what it is about; false when it has none now */
    openNotice: (n: NotificationItem) => {
      const by = extPluginOf(n.event_type);
      const v = views.of('dock.items').find((x) => x.module_id === by);
      if (!v) return false;
      openPage(v, n.ref_id);
      return true;
    },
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
