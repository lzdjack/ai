import 'layout_page.dart';

// 工单 (定稿图 `移动端` screen 1, 01 §5): date and the big title, bell and avatar; search with 筛选 beside it
// (定稿图 `移动端-工单自定义字段` screen 3); three count cards;
// the 「我的」 tickets grouped by what waits on whom, as iOS inset groups.
import 'package:cupertino_ui/cupertino_ui.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:intl/intl.dart';

import '../api/export.dart';
import '../core/item_page.dart';
import '../core/ai_colleague.dart';
import '../core/notices.dart';
import '../core/outbox.dart';
import '../core/request.dart';
import '../core/session.dart';
import '../core/theme.dart';
import '../core/ticket_filter.dart';
import '../core/tickets.dart';
import '../gen/tokens.dart';
import '../l10n/app_localizations.dart';
import '../ui/tab_bar.dart';
import '../ui/widgets.dart';
import 'home_empty.dart';
import 'new_ticket_page.dart';
import 'outbox_parts.dart';
import 'review_dock.dart' show showFailure;
import 'shell_page.dart' show shellTabProvider;
import 'ticket_filter_sheet.dart';

class HomePage extends ConsumerStatefulWidget {
  const HomePage({
    super.key,
    required this.onOpen,
    required this.onBell,
    required this.onTicket,
    required this.onRequest,
    required this.onAvatar,
  });

  /// a page the phone does not have yet
  final VoidCallback onOpen;

  /// the bell: 通知
  final VoidCallback onBell;

  /// a ticket of the list, by its id
  final ValueChanged<String> onTicket;

  /// a report without a ticket yet
  final ValueChanged<String> onRequest;

  /// 设置, opened from the avatar
  final VoidCallback onAvatar;

  @override
  ConsumerState<HomePage> createState() => _HomePageState();
}

class _HomePageState extends ConsumerState<HomePage> {
  final _search = TextEditingController();
  TicketGroup? _filter;

  @override
  void initState() {
    super.initState();
    _search.addListener(() => setState(() {}));
  }

  @override
  void dispose() {
    _search.dispose();
    super.dispose();
  }

  /// 问 AI 同事 from a search with no result: the question waits in the main conversation's input.
  Future<void> _ask(String question) async {
    try {
      final sessions = await ref.read(aiSessionsProvider.future);
      if (!mounted) return;
      final main = sessions.firstWhere((x) => x.kind == AiSessionSummaryKind.main);
      ref.read(aiDraftProvider(main.id).notifier).put(question);
      ref.read(shellTabProvider.notifier).select(CcTab.ai);
    } on Object catch (e) {
      if (mounted) await showFailure(context, ApiFailure.from(e));
    }
  }

  /// What came of something said: its ticket, or itself until there is one.
  void _open(RequestView r) => r.ticket == null ? widget.onRequest(r.id) : widget.onTicket(r.ticket!.id);

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    final locale = Localizations.localeOf(context).toLanguageTag();
    final now = DateTime.now();
    final auth = ref.watch(authProvider);
    final me = auth.me!;
    final unread = (ref.watch(noticesProvider).value?.unread ?? auth.workspace?.unreadNotifications ?? 0) > 0;
    final filter = ref.watch(ticketFilterProvider);
    final page = ref.watch(itemPageProvider).list;
    final tickets = ref.watch(shownTicketsProvider);
    // 没联网 (定稿图 `移动端-离线` screen 1): the tickets last synced, searched among themselves
    final online = ref.watch(onlineProvider);
    final readAt = ref.watch(ticketsReadAtProvider);
    // 还没交给 AI (定稿图 `移动端-离线-新建工单` screens 2–3): written without network
    final drafts = [
      for (final x in ref.watch(outboxProvider))
        if (x.draft != null) x,
    ];
    final unsent = drafts.where((x) => x.state == QueuedState.failed).length;
    // said, without a ticket yet: they stand among the tickets; what the filter asks for only tickets have
    final said = filter.any ? const <RequestView>[] : ref.watch(openRequestsProvider).value ?? const <RequestView>[];
    final names = ref.watch(memberNamesProvider);
    Future<void> reload() async {
      ref.invalidate(openRequestsProvider);
      await ref.read(ticketsProvider.notifier).reload();
    }

