// What a review needs beyond the one button at the bottom (work_dock.dart; 定稿图 `移动端-审核与排队`, `移动端-代码与审核`):
// the sheet of a pass with checks that did not hold or an L2 change, the sheet of 打回, 发到 PC, and the small parts the
// pages of a ticket share. An L2 change is approved on a computer, or on the phone when the project allows it
// (01 §16.4 item 2); the server holds to both.

import 'package:cupertino_ui/cupertino_ui.dart' hide Visibility;
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../api/export.dart';
import '../core/attachments.dart';
import '../core/change.dart';
import '../core/session.dart';
import '../core/theme.dart';
import '../core/ticket.dart';
import '../gen/tokens.dart';
import '../l10n/app_localizations.dart';
import '../ui/page_parts.dart';
import '../ui/widgets.dart';
import 'always.dart';
import 'attachment_parts.dart';

/// 「发到 PC」, and what came of it in a dialog.
Future<void> sendToPc(BuildContext context, WidgetRef ref, String id) async {
  final l = L.of(context);
  try {
    await ref.read(ticketProvider(id).notifier).sendToPc();
    if (context.mounted) await showNote(context, l.mTkSendToPcDone);
  } on ApiFailure catch (f) {
    if (context.mounted) await showFailure(context, f);
  }
}

/// A line of text in a dialog with 好的.
Future<void> showNote(BuildContext context, String text) {
  final l = L.of(context);
  return showCupertinoDialog<void>(
    context: context,
    barrierDismissible: true,
    builder: (context) => CupertinoAlertDialog(
      content: Text(text),
      actions: [
        CupertinoDialogAction(
          isDefaultAction: true,
          onPressed: () => Navigator.of(context).pop(),
          child: Text(l.plActionOk),
        ),
      ],
    ),
  );
}

/// The server's refusal in a dialog; 「连不上服务」 when there was no answer at all.
Future<void> showFailure(BuildContext context, ApiFailure f) =>
    showNote(context, f.offline ? L.of(context).mLoginServerDown : f.message);

/// A check that held.
class CheckLine extends StatelessWidget {
  const CheckLine(this.checkKey, {super.key});
  final String checkKey;

  @override
  Widget build(BuildContext context) {
    final c = context.cc;
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 3),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Icon(CupertinoIcons.checkmark_circle_fill, size: 19, color: c.inkGreen),
          const SizedBox(width: 8),
          Expanded(
            child: Text(checkLabel(L.of(context), checkKey), style: TextStyle(fontSize: 15, color: c.text)),
          ),
        ],
      ),
    );
  }
}

/// One more line under the checks: why nothing was shown on a page (06 §16.21 第 21 条), in gray.
class NoPageLine extends StatelessWidget {
  const NoPageLine(this.text, {super.key, this.size = 13});
  final String text;

  /// the text of the checks above it
  final double size;

  @override
  Widget build(BuildContext context) {
    final c = context.cc;
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 3),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Padding(
            padding: const EdgeInsets.only(top: 2),
            child: Icon(CupertinoIcons.minus_circle, size: size + 1, color: c.text3),
          ),
          SizedBox(width: size > 13 ? 11 : 6),
          Expanded(
            child: Text(
              text,
              style: TextStyle(fontSize: size, color: c.text2, height: 1.4),
            ),
          ),
        ],
      ),
    );
  }
}

/// The checks that did not hold, let through by a template that only reminds (定稿图 `移动端-审核通过-检查没过`): which,
/// in which repo and what the log says; under them [note] and the ways on.
class FailedChecks extends StatelessWidget {
  const FailedChecks(this.failed, {super.key, this.note, this.onLog, this.onSendBack});
  final List<FailedCheck> failed;
  final String? note;

