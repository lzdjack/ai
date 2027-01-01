import 'dart:async';

import 'package:cupertino_ui/cupertino_ui.dart';
import 'package:dio/dio.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:intl/intl.dart';

import '../api/export.dart';
import '../core/ai_colleague.dart';
import '../core/item_kinds.dart';
import '../core/item_page.dart';
import '../core/layouts.dart';
import '../core/local_store.dart';
import '../core/session.dart';
import '../core/theme.dart';
import '../core/tickets.dart' show ticketsProvider;
import '../l10n/app_localizations.dart';
import '../ui/page_parts.dart';
import '../ui/tab_bar.dart' show CcTab;
import '../ui/widgets.dart';
import '../ui_spec/ui_layout.dart';
import 'card_press.dart';
import 'layout_diff.dart';
import 'shell_page.dart' show shellTabProvider;
import 'ticket_page.dart';

/// 事项页叫什么：单独改过的写明是哪一种的
String itemPageTitle(L l, ItemKindList? kinds, String slot, String? kind) =>
    slot == itemPageSlot || kind == null ? l.lyItemPage : l.lyItemPageOf(kindName(kinds, kind));

class TeamLayout extends ConsumerStatefulWidget {
  const TeamLayout({
    super.key,
    this.ticket,
    this.tab,
    this.page = itemPageSlot,
    this.row = false,
    required this.onUnbuilt,
  });
  final String? ticket;

  /// 事项页里自己搭的哪一个标签
  final String? tab;

  /// 这个标签在哪一份事项页里：共用的，或者这一种单独的
  final String page;
  final bool row;
  final VoidCallback onUnbuilt;
  @override
  ConsumerState<TeamLayout> createState() => _TeamLayoutState();
}

class _TeamLayoutState extends ConsumerState<TeamLayout> {
  String get slot => widget.tab != null
      ? widget.page
      : widget.ticket == null
      ? 'board'
      : 'ticket_side';
  bool folded = false;
  bool sending = false;
  String? error;
  String? done;
  String? scope;
  Future<LayoutView>? pending;

  /// whether the last answer let this person edit, for the 「…」 menu
  bool canEdit = false;
  static const pref = 'ticket_side.folded';
  void load(String ws) {
    pending = ref
        .read(apiProvider)
        .layouts
        .getWorkspacesLayoutsBySlotView(ws: ws, slot: slot, ticket: widget.ticket, tab: widget.tab);
  }

  void reload() {
    if (mounted) setState(() => load(ref.read(authProvider).workspaceId!));
  }

  void history() {
    unawaited(
      Navigator.of(context)
          .push(
            CupertinoPageRoute<void>(
              builder: (_) => _History(slot: slot, ticket: widget.ticket),
            ),
          )
          .then((_) => reload()),
    );
  }

  Future<void> menu() async {
    final l = L.of(context);
    final pick = await showCupertinoModalPopup<int>(
      context: context,
      builder: (context) => CupertinoActionSheet(
        actions: [
          CupertinoActionSheetAction(onPressed: () => Navigator.of(context).pop(0), child: Text(l.lyRefresh)),
          if (canEdit)
            CupertinoActionSheetAction(onPressed: () => Navigator.of(context).pop(1), child: Text(l.lyHistory)),
        ],
        cancelButton: CupertinoActionSheetAction(onPressed: () => Navigator.of(context).pop(), child: Text(l.mkCancel)),
      ),
    );
    if (pick == 0) reload();
    if (pick == 1) history();
  }

  void switchTab(CcTab tab) {
    ref.read(shellTabProvider.notifier).select(tab);
    Navigator.of(context).popUntil((x) => x.isFirst);
  }

  /// 登记过的操作直接做；别的交给 AI
  Future<void> press(String text, AiRef action) async {
    if (sending) return;
    setState(() {
      sending = true;
      error = done = null;
    });
    String? failed;
    var talk = false;
    try {
      done = await pressCard(context, ref, action, ask: () async => talk = true, onUnbuilt: widget.onUnbuilt);
    } on ApiFailure catch (f) {
      failed = f.message;
    }
    if (!mounted) return;
    setState(() {
      sending = false;
      error = failed;
    });
    if (talk) return ask(text, action);
    if (failed == null) reload();
  }

