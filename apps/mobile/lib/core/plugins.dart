// Plugin pages on the phone (06 §12.2 「两种渲染」, M3s; 定稿图 `移动端-插件自带界面`): the Dock views that are
// a plugin's own interface (MCP Apps), the one the tab bar's extension slot shows, what an interface is opened
// with and its tool calls. The same calls as the computer's frame (packages/workbench-ui/src/plugin-app-frame.tsx);
// the interface itself runs in the host page the server serves (app-host-mobile, see ui/plugin_web_view.dart).
import 'dart:async' as async;
import 'dart:convert';

import 'package:flutter/foundation.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../api/export.dart';
import 'session.dart';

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

/// The Dock pages with an interface, in the order the workbench gives them (the computer's Dock order).
final pluginPagesProvider = FutureProvider<List<PluginPage>>((ref) async {
  final ws = ref.watch(authProvider.select((a) => a.workspaceId));
  if (ws == null) return const [];
  final api = ref.read(apiProvider);
  try {
    final (views, modules) = await (
      api.views.getWorkspacesViews(ws: ws),
      api.modules.getWorkspacesModules(ws: ws),
    ).wait;
    final byId = {for (final m in modules.items) m.id: m};
    return [
      for (final v in views.items)
        if (v.slot == 'dock.items' && v.ui != null)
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
  } on ParallelWaitError<dynamic, dynamic> catch (e) {
    throw ApiFailure.from(_first(e));
  } on Object catch (e) {
    throw ApiFailure.from(e);
  }
});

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
final pluginOpeningProvider = FutureProvider.autoDispose.family<PluginOpening, PluginPage>((ref, page) async {
  final ws = ref.read(authProvider).workspaceId!;
  final api = ref.read(apiProvider);
  final v = page.view;
  try {
    final (res, projects) = await (
      api.modules.getWorkspacesModulesByIdViewsByViewApp(ws: ws, id: v.moduleId, view: v.viewId),
      api.projects.getWorkspacesProjects(ws: ws),
    ).wait;
    final withTools = await Future.wait(
      projects.items.map((p) async {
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
        'ticket': null,
        'focus': null,
        'has_settings': v.hasSettings,
        'skin': null,
      },
    );
  } on ParallelWaitError<dynamic, dynamic> catch (e) {
    throw ApiFailure.from(_first(e));
  } on Object catch (e) {
    throw ApiFailure.from(e);
  }
});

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
  Future<Map<String, Object?>> call(String moduleId, String tool, Map<String, dynamic>? args, String projectId) async {
    final ws = ref.read(authProvider).workspaceId!;
    try {
      final r = await ref
          .read(apiProvider)
          .modules
          .postWorkspacesModulesByIdToolsByToolCall(
            ws: ws,
            id: moduleId,
            tool: tool,
            body: CallCapabilityRequest(projectId: projectId, arguments: args, fromApp: true),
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

Object _first(ParallelWaitError<dynamic, dynamic> e) {
  // the ones of dart:async: `AsyncError` alone is Riverpod's here, and the cast would fail with its own error
  final (a, b) = e.errors as (async.AsyncError?, async.AsyncError?);
  return (a ?? b)!.error;
}