  /// null: 日志 shows another round
  final VoidCallback? onLog;
  final VoidCallback? onSendBack;

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    final links = [
      if (onLog != null) (l.wbCheckFailedLog, onLog!),
      if (onSendBack != null) (l.wbApproveSendBack, onSendBack!),
    ];
    return Container(
      padding: EdgeInsets.fromLTRB(12, 10, 12, links.isEmpty ? 10 : 2),
      decoration: BoxDecoration(
        color: tint(c.orange, .11),
        borderRadius: BorderRadius.circular(CcSize.rXl),
        border: Border.all(color: tint(c.orange, .35)),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          for (final (i, x) in failed.indexed) ...[
            if (i > 0) const SizedBox(height: 10),
            Row(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Container(
                  width: 18,
                  height: 18,
                  margin: const EdgeInsets.only(top: 1, right: 1),
                  decoration: BoxDecoration(color: c.btnWarnBg, shape: BoxShape.circle),
                  alignment: Alignment.center,
                  child: const Text(
                    '!',
                    style: TextStyle(fontSize: 12, fontWeight: FontWeight.w800, color: Color(0xFFFFFFFF), height: 1),
                  ),
                ),
                const SizedBox(width: 8),
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(
                        failedCheckLabel(l, x.key),
                        style: TextStyle(fontSize: 15, fontWeight: FontWeight.w600, color: c.text),
                      ),
                      if (x.repo != null) ...[
                        const SizedBox(height: 3),
                        Text(l.wbCheckFailedRepo(x.repo!), style: TextStyle(fontSize: 13, color: c.text2)),
                      ],
                      if (x.line != null) ...[
                        const SizedBox(height: 2),
                        Text(
                          x.line!,
                          maxLines: 2,
                          overflow: TextOverflow.ellipsis,
                          style: TextStyle(fontFamily: 'Menlo', fontSize: 12, color: c.text2, height: 1.5),
                        ),
                      ],
                    ],
                  ),
                ),
              ],
            ),
          ],
          Padding(
            padding: const EdgeInsets.only(left: 27),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                if (note != null) ...[
                  const SizedBox(height: 6),
                  Text(note!, style: TextStyle(fontSize: 13, color: c.text3, height: 1.5)),
                ],
                if (links.isNotEmpty)
                  Wrap(
                    spacing: 16,
                    children: [
                      for (final (text, go) in links)
                        GestureDetector(
                          behavior: HitTestBehavior.opaque,
                          onTap: go,
                          child: ConstrainedBox(
                            constraints: const BoxConstraints(minHeight: CcSize.mTouch),
                            child: Row(
                              mainAxisSize: MainAxisSize.min,
                              children: [
                                Text(
                                  text,
                                  style: TextStyle(fontSize: 14, fontWeight: FontWeight.w600, color: c.inkBlue),
                                ),
                              ],
                            ),
                          ),
                        ),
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

/// `.btn-reject`: the tinted 打回 next to the blue button.
class TintButton extends StatelessWidget {
  const TintButton({super.key, required this.icon, required this.label, this.onTap});
  final IconData icon;
  final String label;
  final VoidCallback? onTap;

  @override
  Widget build(BuildContext context) {
    final c = context.cc;
    return GestureDetector(
      behavior: HitTestBehavior.opaque,
      onTap: onTap,
      child: Container(
        height: CcSize.mBtnH,
        decoration: BoxDecoration(color: tint(c.red, .14), borderRadius: BorderRadius.circular(16)),
        child: Row(
          mainAxisAlignment: MainAxisAlignment.center,
          children: [
            Icon(icon, size: 17, color: c.inkRed),
            const SizedBox(width: 6),
            Text(
              label,
              style: TextStyle(fontSize: 16, fontWeight: FontWeight.w600, color: c.inkRed),
            ),
          ],
        ),
      ),
    );
  }
}

/// `.cc-m-btn-locked`: a button that cannot be pressed yet, with why on it.
class LockedButton extends StatelessWidget {
  const LockedButton(this.label, {super.key, this.icon = CupertinoIcons.lock});
  final String label;
  final IconData icon;

  @override
  Widget build(BuildContext context) {
    final c = context.cc;
    return CustomPaint(
      foregroundPainter: DashedEdge(c.borderCtlHover, 16),
      child: Container(
        height: CcSize.mBtnH,
        decoration: BoxDecoration(color: c.fill, borderRadius: BorderRadius.circular(16)),
        child: Row(
          mainAxisAlignment: MainAxisAlignment.center,
          children: [
            Icon(icon, size: 16, color: c.text3),
            const SizedBox(width: 6),
            Flexible(
              child: Text(
                label,
                maxLines: 1,
                overflow: TextOverflow.ellipsis,
                style: TextStyle(fontSize: 16, fontWeight: FontWeight.w600, color: c.text3),
              ),
            ),
          ],
        ),
      ),
    );
  }
}

/// The sheet's first line: its title and what it is about, 取消 at the right.
class _SheetHead extends StatelessWidget {
  const _SheetHead({required this.title, required this.sub});
  final String title;
  final String sub;

  @override
  Widget build(BuildContext context) {
    final c = context.cc;
    return Row(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Expanded(
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Text(
                title,
                style: TextStyle(fontSize: 20, fontWeight: FontWeight.w700, color: c.text),
              ),
              const SizedBox(height: 4),
              Text(sub, style: TextStyle(fontSize: 13, color: c.text3)),
            ],
          ),
        ),
        GestureDetector(
          behavior: HitTestBehavior.opaque,
          onTap: () => Navigator.of(context).pop(),
          child: Padding(
            padding: const EdgeInsets.all(4),
            child: Text(L.of(context).obCancel, style: TextStyle(fontSize: 15, color: c.text2)),
          ),
        ),
      ],
    );
  }
}

