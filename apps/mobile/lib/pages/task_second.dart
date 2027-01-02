// 独立复核（M2g，docs/10 §17.16 第 34 条）：另一个模型看过这次改动以后的疑点。附到打回、不是问题，没跑成的再跑一次。
// 说法和电脑一样（packages/workbench-ui/src/ticket-map.ts 的 secondReviewVM）。
import 'dart:async';

import 'package:cupertino_ui/cupertino_ui.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../api/export.dart';
import '../core/session.dart';
import '../core/theme.dart';
import '../core/ticket.dart';
import '../gen/tokens.dart';
import '../l10n/app_localizations.dart';
import 'review_dock.dart' show showFailure;
import 'work_parts.dart' show SoftButton;

enum SecondState { pending, clean, failed, found }

SecondState? secondState(TicketRound r) {
  final s = r.secondReview;
  if (s == null || r.delivery == null || r.delivery!.diagnosis != null) return null;
  return switch (s.status) {
    SecondReviewStatus.pending => SecondState.pending,
    SecondReviewStatus.failed => SecondState.failed,
    _ => s.findings.isEmpty ? SecondState.clean : SecondState.found,
  };
}

/// 打回时先写好的：附上的几个疑点
String? doubtsDraft(L l, TicketRound r) {
  final on = [
    for (final x in r.secondReview?.findings ?? const <SecondReviewFinding>[])
      if (x.mark?.kind == SecondReviewMarkKind.attached) x.doubt,
  ];
  return on.isEmpty ? null : [l.wbSecondRejectNote, for (final x in on) '- $x'].join('\n');
}

class SecondCard extends ConsumerStatefulWidget {
  const SecondCard({super.key, required this.d, required this.round, required this.onFile});
  final TicketDetail d;
  final TicketRound round;
  final void Function(String file) onFile;

  @override
  ConsumerState<SecondCard> createState() => _SecondCardState();
}

class _SecondCardState extends ConsumerState<SecondCard> {
  var _busy = false;

  Future<void> _run(Future<void> Function(TicketNotifier n) act) async {
    if (_busy) return;
    setState(() => _busy = true);
    try {
      await act(ref.read(ticketProvider(widget.d.id).notifier));
    } on ApiFailure catch (f) {
      if (mounted) await showFailure(context, f);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    final r = widget.round;
    final state = secondState(r);
    // 没找到疑点的写在「检查过的」里
    if (state == null || state == SecondState.clean) return const SizedBox.shrink();
    final can = {
      for (final a in widget.d.actions)
        if (a.can) a.id,
    };
    final s = r.secondReview!;
    return Container(
      margin: const EdgeInsets.only(bottom: 12),
      padding: const EdgeInsets.all(14),
      decoration: BoxDecoration(
        color: c.glass2,
        borderRadius: BorderRadius.circular(CcSize.mGroupR),
        border: Border.all(color: c.stroke),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        spacing: 8,
        children: [
          Text(switch (state) {
            SecondState.pending => l.wbRailSecondPending,
            SecondState.failed => l.wbSecondFailed,
            _ => l.wbSecondTitle(s.findings.length),
          }, style: TextStyle(fontSize: 14.5, fontWeight: FontWeight.w600, color: c.text)),
          Text(switch (state) {
            SecondState.pending => l.wbSecondPendingSub,
            SecondState.failed => l.wbSecondFailedSub(_why(l, s.error)),
            _ => l.wbSecondSoft,
          }, style: TextStyle(fontSize: 12.5, color: c.text3, height: 1.5)),
          if (state == SecondState.failed && can.contains('item.recheck'))
            Align(
              alignment: Alignment.centerLeft,
              child: SoftButton(l.wbSecondRetry, onTap: () => unawaited(_run((n) => n.recheck(r.roundNo)))),
            ),
          for (final x in s.findings) ...[
            Container(height: 1, color: c.hair),
            Text(x.doubt, style: TextStyle(fontSize: 14, color: c.text, height: 1.5)),
            if (x.basis.isNotEmpty)
              Text(l.wbSecondBasis(x.basis), style: TextStyle(fontSize: 12.5, color: c.text3, height: 1.5)),
            if (x.location case final at?)
              GestureDetector(
                behavior: HitTestBehavior.opaque,
                onTap: () => widget.onFile('${at.repo}/${at.path}'),
                child: Padding(
                  padding: const EdgeInsets.symmetric(vertical: 6),
                  child: Text(
                    '${at.path.split('/').last}${at.line == null ? '' : ':${at.line}'} ›',
                    style: TextStyle(fontSize: 13, fontWeight: FontWeight.w600, color: c.inkBlue),
                  ),
                ),
              ),
            if (x.mark case final m?)
              Text(
                m.kind == SecondReviewMarkKind.attached ? l.wbSecondAttached : l.wbSecondDismissedBy(m.byName),
                style: TextStyle(fontSize: 12.5, color: c.text2),
              ),
            if (can.contains('item.mark_doubt'))
              Wrap(
                spacing: 8,
                children: [
                  if (x.mark != null)
                    SoftButton(l.mTkUndo, onTap: () => unawaited(_run((n) => n.markDoubt(r.roundNo, x.id, null))))
                  else ...[
                    SoftButton(
                      l.wbSecondAttach,
                      onTap: () =>
                          unawaited(_run((n) => n.markDoubt(r.roundNo, x.id, MarkFindingRequestMark.attached))),
                    ),
                    SoftButton(
                      l.wbSecondDismiss,
                      onTap: () =>
                          unawaited(_run((n) => n.markDoubt(r.roundNo, x.id, MarkFindingRequestMark.dismissed))),
                    ),
                  ],
                ],
              ),
          ],
        ],
      ),
    );
  }
}

String _why(L l, String? error) => switch (error) {
  'timeout' => l.wbSecondFailedTimeout,
  'no_model' => l.wbSecondFailedNoModel,
  'same_model' => l.wbSecondFailedSameModel,
  'proxy_offline' => l.wbSecondFailedProxyOffline,
  'answer_unreadable' => l.wbSecondFailedAnswerUnreadable,
  'used_up' => l.wbSecondFailedUsedUp,
  'lost' => l.wbSecondFailedLost,
  _ => l.wbSecondFailedModelFailed,
};
