// The change stream (06 §3.7, 07 M3h), kept open while someone is signed in: `liveProvider`, watched by the
// shell. Like the PC (packages/ui-kit/src/live.ts) a change only says what to read again: what a screen shows is
// worked out for the caller. Unlike the PC the phone resumes where it stopped (`since`, the last sequence number,
// kept with its copy in core/local_store.dart), so the removals and permission changes it missed while offline
// still reach its copy:
//   - a ticket gone (`tombstone`) drops its kept detail;
//   - the caller's own membership changed (`member`, a new `authz_epoch`: roles, departments, disabled) or a gap
//     too long to replay (`resync_required`) drops the workspace's whole copy and reads it again;
//   - the server cut the connection because the membership ended (4003) or the sessions were ended (4001): who
//     the caller is is read again, which moves them out of the workspace or signs them out.
// Reconnects back off from 1 s to 30 s; each new connection reads the screens again.
import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../api/export.dart';
import 'ai_colleague.dart';
import 'composer.dart';
import 'e2e.dart';
import 'item_kinds.dart';
import 'item_page.dart';
import 'layouts.dart';
import 'local_store.dart';
import 'notices.dart';
import 'plugins.dart';
import 'release.dart';
import 'request.dart';
import 'session.dart';
import 'ticket.dart';
import 'tickets.dart';
import 'triage.dart';

final liveProvider = Provider<void>((ref) {
  final ws = ref.watch(authProvider.select((a) => a.status == AuthStatus.signedIn ? a.workspaceId : null));
  final me = ref.watch(authProvider.select((a) => a.status == AuthStatus.signedIn ? a.me?.id : null));
  if (ws == null || me == null) return;
  final link = _Link(ref, ws, me);
  ref.onDispose(link.close);
  unawaited(link.connect());
});

const _retryMax = Duration(seconds: 30);

Future<LiveSocket> _webSocket(Uri url) async {
  final s = await WebSocket.connect(url.toString());
  final messages = StreamController<Object?>();
  s.listen(
    messages.add,
    onError: (_) {},
    onDone: () {
      messages.add({'op': 'closed', 'code': s.closeCode});
      unawaited(messages.close());
    },
    cancelOnError: false,
  );
  return (messages: messages.stream, send: (Object? m) => s.add(jsonEncode(m)), close: () => unawaited(s.close()));
}

class _Link {
  _Link(this.ref, this.ws, this.me) : _wire = ref.read(aiWireProvider);
  final AiWire _wire;
  final Ref ref;
  final String ws;
  final String me;
  bool _closed = false;
  LiveSocket? _socket;
  Timer? _retry;
  Duration _wait = const Duration(seconds: 1);

  /// without network since who the caller is was last read
  bool _stale = false;

  LocalStore get _kept => ref.read(localStoreProvider);

  void close() {
    _closed = true;
    _wire.lost();
    _retry?.cancel();
    _socket?.close();
  }

  Future<void> connect() async {
    _stale = _stale || !ref.read(onlineProvider);
    try {
      final since = (await _kept.read(ws, 'seq'))?.body as int?;
      final t = await ref.read(apiProvider).wsTicket.postWsTicket(body: WsTicketRequest(workspaceId: ws));
      if (_closed) return;
      final base = Uri.parse(ref.read(sessionConfigProvider).baseUrl);
      final url = base.replace(
        scheme: base.scheme == 'https' ? 'wss' : 'ws',
        path: '/v1/ws',
        queryParameters: {'ticket': t.ticket, 'since': ?since?.toString()},
      );
      final socket = await (ref.read(sessionConfigProvider).live ?? _webSocket)(url);
      if (_closed) return socket.close();
      _socket = socket;
      var code = 0;
      await for (final m in socket.messages) {
        if (_closed) return;
        final e = (m is String ? jsonDecode(m) : m) as Map<String, Object?>;
        if (e['op'] == 'closed') {
          code = (e['code'] as int?) ?? 0;
          break;
        }
        await _on(e['op'] as String?, (e['data'] as Map?)?.cast<String, Object?>() ?? const {});
      }
      _socket = null;
      _wire.lost();
      // the membership ended, or the sessions did: who the caller is says which
      if (code == 4003 || code == 4001) {
        if (code == 4003) await _kept.clear(ws);
        if (!_closed) await _reloadMe();
      }
    } on Object {
      // no network or no server (the interceptor said so); tried again below
    }
    _later();
  }

  void _later() {
    if (_closed) return;
    _retry = Timer(_wait, () => unawaited(connect()));
    final next = _wait * 2;
    _wait = next > _retryMax ? _retryMax : next;
  }

