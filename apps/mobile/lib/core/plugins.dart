// Plugin pages on the phone (06 §12.2 「两种渲染」, M3s; 定稿图 `移动端-插件自带界面`): the Dock views that are
// a plugin's own interface (MCP Apps), the one the tab bar's extension slot shows, what an interface is opened
// with and its tool calls. The same calls as the computer's frame (packages/workbench-ui/src/plugin-app-frame.tsx);
// the interface itself runs in the host page the server serves (app-host-mobile, see ui/plugin_web_view.dart).
import 'dart:convert';

import 'package:flutter/foundation.dart';
import 'package:dio/dio.dart' show DioException;
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../api/export.dart';
import 'session.dart';
import 'ticket.dart';

/// Where a plugin page comes from, as the frame says above its title (06 §12.2 「防冒充」).
enum PluginSource { official, custom, bundled }

@immutable
class PluginPage {
  const PluginPage({required this.view, required this.source, required this.sandboxUrl});
  final PluginViewItem view;
  final PluginSource source;

  /// the sandbox page this interface is opened in: its own origin first (M2t-3)
  final String sandboxUrl;

  String get key => '${view.moduleId}/${view.viewId}';

  /// false: the plugin said its page is not for phones
  bool get onPhone => view.mobile;

  /// what the page of a work item calls it (`placeId` in packages/workbench-ui/src/plugin-slots.tsx)
  String get placeId => '${view.moduleId}.${view.viewId}';

  /// the pages are read again on every reconnect: one that did not change stays open as it is
  /// ([pluginOpeningProvider] is kept by page)
  @override
  bool operator ==(Object other) =>
      other is PluginPage &&
      other.source == source &&
      other.sandboxUrl == sandboxUrl &&
      jsonEncode(other.view) == jsonEncode(view);

  @override
  int get hashCode => key.hashCode;
}

/// Every installed plugin, page by page.
Future<List<ModuleRow>> _installed(CcApi api, String ws) async {
  final rows = <ModuleRow>[];
  String? cursor;
  do {
    final r = await api.modules.getWorkspacesModules(ws: ws, filter: Filter2.installed, limit: 200, cursor: cursor);
    rows.addAll(r.items);
    cursor = r.nextCursor;
  } while (cursor != null);
  return rows;
}

/// Every plugin's Dock pages with an interface and ticket tabs, in the order the workbench gives them.
final pluginViewsProvider = FutureProvider<List<PluginPage>>((ref) async {
  final ws = ref.watch(authProvider.select((a) => a.workspaceId));
  if (ws == null) return const [];
  final api = ref.read(apiProvider);
  try {
    final (views, modules) = await (api.views.getWorkspacesViews(ws: ws), _installed(api, ws)).wait;
    final byId = {for (final m in modules) m.id: m};
    return [
      for (final v in views.items)
        if (v.slot == 'ticket.tabs' || (v.slot == 'dock.items' && v.ui != null))
          PluginPage(
            view: v,
            sandboxUrl: v.appUrl ?? views.appSandboxUrl,
            source: switch (byId[v.moduleId]) {
              final m? when m.official => PluginSource.official,
              final m? when m.custom != null => PluginSource.custom,
              _ => PluginSource.bundled,
            },
          ),
    ];
  } on Object catch (e) {
    throw ApiFailure.from(e);
  }
});

/// The Dock pages (the computer's Dock order).
final pluginPagesProvider = FutureProvider<List<PluginPage>>(
  (ref) async => [
    for (final p in await ref.watch(pluginViewsProvider.future))
      if (p.view.slot == 'dock.items') p,
  ],
);

/// The tabs plugins add to a ticket (docs/10 §8.2); where each stands is up to the page's configuration.
final pluginTabsProvider = Provider<List<PluginPage>>(
  (ref) => [
    for (final p in ref.watch(pluginViewsProvider).value ?? const <PluginPage>[])
      if (p.view.slot == 'ticket.tabs') p,
  ],
);

/// The page of the plugin that rolls back a release through the Host API, found by what it may do and never by its
/// name (the computer's `openRollback` in apps/desktop/src/renderer/plugin-slots.tsx); null while no such plugin is
/// on, and then the phone has no rollback entry at all (01 §15.2).
final rollbackPageProvider = Provider<PluginPage?>(
  (ref) => (ref.watch(pluginPagesProvider).value ?? const <PluginPage>[])
      .where((p) => p.view.hostScopes.contains('releases.rollback'))
      .firstOrNull,
);

/// The page in the tab bar's extension slot (01 §5) and what it opens on: the rollback page while there is one,
/// else the first, until another is chosen.
final pluginTabProvider = NotifierProvider<PluginTabNotifier, ({String key, String? focus})?>(PluginTabNotifier.new);

class PluginTabNotifier extends Notifier<({String key, String? focus})?> {
  @override
  ({String key, String? focus})? build() => null;

  /// [focus]: what the page opens on (a rollback from the release page), as the computer's frame passes it
  void choose(String key, {String? focus}) => state = (key: key, focus: focus);
}

/// The chosen page, or the rollback page, or the first; null while there is none.
final currentPluginPageProvider = Provider<PluginPage?>((ref) {
  final pages = ref.watch(pluginPagesProvider).value ?? const <PluginPage>[];
  final chosen = ref.watch(pluginTabProvider)?.key;
  return pages.where((p) => p.key == chosen).firstOrNull ?? ref.watch(rollbackPageProvider) ?? pages.firstOrNull;
});