  Future<void> ask(String text, [AiRef? action]) async {
    if (sending) return;
    setState(() {
      sending = true;
      error = null;
    });
    try {
      final sessions = await ref.read(aiSessionsProvider.future);
      if (!mounted) return;
      final main = sessions.firstWhere((x) => x.kind == AiSessionSummaryKind.main);
      if (action != null) {
        await ref.read(aiSessionProvider(main.id).notifier).send(text, refs: [action]);
        if (!mounted) return;
      }
      switchTab(CcTab.ai);
      if (action == null) {
        WidgetsBinding.instance.addPostFrameCallback((_) {
          if (mounted) ref.read(aiDraftProvider(main.id).notifier).put(text);
        });
      }
    } on Object catch (e) {
      if (mounted) setState(() => error = ApiFailure.from(e).message);
    } finally {
      if (mounted) setState(() => sending = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final ws = ref.watch(authProvider.select((a) => a.workspaceId));
    final online = ref.watch(onlineProvider);
    final l = L.of(context), c = context.cc;
    final name = widget.ticket == null ? l.lyBoard : l.lyTicketSide;
    ref.listen(layoutTurnProvider, (_, _) => reload());
    if (ws == null) return const SizedBox.shrink();
    if (!online) {
      pending = null;
    } else if (scope != '$ws/$slot/${widget.ticket}' || pending == null) {
      scope = '$ws/$slot/${widget.ticket}';
      load(ws);
      if (widget.ticket != null && widget.tab == null) {
        unawaited(
          ref.read(localStoreProvider).read(ws, pref).then((r) {
            if (mounted && r?.body == true) setState(() => folded = true);
          }),
        );
      }
    }
    final broken = Padding(
      padding: const EdgeInsets.only(top: 14),
      child: Text(l.ipMineBroken, style: TextStyle(fontSize: 13, color: c.text3)),
    );
    final content = FutureBuilder<LayoutView>(
      future: pending,
      builder: (context, snapshot) {
        if (!online) return Text(l.lyOffline, style: TextStyle(color: c.text3));
        // 标签重读时留着原来的，填到一半的不丢
        if (snapshot.connectionState != ConnectionState.done && !(widget.tab != null && snapshot.hasData)) {
          return widget.row ? const SizedBox.shrink() : const UiLayout(view: null);
        }
        if (snapshot.hasError) {
          final f = ApiFailure.from(snapshot.error!);
          if (f.code == 'layout.forbidden' ||
              f.code == 'layout.not_found' ||
              f.code == 'http.not_found' ||
              f.code == 'ticket.not_found') {
            return widget.tab == null ? const SizedBox.shrink() : broken;
          }
          return CupertinoButton(onPressed: reload, child: Text(f.offline ? l.lyOffline : l.lyRetry));
        }
        final v = snapshot.requireData, layout = v.layout;
        canEdit = v.canEdit;
        if (layout == null && widget.tab != null) return broken;
        if (layout == null && !v.canEdit) return const SizedBox.shrink();
        if (widget.ticket != null && layout == null) {
          return CupertinoButton(
            padding: EdgeInsets.zero,
            onPressed: sending ? null : () => ask(l.lyAskText(name)),
            child: Text(l.lyTicketEmpty, style: TextStyle(fontSize: 13, color: c.inkBlue)),
          );
        }
        if (widget.row) {
          return Padding(
            padding: const EdgeInsets.only(top: 10),
            child: CcGlass(
              child: CupertinoButton(
                onPressed: () =>
                    Navigator.of(context)
                        .push(CupertinoPageRoute<void>(builder: (_) => TeamLayout(onUnbuilt: widget.onUnbuilt)))
                        .then((_) => reload()),
                child: Row(
                  children: [
                    Icon(CupertinoIcons.square_stack_3d_up, color: c.inkBlue),
                    const SizedBox(width: 10),
                    Expanded(
                      child: Text(
                        name,
                        style: TextStyle(color: c.text, fontWeight: FontWeight.w600),
                      ),
                    ),
                    Text(layout == null ? l.lyEmptySlot : l.lyTeam, style: TextStyle(color: c.text3, fontSize: 12)),
                    Icon(CupertinoIcons.chevron_right, size: 16, color: c.text3),
                  ],
                ),
              ),
            ),
          );
        }
        return Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          spacing: 10,
          children: [
            if (widget.ticket == null && layout != null)
              Text(l.lySavedPhone(layout.versionNo), style: TextStyle(color: c.text3, fontSize: 12)),
            if (error != null) Text(error!, style: TextStyle(color: c.inkRed)),
            if (done case final x?) CardDone(x),
            if (layout == null) ...[
              Icon(CupertinoIcons.square_stack_3d_up, color: c.inkBlue, size: 40),
              Text(
                name + l.lyEmptySlot,
                textAlign: TextAlign.center,
                style: TextStyle(color: c.text, fontWeight: FontWeight.w600),
              ),
              Text(
                l.lyHintBoard,
                textAlign: TextAlign.center,
                style: TextStyle(color: c.text2, fontSize: 14),
              ),
              CcPrimaryButton(label: l.lyPhoneAsk, onPressed: () => ask(l.lyAskText(name))),
              Text(
                l.lyPhoneHelp,
                textAlign: TextAlign.center,
                style: TextStyle(color: c.text3, fontSize: 13),
              ),
            ] else
              UiLayout(
                view: v,
                folded: folded,
                onFold: widget.ticket == null || widget.tab != null
                    ? null
                    : () {
                        setState(() => folded = !folded);
                        unawaited(ref.read(localStoreProvider).write(ws, pref, folded));
                      },
                onRetry: reload,
                onSaved: reload,
                onRef: (key) {
                  final ticket = ref.read(ticketsProvider).value?.where((x) => 'ticket:${x.no}' == key).firstOrNull;
                  if (ticket != null) {
                    unawaited(
                      Navigator.of(context).push(
                        CupertinoPageRoute<void>(
                          builder: (_) => TicketPage(id: ticket.id, onUnbuilt: widget.onUnbuilt),
                        ),
                      ),
                    );
                  }
                },
                onLink: (href) {
                  if (href == '/layouts/board') {
                    unawaited(
                      Navigator.of(context)
                          .push(CupertinoPageRoute<void>(builder: (_) => TeamLayout(onUnbuilt: widget.onUnbuilt))),
                    );
                  } else if (href.startsWith('/tickets')) {
                    switchTab(CcTab.chat);
                  } else if (href.startsWith('/releases')) {
                    switchTab(CcTab.release);
                  }
                },
                onAction: (a) {
                  final rows = v.spec!.elements[a.block]!.props['items'] as List?;
                  final item = a.item == null ? null : rows?[a.item!] as Map?;
                  unawaited(
                    press(
                      a.label,
                      AiRef(
                        kind: AiRefKind.cardAction,
                        layout: LayoutAction(
                          slot: slot,
                          versionNo: layout.versionNo,
                          element: a.block,
                          itemRef: item?['ref'] as String?,
                          ticket: widget.ticket,
                          tab: widget.tab,
                        ),
                      ),
                    ),
                  );
                },
              ),
          ],
        );
      },
    );
    if (widget.row || widget.ticket != null) return content;
    return CcPushedPage(
      child: Column(
        children: [
          CcNavBar(
            back: l.wbListTitle,
            title: name,
            trailing: CcNavButton(icon: CupertinoIcons.ellipsis, onTap: menu),
          ),
          Expanded(
            child: ListView(padding: const EdgeInsets.fromLTRB(16, 4, 16, 16), children: [content]),
          ),
        ],
      ),
    );
  }
}

class _History extends ConsumerStatefulWidget {
  const _History({required this.slot, this.ticket});
  final String slot;
  final String? ticket;
  @override
  ConsumerState<_History> createState() => _HistoryState();
}

class _HistoryState extends ConsumerState<_History> {
  List<LayoutVersion> items = [];
  List<Map> removed = [];
  int? selected;
  String? cursor, error;
  LayoutView? preview;
  TabDiff? diff;
  bool busy = false;
  String get ws => ref.read(authProvider).workspaceId!;
  LayoutsClient get api => ref.read(apiProvider).layouts;
  String get logs => '/v1/workspaces/$ws/operation-logs';
  Dio get dio => ref.read(authProvider.notifier).dio;
  @override
  void initState() {
    super.initState();
    unawaited(run(() => load()));
  }

