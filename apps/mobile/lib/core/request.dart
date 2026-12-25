// What became of something said (06 §16.20.1 第 33～38、43 条, 01 §10.21; 定稿图 `移动端-新建工单-说一句`): its code is
// being looked for, was found, is asked for, or someone else looks. The rules and the words are the PC's
// (packages/workbench-ui/src/request-view.tsx, apps/desktop/src/renderer/api.ts `requestCalls`).
import 'dart:async';

import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../api/export.dart';
import '../l10n/app_localizations.dart';
import 'local_store.dart';
import 'new_ticket.dart';
import 'session.dart';
import 'tickets.dart';
import 'triage.dart';

/// what it is at while its code is looked for has no change of its own: read again this often
const _lookingPoll = Duration(milliseconds: 2500);

/// the words of an answer (core-protocol REQUEST_TEXT_MAX is for the report itself)
const requestSayMax = 1000;

const _kept = 'requests';

/// Gone or never this person's to see: one sentence for both.
bool requestGone(Object? e) => e is ApiFailure && (e.code == 'request.not_found' || e.code == 'http.404');

/// Everything people said that a ticket answers, the earliest first (06 §16.22); none: it was made another way.
final reportsProvider = FutureProvider.autoDispose.family<List<RequestView>, String>((ref, ticket) async {
  final ws = ref.watch(authProvider.select((a) => a.workspaceId));
  if (ws == null) return const [];
  try {
    final page = await ref.read(apiProvider).requests.getWorkspacesRequests(ws: ws, ticketId: ticket, limit: 100);
    return page.items.reversed.toList();
  } on Object catch (e) {
    throw ApiFailure.from(e);
  }
});

/// How many people that is: a collected one goes by the name it came with.
int reportersOf(List<RequestView> reports) =>
    {for (final r in reports) (r.origin == RequestViewOrigin.collect ? r.saidBy : r.createdBy) ?? r.id}.length;

/// 不是同一个 / 还没好 / 单独修我这个: it has a ticket of its own from here on.
Future<RequestView> splitRequest(WidgetRef ref, RequestView r) async {
  final ws = ref.read(authProvider).workspaceId!;
  final container = ProviderScope.containerOf(ref.context, listen: false);
  try {
    return await container
        .read(apiProvider)
        .requests
        .postWorkspacesRequestsByIdSplit(
          ws: ws,
          id: r.id,
          body: RequestRev(rev: r.rev),
        );
  } on Object catch (e) {
    throw ApiFailure.from(e);
  } finally {
    // refused too: someone else may have been first
    container.invalidate(requestProvider(r.id), asReload: true);
    container.invalidate(openRequestsProvider);
    container.invalidate(ticketsProvider);
  }
}

/// A report by its own id.
final requestProvider = AsyncNotifierProvider.autoDispose.family<RequestNotifier, RequestView?, String>(
  RequestNotifier.new,
);

class RequestNotifier extends AsyncNotifier<RequestView?> {
  RequestNotifier(this.id);
  final String id;

  String get _ws => ref.read(authProvider).workspaceId!;

  @override
  Future<RequestView?> build() async {
    final ws = ref.watch(authProvider.select((a) => a.workspaceId));
    if (ws == null) return null;
    Timer? again;
    ref.onDispose(() => again?.cancel());
    void poll(RequestView? r) {
      if (r?.status == RequestViewStatus.finding && ref.mounted) {
        again = Timer(_lookingPoll, () => ref.invalidateSelf(asReload: true));
      }
    }

    try {
      final next = await _read(ws);
      final had = state.value;
      // an answer that crossed a newer one is dropped
      final r = had != null && next != null && had.id == next.id && had.rev > next.rev ? had : next;
      poll(r);
      return r;
    } on Object catch (e) {
      final f = ApiFailure.from(e);
      if (!requestGone(f)) poll(state.value);
      throw f;
    }
  }

  Future<RequestView?> _read(String ws) async {
    final api = ref.read(apiProvider).requests;
    try {
      return await api.getWorkspacesRequestsById(ws: ws, id: id);
    } on Object catch (e) {
      final f = ApiFailure.from(e);
      // without network, as the list last had it
      final kept = f.offline ? await _keptRequests(ref.read(localStoreProvider), ws) : null;
      final hit = kept?.where((x) => x.id == id).firstOrNull;
      if (hit == null) throw f;
      return hit;
    }
  }

  Future<void> reload() async {
    ref.invalidateSelf(asReload: true);
    try {
      await future;
    } on Object {
      // shown from the provider's error
    }
  }

  /// Where the code is, or a few more words to look again with.
  Future<RequestView> answer(RequestView r, {String? place, String? text}) => _do(
    (api) => api.postWorkspacesRequestsByIdAnswer(
      ws: _ws,
      id: r.id,
      body: AnswerRequest(place: place, text: text, rev: r.rev),
    ),
  );

