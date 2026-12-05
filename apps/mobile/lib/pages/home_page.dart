// 工单 (定稿图 `移动端` screen 1, 01 §5): date and the big title, bell and avatar; search; three count cards;
// the 「我的」 tickets grouped by what waits on whom, as iOS inset groups.
import 'package:cupertino_ui/cupertino_ui.dart';
import 'package:intl/intl.dart';

import '../api/export.dart';
import '../core/session.dart';
import '../core/theme.dart';
import '../core/tickets.dart';
import '../gen/tokens.dart';
import '../l10n/app_localizations.dart';
import '../ui/widgets.dart';

/// Tickets of the current workspace, read again on pull-down.
class TicketsModel extends ChangeNotifier {
  TicketsModel(this.session);
  final Session session;
  List<TicketSummary>? items;
  ApiFailure? failure;
  bool loading = false;

  /// tickets whose next step waits on me: the 工单 tab's badge, as on PC's Dock
  int get waitingCount => (items ?? const <TicketSummary>[])
      .where(
        (x) =>
            (x.isAssignee && (x.status == TicketSummaryStatus.inReview || x.status == TicketSummaryStatus.needsHelp)) ||
            x.waitingOnMe != null,
      )
      .length;

  Future<void> load() async {
    final ws = session.workspaceId;
    if (ws == null) return;
    loading = true;
    notifyListeners();
    try {
      items = (await session.api.tickets.getWorkspacesTickets(ws: ws)).items;
      failure = null;
    } on Object catch (e) {
      failure = ApiFailure.from(e);
    } finally {
      loading = false;
      notifyListeners();
    }
  }
}

class HomePage extends StatefulWidget {
  const HomePage({super.key, required this.session, required this.tickets, required this.onOpen});
  final Session session;
  final TicketsModel tickets;

  /// a page the phone does not have yet (ticket, notifications, account)
  final VoidCallback onOpen;

  @override
  State<HomePage> createState() => _HomePageState();
}

class _HomePageState extends State<HomePage> {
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

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    final locale = Localizations.localeOf(context).toLanguageTag();
    final now = DateTime.now();
    final me = widget.session.me!;
    final unread = (widget.session.workspace?.unreadNotifications ?? 0) > 0;

    return ListenableBuilder(
      listenable: widget.tickets,
      builder: (context, _) {
        final q = _search.text.trim().toLowerCase();
        final items = (widget.tickets.items ?? const <TicketSummary>[])
            .where((x) => q.isEmpty || x.title.toLowerCase().contains(q) || x.no.toLowerCase().contains(q))
            .toList();
        final groups = groupTickets(items, l, now);
        int count(List<TicketGroup> gs) => gs.fold(0, (n, g) => n + (groups[g]?.length ?? 0));
        final shown = _filter == null
            ? groups
            : {
                for (final e in groups.entries)
                  if (e.key == _filter || (_filter == TicketGroup.waitingYou && e.key == TicketGroup.needAction))
                    e.key: e.value,
              };

        return CustomScrollView(
          physics: const BouncingScrollPhysics(parent: AlwaysScrollableScrollPhysics()),
          slivers: [
            CupertinoSliverRefreshControl(onRefresh: widget.tickets.load),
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
                      _Bell(dot: unread, onTap: widget.onOpen),
                      const SizedBox(width: 10),
                      GestureDetector(
                        onTap: widget.onOpen,
                        child: CcAvatar(name: me.displayName, size: 44),
                      ),
                    ],
                  ),
                  const SizedBox(height: 16),
                  _SearchField(controller: _search, placeholder: l.mHomeSearch),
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
                        (TicketGroup.botAsking, count([TicketGroup.botAsking]), l.mHomeCardBotAsking, c.inkOrange),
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
                  if (widget.tickets.items == null && widget.tickets.failure == null)
                    const Padding(padding: EdgeInsets.only(top: 40), child: CupertinoActivityIndicator())
                  else if (widget.tickets.failure != null && widget.tickets.items == null)
                    _LoadFailed(onRetry: widget.tickets.load)
                  else if (shown.isEmpty)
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
                            _TicketTile(row: row, onTap: widget.onOpen),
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

class _TicketTile extends StatelessWidget {
  const _TicketTile({required this.row, required this.onTap});
  final TicketRow row;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final c = context.cc;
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
                          row.ticket.title,
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                          style: TextStyle(fontSize: 16.5, fontWeight: FontWeight.w600, color: c.text),
                        ),
                      ),
                      const SizedBox(width: 8),
                      Text(row.time, style: TextStyle(fontSize: 13, color: c.text3)),
                    ],
                  ),
                  const SizedBox(height: 4),
                  Text(
                    row.note,
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: TextStyle(fontSize: 14, color: row.noteTone == null ? c.text2 : inkColor(c, row.noteTone!)),
                  ),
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
