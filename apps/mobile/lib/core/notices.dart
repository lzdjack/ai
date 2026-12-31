// The bell's notices (06 §2.8, §3.7 D10; 定稿图 `移动端-通知列表`): the caller's own, newest first, a burst merged
// into one entry. Read on one device is read on all: the change stream says so (core/live.dart).
import 'package:flutter/foundation.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../api/export.dart';
import 'session.dart';

/// What a notice or a lock-screen push is target: tapped, it is opened (pages/open_about.dart).
@immutable
class NoticeTarget {
  const NoticeTarget({this.refType, this.refId, this.kind, this.eventType});
  final String? refType;
  final String? refId;

  /// the notice's kind (core-protocol NOTIFY_KINDS)
  final String? kind;
  final String? eventType;

  static const _releaseEvents = {
    'release_relay',
    'merge_review',
    'approval_waiting',
    'retest_ready',
    'retest_passed',
    'released',
    'released_test',
    'delivery_failed',
  };

  /// a step of the release: the ticket opens on its 发布 (as on the computer, notify-drawer.tsx)
  bool get release => kind == 'retest' || kind == 'release_failed' || _releaseEvents.contains(eventType);

  /// the plugin that sent it (`ext:<module>:…`)
  String? get plugin {
    final e = eventType ?? kind;
    return e != null && e.startsWith('ext:') ? e.split(':')[1] : null;
  }
}

extension NoticeTargetOf on NotificationItem {
  NoticeTarget get target => NoticeTarget(refType: refType, refId: refId, kind: kind, eventType: eventType);
}

final noticesProvider = AsyncNotifierProvider<NoticesNotifier, NotificationList>(NoticesNotifier.new);

class NoticesNotifier extends AsyncNotifier<NotificationList> {
  String get _ws => ref.read(authProvider).workspaceId!;

  @override
  Future<NotificationList> build() async {
    final ws = ref.watch(authProvider.select((a) => a.workspaceId));
    if (ws == null) throw ApiFailure('auth.signed_out', '');
    try {
      return await ref.read(apiProvider).notifications.getWorkspacesNotifications(ws: ws);
    } on Object catch (e) {
      throw ApiFailure.from(e);
    }
  }

  Future<void> _do(Future<Object?> Function() call) async {
    try {
      await call();
    } on Object catch (e) {
      throw ApiFailure.from(e);
    } finally {
      // refused too: someone else may have answered it
      if (ref.mounted) ref.invalidateSelf();
    }
  }

  Future<void> read(String id) =>
      _do(() => ref.read(apiProvider).notifications.postWorkspacesNotificationsByIdRead(ws: _ws, id: id));

  Future<void> readAll() => _do(() => ref.read(apiProvider).notifications.postWorkspacesNotificationsReadAll(ws: _ws));

  /// Answers a plugin's confirmation card (06 §12.3 item 5); [looked]: only on one nobody knows the end of.
  Future<void> decide(String confirmId, {required bool approve, DecideConfirmRequestLooked? looked}) => _do(
    () => ref
        .read(apiProvider)
        .confirmations
        .postWorkspacesConfirmationsByIdDecide(
          ws: _ws,
          id: confirmId,
          body: DecideConfirmRequest(approve: approve, looked: looked),
        ),
  );
}
