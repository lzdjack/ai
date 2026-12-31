// 先填你的发布账号 (定稿图 `移动端-运行态与异常补齐` screen 1, 07 M3g): a merge or a release runs under the
// caller's own account on the connector; the server refuses with `delivery.account_missing` while there is none.
// The form is the plugin's (`personal_auth_schema`), as PC's AccountDialog
// (packages/workbench-ui/src/tabs/code/release-view.tsx, apps/desktop/src/renderer/release-tab.tsx `act`).
import 'package:flutter/foundation.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../api/export.dart';
import '../l10n/app_localizations.dart';
import 'e2e.dart';
import 'session.dart';

/// The connector whose account the refused action needs, or null when it was refused for something else.
String? missingAccount(ApiFailure f) {
  if (f.code != 'delivery.account_missing') return null;
  final data = f.data;
  final ids = data is Map ? data['connector_ids'] : null;
  return ids is List ? ids.whereType<String>().firstOrNull : null;
}

@immutable
class AccountField {
  const AccountField(this.key, this.title);
  final String key;
  final String? title;

  bool get secret => RegExp('pass|token|secret|key', caseSensitive: false).hasMatch(key);

  String label(L l) => switch (key) {
    'username' => l.relAcctFieldUsername,
    'password' => l.relAcctFieldPassword,
    'token' => l.relAcctFieldToken,
    _ => title ?? key,
  };
}

@immutable
class AccountForm {
  const AccountForm({required this.name, required this.release, required this.fields, required this.sealed});

  /// the connector's name
  final String name;

  /// for releasing; false: a code host's, for merging
  final bool release;
  final List<AccountField> fields;

  /// 数据加密 is on: an account is sealed only to executors its owner compared, which is done on the computer. It is
  /// not asked for here, so nothing typed leaves the phone readable.
  final bool sealed;
}

final releaseAccountProvider = AsyncNotifierProvider.autoDispose.family<ReleaseAccountNotifier, AccountForm?, String>(
  ReleaseAccountNotifier.new,
);

/// The caller's own account on one connector; null when that connector takes none.
class ReleaseAccountNotifier extends AsyncNotifier<AccountForm?> {
  ReleaseAccountNotifier(this.connectorId);
  final String connectorId;

  @override
  Future<AccountForm?> build() async {
    final ws = ref.watch(authProvider.select((a) => a.workspaceId))!;
    final api = ref.read(apiProvider);
    try {
      final (rows, key) = await (api.me.getWorkspacesMeAccounts(ws: ws), sealingKey(api, ws)).wait;
      final row = rows.items.where((x) => x.connectorId == connectorId).firstOrNull;
      if (row == null) return null;
      final schema = row.personalAuthSchema;
      final props = schema is Map ? schema['properties'] : null;
      return AccountForm(
        name: row.connectorName,
        release: row.category == 'release',
        fields: [
          if (props is Map)
            for (final e in props.entries)
              AccountField('${e.key}', e.value is Map ? (e.value as Map)['title'] as String? : null),
        ],
        sealed: key != null,
      );
    } on Object catch (e) {
      throw ApiFailure.from(e);
    }
  }

  /// Saved after the server signed in with it; a refusal says why.
  Future<void> save(Map<String, String> credential) async {
    final ws = ref.read(authProvider).workspaceId!;
    final api = ref.read(apiProvider);
    try {
      await api.me.putWorkspacesMeAccountsById(
        ws: ws,
        id: connectorId,
        body: SavePersonalAccountRequest(credential: credential),
      );
    } on Object catch (e) {
      throw ApiFailure.from(e);
    }
  }
}