    return Builder(
      builder: (context) {
        final q = _search.text.trim().toLowerCase();
        List<TicketSummary> searched(List<TicketSummary> all) =>
            all.where((x) => q.isEmpty || x.title.toLowerCase().contains(q) || x.no.toLowerCase().contains(q)).toList();
        Map<TicketGroup, List<TicketRow>> inCard(Map<TicketGroup, List<TicketRow>> groups) => _filter == null
            ? groups
            : {
                for (final e in groups.entries)
                  if (e.key == _filter || (_filter == TicketGroup.waitingYou && e.key == TicketGroup.needAction))
                    e.key: e.value,
              };
        final all = tickets.value ?? const <TicketSummary>[];
        final items = searched(all);
        final reports = [
          for (final x in said)
            if (q.isEmpty || x.title.toLowerCase().contains(q)) x,
        ];
        final groups = groupTickets(
          items,
          l,
          now,
          reports: (items: reports, me: me.id, names: names),
          order: page.groups,
        );
        int count(List<TicketGroup> gs) => gs.fold(0, (n, g) => n + (groups[g]?.length ?? 0));
        final shown = inCard(groups);

        return CustomScrollView(
          physics: const BouncingScrollPhysics(parent: AlwaysScrollableScrollPhysics()),
          slivers: [
            CupertinoSliverRefreshControl(onRefresh: reload),
            SliverPadding(
              padding: const EdgeInsets.fromLTRB(18, 12, 18, 0),
              sliver: SliverList.list(
                children: [
                  Row(
                    crossAxisAlignment: CrossAxisAlignment.end,
                    children: [
                      Expanded(
                        child: Column(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          children: [
                            Text(
                              '${DateFormat.MMMd(locale).format(now)} ${DateFormat.E(locale).format(now)}',
                              style: TextStyle(fontSize: 14, fontWeight: FontWeight.w500, color: c.text2),
                            ),
                            const SizedBox(height: 2),
                            Text(
                              l.wbListTitle,
                              style: TextStyle(fontSize: 34, fontWeight: FontWeight.w800, color: c.text, height: 1.15),
                            ),
                          ],
                        ),
                      ),
                      _PlusButton(
                        onTap: () async {
                          final r = await Navigator.of(context)
                              .push<RequestView>(CupertinoPageRoute(builder: (_) => const NewTicketPage()));
                          if (r != null && context.mounted) _open(r);
                        },
                      ),
                      const SizedBox(width: 8),
                      _Bell(dot: unread, onTap: widget.onBell),
                      const SizedBox(width: 8),
                      GestureDetector(
                        onTap: widget.onAvatar,
                        child: CcAvatar(name: me.displayName, size: 44),
                      ),
                    ],
                  ),
                  if (!online && readAt != null) ...[
                    const SizedBox(height: 10),
                    CcPill(
                      icon: CupertinoIcons.wifi_slash,
                      iconColor: c.inkOrange,
                      text: l.mOfflineList(shortTime(readAt.toUtc().toIso8601String(), l, now)),
                    ),
                    const SizedBox(height: 10),
                  ] else if (online && unsent > 0) ...[
                    const SizedBox(height: 12),
                    CcToast(
                      icon: CupertinoIcons.exclamationmark_triangle,
                      iconColor: c.inkOrange,
                      text: l.mOfflineUnsent(unsent),
                    ),
                    const SizedBox(height: 10),
                  ] else
                    const SizedBox(height: 16),
                  Row(
                    children: [
                      Expanded(
                        child: _SearchField(
                          controller: _search,
                          placeholder: online ? l.mHomeSearch : l.mOfflineSearch,
                        ),
                      ),
                      const SizedBox(width: 8),
                      FilterButton(
                        count: filter.count,
                        // the server filters
                        onTap: online
                            ? () => showTicketFilter(
                                context,
                                shown: (xs) =>
                                    inCard(groupTickets(searched(xs), l, now, order: page.groups)).values
                                        .fold(0, (n, rows) => n + rows.length),
                              )
                            : null,
                      ),
                    ],
                  ),
                  if (filter.any) ...[const SizedBox(height: 10), const FilterChips()],
                  const SizedBox(height: 14),
                  Row(
                    children: [
                      for (final (g, n, label, color) in [
                        (
                          TicketGroup.waitingYou,
                          count([TicketGroup.needAction, TicketGroup.waitingYou]),
                          l.mHomeCardWaitingYou,
                          c.inkBlue,
                        ),
                        (TicketGroup.botAsking, count([TicketGroup.botAsking]), l.wbGroupBotAsking, c.inkOrange),
                        (TicketGroup.botFixing, count([TicketGroup.botFixing]), l.mHomeCardBotFixing, c.inkBlue),
                      ]) ...[
                        if (g != TicketGroup.waitingYou) const SizedBox(width: 10),
                        Expanded(
                          child: _CountCard(
                            n: n,
                            label: label,
                            color: color,
                            on: _filter == g,
                            onTap: () => setState(() => _filter = _filter == g ? null : g),
                          ),
                        ),
                      ],
                    ],
                  ),
                  const SizedBox(height: 8),
                  TeamLayout(row: true, onUnbuilt: widget.onOpen),
                  if (drafts.isNotEmpty) QueuedTickets(drafts, now: now, onMade: _open),
                  if (!tickets.hasValue && !tickets.hasError)
                    const Padding(padding: EdgeInsets.only(top: 40), child: CupertinoActivityIndicator())
                  else if (tickets.hasError && !tickets.hasValue)
                    _LoadFailed(onRetry: reload)
                  else if (shown.isEmpty && q.isNotEmpty)
                    SearchNone(
                      query: _search.text.trim(),
                      where: _filter == null ? null : groupTitle(l, _filter!),
                      inAll: items.length + reports.length,
                      onAll: () => setState(() => _filter = null),
                      onAsk: _ask,
                    )
                  else if (groups.isEmpty && filter.any)
                    _FilterNone(
                      text: all.isEmpty ? l.mFltNone : l.mFltNoneMine(all.length),
                      onClear: () => ref.read(ticketFilterProvider.notifier).set(const TicketFilter()),
                    )
                  else if (shown.isEmpty && drafts.isEmpty && said.isEmpty && (tickets.value?.isEmpty ?? false))
                    BotWaiting(onSources: widget.onOpen)
                  else if (shown.isEmpty && drafts.isEmpty)
                    Padding(
                      padding: const EdgeInsets.only(top: 40),
                      child: Text(
                        l.wbEmptyNone,
                        textAlign: TextAlign.center,
                        style: TextStyle(color: c.text3),
                      ),
                    ),
                  for (final e in shown.entries) ...[
                    Padding(
                      padding: const EdgeInsets.fromLTRB(6, 14, 4, 8),
                      child: Row(
                        children: [
                          Text(
                            groupTitle(l, e.key),
                            style: TextStyle(fontSize: 15, fontWeight: FontWeight.w600, color: c.text2),
                          ),
                          const SizedBox(width: 8),
                          CcCount(e.value.length),
                        ],
                      ),
                    ),
                    CcGlass(
                      raised: true,
                      padding: const EdgeInsets.all(4),
                      child: Column(
                        children: [
                          for (final (i, row) in e.value.indexed) ...[
                            if (i > 0)
                              Container(height: 1, margin: const EdgeInsets.symmetric(horizontal: 12), color: c.hair),
                            _TicketTile(
                              fields: ref.watch(itemPageOf(row.kind)).list.fields,
                              row: row,
                              onTap: () => row.request ? widget.onRequest(row.id) : widget.onTicket(row.id),
                            ),
                          ],
                        ],
                      ),
                    ),
                  ],
                  // room for the floating tab bar
                  const SizedBox(height: 120),
                ],
              ),
            ),
          ],
        );
      },
    );
  }
}

