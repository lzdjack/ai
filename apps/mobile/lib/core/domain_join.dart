// 同域同事自动加入 as the newcomer sees it (定稿图 `移动端-同域自动加入`, 06 §10.1; M3o): right after sign-up, the
// workspace that verified the domain of their address took them in or holds their request. A request still
// waiting is remembered on the phone; once an admin refuses it, the next start shows 申请没有通过 once.
// PC: packages/workbench-ui/src/domain-join.tsx.
import 'dart:async';

import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../api/export.dart';
import 'local_store.dart';
import 'session.dart';

const _kept = 'domain_join';

final domainJoinProvider = NotifierProvider<DomainJoinNotifier, DomainJoin?>(DomainJoinNotifier.new);

class DomainJoinNotifier extends Notifier<DomainJoin?> {
  @override
  DomainJoin? build() => null;

  /// What sign-up answered: joined, or asked to join (and remembered until decided).
  void show(DomainJoin? j) {
    state = j;
    if (j?.status == DomainJoinStatus.pending) unawaited(ref.read(localStoreProvider).write('', _kept, j!.id));
  }

  /// Signed in: a remembered request an admin has since refused is shown; a decided one is forgotten.
  Future<void> check() async {
    final store = ref.read(localStoreProvider);
    final id = (await store.read('', _kept))?.body;
    if (id is! String) return;
    try {
      final j = (await ref.read(apiProvider).me.getMeDomainJoin(id: id)).join;
      if (j?.status == DomainJoinStatus.pending) return;
      await store.remove('', _kept);
      if (j?.status == DomainJoinStatus.rejected && state == null) state = j;
      // agreed: the workspace is in the list now
      if (j?.status == DomainJoinStatus.joined) await ref.read(authProvider.notifier).reload();
    } on Object {
      // offline: asked again next start
    }
  }

  /// 撤回申请
  Future<void> withdraw() async {
    try {
      await ref.read(apiProvider).me.deleteMeDomainJoin();
    } on Object catch (e) {
      throw ApiFailure.from(e);
    }
    await ref.read(localStoreProvider).remove('', _kept);
    state = null;
  }

  /// Leaves the page, into [workspaceId] (the one joined, or the personal one).
  void close(String? workspaceId) {
    state = null;
    if (workspaceId != null) ref.read(authProvider.notifier).switchWorkspace(workspaceId);
  }
}
