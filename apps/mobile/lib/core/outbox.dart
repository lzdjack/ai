// What was written without network, sent once there is one (定稿图 `移动端-离线` screens 2–3, `移动端-离线-新建工单`,
// 07 M3h): a question to 本单 AI, or a new ticket with its pictures and recordings. A review, a send-back or
// anything else that acts on a ticket needs the network when it is pressed, because by the time it would be sent the
// ticket may have moved on. Kept in the phone's copy (core/local_store.dart), the files beside it, so it outlives the
// app being closed; sent in the order written, a ticket's files before the ticket. Everything goes under a number
// made here once, so what is sent again after an answer that never came is taken once. What the server turns down
// stays where it was, with the server's words, to be sent again or deleted.
import 'dart:async';
import 'dart:io';

import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:sqflite/sqflite.dart' show DatabaseException;

import '../api/export.dart' show AiRef;
import 'ai_colleague.dart';
import 'attachments.dart';
import 'local_store.dart';
import 'new_ticket.dart' show sendRequest;
import 'push.dart' show newUuid;
import 'session.dart';
import 'tickets.dart';
import 'work.dart';
import 'work_detail.dart';

/// at most this much waits on the phone: things written, and their files together
const outboxLimit = 50;
const outboxFilesLimit = 300 * 1024 * 1024;

const _aiRefused = 'ai.refused';

enum QueuedState { waiting, sending, failed }

/// why something was not kept: too many wait, their files are too large together, the phone is full, or a file
/// could not be copied
enum KeepRefusal { count, size, space, file }

/// A file that goes with a queued ticket, kept as [file] in the ticket's folder.
class QueuedFile {
  const QueuedFile({
    required this.id,
    required this.file,
    required this.name,
    required this.type,
    required this.size,
    this.uploaded = false,
  });

  /// its id on the server, made here
  final String id;
  final String file;
  final String name;
  final String type;
  final int size;
  final bool uploaded;

  bool get picture => type.startsWith('image/');

  QueuedFile _as({String? id, required bool uploaded}) =>
      QueuedFile(id: id ?? this.id, file: file, name: name, type: type, size: size, uploaded: uploaded);

  Map<String, Object?> toJson() => {
    'id': id,
    'file': file,
    'name': name,
    'type': type,
    'size': size,
    'uploaded': uploaded,
  };

  static QueuedFile fromJson(Map<String, Object?> j) => QueuedFile(
    id: j['id']! as String,
    file: j['file']! as String,
    name: j['name']! as String,
    type: j['type']! as String,
    size: j['size']! as int,
    uploaded: j['uploaded']! as bool,
  );
}

/// A ticket to make: what the form says, and its files.
class QueuedTicket {
  const QueuedTicket({required this.request, required this.files});

  /// as it goes over the wire, without the files
  final Map<String, Object?> request;
  final List<QueuedFile> files;

  QueuedTicket _with(List<QueuedFile> files) => QueuedTicket(request: request, files: files);

  Map<String, Object?> toJson() => {'request': request, 'files': files};

  static QueuedTicket fromJson(Map<String, Object?> j) => QueuedTicket(
    request: j['request']! as Map<String, Object?>,
    files: [for (final x in j['files']! as List) QueuedFile.fromJson(x as Map<String, Object?>)],
  );
}

class Queued {
  const Queued({
    required this.id,
    required this.text,
    required this.at,
    this.ticket,
    this.draft,
    this.state = QueuedState.waiting,
    this.error,
    this.fileGone = false,
    this.refs = const [],
  });

  /// the number it goes under: a question's client_msg_id, the id a new ticket is handed over under
  final String id;

  /// the ticket a question is about; null: a new ticket, [draft]
  final String? ticket;
  final QueuedTicket? draft;

  /// the question, or what the list shows of the new ticket ([titleOfRequest])
  final String text;
  final DateTime at;
  final QueuedState state;

  /// the server's words when it turned it down
  final String? error;