  /// 不是这里: the right place, a few words, or nothing: it is looked for again.
  Future<RequestView> notHere(RequestView r, {String? place, String? text}) => _do(
    (api) => api.postWorkspacesRequestsByIdNotHere(
      ws: _ws,
      id: r.id,
      body: AnswerRequest(place: place, text: text, rev: r.rev),
    ),
  );

  Future<RequestView> restart(RequestView r) => _do(
    (api) => api.postWorkspacesRequestsByIdRestart(
      ws: _ws,
      id: r.id,
      body: RequestRev(rev: r.rev),
    ),
  );

  /// The repository its code is in: connected and gone on with, or 「不是这个」: it is looked for again.
  Future<RequestView> attachRepo(RequestView r, {required bool accept}) => _do(
    (api) => api.postWorkspacesRequestsByIdAttachRepo(
      ws: _ws,
      id: r.id,
      body: AttachRequestRepo(accept: accept, rev: r.rev),
    ),
  );

  Future<RequestView> handOver(RequestView r) => _do(
    (api) => api.postWorkspacesRequestsByIdHandOver(
      ws: _ws,
      id: r.id,
      body: RequestRev(rev: r.rev),
    ),
  );

  /// 不修了: it leaves the list.
  Future<void> drop(RequestView r) async {
    try {
      await ref.read(apiProvider).requests.deleteWorkspacesRequestsById(ws: _ws, id: r.id, rev: r.rev);
    } on Object catch (e) {
      throw _failed(e);
    }
    ref.invalidate(openRequestsProvider);
  }

  Future<RequestView> _do(Future<RequestView> Function(RequestsClient api) call) async {
    try {
      final next = await call(ref.read(apiProvider).requests);
      // left while it was sent: the lists are read again all the same
      if (ref.mounted) {
        state = AsyncData(next);
        // it is looked for again, or became a ticket
        ref.invalidateSelf(asReload: true);
        ref.invalidate(openRequestsProvider);
        ref.invalidate(ticketsProvider);
      }
      return next;
    } on Object catch (e) {
      throw _failed(e);
    }
  }

  ApiFailure _failed(Object e) {
    final f = ApiFailure.from(e);
    // someone else was first: what is shown is behind
    if (ref.mounted && !f.offline) ref.invalidateSelf(asReload: true);
    return f;
  }
}

Future<List<RequestView>?> _keptRequests(LocalStore kept, String ws) async {
  try {
    final k = await kept.read(ws, _kept);
    return k == null ? null : [for (final x in k.body! as List) RequestView.fromJson(x as Map<String, Object?>)];
  } on Object {
    return null; // a copy that cannot be read counts as none
  }
}

/// The reports without a ticket yet, all of them: they stand among the tickets of the list. Without network, as they
/// were last read.
final openRequestsProvider = AsyncNotifierProvider<OpenRequestsNotifier, List<RequestView>>(OpenRequestsNotifier.new);

class OpenRequestsNotifier extends AsyncNotifier<List<RequestView>> {
  @override
  Future<List<RequestView>> build() async {
    final ws = ref.watch(authProvider.select((a) => a.workspaceId));
    if (ws == null) return const [];
    final api = ref.read(apiProvider).requests;
    final kept = ref.read(localStoreProvider);
    Future<List<RequestView>> all(Status status) async {
      final out = <RequestView>[];
      String? cursor;
      do {
        final page = await api.getWorkspacesRequests(ws: ws, status: status, limit: 100, cursor: cursor);
        out.addAll(page.items);
        cursor = page.hasMore ? page.nextCursor : null;
      } while (cursor != null);
      return out;
    }

    try {
      final by = {
        for (final part in await Future.wait([Status.asking, Status.waiting, Status.finding].map(all)))
          for (final x in part) x.id: x,
      };
      final items = [...by.values];
      await kept.write(ws, _kept, items);
      return items;
    } on Object catch (e) {
      final f = ApiFailure.from(e);
      final was = f.offline ? await _keptRequests(kept, ws) : null;
      if (was == null) throw f;
      return was;
    }
  }
}

/// one place, by the name people know it by
typedef PlaceRef = ({String id, String name});

/// Every place the caller sees, by its id, also one that cannot be fixed in yet.
final placeNamesProvider = Provider.autoDispose<Map<String, String>>(
  (ref) => {for (final p in ref.watch(triageProjectsProvider).value ?? const <ProjectRow>[]) p.id: p.name},
);

/// Where the caller may have something fixed: read when one is to be chosen.
final placesProvider = FutureProvider.autoDispose<List<PlaceRef>>((ref) async {
  ref.watch(authProvider.select((a) => a.workspaceId));
  final got = await ref.read(newTicketFormProvider).choices();
  return [
    for (final p in got.projects)
      if (got.ready.contains(p.id)) (id: p.id, name: p.name),
  ];
});