/// What the page in the slot opens on; null: its own start.
final pluginFocusProvider = Provider<String?>((ref) {
  final t = ref.watch(pluginTabProvider);
  return t != null && t.key == ref.watch(currentPluginPageProvider)?.key ? t.focus : null;
});

/// What an interface is opened with: its HTML and the workbench's part of the host context (`cloudcraft`).
@immutable
class PluginOpening {
  const PluginOpening({required this.html, required this.context});
  final String html;
  final Map<String, Object?> context;
}

/// Opens one page: the interface, and each project the viewer can see with this plugin's tools allowed there.
final pluginOpeningProvider = FutureProvider.autoDispose.family<PluginOpening, PluginPage>(
  (ref, page) => _open(ref, page, null),
);

/// What a ticket's tab without a page of its own shows: text, lines and buttons the workbench draws itself.
final pluginTabContentProvider = FutureProvider.autoDispose.family<Content2?, ({PluginPage page, String ticket})>((
  ref,
  at,
) async {
  final ws = ref.read(authProvider).workspaceId!;
  Future<RenderViewResult> once() => ref
      .read(apiProvider)
      .modules
      .postWorkspacesModulesByIdViewsByViewRender(
        ws: ws,
        id: at.page.view.moduleId,
        view: at.page.view.viewId,
        body: RenderViewRequest(ticketId: at.ticket),
      );
  try {
    // 5 秒没有响应的自己再试一次，和电脑一样
    return (await once().onError<DioException>((e, _) {
      if (e.response?.statusCode == 504) return once();
      throw e;
    })).content;
  } on Object catch (e) {
    throw ApiFailure.from(e);
  }
});

/// Opens a ticket's tab: with the ticket it is on, and of the projects only its own.
final pluginTabOpeningProvider = FutureProvider.autoDispose.family<PluginOpening, ({PluginPage page, String ticket})>((
  ref,
  at,
) async {
  final d = await ref.read(ticketProvider(at.ticket).future);
  return _open(ref, at.page, d);
});

Future<PluginOpening> _open(Ref ref, PluginPage page, TicketDetail? ticket) async {
  final ws = ref.read(authProvider).workspaceId!;
  final api = ref.read(apiProvider);
  final v = page.view;
  try {
    final (res, projects) = await (
      api.modules.getWorkspacesModulesByIdViewsByViewApp(ws: ws, id: v.moduleId, view: v.viewId, ticketId: ticket?.id),
      api.projects.getWorkspacesProjects(ws: ws),
    ).wait;
    final withTools = await Future.wait(
      projects.items.where((p) => ticket == null || p.id == ticket.projectId).map((p) async {
        final caps = await api.capabilities
            .getWorkspacesCapabilities(ws: ws, projectId: p.id)
            .catchError((Object _) => const CapabilityList(items: [], nextCursor: null, hasMore: false));
        final tools = [
          for (final c in caps.items)
            if (c.moduleId == v.moduleId && c.gate.allowed) c.tool.name,
        ];
        return {'id': p.id, 'name': p.name, 'tools': tools};
      }),
    );
    return PluginOpening(
      html: res.html,
      context: {
        'view': {'module_id': v.moduleId, 'view_id': v.viewId, 'title': v.title, 'icon': v.icon},
        'projects': withTools,
        'ticket': ticket == null ? null : {'id': ticket.id, 'no': ticket.no},
        'focus': null,
        'has_settings': v.hasSettings,
        'skin': null,
      },
    );
  } on Object catch (e) {
    throw ApiFailure.from(e);
  }
}

/// A tool call an interface asked for, refused: what to tell it.
class PluginRefusal implements Exception {
  PluginRefusal(this.text, this.code);
  final String text;
  final String? code;
}

/// An interface's tool calls: one of its plugin's tools, as the viewer, about a project it was given (the
/// server checks the key and the project, and asks for a confirmation card as for any button).
final pluginCallsProvider = Provider<PluginCalls>(PluginCalls.new);

class PluginCalls {
  PluginCalls(this.ref);
  final Ref ref;

  /// The MCP result as JSON; throws [PluginRefusal].
  Future<Map<String, Object?>> call(
    String moduleId,
    String tool,
    Map<String, dynamic>? args,
    String projectId, {
    String? ticketId,
    bool fromApp = true,
  }) async {
    final ws = ref.read(authProvider).workspaceId!;
    try {
      final r = await ref
          .read(apiProvider)
          .modules
          .postWorkspacesModulesByIdToolsByToolCall(
            ws: ws,
            id: moduleId,
            tool: tool,
            // inside a ticket the call is about that ticket (its project is the only one given)
            body: CallCapabilityRequest(
              ticketId: ticketId,
              projectId: ticketId == null ? projectId : null,
              arguments: args,
              // a button the workbench draws itself is not the plugin's page
              fromApp: fromApp ? true : null,
            ),
          );
      return r.toJson();
    } on Object catch (e) {
      final f = ApiFailure.from(e);
      throw refusalOf(f);
    }
  }
}

/// A plugin's own refusal comes as `领域.原因: text` in the error's data, as the computer reads it
/// (packages/workbench-ui/src/plugin-read.ts `refusal`).
PluginRefusal refusalOf(ApiFailure f) {
  final said = f.data is Map ? (f.data as Map)['error'] : null;
  if (said is! String) return PluginRefusal(f.message.isEmpty ? f.code : f.message, f.code);
  final m = RegExp(r'^([a-z_]+\.[a-z_]+): ([\s\S]*)$').firstMatch(said);
  return m == null ? PluginRefusal(said, null) : PluginRefusal(m.group(2)!, m.group(1));
}