  /// it was not sent because a file of it is no longer on the phone
  final bool fileGone;

  /// what a question points at
  final List<AiRef> refs;

  Queued _as(QueuedState state, {String? id, String? error, bool fileGone = false, QueuedTicket? draft}) => Queued(
    id: id ?? this.id,
    ticket: ticket,
    draft: draft ?? this.draft,
    text: text,
    at: at,
    state: state,
    error: error,
    fileGone: fileGone,
    refs: refs,
  );

  Map<String, Object?> toJson() => {
    'id': id,
    'ticket': ticket,
    'draft': draft,
    'text': text,
    'at': at.toIso8601String(),
    // one being sent when the app closed is sent again
    'state': state == QueuedState.failed ? 'failed' : 'waiting',
    'error': error,
    'file_gone': fileGone,
    if (refs.isNotEmpty) 'refs': refs,
  };

  static Queued fromJson(Map<String, Object?> j) => Queued(
    id: j['id']! as String,
    ticket: j['ticket'] as String?,
    draft: j['draft'] == null ? null : QueuedTicket.fromJson(j['draft']! as Map<String, Object?>),
    text: j['text']! as String,
    at: DateTime.parse(j['at']! as String),
    state: j['state'] == 'failed' ? QueuedState.failed : QueuedState.waiting,
    error: j['error'] as String?,
    fileGone: j['file_gone'] == true,
    refs: [for (final x in (j['refs'] as List? ?? const [])) AiRef.fromJson((x as Map).cast())],
  );
}

/// The current workspace's waiting words and tickets, oldest first.
final outboxProvider = NotifierProvider<OutboxNotifier, List<Queued>>(OutboxNotifier.new);

/// The folder of the current workspace's waiting files, a folder for each ticket in it.
final outboxFilesProvider = FutureProvider<Directory?>((ref) {
  final ws = ref.watch(authProvider.select((a) => a.workspaceId));
  return ws == null ? null : ref.read(localStoreProvider).filesOf(ws);
});

/// whose queue it is
typedef _Owner = ({String user, String ws});

/// Someone else is signed in, or another workspace is open: what was being sent is left as it was.
class _Left implements Exception {}

class _FileGone implements Exception {}

class OutboxNotifier extends Notifier<List<Queued>> {
  _Owner? _owner;
  Future<void> _loaded = Future.value();
  var _flushing = false;
  var _again = false;

  LocalStore get _kept => ref.read(localStoreProvider);

  static _Owner? _ownerOf(Auth a) => a.status == AuthStatus.signedIn && a.me != null && a.workspaceId != null
      ? (user: a.me!.id, ws: a.workspaceId!)
      : null;

  @override
  List<Queued> build() {
    final owner = ref.watch(authProvider.select(_ownerOf));
    _owner = owner;
    // the network is back: what waits goes out
    ref.listen(onlineProvider, (was, now) {
      if (now && was == false) unawaited(flush());
    });
    if (owner != null) {
      _loaded = _load(owner);
      unawaited(
        _loaded.then((_) {
          if (_is(owner) && ref.read(onlineProvider)) return flush();
        }),
      );
    }
    return const [];
  }

  /// [owner] is still the one signed in here, in that workspace
  bool _is(_Owner owner) => ref.mounted && _owner == owner && _ownerOf(ref.read(authProvider)) == owner;

  Future<List<Queued>?> _read(String ws) async {
    final k = await _kept.read(ws, 'outbox');
    return k == null ? null : [for (final x in k.body! as List) Queued.fromJson(x as Map<String, Object?>)];
  }

  Future<void> _load(_Owner owner) async {
    final List<Queued> all;
    try {
      final kept = await _read(owner.ws);
      if (kept == null) return;
      all = kept;
    } on Object {
      return; // a copy that cannot be read counts as none
    }
    if (!_is(owner)) return;
    // files of a ticket that was not kept after all (the app closed in between), or was sent
    final dir = await _kept.filesOf(owner.ws);
    if (dir != null && dir.existsSync()) {
      await for (final d in dir.list()) {
        final name = d.uri.pathSegments.lastWhere((x) => x.isNotEmpty);
        if (d is Directory && !all.any((x) => x.id == name)) await LocalStore.drop(d);
      }
    }
    if (_is(owner)) state = all;
  }