Color toneColor(CcColors c, RowTone t) => switch (t) {
  RowTone.red => c.red,
  RowTone.orange => c.orange,
  RowTone.blue => c.blue,
  RowTone.teal => c.teal,
  RowTone.green => c.green,
  RowTone.gray => c.text3,
};

Color inkColor(CcColors c, RowTone t) => switch (t) {
  RowTone.red => c.inkRed,
  RowTone.orange => c.inkOrange,
  RowTone.blue => c.inkBlue,
  RowTone.teal => c.inkTeal,
  RowTone.green => c.inkGreen,
  RowTone.gray => c.text2,
};

/// 光看它不知道说的是什么
final _bare = RegExp(r'^[-\d.]+$');

class _TicketTile extends StatelessWidget {
  const _TicketTile({required this.row, required this.fields, required this.onTap});
  final TicketRow row;

  /// 第二排放什么
  final List<PageEntry> fields;
  final VoidCallback onTap;

  /// 第二排放什么照这一种的页面配置（packages/workbench-ui/src/ticket-list.tsx 的 RowFields）；手机上没有「从哪来」，那一样
  /// 跳过。备注里有单号，没放备注的前面补上；只有数字、日期的前面写上名字
  List<(String, Color)> _second(CcColors c) {
    final placed = placedEntries(fields);
    return [
      if (row.no.isNotEmpty && placed.any((e) => isItemField(e.id)) && !placed.any((e) => e.id == 'note'))
        (row.no, c.text2),
      for (final e in placed)
        if (e.id == 'note')
          (row.note, row.noteTone == null ? c.text2 : inkColor(c, row.noteTone!))
        else if (row.fields.where((x) => x.key == e.id).firstOrNull case final f?)
          (_bare.hasMatch(f.text) ? '${f.name} ${f.text}' : f.text, c.text2),
    ];
  }