/// 通过 with checks that did not hold, or an L2 change approved on the phone ([l2]): what is ticked before it goes.
Future<void> showApproveSheet(
  BuildContext context,
  String id,
  TicketRound round, {
  required bool l2,
  required VoidCallback onLog,
}) => showCupertinoModalPopup<void>(
  context: context,
  builder: (sheet) => _ApproveSheet(
    id: id,
    round: round,
    l2: l2,
    onLog: () {
      Navigator.of(sheet).pop();
      onLog();
    },
    onSendBack: () {
      Navigator.of(sheet).pop();
      final l = L.of(context);
      showRejectSheet(context, id, round, words: failedChecksDraft(l, round.delivery!.failedChecks ?? const []));
    },
  ),
);

/// 审核通过 with checks that did not hold: the box 「我知道有 N 项检查没过，仍然通过」 has to be ticked first.
class _ApproveSheet extends ConsumerStatefulWidget {
  const _ApproveSheet({
    required this.id,
    required this.round,
    required this.onLog,
    required this.onSendBack,
    this.l2 = false,
  });
  final String id;
  final TicketRound round;

  /// an L2 change approved on the phone: every file is marked seen, and that is confirmed once more
  final bool l2;
  final VoidCallback onLog;
  final VoidCallback onSendBack;

  @override
  ConsumerState<_ApproveSheet> createState() => _ApproveSheetState();
}

class _ApproveSheetState extends ConsumerState<_ApproveSheet> {
  var _ack = false;
  var _ackL2 = false;
  var _busy = false;
  String? _error;