  Future<void> _set(List<Queued> next) async {
    state = next;
    try {
      await _kept.write(_owner!.ws, 'outbox', next);
    } on DatabaseException {
      // the phone is full: what was kept before stands, and what is sent again from it is taken once
    }
  }

  Future<void> _change(Queued now) => _set([for (final x in state) x.id == now.id ? now : x]);

  Future<Directory?> _folder(String ws, String id) async {
    final dir = await _kept.filesOf(ws);
    return dir == null ? null : Directory('${dir.path}${Platform.pathSeparator}$id');
  }

  /// Keeps the question [text] to send once there is network; [id] when it may already have been sent under it.
  /// Null when it is kept.
  Future<KeepRefusal?> put(String ticket, String text, {String? id, List<AiRef> refs = const []}) =>
      _keep((_) async => Queued(id: id ?? newUuid(), ticket: ticket, text: text, at: DateTime.now(), refs: refs));

  /// Keeps a new ticket with its files, copied into the app's own space, to make once there is network. [request]
  /// is what was said ([requestBody]), [title] what the list shows. One written before under the same id is
  /// replaced (去改), and stays as it was when this one is not kept. Null when it is kept.
  Future<KeepRefusal?> putTicket(String title, Map<String, Object?> request, List<NewFile> files) async {
    final id = request['id']! as String;
    final copied = <File>[];
    Directory? dir;
    final refused = await _keep(
      (ws) async {
        dir = await _folder(ws, id);
        if (files.any((x) => x.keptAs == null)) {
          if (dir == null) throw _FileGone();
          await dir!.create(recursive: true);
          for (final x in files) {
            if (x.keptAs != null) continue;
            final to = File('${dir!.path}${Platform.pathSeparator}${x.id}');
            copied.add(to);
            final out = await to.open(mode: FileMode.write);
            try {
              await for (final part in x.read()) {
                await out.writeFrom(part);
              }
            } finally {
              await out.close();
            }
            if (await to.length() != x.size) throw _FileGone();
          }
        }
        return Queued(
          id: id,
          text: title,
          at: DateTime.now(),
          draft: QueuedTicket(
            request: request,
            files: [
              for (final x in files)
                QueuedFile(
                  id: x.id,
                  file: x.keptAs ?? x.id,
                  name: x.name,
                  type: x.type,
                  size: x.size,
                  uploaded: x.uploaded,
                ),
            ],
          ),
        );
      },
      id: id,
      bytes: files.fold(0, (n, x) => n + x.size),
    );
    // what is not of it any more: the copies when it was not kept, the files taken off when it was
    final keep = {for (final x in files) x.keptAs ?? x.id};
    try {
      if (refused != null) {
        for (final x in copied) {
          if (x.existsSync()) await x.delete();
        }
        if (dir != null && dir!.existsSync() && dir!.listSync().isEmpty) await dir!.delete();
      } else if (dir != null && dir!.existsSync()) {
        for (final x in dir!.listSync()) {
          if (!keep.contains(x.uri.pathSegments.last)) await x.delete();
        }
      }
    } on FileSystemException {
      // one that stays takes room only until the ticket is made or deleted
    }
    return refused;
  }

  /// The files of [x] that are still on the phone, to write it anew (去改).
  Future<List<({QueuedFile file, File at})>> filesOf(Queued x) async {
    final owner = _owner;
    final dir = owner == null ? null : await _folder(owner.ws, x.id);
    if (dir == null) return const [];
    final all = [
      for (final f in x.draft?.files ?? const <QueuedFile>[])
        (file: f, at: File('${dir.path}${Platform.pathSeparator}${f.file}')),
    ];
    return [
      for (final f in all)
        if (f.at.existsSync() && f.at.lengthSync() == f.file.size) f,
    ];
  }