  @override
  Widget build(BuildContext context) {
    final c = context.cc;
    final second = _second(c);
    return GestureDetector(
      behavior: HitTestBehavior.opaque,
      onTap: onTap,
      child: Padding(
        padding: const EdgeInsets.all(10),
        child: Row(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            CcAvatar(name: row.reporter, dot: toneColor(c, row.tone)),
            const SizedBox(width: 11),
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Row(
                    children: [
                      Expanded(
                        child: Text(
                          row.title,
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                          style: TextStyle(fontSize: 16.5, fontWeight: FontWeight.w600, color: c.text),
                        ),
                      ),
                      const SizedBox(width: 8),
                      Text(row.time, style: TextStyle(fontSize: 13, color: c.text3)),
                    ],
                  ),
                  if (second.isNotEmpty) ...[
                    const SizedBox(height: 4),
                    Text.rich(
                      TextSpan(
                        children: [
                          for (final (i, (text, color)) in second.indexed)
                            TextSpan(
                              text: i == 0 ? text : ' · $text',
                              style: TextStyle(color: color),
                            ),
                        ],
                      ),
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: TextStyle(fontSize: 14, color: c.text2),
                    ),
                  ],
                ],
              ),
            ),
          ],
        ),
      ),
    );
  }
}

class _CountCard extends StatelessWidget {
  const _CountCard({required this.n, required this.label, required this.color, required this.on, required this.onTap});
  final int n;
  final String label;
  final Color color;
  final bool on;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final c = context.cc;
    return GestureDetector(
      onTap: onTap,
      child: CcGlass(
        raised: on,
        shadow: on,
        padding: const EdgeInsets.fromLTRB(16, 12, 12, 12),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text(
              '$n',
              style: TextStyle(fontSize: 30, fontWeight: FontWeight.w800, color: color, height: 1.1),
            ),
            const SizedBox(height: 4),
            Text(
              label,
              maxLines: 1,
              overflow: TextOverflow.ellipsis,
              style: TextStyle(fontSize: 14, color: c.text2),
            ),
          ],
        ),
      ),
    );
  }
}