  Future<void> _approve() async {
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      await ref.read(ticketProvider(widget.id).notifier).review(approve: true, acceptFailedChecks: _ack);
      if (mounted) Navigator.of(context).pop();
    } on ApiFailure catch (f) {
      if (mounted) setState(() => _error = f.offline ? L.of(context).mLoginServerDown : f.message);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    final card = widget.round.delivery!;
    final ch = changeOf(card);
    final ok = card.checks.where((x) => x.ok).toList();
    final failed = card.failedChecks ?? const <FailedCheck>[];
    final d = ref.watch(ticketProvider(widget.id)).value;
    final toMain = d?.afterApprove?.goes == AfterApproveGoes.main;
    final label = TextStyle(fontSize: 13, fontWeight: FontWeight.w600, color: c.text2);
    return CcSheet(
      children: [
        _SheetHead(title: l.mTkApproveTitle(widget.round.roundNo), sub: l.mTkApproveTarget(ch.files, ch.sha)),
        const SizedBox(height: 16),
        Text(l.mTkVerified(ok.length), style: label),
        const SizedBox(height: 8),
        if (ok.isNotEmpty)
          Container(
            padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 8),
            decoration: BoxDecoration(
              color: c.fill,
              borderRadius: BorderRadius.circular(CcSize.rXl),
              border: Border.all(color: c.stroke),
            ),
            child: Column(children: [for (final x in ok) CheckLine(x.key)]),
          ),
        if (failed.isNotEmpty) ...[
          const SizedBox(height: 14),
          Text(
            l.wbApproveFailed(failed.length),
            style: TextStyle(fontSize: 13, fontWeight: FontWeight.w600, color: c.inkOrange),
          ),
          const SizedBox(height: 8),
          FailedChecks(failed, onLog: widget.onLog, onSendBack: widget.onSendBack),
          const SizedBox(height: 12),
          Row(
            children: [
              CcTag(l.mTkFocusTag, tone: CcTagTone.orange),
              const SizedBox(width: 8),
              Expanded(
                child: Text(l.mTkFocusText(failed.length), style: TextStyle(fontSize: 13, color: c.text2)),
              ),
            ],
          ),
          const SizedBox(height: 8),
          CcCheckbox(
            value: _ack,
            onChanged: (v) => setState(() => _ack = v),
            label: l.wbApproveAck(failed.length),
            strong: true,
          ),
        ],
        if (widget.l2) ...[
          CcNotice(
            icon: CupertinoIcons.lock_fill,
            title: l.mTkL2Title(card.riskReasons.map((x) => riskReason(l, x)).nonNulls.join('、')),
            sub: l.mTkL2SubUnlock(ch.files),
            red: true,
          ),
          const SizedBox(height: 8),
          CcCheckbox(value: _ackL2, onChanged: (v) => setState(() => _ackL2 = v), label: l.mTkL2Ack(ch.files)),
        ],
        const SizedBox(height: 10),
        if ((_ack || failed.isEmpty) && (_ackL2 || !widget.l2))
          CcPrimaryButton(
            icon: CupertinoIcons.checkmark_alt,
            label: (toMain ? l.wbReviewApproveMain(ch.sha) : l.wbReviewApprove(ch.sha)).trim(),
            busy: _busy,
            onPressed: _approve,
          )
        else
          LockedButton(l.mTkAckLocked),
        if (_error != null) CcErrorText(_error!),
        const SizedBox(height: 10),
        Center(
          child: Text(
            widget.round.delivery?.diagnosis != null || d == null ? '' : afterApproveText(l, d),
            textAlign: TextAlign.center,
            style: TextStyle(fontSize: 12, color: c.text3),
          ),
        ),
      ],
    );
  }
}

/// 打回: the reason goes to the Bot as it is written; a kind can be picked under it.
/// 打回 the round in review; [words] start the reason and [picture] goes along (a screenshot it is about, from the
/// large preview: its evidence id and name).
Future<void> showRejectSheet(
  BuildContext context,
  String id,
  TicketRound round, {
  String? words,
  ({String id, String name})? picture,
}) => showCupertinoModalPopup<void>(
  context: context,
  builder: (_) => _RejectSheet(id: id, round: round, words: words, picture: picture),
);

class _RejectSheet extends ConsumerStatefulWidget {
  const _RejectSheet({required this.id, required this.round, this.words, this.picture});
  final String id;
  final TicketRound round;
  final String? words;
  final ({String id, String name})? picture;

  @override
  ConsumerState<_RejectSheet> createState() => _RejectSheetState();
}