  Future<KeepRefusal?> _keep(Future<Queued> Function(String ws) make, {String? id, int bytes = 0}) async {
    final owner = _owner;
    if (owner == null) return KeepRefusal.file;
    await _loaded;
    if (!_is(owner)) return id == null ? _keepAway(owner, make) : KeepRefusal.file;
    // written anew, it takes its own place
    final was = id == null ? null : state.where((x) => x.id == id).firstOrNull;
    if (was == null && state.length >= outboxLimit) return KeepRefusal.count;
    final waiting = state
        .where((x) => x.id != id)
        .expand((x) => x.draft?.files ?? const <QueuedFile>[])
        .fold(0, (n, x) => n + x.size);
    if (bytes > 0 && waiting + bytes > outboxFilesLimit) return KeepRefusal.size;
    KeepRefusal? refused;
    try {
      final x = await make(owner.ws);
      if (_is(owner)) {
        final had = state.any((y) => y.id == x.id);
        state = had ? [for (final y in state) y.id == x.id ? x : y] : [...state, x];
        try {
          await _kept.write(owner.ws, 'outbox', state);
        } on Object {
          if (_is(owner)) {
            state = [
              for (final y in state)
                if (y.id != x.id) y else ?was,
            ];
          }
          rethrow;
        }
      } else {
        refused = KeepRefusal.file;
      }
    } on FileSystemException catch (e) {
      // ENOSPC, EDQUOT (Darwin's and Linux's)
      refused = const {28, 69, 122}.contains(e.osError?.errorCode) ? KeepRefusal.space : KeepRefusal.file;
    } on DatabaseException {
      refused = KeepRefusal.space;
    } on Object {
      refused = KeepRefusal.file;
    }
    if (refused != null) return refused;
    // the network may be back since it went
    if (ref.read(onlineProvider)) unawaited(flush());
    return null;
  }

  /// A question written just before another workspace was opened stays with the one it was written in: the page it
  /// came from is gone, so turning it down would lose it unseen. Signed out, nothing is kept.
  Future<KeepRefusal?> _keepAway(_Owner owner, Future<Queued> Function(String ws) make) async {
    bool same() {
      if (!ref.mounted) return false;
      final a = ref.read(authProvider);
      return a.status == AuthStatus.signedIn && a.me?.id == owner.user;
    }

    try {
      final x = await make(owner.ws);
      final kept = await _read(owner.ws) ?? const <Queued>[];
      if (!same()) return KeepRefusal.file;
      if (kept.length >= outboxLimit) return KeepRefusal.count;
      await _kept.write(owner.ws, 'outbox', [...kept, x]);
      // back there meanwhile: what is shown may have been read before this was written
      if (_is(owner)) await _loaded;
      if (_is(owner) && !state.any((y) => y.id == x.id)) await _set([...state, x]);
      return null;
    } on DatabaseException {
      return KeepRefusal.space;
    } on Object {
      return KeepRefusal.file;
    }
  }

  /// 撤回 or 删除: it is not sent, and its files go.
  Future<void> remove(String id) async {
    final owner = _owner;
    if (owner == null) return;
    // before the kept ones are read the list is empty: written now, it would empty them
    await _loaded;
    if (!_is(owner)) return;
    final files = state.any((x) => x.id == id && x.draft != null);
    await _set([
      for (final x in state)
        if (x.id != id) x,
    ]);
    if (files) await LocalStore.drop(await _folder(owner.ws, id));
  }

  /// 重发: back in line, and out now if there is network.
  Future<void> retry(String id) async {
    final owner = _owner;
    if (owner == null) return;
    await _loaded;
    if (!_is(owner)) return;
    await _set([for (final x in state) x.id == id ? x._as(QueuedState.waiting) : x]);
    await flush();
  }

