// Acceptance check confirmation card and detail sheet (01 §10.18, 定稿图 `移动端-工单-确认验收检查与手动建单` screens 1–2).
import 'package:cupertino_ui/cupertino_ui.dart';

import '../api/export.dart';
import '../core/session.dart';
import '../core/theme.dart';
import '../core/ticket.dart';
import '../gen/tokens.dart';
import '../l10n/app_localizations.dart';
import '../ui/page_parts.dart';
import '../ui/widgets.dart';

const _mono = 'Menlo';

String acceptanceAuthorText(L l, AcceptanceCheckViewAuthorKind kind) => switch (kind) {
  AcceptanceCheckViewAuthorKind.human => l.ticketAcceptanceAuthorHuman,
  AcceptanceCheckViewAuthorKind.blindSession => l.ticketAcceptanceAuthorBlindSession,
  _ => l.ticketAcceptanceAuthorBlindSession,
};

String _runText(L l, String? raw) => switch (raw) {
  'passed' => l.ticketAcceptanceRunPassed,
  'failed' => l.ticketAcceptanceRunFailed,
  _ => l.ticketAcceptanceRunSkipped,
};

String acceptanceRunsSummary(L l, AcceptanceCheckRuns runs) => l.ticketAcceptanceRunsSummary(
  _runText(l, runs.after.json),
  _runText(l, runs.before.json),
  _runText(l, runs.reversed.json),
);

/// Card placed in the ticket conversation stream below the delivery card when a round has an acceptance check.
class AcceptanceCheckCard extends StatefulWidget {
  const AcceptanceCheckCard({
    super.key,
    required this.check,
    required this.canConfirm,
    required this.onConfirm,
  });

  final AcceptanceCheckView check;
  final bool canConfirm;
  final Future<void> Function(String checkId, int version) onConfirm;

  @override
  State<AcceptanceCheckCard> createState() => _AcceptanceCheckCardState();
}

class _AcceptanceCheckCardState extends State<AcceptanceCheckCard> {
  var _busy = false;
  String? _error;

  Future<void> _confirm() async {
    if (_busy) return;
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      await widget.onConfirm(widget.check.id, widget.check.version);
    } on ApiFailure catch (f) {
      if (mounted) {
        final l = L.of(context);
        final msg = f.offline ? l.mLoginServerDown : f.message;
        setState(() => _error = l.ticketActionFailed(msg));
      }
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  void _openSheet() {
    showCupertinoModalPopup<void>(
      context: context,
      builder: (_) => _AcceptanceSheet(
        check: widget.check,
        canConfirm: widget.canConfirm && widget.check.needConfirm && widget.check.confirmedBy == null,
        onConfirm: () => widget.onConfirm(widget.check.id, widget.check.version),
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    final check = widget.check;
    final confirmed = check.confirmedBy != null;
    final pending = check.needConfirm && !confirmed;
    final author = acceptanceAuthorText(l, check.authorKind);
    final summary = l.ticketAcceptanceWrittenBySummary(author, acceptanceRunsSummary(l, check.checks));
    final confirmedLine = [
      if (check.confirmedBy != null) check.confirmedBy!,
      if (check.confirmedAt != null) shortTimeOf(check.confirmedAt!, l),
    ].join(' · ');

    final inner = CcGlass(
      raised: true,
      padding: const EdgeInsets.fromLTRB(14, 12, 14, 12),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Row(
            children: [
              Expanded(
                child: Text(
                  l.ticketAcceptanceTitle,
                  style: TextStyle(fontSize: 16, fontWeight: FontWeight.w700, color: c.text),
                ),
              ),
              if (pending)
                CcTag(l.ticketAcceptancePendingBadge, tone: CcTagTone.orange)
              else if (confirmed)
                CcTag(l.ticketAcceptanceConfirmedBadge, tone: CcTagTone.green),
            ],
          ),
          const SizedBox(height: 8),
          Text(
            l.ticketAcceptanceExpected(check.expected),
            style: TextStyle(fontSize: 15, color: c.text, height: 1.45),
          ),
          const SizedBox(height: 6),
          Text(
            summary,
            style: TextStyle(fontSize: 13, color: c.text2, height: 1.45),
          ),
          if (confirmed && confirmedLine.isNotEmpty) ...[
            const SizedBox(height: 6),
            Row(
              children: [
                Text(l.ticketAcceptanceConfirmedBy, style: TextStyle(fontSize: 13, color: c.text2)),
                const Spacer(),
                Text(
                  confirmedLine,
                  style: TextStyle(fontSize: 13, fontWeight: FontWeight.w600, color: c.inkGreen),
                ),
              ],
            ),
          ],
          const SizedBox(height: 12),
          Row(
            children: [
              Expanded(
                flex: pending && widget.canConfirm ? 2 : 1,
                child: CcPrimaryButton(
                  icon: CupertinoIcons.eye,
                  label: l.ticketAcceptanceView,
                  secondary: true,
                  onPressed: _openSheet,
                ),
              ),
              if (pending && widget.canConfirm) ...[
                const SizedBox(width: 10),
                Expanded(
                  flex: 3,
                  child: CcPrimaryButton(
                    icon: CupertinoIcons.checkmark_alt,
                    label: l.ticketAcceptanceConfirmShort,
                    busy: _busy,
                    onPressed: _confirm,
                  ),
                ),
              ],
            ],
          ),
          if (_error != null) ...[
            const SizedBox(height: 10),
            CcToast(
              icon: CupertinoIcons.exclamationmark_circle_fill,
              iconColor: c.inkRed,
              text: _error!,
              danger: true,
            ),
          ],
          const SizedBox(height: 8),
          Text(
            confirmed ? l.ticketAcceptanceHintConfirmed : l.ticketAcceptanceHintUnconfirmed,
            style: TextStyle(fontSize: 12, color: c.text3, height: 1.45),
          ),
        ],
      ),
    );

    return Padding(
      padding: const EdgeInsets.only(bottom: 10),
      child: pending
          ? DecoratedBox(
              position: DecorationPosition.foreground,
              decoration: BoxDecoration(
                borderRadius: BorderRadius.circular(CcSize.mGroupR),
                border: Border.all(color: c.orange.withValues(alpha: .55), width: 1.5),
              ),
              child: inner,
            )
          : inner,
    );
  }
}

class _AcceptanceSheet extends StatefulWidget {
  const _AcceptanceSheet({
    required this.check,
    required this.canConfirm,
    required this.onConfirm,
  });