class _RejectSheetState extends ConsumerState<_RejectSheet> {
  late final _text = TextEditingController(text: widget.words);
  late final _pics = (id: widget.id, use: 'reject');
  ReviewRequestRejectCategory? _cat;

  /// 「以后修…都这样」
  var _always = false;
  var _busy = false;
  String? _error;

  @override
  void initState() {
    super.initState();
    _text.addListener(() => setState(() {}));
    if (widget.picture case final p?) {
      Future.microtask(() => ref.read(attachmentsProvider(_pics).notifier).preset(p.id, p.name));
    }
  }

  @override
  void dispose() {
    _text.dispose();
    super.dispose();
  }

  Future<void> _send() async {
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      final at = ref.read(attachedProvider(widget.id));
      await ref
          .read(ticketProvider(widget.id).notifier)
          .review(
            approve: false,
            comment: _text.text.trim(),
            category: _cat,
            location: at?.wire,
            attachmentIds: ref.read(attachmentsProvider(_pics)).ids,
          );
      ref.read(attachedProvider(widget.id).notifier).set(null);
      ref.read(attachmentsProvider(_pics).notifier).clear();
      if (!mounted) return;
      if (_always) rememberAlways(ref, L.of(context), ticketId: widget.id, text: _text.text);
      Navigator.of(context).pop();
    } on ApiFailure catch (f) {
      if (mounted) setState(() => _error = f.offline ? L.of(context).mLoginServerDown : f.message);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    // opened from a card, nothing else holds the ticket
    ref.watch(ticketProvider(widget.id));
    final sha = changeOf(widget.round.delivery!).sha;
    final at = ref.watch(attachedProvider(widget.id));
    final uploading = ref.watch(attachmentsProvider(_pics).select((a) => a.uploading > 0));
    final ready = _text.text.trim().isNotEmpty && !_busy && !uploading;
    final cats = [
      (ReviewRequestRejectCategory.stillBroken, l.wbRejectCatStillBroken),
      (ReviewRequestRejectCategory.insufficientVerification, l.wbRejectCatInsufficientVerification),
      (ReviewRequestRejectCategory.approachRejected, l.wbRejectCatApproachRejected),
    ];
    return CcSheet(
      children: [
        _SheetHead(
          title: l.wbRejectTitle(widget.round.roundNo),
          sub: [if (sha.isNotEmpty) '${l.wbReviewTarget} $sha', l.wbRejectToBot].join(' · '),
        ),
        const SizedBox(height: 16),
        Text(
          l.wbRejectReason,
          style: TextStyle(fontSize: 13, fontWeight: FontWeight.w600, color: c.text2),
        ),
        const SizedBox(height: 8),
        CupertinoTextField(
          controller: _text,
          autofocus: true,
          minLines: 3,
          maxLines: 6,
          placeholder: l.wbRejectPlaceholder,
          padding: const EdgeInsets.all(14),
          style: TextStyle(fontSize: 16, color: c.text, height: 1.5),
          placeholderStyle: TextStyle(fontSize: 16, color: c.text3, height: 1.5),
          decoration: BoxDecoration(
            color: c.glass2,
            borderRadius: BorderRadius.circular(CcSize.rXl),
            border: Border.all(color: c.focusRing, width: 1.5),
          ),
        ),
        const SizedBox(height: 10),
        Wrap(
          spacing: 8,
          runSpacing: 8,
          children: [
            for (final (v, t) in cats)
              CcChip(label: t, on: _cat == v, onTap: () => setState(() => _cat = _cat == v ? null : v)),
          ],
        ),
        if (at != null) ...[
          const SizedBox(height: 16),
          Text(
            l.mTkAttached,
            style: TextStyle(fontSize: 13, fontWeight: FontWeight.w600, color: c.text2),
          ),
          const SizedBox(height: 8),
          AttachedChip(at, onRemove: () => ref.read(attachedProvider(widget.id).notifier).set(null)),
        ],
        const SizedBox(height: 16),
        Text(
          l.mAttTitle(attachmentsPerMessage),
          style: TextStyle(fontSize: 13, fontWeight: FontWeight.w600, color: c.text2),
        ),
        const SizedBox(height: 8),
        AttachmentStrip(of: _pics),
        AlwaysRow(ticketId: widget.id, on: _always, text: _text.text, onChanged: (v) => setState(() => _always = v)),
        const SizedBox(height: 18),
        GestureDetector(
          onTap: ready ? _send : null,
          child: AnimatedOpacity(
            duration: CcDur.fast,
            opacity: ready || _busy ? 1 : .5,
            child: Container(
              height: CcSize.mBtnH,
              decoration: BoxDecoration(color: c.btnDangerBg, borderRadius: BorderRadius.circular(16)),
              child: _busy
                  ? const CupertinoActivityIndicator(color: Color(0xFFFFFFFF))
                  : Row(
                      mainAxisAlignment: MainAxisAlignment.center,
                      children: [
                        const Icon(CupertinoIcons.arrow_uturn_left, size: 17, color: Color(0xFFFFFFFF)),
                        const SizedBox(width: 7),
                        Text(
                          l.wbRejectSubmit,
                          style: const TextStyle(color: Color(0xFFFFFFFF), fontSize: 16, fontWeight: FontWeight.w600),
                        ),
                      ],
                    ),
            ),
          ),
        ),
        if (_error != null) CcErrorText(_error!),
        const SizedBox(height: 10),
        Center(
          child: Text(
            at == null ? l.mTkRejectNote : l.mTkRejectNoteLocation,
            style: TextStyle(fontSize: 12, color: c.text3),
          ),
        ),
      ],
    );
  }
}