  Future<void> _on(String? op, Map<String, Object?> d) async {
    switch (op) {
      case 'hello':
        _wait = const Duration(seconds: 1);
        // back from no network: who the caller is may have changed meanwhile too
        ref.read(onlineProvider.notifier).set(true);
        if (_stale) {
          _stale = false;
          await _reloadMe();
        }
        await _seq(d['seq']);
        _readAll();
        // the AI colleague's sessions say on this socket where they go on from (core/ai_colleague.dart)
        final s = _socket;
        if (s != null) _wire.hello(s.send);
      case 'resync_required':
        // more was missed than the server keeps: what was kept may hold anything, removals included
        await _kept.clearRead(ws);
        _readAll();
      case 'change':
        await _change(d);
        await _seq(d['seq']);
      case final String o when o.startsWith('ai.'):
        _wire.message(o, d);
    }
  }

  Future<void> _change(Map<String, Object?> c) async {
    final row = (c['row'] as Map?)?.cast<String, Object?>() ?? const {};
    switch (c['entity']) {
      case 'ticket' || 'node_run':
        final id = (c['entity'] == 'ticket' ? c['entity_id'] : row['ticket_id']) as String?;
        if (id == null) return;
        if (c['entity'] == 'ticket' && c['op'] == 'tombstone') await _kept.remove(ws, 'ticket/$id');
        if (c['by_ai'] == true) ref.read(aiEditsProvider(id).notifier).one();
        ref.invalidate(ticketsProvider);
        ref.invalidate(ticketProvider(id));
        ref.invalidate(ticketTriageProvider(id));
        // where its release stands moves with it: whose turn it is shows on 发布, the ticket and 等你决定
        ref.invalidate(releasesProvider);
        ref.invalidate(deliveryProvider(id));
        // what was said about it goes on with it
        ref.invalidate(requestProvider);
        ref.invalidate(reportsProvider);
      case 'ticket_request':
        ref.invalidate(openRequestsProvider);
        ref.invalidate(requestProvider);
        ref.invalidate(reportsProvider);
      case 'notification':
        // the caller's own: a new one, or read on another device
        ref.invalidate(noticesProvider);
        // the author of a report hears of a ticket they do not see only by notice
        ref.invalidate(openRequestsProvider);
        ref.invalidate(requestProvider);
        ref.invalidate(reportsProvider);
      case 'encryption':
        // 数据加密 turned on or off, a holder or an executor changed: forms and 组织 · 数据加密 read again
        ref.invalidate(encryptionProvider);
      case 'module':
        // a plugin installed, switched or set up: its pages in the tab bar's slot
        ref.invalidate(pluginViewsProvider);
      case 'ui_layouts':
        // 团队改了一处页面：事项页的标签、按钮、列表，或者自己搭的内容
        if (isItemPageSlot(row['slot'])) {
          ref.invalidate(itemPageViewProvider);
          // 列表每行写的是这一种的页面放着的那几个字段
          ref.invalidate(ticketsProvider);
        }
        ref.read(layoutTurnProvider.notifier).next();
      case 'item_kinds':
        // 加了、改了一种事项：筛选、列表和单上写的名字、字段；删掉的，单独改过的那份页面也没了
        ref.invalidate(itemKindsOf);
        ref.invalidate(itemPageViewProvider);
        ref.invalidate(ticketsProvider);
        ref.invalidate(ticketProvider);
        ref.invalidate(ticketTriageProvider);
        ref.read(layoutTurnProvider.notifier).next();
      case 'member' when row['user_id'] == me:
        // what the caller may see changed: nothing kept from before is trusted
        await _kept.clearRead(ws);
        await _reloadMe();
        _readAll();
    }
  }

  Future<void> _seq(Object? seq) async {
    if (seq is int) await _kept.write(ws, 'seq', seq);
  }

  void _readAll() {
    ref.invalidate(itemKindsOf);
    ref.invalidate(itemPageViewProvider);
    ref.invalidate(ticketsProvider);
    ref.invalidate(ticketProvider);
    ref.invalidate(ticketTriageProvider);
    ref.invalidate(releasesProvider);
    ref.invalidate(deliveryProvider);
    ref.invalidate(openRequestsProvider);
    ref.invalidate(requestProvider);
    ref.invalidate(reportsProvider);
    ref.invalidate(pluginViewsProvider);
    ref.invalidate(noticesProvider);
  }

  Future<void> _reloadMe() async {
    try {
      await ref.read(authProvider.notifier).reload();
    } on Object {
      // the screens show what failed when they ask
    }
  }
}