/// The people of the workspace, by id.
final memberNamesProvider = Provider.autoDispose<Map<String, String>>(
  (ref) => {
    // someone who may not read the members still knows their own name
    if (ref.watch(authProvider.select((a) => a.me)) case final me?) me.id: me.displayName,
    for (final m in ref.watch(triageMembersProvider).value ?? const <Member>[]) m.userId: m.displayName,
  },
);

/// The places a report may go to, those that fit it first.
List<PlaceRef> placesFor(RequestView r, List<PlaceRef> places) {
  final first = {...r.candidateProjectIds, for (final c in r.question?.candidates ?? const []) c.projectId};
  return [...places.where((x) => first.contains(x.id)), ...places.where((x) => !first.contains(x.id))];
}

/// The line that was found.
RequestEvidence? codeOf(RequestView r) => r.evidence.where((e) => e.kind == RequestEvidenceKind.code).firstOrNull;

/// 截图上的「补卡失败」就写在这里，相似的单 TK-20877 也在这里
String whyHere(L l, List<RequestEvidence> evidence) {
  final code = evidence.where((e) => e.kind == RequestEvidenceKind.code).firstOrNull;
  final similar = [
    for (final e in evidence)
      if (e.kind == RequestEvidenceKind.similar) e.label ?? '',
  ];
  final lesson = evidence.where((e) => e.kind == RequestEvidenceKind.lesson).firstOrNull;
  return [
    if (code != null)
      code.from == RequestEvidenceFrom.picture
          ? l.requestByPicture(code.quote ?? '')
          : l.requestByReport(code.quote ?? ''),
    if (similar.isNotEmpty) l.requestBySimilar(similar.join(l.triageSep)),
    if (lesson != null) l.requestByLesson(lesson.by ?? l.requestBySomeone, lesson.label ?? ''),
  ].join(l.requestSep);
}

/// How far it is for the one who asked another to look (第 38 条): five steps, nothing else.
String progressText(L l, RequestView r) {
  final name = r.handedTo?.name ?? '';
  return switch (r.progress) {
    RequestProgress.looking => l.requestPgLooking(name),
    RequestProgress.fixing => l.requestPgFixing,
    RequestProgress.review => l.requestPgReview,
    RequestProgress.done => l.requestPgDone,
    RequestProgress.dropped => l.requestPgDropped,
    _ => '',
  };
}

/// How its fix goes, in a few words.
({RowTone tone, String text}) requestState(L l, RequestView r) {
  if (r.progress != null) return (tone: RowTone.teal, text: progressText(l, r));
  return switch (r.ticket?.status.json) {
    null =>
      r.status == RequestViewStatus.finding
          ? (
              tone: RowTone.blue,
              text: r.looking?.forValue == RequestLookingFor.same ? l.sameFindingShort : l.requestStFinding,
            )
          : r.can.attach
          ? (tone: RowTone.orange, text: l.mReqStConfirm)
          : r.reason == RequestViewReason.notFound || r.status == RequestViewStatus.asking
          ? (tone: RowTone.orange, text: l.mReqStNotFound)
          : (tone: RowTone.orange, text: l.requestStAsking),
    'approved' || 'done' => (tone: RowTone.green, text: l.requestStDone),
    'in_review' =>
      r.ticket!.mine
          ? (tone: RowTone.blue, text: l.requestStInReview)
          : (tone: RowTone.gray, text: l.wbStatusInReviewOther),
    'needs_help' => (tone: RowTone.orange, text: l.requestStNeedsHelp),
    'fixing' when r.ticket!.noCredit => (tone: RowTone.orange, text: l.wbStatusNoCredit),
    'fixing' => (tone: RowTone.teal, text: l.requestStFixing),
    _ => (tone: RowTone.teal, text: l.requestStPending),
  };
}

/// 查过哪些、为什么停下来：没权限和不存在是同一句话（第 38 条）
String whyWaiting(L l, RequestView r, Map<String, String> placeNames) {
  List<String> names({required bool looked}) => [
    for (final x in r.question?.looked ?? const <RequestLooked>[])
      if (x.looked == looked) ?placeNames[x.projectId],
  ];
  final list = names(looked: true);
  final places = list.join(l.triageSep);
  final one = list.length == 1;
  final named = r.question?.named;
  final unread = names(looked: false);
  return [
    if (named != null && named.isNotEmpty)
      list.isEmpty
          ? l.requestWaitNamedNone(named)
          : one
          ? l.requestWaitNamedOne(named, places)
          : l.requestWaitNamed(named, places)
    else if (list.isEmpty)
      l.requestWaitNotFound
    else
      one ? l.requestWaitLookedOne(places) : l.requestWaitLooked(places),
    if (unread.isNotEmpty) l.requestWaitUnread(unread.join(l.triageSep)),
  ].join(l.requestStop);
}