/// The code line a send-back takes along: 「[M] GroupPicker.tsx:49  ×」.
class AttachedChip extends StatelessWidget {
  const AttachedChip(this.at, {super.key, required this.onRemove});
  final CodeLocation at;
  final VoidCallback onRemove;

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    return Container(
      padding: const EdgeInsets.fromLTRB(11, 9, 4, 9),
      decoration: BoxDecoration(
        color: c.fill,
        borderRadius: BorderRadius.circular(CcSize.rXl),
        border: Border.all(color: c.stroke),
      ),
      child: Row(
        children: [
          FileBadge(at.status),
          const SizedBox(width: 8),
          Expanded(
            child: Text(
              at.short,
              maxLines: 1,
              overflow: TextOverflow.ellipsis,
              style: TextStyle(fontFamily: 'Menlo', fontSize: 13, fontWeight: FontWeight.w600, color: c.text),
            ),
          ),
          CupertinoButton(
            padding: EdgeInsets.zero,
            minimumSize: const Size(36, 36),
            onPressed: onRemove,
            child: Semantics(
              label: l.mTkDetach,
              child: Icon(CupertinoIcons.xmark, size: 15, color: c.text3),
            ),
          ),
        ],
      ),
    );
  }
}

/// `.tag`: a file's A / M / D in its colour.
class FileBadge extends StatelessWidget {
  const FileBadge(this.status, {super.key});
  final DiffFileStatus status;

  @override
  Widget build(BuildContext context) {
    final c = context.cc;
    final (ink, bg) = switch (status) {
      DiffFileStatus.a => (c.inkGreen, c.green),
      DiffFileStatus.d => (c.inkRed, c.red),
      _ => (c.inkOrange, c.orange),
    };
    return Container(
      width: 22,
      height: 22,
      alignment: Alignment.center,
      decoration: BoxDecoration(color: tint(bg, .16), borderRadius: BorderRadius.circular(6)),
      child: Text(
        status.json ?? 'M',
        style: TextStyle(fontSize: 12, fontWeight: FontWeight.w700, color: ink),
      ),
    );
  }
}
