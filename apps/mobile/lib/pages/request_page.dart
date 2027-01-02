// One report without a ticket yet (01 §10.21; 定稿图 `移动端-新建工单-说一句` screens 2, 5, 6): what was said, with what
// came along, and where it stands. Once it is a ticket this is the ticket's page (packages/workbench-ui/src/
// request-view.tsx `RequestPane`).
import 'package:cupertino_ui/cupertino_ui.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../api/export.dart';
import '../core/attachments.dart';
import '../core/request.dart';
import '../core/session.dart';
import '../core/theme.dart';
import '../core/ticket.dart' show shortTimeOf;
import '../l10n/app_localizations.dart';
import '../ui/page_parts.dart';
import '../ui/widgets.dart';
import 'request_parts.dart';
import 'review_dock.dart' show showFailure;
import 'ticket_page.dart';
import 'work_parts.dart' show backLabel;

class RequestPage extends ConsumerStatefulWidget {
  const RequestPage({super.key, required this.id, required this.onUnbuilt});
  final String id;
  final VoidCallback onUnbuilt;

  @override
  ConsumerState<RequestPage> createState() => _RequestPageState();
}

class _RequestPageState extends ConsumerState<RequestPage> {
  String get _of => widget.id;
  var _left = false;

  /// It became a ticket: that is what is shown from here on.
  void _toTicket(String id) {
    if (_left) return;
    _left = true;
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (mounted) swapPage(context, TicketPage(id: id, onUnbuilt: widget.onUnbuilt));
    });
  }

  Future<void> _menu(RequestView r) async {
    final l = L.of(context);
    final picked = await showCupertinoModalPopup<bool>(
      context: context,
      builder: (ctx) => CupertinoActionSheet(
        actions: [
          CupertinoActionSheetAction(
            isDestructiveAction: true,
            onPressed: () => Navigator.of(ctx).pop(true),
            child: Text(l.requestDrop),
          ),
        ],
        cancelButton: CupertinoActionSheetAction(onPressed: () => Navigator.of(ctx).pop(), child: Text(l.mkCancel)),
      ),
    );
    if (picked != true || !mounted) return;
    final sure = await showCupertinoDialog<bool>(
      context: context,
      builder: (ctx) => CupertinoAlertDialog(
        title: Text(l.mReqDropTitle),
        content: Text(l.mReqDropSub),
        actions: [
          CupertinoDialogAction(onPressed: () => Navigator.of(ctx).pop(false), child: Text(l.mkCancel)),
          CupertinoDialogAction(
            isDestructiveAction: true,
            onPressed: () => Navigator.of(ctx).pop(true),
            child: Text(l.requestDrop),
          ),
        ],
      ),
    );
    if (sure != true || !mounted) return;
    try {
      await ref.read(requestProvider(_of).notifier).drop(r);
      if (mounted) Navigator.of(context).pop();
    } on Object catch (e) {
      if (mounted) await showFailure(context, ApiFailure.from(e));
    }
  }

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    final async = ref.watch(requestProvider(_of));
    // deleted, or not theirs to see any more: what was read is not shown either
    final r = requestGone(async.error) ? null : async.value;
    // read again: what was there may point at the ticket it has just been taken off
    if (!async.isLoading || async.hasError) {
      if (r?.ticket case final Ticket t) _toTicket(t.id);
    }
    final reload = ref.read(requestProvider(_of).notifier).reload;
    if (r == null || r.ticket != null) {
      return CcPushedPage(
        child: Column(
          children: [
            CcNavBar(back: backLabel(context), title: ''),
            Expanded(
              child: async.hasError && r == null
                  ? RequestUnread(async.error!, onRetry: reload)
                  : const Center(child: CupertinoActivityIndicator()),
            ),
          ],
        ),
      );
    }
    final me = ref.watch(authProvider.select((a) => a.me?.id));
    final online = ref.watch(onlineProvider);
    final state = requestState(l, r);
    final by = r.createdBy == null || r.createdBy == me ? null : ref.watch(memberNamesProvider)[r.createdBy];
    return CcPushedPage(
      child: Column(
        children: [
          CcNavBar(
            back: backLabel(context),
            title: r.source?.key ?? '',
            trailing: r.can.answer ? CcNavButton(icon: CupertinoIcons.ellipsis, onTap: () => _menu(r)) : null,
          ),
          RequestHeader(title: r.title, state: state.text, tone: tagTone(state.tone)),
          Expanded(
            child: CustomScrollView(
              physics: const AlwaysScrollableScrollPhysics(parent: BouncingScrollPhysics()),
              slivers: [
                CupertinoSliverRefreshControl(onRefresh: reload),
                SliverPadding(
                  padding: const EdgeInsets.fromLTRB(16, 18, 16, 40),
                  sliver: SliverList.list(
                    children: [
                      if (!online)
                        Padding(
                          padding: const EdgeInsets.only(bottom: 10),
                          child: CcPill(
                            icon: CupertinoIcons.wifi_slash,
                            iconColor: c.inkOrange,
                            text: l.mLoginServerDown,
                          ),
                        ),
                      SaidBlock(
                        text: r.text,
                        files: [for (final x in r.files) x.attached],
                        // who said it, for the one who is asked to look
                        note: [
                          if (by != null) '$by · ${shortTimeOf(r.createdAt, l)}',
                          if (r.masked) l.requestMasked,
                        ].join(' · '),
                      ),
                      if (r.status == RequestViewStatus.finding && r.progress == null)
                        FindingCard(r)
                      else
                        AskCard(r: r),
                    ],
                  ),
                ),
              ],
            ),
          ),
        ],
      ),
    );
  }
}
