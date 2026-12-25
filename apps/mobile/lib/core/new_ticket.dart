// Something said, handed over as a report (06 §16.20.1 第 29～30 条), and what 自己填更多 offers: the projects, their environments and who can fix in them. Read when the
// form opens and kept in the phone's copy (core/local_store.dart), so that a ticket can be written without network
// (定稿图 `移动端-离线-新建工单` screen 1); it is made once there is one (core/outbox.dart).
import 'dart:async';
import 'dart:convert';

import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../api/export.dart';
import '../l10n/app_localizations.dart';
import 'change.dart' show rawDioProvider;
import 'local_store.dart';
import 'session.dart';

/// What was said, as it goes over the wire (`POST …/requests`, 06 §16.20.1 第 30 条), without the files. What was not filled in is not
/// there: the AI finds it out.
Map<String, Object?> requestBody({
  required String id,
  required String text,
  RequestFields fields = const RequestFields(),
  bool withoutEnv = false,
}) => {
  'id': id,
  'text': text,
  // the generated toJson leaves enums as they are
  if (jsonDecode(jsonEncode(fields)) as Map<String, Object?> case final f when f.isNotEmpty || withoutEnv)
    // null says that no environment is wanted, which the generated model can't tell from not saying
    'fields': {...f, if (withoutEnv) 'repro_env_code': null},
};

/// What the list calls it until it is sent: the first line, or the first file (request-ticket.ts `titleOf`).
String titleOfRequest(L l, String text, List<String> files) =>
    text.split('\n').map((x) => x.trim()).where((x) => x.isNotEmpty).firstOrNull ??
    l.requestTitleOfFile(files.firstOrNull ?? '');

/// Hands it over with its uploaded files; sent again under the same id it is taken once.
Future<RequestView> sendRequest(Ref ref, String ws, Map<String, Object?> body, List<String> files) async {
  final res = await ref
      .read(rawDioProvider)
      .post<Map<String, dynamic>>(
        '/v1/workspaces/$ws/requests',
        data: {...body, if (files.isNotEmpty) 'file_ids': files},
      );
  return RequestView.fromJson(res.data!);
}

class NewTicketChoices {
  const NewTicketChoices({required this.projects, required this.ready, required this.envs});
  final List<ProjectRow> projects;

  /// projects a ticket can be fixed in (a read-write repo: the readiness `code` item, as on PC)
  final Set<String> ready;

  /// each project's environments, in its own order
  final Map<String, List<EnvironmentRow>> envs;

  Map<String, Object?> toJson() => {
    'projects': projects,
    'ready': [...ready],
    'envs': envs,
  };

  static NewTicketChoices fromJson(Map<String, Object?> j) => NewTicketChoices(
    projects: [for (final x in j['projects']! as List) ProjectRow.fromJson(x as Map<String, Object?>)],
    ready: {...(j['ready']! as List).cast<String>()},
    envs: {
      for (final e in (j['envs']! as Map<String, Object?>).entries)
        e.key: [for (final x in e.value! as List) EnvironmentRow.fromJson(x as Map<String, Object?>)],
    },
  );
}

final newTicketFormProvider = Provider<NewTicketForm>(NewTicketForm.new);

class NewTicketForm {
  NewTicketForm(this._ref);
  final Ref _ref;

  static const _choices = 'new_ticket';
  static String _fixers(String project) => 'new_ticket/fixers/$project';

  /// Throws an offline [ApiFailure] when there is neither network nor a kept copy.
  Future<NewTicketChoices> choices() => _read(_choices, (ws) async {
    final api = _ref.read(apiProvider).projects;
    final res = await api.getWorkspacesProjects(ws: ws);
    final facts = await Future.wait([
      for (final p in res.items)
        (
          api.getWorkspacesProjectsByIdReadiness(ws: ws, id: p.id),
          api.getWorkspacesProjectsByIdEnvironments(ws: ws, id: p.id),
        ).wait,
    ]);
    return NewTicketChoices(
      projects: res.items,
      ready: {
        for (final (i, p) in res.items.indexed)
          if (facts[i].$1.items.any((x) => x.key == ProjectReadinessItemKey.code && x.ok)) p.id,
      },
      envs: {for (final (i, p) in res.items.indexed) p.id: facts[i].$2.items},
    );
  }, (body) => NewTicketChoices.fromJson(body as Map<String, Object?>));

  Future<RequestView> send(String ws, Map<String, Object?> body, List<String> files) =>
      sendRequest(_ref, ws, body, files);

  Future<List<ProjectFixer>> fixers(String project) => _read(
    _fixers(project),
    (ws) async => (await _ref.read(apiProvider).projects.getWorkspacesProjectsByIdFixers(ws: ws, id: project)).items,
    (body) => [for (final x in body as List) ProjectFixer.fromJson(x as Map<String, Object?>)],
  );

  /// The server's answer, kept; without network the one kept last.
  Future<T> _read<T>(String key, Future<T> Function(String ws) ask, T Function(Object? body) parse) async {
    final kept = _ref.read(localStoreProvider);
    final ws = _ref.read(authProvider).workspaceId!;
    Future<T?> last() async {
      final k = await kept.read(ws, key);
      return k == null ? null : parse(k.body);
    }

    // known to be without network: no waiting for a connection that does not come
    if (!_ref.read(onlineProvider)) {
      if (await last() case final T was?) return was;
    }
    try {
      final now = await ask(ws);
      unawaited(kept.write(ws, key, now));
      return now;
    } on Object catch (e) {
      final f = ApiFailure.from(e);
      if (f.offline) {
        if (await last() case final T was?) return was;
      }
      throw f;
    }
  }
}