class _SearchField extends StatelessWidget {
  const _SearchField({required this.controller, required this.placeholder});
  final TextEditingController controller;
  final String placeholder;

  @override
  Widget build(BuildContext context) {
    final c = context.cc;
    return Container(
      height: 46,
      padding: const EdgeInsets.symmetric(horizontal: 13),
      decoration: BoxDecoration(
        color: c.well,
        borderRadius: BorderRadius.circular(12),
        border: Border.all(color: c.hair),
      ),
      child: Row(
        children: [
          Icon(CupertinoIcons.search, size: 19, color: c.text3),
          const SizedBox(width: 9),
          Expanded(
            child: CupertinoTextField.borderless(
              controller: controller,
              padding: EdgeInsets.zero,
              placeholder: placeholder,
              placeholderStyle: TextStyle(color: c.text3, fontSize: 16),
              style: TextStyle(color: c.text, fontSize: 16),
              cursorColor: c.focusRing,
            ),
          ),
        ],
      ),
    );
  }
}

class _PlusButton extends StatelessWidget {
  const _PlusButton({required this.onTap});
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final c = context.cc;
    return GestureDetector(
      behavior: HitTestBehavior.opaque,
      onTap: onTap,
      child: SizedBox.square(
        dimension: 44,
        child: Center(
          child: Container(
            width: 40,
            height: 40,
            decoration: BoxDecoration(
              color: c.glass2,
              shape: BoxShape.circle,
              border: Border.all(color: c.stroke),
            ),
            child: Icon(CupertinoIcons.add, size: 22, color: c.inkBlue),
          ),
        ),
      ),
    );
  }
}

class _Bell extends StatelessWidget {
  const _Bell({required this.dot, required this.onTap});
  final bool dot;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final c = context.cc;
    return GestureDetector(
      onTap: onTap,
      child: SizedBox.square(
        dimension: 44,
        child: Center(
          child: Container(
            width: 40,
            height: 40,
            decoration: BoxDecoration(
              color: c.glass2,
              shape: BoxShape.circle,
              border: Border.all(color: c.stroke),
            ),
            child: Stack(
              alignment: Alignment.center,
              children: [
                Icon(CupertinoIcons.bell, size: 20, color: c.text2),
                if (dot)
                  Positioned(
                    top: 8,
                    right: 9,
                    child: Container(
                      width: 8,
                      height: 8,
                      decoration: BoxDecoration(
                        color: c.red,
                        shape: BoxShape.circle,
                        border: Border.all(color: c.glass2, width: 1.5),
                      ),
                    ),
                  ),
              ],
            ),
          ),
        ),
      ),
    );
  }
}

/// Nothing left by the filter: no such ticket, or none that waits on the caller.
class _FilterNone extends StatelessWidget {
  const _FilterNone({required this.text, required this.onClear});
  final String text;
  final VoidCallback onClear;

  @override
  Widget build(BuildContext context) {
    final c = context.cc;
    return Padding(
      padding: const EdgeInsets.fromLTRB(24, 40, 24, 0),
      child: Column(
        children: [
          Text(
            text,
            textAlign: TextAlign.center,
            style: TextStyle(color: c.text2, fontSize: 15, height: 1.5),
          ),
          CupertinoButton(
            onPressed: onClear,
            child: Text(L.of(context).wbFilterClear, style: TextStyle(color: c.inkBlue)),
          ),
        ],
      ),
    );
  }
}

class _LoadFailed extends StatelessWidget {
  const _LoadFailed({required this.onRetry});
  final VoidCallback onRetry;

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    return Padding(
      padding: const EdgeInsets.only(top: 40),
      child: Column(
        children: [
          Text(l.mHomeLoadFailed, style: TextStyle(color: c.text2, fontSize: 15)),
          CupertinoButton(
            onPressed: onRetry,
            child: Text(l.mHomeRetry, style: TextStyle(color: c.inkBlue)),
          ),
        ],
      ),
    );
  }
}