  /// Sends what waits, in order, until the network is gone again.
  Future<void> flush() async {
    // asked for meanwhile (the network came back, another workspace opened): once more after this
    if (_flushing) {
      _again = true;
      return;
    }
    _flushing = true;
    try {
      do {
        _again = false;
        final owner = _owner;
        if (owner != null) await _run(owner);
      } while (_again && ref.mounted && ref.read(onlineProvider));
    } finally {
      _flushing = false;
    }
  }

  Future<void> _run(_Owner owner) async {
    await _loaded;
    while (_is(owner)) {
      final x = state.where((x) => x.state == QueuedState.waiting).firstOrNull;
      if (x == null) return;
      await _change(x._as(QueuedState.sending));
      if (!_is(owner)) return;
      Queued now() => state.firstWhere((y) => y.id == x.id, orElse: () => x);
      try {
        x.draft == null ? await _ask(x) : await _make(x, owner);
        // sent for someone who is gone from here: theirs is as it was, and sent again it is taken once
        if (!_is(owner)) return;
        await remove(x.id);
        if (!_is(owner)) return;
        if (x.draft == null) {
          ref.invalidate(workDetailProvider(ticketWork(x.ticket!)));
        } else {
          ref.invalidate(ticketsProvider);
          ref.invalidate(workProvider);
        }
      } on _Left {
        return;
      } on _FileGone {
        if (!_is(owner)) return;
        await _change(now()._as(QueuedState.failed, fileGone: true));
      } on Object catch (e) {
        if (!_is(owner)) return;
        final f = ApiFailure.from(e);
        final next = f.offline
            ? now()._as(QueuedState.waiting)
            : now()._as(
                QueuedState.failed,
                // the AI remembers what it refused under its number: asked again it is a new one
                id: f.code == _aiRefused ? newUuid() : null,
                error: f.code == 'app.error' ? null : f.message,
              );
        await _set([for (final y in state) y.id == x.id ? next : y]);
        if (f.offline) return;
      }
    }
  }

  /// Said about a ticket: where it goes is the server's to say once there is network (docs/10 §17.16 第 25 条); the
  /// AI refusing it is no network error.
  Future<void> _ask(Queued x) async {
    try {
      await sayAbout(ref, ticketWork(x.ticket!), x.text, refs: x.refs, as: x.id);
    } on AiRefused {
      throw ApiFailure(_aiRefused, '');
    }
  }

  /// A new ticket: its files first, each marked as it arrives, then the ticket with all of them.
  Future<void> _make(Queued x, _Owner owner) async {
    var draft = x.draft!;
    final dir = await _folder(owner.ws, x.id);
    Future<void> files(List<QueuedFile> next) async {
      if (!_is(owner)) throw _Left();
      draft = draft._with(next);
      await _change(x._as(QueuedState.sending, draft: draft));
      if (!_is(owner)) throw _Left();
    }

    Future<void> send() async {
      for (final (i, f) in draft.files.indexed) {
        if (f.uploaded) continue;
        final from = File('${dir?.path}${Platform.pathSeparator}${f.file}');
        // told apart from the network failing, which reading it while sending would look like
        if (!from.existsSync() || from.lengthSync() != f.size) throw _FileGone();
        if (!_is(owner)) throw _Left();
        await sendRequestFile(
          ref,
          ws: owner.ws,
          id: f.id,
          name: f.name,
          type: f.type,
          size: f.size,
          read: from.openRead,
        );
        await files([for (final (j, y) in draft.files.indexed) j == i ? y._as(uploaded: true) : y]);
      }
      if (!_is(owner)) throw _Left();
      await sendRequest(ref, owner.ws, draft.request, [for (final f in draft.files) f.id]);
    }

    try {
      await send();
    } on Object catch (e) {
      // uploaded more than a day ago, the server has let them go (06 §17.1 第 17 条): all of them anew, once
      if (ApiFailure.from(e).code != 'attachment.not_found') rethrow;
      await files([for (final f in draft.files) f._as(id: newUuid(), uploaded: false)]);
      await send();
    }
  }
}