  Future<void> run(Future<void> Function() fn) async {
    if (busy) return;
    setState(() {
      busy = true;
      error = null;
    });
    try {
      await fn();
    } on Object catch (e) {
      error = ApiFailure.from(e).message;
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  Future<void> load([String? after]) async {
    final r = await api.getWorkspacesLayoutsBySlotVersions(ws: ws, slot: widget.slot, cursor: after);
    items = after == null ? r.items : [...items, ...r.items];
    cursor = r.nextCursor;
    if (after != null || !mounted) return;
    selected = null;
    preview = null;
    diff = null;
    try {
      final a = await dio.get<Map>(logs, queryParameters: {'segment': 'deleted', 'entity_type': 'ui_layouts'});
      removed = (a.data?['items'] as List? ?? []).whereType<Map>().toList();
    } on DioException catch (e) {
      if (e.response?.statusCode != 403) rethrow;
    }
  }

  Future<void> pick(int n) async {
    final old = await api.getWorkspacesLayoutsBySlotVersionsByNo(ws: ws, slot: widget.slot, no: n);
    final now = await api.getWorkspacesLayoutsBySlotSource(ws: ws, slot: widget.slot);
    if (!mounted || selected != n || old.layout == null || now.layout == null) return;
    diff = compareTabs(old.layout!.spec, now.layout!.spec);
  }

  Future<void> restore(String id) async {
    final path = '$logs/$id';
    final p = await dio.get<Map>('$path/restore-preview');
    await dio.post<void>(
      '$path/restore',
      data: {'state_digest': p.data!['state_digest']},
      options: Options(headers: {'Idempotency-Key': '$id-${DateTime.now().microsecondsSinceEpoch}'}),
    );
    if (mounted) await load();
  }

  @override
  Widget build(BuildContext context) {
    final c = context.cc, l = L.of(context);
    final n = selected;
    return CcPushedPage(
      child: Column(
        children: [
          CcNavBar(back: widget.ticket == null ? l.lyBoard : l.lyTicketSide, title: l.lyHistory),
          Expanded(
            child: ListView(
              padding: const EdgeInsets.all(16),
              children: [
                Text(l.lyHistoryHint, style: TextStyle(fontSize: 13, color: c.text3)),
                if (error != null) Text(error!, style: TextStyle(color: c.inkRed)),
                if (busy) const CupertinoActivityIndicator(),
                CcCard(
                  children: [
                    for (final v in items)
                      CupertinoButton(
                        onPressed: () {
                          setState(() {
                            selected = v.isCurrent ? null : v.versionNo;
                            preview = null;
                            diff = null;
                          });
                          if (!v.isCurrent) unawaited(run(() => pick(v.versionNo)));
                        },
                        child: Row(
                          children: [
                            Expanded(
                              child: Column(
                                crossAxisAlignment: CrossAxisAlignment.start,
                                children: [
                                  Row(
                                    spacing: 8,
                                    children: [
                                      Text(
                                        l.lyVersion(v.versionNo),
                                        style: TextStyle(color: c.text, fontSize: 15, fontWeight: FontWeight.w600),
                                      ),
                                      if (v.isCurrent) CcTag(l.lyCurrent, tone: CcTagTone.green),
                                      const Spacer(),
                                      Text(
                                        '${v.createdBy} · ${DateFormat('MM-dd').format(v.createdAt.toLocal())}',
                                        style: TextStyle(color: c.text3, fontSize: 12),
                                      ),
                                    ],
                                  ),
                                  const SizedBox(height: 3),
                                  Text(
                                    [
                                      if (v.revertedFrom != null) l.lyReverted(v.revertedFrom!) else v.note,
                                      if (v.origin == LayoutVersionOrigin.aiDraft) l.lyAiDraft,
                                    ].where((x) => x.isNotEmpty).join(' · '),
                                    maxLines: 1,
                                    overflow: TextOverflow.ellipsis,
                                    style: TextStyle(color: c.text2, fontSize: 13),
                                  ),
                                ],
                              ),
                            ),
                            const SizedBox(width: 12),
                            Icon(n == v.versionNo ? CupertinoIcons.checkmark_circle_fill : CupertinoIcons.circle),
                          ],
                        ),
                      ),
                  ],
                ),
                if (cursor != null) CupertinoButton(onPressed: () => run(() => load(cursor)), child: Text(l.lyMore)),
                if (n != null) ...[
                  const SizedBox(height: 12),
                  CcGlass(
                    padding: const EdgeInsets.all(14),
                    child: Column(
                      spacing: 10,
                      crossAxisAlignment: CrossAxisAlignment.stretch,
                      children: [
                        Text(
                          l.lyCompare(n),
                          style: TextStyle(color: c.text, fontSize: 16, fontWeight: FontWeight.w600),
                        ),
                        if (diff != null) _DiffLines(diff: diff!),
                        Text(l.lyRevertHint(items.first.versionNo + 1), style: TextStyle(color: c.text2, fontSize: 14)),
                        if (preview != null) UiLayout(view: preview),
                        Row(
                          spacing: 10,
                          children: [
                            Expanded(
                              child: CcPrimaryButton(
                                secondary: true,
                                label: l.lySeeOld,
                                onPressed: () => run(() async {
                                  final old = await api.getWorkspacesLayoutsBySlotVersionsByNo(
                                    ws: ws,
                                    slot: widget.slot,
                                    no: n,
                                  );
                                  if (mounted) {
                                    preview = await api.postWorkspacesLayoutsBySlotPreview(
                                      ws: ws,
                                      slot: widget.slot,
                                      body: LayoutPreview(spec: old.layout!.spec.toJson(), ticket: widget.ticket),
                                    );
                                  }
                                }),
                              ),
                            ),
                            Expanded(
                              child: CcPrimaryButton(
                                label: l.lyRevert(n),
                                onPressed: () => run(() async {
                                  await api.postWorkspacesLayoutsBySlotRevert(
                                    ws: ws,
                                    slot: widget.slot,
                                    body: LayoutRevert(versionNo: n, baseVersionNo: items.first.versionNo),
                                  );
                                  if (mounted) await load();
                                }),
                              ),
                            ),
                          ],
                        ),
                      ],
                    ),
                  ),
                ],
                if (removed.isNotEmpty) Text(l.lyDeleted),
                for (final r in removed)
                  Row(
                    children: [
                      Expanded(
                        child: Text(switch (r['entity_display']) {
                          'board' => l.lyBoard,
                          'ticket_side' => l.lyTicketSide,
                          _ => l.lyAiSide,
                        }),
                      ),
                      CupertinoButton(onPressed: () => run(() => restore(r['id'] as String)), child: Text(l.lyRestore)),
                    ],
                  ),
              ],
            ),
          ),
        ],
      ),
    );
  }
}

/// 「少了 / 多了 / 改了 / 一样」 lines under 「第 N 版和现在比」.
class _DiffLines extends StatelessWidget {
  const _DiffLines({required this.diff});
  final TabDiff diff;
  @override
  Widget build(BuildContext context) {
    final l = L.of(context), c = context.cc;
    final style = TextStyle(color: c.text, fontSize: 14);
    if (diff.isSame) return Text(l.lySame, style: style);
    if (diff.untitled) return Text(l.lyChangedContent, style: style);
    String names(List<String> xs) => xs.map(l.lyQuote).join(l.lySep) + l.lyTabWord;
    final lines = [
      (diff.missing, CcTagTone.red, l.lyDiffMissing, names(diff.missing)),
      (diff.added, CcTagTone.green, l.lyDiffAdded, names(diff.added)),
      (diff.changed, CcTagTone.orange, l.lyDiffChanged, names(diff.changed)),
      (diff.same, CcTagTone.neutral, l.lyDiffSame, diff.same.join(l.lySep)),
    ];
    return Column(
      spacing: 8,
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        for (final (xs, tone, tag, text) in lines)
          if (xs.isNotEmpty)
            Row(
              spacing: 10,
              children: [
                CcTag(tag, tone: tone),
                Expanded(child: Text(text, style: style)),
              ],
            ),
      ],
    );
  }
}