  final AcceptanceCheckView check;
  final bool canConfirm;
  final Future<void> Function() onConfirm;

  @override
  State<_AcceptanceSheet> createState() => _AcceptanceSheetState();
}

class _AcceptanceSheetState extends State<_AcceptanceSheet> {
  var _busy = false;
  String? _error;

  Future<void> _confirm() async {
    if (_busy) return;
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      await widget.onConfirm();
      if (mounted) Navigator.of(context).pop();
    } on ApiFailure catch (f) {
      if (mounted) {
        final l = L.of(context);
        final msg = f.offline ? l.mLoginServerDown : f.message;
        setState(() => _error = l.ticketActionFailed(msg));
      }
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    final check = widget.check;
    final confirmed = check.confirmedBy != null;
    final confirmedLine = [
      if (check.confirmedBy != null) check.confirmedBy!,
      if (check.confirmedAt != null) shortTimeOf(check.confirmedAt!, l),
    ].join(' · ');

    final beforeRaw = check.checks.before.json;
    final afterRaw = check.checks.after.json;
    final reversedRaw = check.checks.reversed.json;

    final runRows = [
      (
        label: l.ticketAcceptanceRunBeforeLabel,
        text: beforeRaw == 'failed' ? l.ticketAcceptanceRunBeforeFailed : _runText(l, beforeRaw),
        icon: beforeRaw == 'failed'
            ? CupertinoIcons.exclamationmark_circle_fill
            : beforeRaw == 'skipped'
            ? CupertinoIcons.minus_circle_fill
            : CupertinoIcons.xmark_circle_fill,
        color: beforeRaw == 'failed'
            ? c.inkOrange
            : beforeRaw == 'skipped'
            ? c.text3
            : c.inkRed,
      ),
      (
        label: l.ticketAcceptanceRunAfterLabel,
        text: _runText(l, afterRaw),
        icon: afterRaw == 'passed'
            ? CupertinoIcons.checkmark_circle_fill
            : afterRaw == 'skipped'
            ? CupertinoIcons.minus_circle_fill
            : CupertinoIcons.xmark_circle_fill,
        color: afterRaw == 'passed'
            ? c.inkGreen
            : afterRaw == 'skipped'
            ? c.text3
            : c.inkRed,
      ),
      (
        label: l.ticketAcceptanceRunReversedLabel,
        text: reversedRaw == 'failed' ? l.ticketAcceptanceRunReversedFailed : _runText(l, reversedRaw),
        icon: reversedRaw == 'failed'
            ? CupertinoIcons.checkmark_circle_fill
            : reversedRaw == 'skipped'
            ? CupertinoIcons.minus_circle_fill
            : CupertinoIcons.xmark_circle_fill,
        color: reversedRaw == 'failed'
            ? c.inkGreen
            : reversedRaw == 'skipped'
            ? c.text3
            : c.inkRed,
      ),
    ];

    return CcSheet(
      children: [
        Row(
          children: [
            Expanded(
              child: Text(
                l.ticketAcceptanceTitle,
                style: TextStyle(fontSize: 18, fontWeight: FontWeight.w700, color: c.text),
              ),
            ),
            CupertinoButton(
              padding: EdgeInsets.zero,
              minimumSize: const Size(44, 32),
              onPressed: () => Navigator.of(context).pop(),
              child: Text(l.obClose, style: TextStyle(fontSize: 15, color: c.text2)),
            ),
          ],
        ),
        const SizedBox(height: 2),
        Text(
          l.ticketAcceptanceDialogSub,
          style: TextStyle(fontSize: 13, color: c.text2, height: 1.45),
        ),
        const SizedBox(height: 14),
        CcGlass(
          raised: true,
          padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 4),
          child: Column(
            children: [
              _SheetKv(
                label: l.ticketAcceptanceExpectedLabel,
                value: Text(
                  check.expected,
                  style: TextStyle(fontSize: 14.5, color: c.text, height: 1.45),
                ),
              ),
              Container(height: 1, color: c.hair),
              _SheetKv(
                label: l.ticketAcceptanceAuthor,
                value: Text(
                  acceptanceAuthorText(l, check.authorKind),
                  style: TextStyle(fontSize: 14.5, color: c.text),
                ),
              ),
              if (check.tests.isNotEmpty) ...[
                Container(height: 1, color: c.hair),
                _SheetKv(
                  label: l.ticketAcceptanceFiles,
                  value: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      for (final f in check.tests)
                        Text(
                          f,
                          style: TextStyle(fontFamily: _mono, fontSize: 13, color: c.text, height: 1.45),
                        ),
                    ],
                  ),
                ),
              ],
            ],
          ),
        ),
        const SizedBox(height: 12),
        CcGlass(
          raised: true,
          padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 4),
          child: Column(
            children: [
              for (final (i, r) in runRows.indexed) ...[
                if (i > 0) Container(height: 1, color: c.hair),
                Padding(
                  padding: const EdgeInsets.symmetric(vertical: 11),
                  child: Row(
                    children: [
                      Icon(r.icon, size: 18, color: r.color),
                      const SizedBox(width: 9),
                      Expanded(
                        child: Text(
                          r.label,
                          style: TextStyle(fontSize: 15, fontWeight: FontWeight.w500, color: c.text),
                        ),
                      ),
                      const SizedBox(width: 8),
                      Text(r.text, style: TextStyle(fontSize: 13.5, color: c.text2)),
                    ],
                  ),
                ),
              ],
            ],
          ),
        ),
        if (_error != null) ...[
          const SizedBox(height: 12),
          CcToast(
            icon: CupertinoIcons.exclamationmark_circle_fill,
            iconColor: c.inkRed,
            text: _error!,
            danger: true,
          ),
        ],
        if (widget.canConfirm) ...[
          const SizedBox(height: 16),
          CcPrimaryButton(
            icon: CupertinoIcons.checkmark_alt,
            label: l.ticketAcceptanceConfirm,
            busy: _busy,
            onPressed: _confirm,
          ),
        ],
        const SizedBox(height: 10),
        Text(
          confirmed && confirmedLine.isNotEmpty
              ? '${l.ticketAcceptanceConfirmedBy} · $confirmedLine'
              : l.ticketAcceptanceSheetFoot,
          textAlign: TextAlign.center,
          style: TextStyle(fontSize: 12, color: c.text3, height: 1.45),
        ),
        const SizedBox(height: 4),
      ],
    );
  }
}

class _SheetKv extends StatelessWidget {
  const _SheetKv({required this.label, required this.value});
  final String label;
  final Widget value;

  @override
  Widget build(BuildContext context) {
    final c = context.cc;
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 11),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          SizedBox(
            width: 72,
            child: Text(label, style: TextStyle(fontSize: 14, color: c.text2)),
          ),
          const SizedBox(width: 8),
          Expanded(child: value),
        ],
      ),
    );
  }
}
