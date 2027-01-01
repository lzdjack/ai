// The review dock at the bottom of a ticket (定稿图 `移动端`, `移动端-审核与排队` screens 1–2, `移动端-代码与审核`
// screens 1–3): 打回 and 审核通过 over 本单 AI, with their sheets. Shared by the conversation and the change page.
// An L2 change is approved on a computer, or on the phone once every file is marked seen when the project allows it
// (01 §16.4 item 2); the server holds to both.

import 'package:cupertino_ui/cupertino_ui.dart' hide Visibility;
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../api/export.dart';
import '../core/composer.dart';
import '../core/ai_colleague.dart';
import '../core/attachments.dart';
import '../core/change.dart';
import '../core/outbox.dart';
import '../core/push.dart' show newUuid;
import '../core/session.dart';
import '../core/theme.dart';
import '../core/ticket.dart';
import '../gen/tokens.dart';
import '../l10n/app_localizations.dart';
import '../ui/page_parts.dart';
import '../ui/widgets.dart';
import 'ai_colleague_parts.dart' show refLabel;
import 'always.dart';
import 'attachment_parts.dart';
import 'outbox_parts.dart';

/// 打回 / 审核通过 for the round in review, and 本单 AI under them.
class ReviewDock extends ConsumerStatefulWidget {
  const ReviewDock({super.key, required this.id, required this.onLog, this.onSent, this.talk = true});
  final String id;

  /// 本单 AI under the buttons; without it only what the review needs
  final bool talk;

  /// 日志 of the round in review
  final VoidCallback onLog;

  /// 本单 AI took a question or an answer: a page without the conversation goes back to it, where the answer shows
  final VoidCallback? onSent;

  @override
  ConsumerState<ReviewDock> createState() => _ReviewDockState();
}

class _ReviewDockState extends ConsumerState<ReviewDock> {
  var _busy = false;
  String? _error;

  Future<void> _approve(TicketRound r, {required bool l2}) async {
    if (!l2 && r.delivery!.checks.every((x) => x.ok)) {
      setState(() {
        _busy = true;
        _error = null;
      });
      try {
        await ref.read(ticketProvider(widget.id).notifier).review(approve: true);
      } on ApiFailure catch (f) {
        if (mounted) {
          final l = L.of(context);
          final msg = f.offline ? l.mLoginServerDown : f.message;
          setState(() => _error = l.ticketActionReviewFailed(msg));
        }
        await ref.read(ticketProvider(widget.id).notifier).reload();
      } finally {
        if (mounted) setState(() => _busy = false);
      }
      return;
    }
    await showCupertinoModalPopup<void>(
      context: context,
      builder: (sheet) => _ApproveSheet(
        id: widget.id,
        round: r,
        l2: l2,
        onLog: () {
          Navigator.of(sheet).pop();
          widget.onLog();
        },
        onSendBack: () {
          Navigator.of(sheet).pop();
          final l = L.of(context);
          showRejectSheet(context, widget.id, r, words: failedChecksDraft(l, r.delivery!.failedChecks ?? const []));
        },
      ),
    );
  }

  /// 按改的再做一遍: everything changed of 替你定的 goes back as one opinion, one new round
  Future<void> _redo(String comment) async {
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      await ref.read(ticketProvider(widget.id).notifier).review(approve: false, comment: comment);
    } on ApiFailure catch (f) {
      if (mounted) {
        final l = L.of(context);
        setState(() => _error = l.ticketActionReviewFailed(f.offline ? l.mLoginServerDown : f.message));
      }
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    // what the send-back takes along lives as long as the ticket is open
    ref.watch(attachedProvider(widget.id));
    final d = ref.watch(ticketProvider(widget.id)).value;
    final r = d == null ? null : reviewable(d);
    final changes = ref.watch(resultChangesProvider(widget.id));
    final noCode = r?.delivery?.diagnosis != null;
    final pass = noCode
        ? l.wbDiagnosisClose
        : d?.afterApprove?.goes == AfterApproveGoes.main
        ? l.wbResultApproveMain
        : l.wbResultApprove;
    final l2 = r?.delivery?.riskLevel == RiskLevel.l2;
    final unlock = l2 && d!.mobileL2Approve;
    // without network a review would land on a ticket that may have moved on: both wait (定稿图 `移动端-离线` screen 2)
    final online = ref.watch(onlineProvider);
    // without a round waiting for review only 本单 AI is left
    final Widget approve = r == null
        ? const SizedBox.shrink()
        : !online
        ? _LockedButton(l.mOfflineReviewLocked, icon: CupertinoIcons.wifi_slash)
        : changes.isNotEmpty
        ? CcPrimaryButton(
            label: l.wbResultRedo,
            busy: _busy,
            onPressed: () => _redo(redoText(l, r.delivery!.decisions, changes)),
          )
        : !l2
        ? CcPrimaryButton(
            icon: CupertinoIcons.checkmark_alt,
            label: pass,
            busy: _busy,
            onPressed: () => _approve(r, l2: false),
          )
        : !unlock
        ? _LockedButton(l.mTkL2Locked)
        : CcPrimaryButton(
            icon: CupertinoIcons.checkmark_alt,
            label: pass,
            busy: _busy,
            onPressed: () => _approve(r, l2: true),
          );
    // with the keyboard up only 本单 AI stays, over the keyboard (01 §16.4)
    final typing = MediaQuery.viewInsetsOf(context).bottom > 0;
    if (typing && !widget.talk) return const SizedBox.shrink();
    // under the result only (定稿图 screen 2); elsewhere the buttons keep to themselves
    final after = r == null || noCode || widget.talk
        ? null
        : changes.isNotEmpty
        ? l.wbResultAfterRedo(changes.length)
        : afterApproveText(l, d!);
    return Padding(
      padding: EdgeInsets.fromLTRB(10, 0, 10, typing ? 8 : 22),
      child: CcGlass(
        blur: true,
        shadow: true,
        radius: CcSize.mBarR,
        padding: const EdgeInsets.all(10),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            if (r != null && !typing) ...[
              if (after != null)
                Padding(
                  padding: const EdgeInsets.only(bottom: 8),
                  child: Text(
                    after,
                    textAlign: TextAlign.center,
                    style: TextStyle(fontSize: 12, color: c.text2, height: 1.5),
                  ),
                ),
              Row(
                children: [
                  Expanded(
                    flex: 5,
                    child: online
                        ? TintButton(
                            icon: CupertinoIcons.arrow_uturn_left,
                            label: noCode ? l.wbDiagnosisRecheck : l.wbResultReject,
                            onTap: _busy ? null : () => showRejectSheet(context, widget.id, r),
                          )
                        : _LockedButton(l.mTkReject, icon: CupertinoIcons.arrow_uturn_left),
                  ),
                  const SizedBox(width: 10),
                  Expanded(flex: 9, child: approve),
                ],
              ),
              if (_error != null) ...[
                const SizedBox(height: 8),
                CcToast(
                  icon: CupertinoIcons.exclamationmark_circle_fill,
                  iconColor: c.inkRed,
                  text: _error!,
                  danger: true,
                ),
              ],
              if (widget.talk) const SizedBox(height: 10),
            ],
            if (widget.talk) _AiComposer(id: widget.id, onSent: widget.onSent),
          ],
        ),
      ),
    );
  }
}

/// How much room the dock takes over the page's content.
double reviewDockRoom(TicketDetail? d, {bool talk = true}) {
  final r = d == null ? null : reviewable(d);
  return !talk
      ? 144
      : r == null
      ? 110
      : 172;
}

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

/// The 「…」 menu of a ticket: what can be done with it beyond the dock.
Future<void> showTicketMenu(
  BuildContext context,
  WidgetRef ref,
  String id, {
  List<(String, VoidCallback)> more = const [],

  /// a line under what there is to choose
  String? note,
}) async {
  final l = L.of(context);
  final pick = await showCupertinoModalPopup<int>(
    context: context,
    builder: (context) => CupertinoActionSheet(
      message: note == null ? null : Text(note),
      actions: [
        for (final (i, x) in more.indexed)
          CupertinoActionSheetAction(onPressed: () => Navigator.of(context).pop(i + 1), child: Text(x.$1)),
        CupertinoActionSheetAction(onPressed: () => Navigator.of(context).pop(0), child: Text(l.mTkSendToPc)),
      ],
      cancelButton: CupertinoActionSheetAction(onPressed: () => Navigator.of(context).pop(), child: Text(l.mkCancel)),
    ),
  );
  if (pick == null || !context.mounted) return;
  if (pick > 0) return more[pick - 1].$2();
  await sendToPc(context, ref, id);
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
class _LockedButton extends StatelessWidget {
  const _LockedButton(this.label, {this.icon = CupertinoIcons.lock});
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

/// `.cbar`: 本单 AI at the bottom. It answers the Bot's open question when the caller fixes the ticket, and asks
/// the ticket's AI otherwise (the computer's composer, ticket-view.tsx).
class _AiComposer extends ConsumerStatefulWidget {
  const _AiComposer({required this.id, this.onSent});
  final String id;
  final VoidCallback? onSent;

  @override
  ConsumerState<_AiComposer> createState() => _AiComposerState();
}

class _AiComposerState extends ConsumerState<_AiComposer> {
  final _text = TextEditingController();
  final _focus = FocusNode();
  var _sending = false;

  /// the AI changed the ticket while this was being written
  var _touched = false;

  @override
  void initState() {
    super.initState();
    _text.addListener(() => setState(() => _touched = _touched && _text.text.trim().isNotEmpty));
  }

  @override
  void dispose() {
    _text.dispose();
    _focus.dispose();
    super.dispose();
  }

  /// Without network the words wait under the conversation and go out once there is one (core/outbox.dart).
  Future<void> _queue(String v, String id, List<AiRef> refs) async {
    final refused = await ref.read(outboxProvider.notifier).put(widget.id, v, id: id, refs: refs);
    if (!mounted) return;
    if (refused != null) return showFailure(context, ApiFailure('outbox.refused', keepRefusal(L.of(context), refused)));
    _sent();
  }

  void _sent() {
    _text.clear();
    _focus.unfocus();
    ref.read(composerRefProvider(widget.id).notifier).put(null);
  }

  Future<void> _send() async {
    final v = _text.text.trim();
    if (v.isEmpty || _sending) return;
    final id = newUuid();
    final refs = [?ref.read(composerRefProvider(widget.id))];
    if (!ref.read(onlineProvider)) return _queue(v, id, refs);
    setState(() => _sending = true);
    try {
      final d = ref.read(ticketProvider(widget.id)).value;
      if (d != null && haltedOf(d)?.session != null) {
        // the task that stopped listens: this is its answer
        await ref.read(ticketProvider(widget.id).notifier).answerHalted(v);
      } else {
        // the caller's work-item topic (06 §16.9), the same conversation as on the AI 同事 page
        await ref.read(workItemTopicProvider(widget.id).notifier).ask(v, refs: refs, as: id);
      }
      _sent();
      widget.onSent?.call();
    } on ApiFailure catch (f) {
      // the network went as it was sent: it waits like the rest
      if (f.offline) {
        await _queue(v, id, refs);
        return;
      }
      if (mounted) await showFailure(context, f);
    } finally {
      if (mounted) setState(() => _sending = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    // words put in from the page: 「我来人工复现」, 「发给 Bot」; only the input of the page on top takes them (the
    // ticket's own stays as it was under the change page)
    ref.listen(composerDraftProvider(widget.id), (_, v) {
      if (v == null || !(ModalRoute.of(context)?.isCurrent ?? true)) return;
      _text.value = TextEditingValue(
        text: v,
        selection: TextSelection.collapsed(offset: v.length),
      );
      _focus.requestFocus();
      ref.read(composerDraftProvider(widget.id).notifier).taken();
    });
    final at = ref.watch(composerRefProvider(widget.id));
    ref.listen(composerRefProvider(widget.id), (_, x) {
      if (x != null && (ModalRoute.of(context)?.isCurrent ?? true)) _focus.requestFocus();
    });
    ref.listen(aiEditsProvider(widget.id), (_, _) {
      if (_text.text.trim().isNotEmpty) setState(() => _touched = true);
    });
    final d = ref.watch(ticketProvider(widget.id)).value;
    final placeholder = d == null ? null : composerPlaceholder(d, l);
    final online = ref.watch(onlineProvider);
    final blocked = _sending || placeholder == null;
    final canSend = !blocked && _text.text.trim().isNotEmpty;
    return Container(
      constraints: const BoxConstraints(minHeight: CcSize.mTouch),
      padding: const EdgeInsets.only(left: 6, right: 4, top: 4, bottom: 4),
      decoration: BoxDecoration(
        color: c.glass2,
        borderRadius: BorderRadius.circular(14),
        border: Border.all(color: c.stroke),
      ),
      child: Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          if (_touched)
            Padding(
              padding: const EdgeInsets.fromLTRB(8, 4, 8, 6),
              child: Row(
                children: [
                  Icon(CupertinoIcons.sparkles, size: 12, color: c.text3),
                  const SizedBox(width: 6),
                  Expanded(
                    child: Text(l.wbAiTouched, style: TextStyle(fontSize: 12, color: c.text3)),
                  ),
                ],
              ),
            ),
          if (at != null)
            Row(
              children: [
                const SizedBox(width: 4),
                Icon(CupertinoIcons.square_stack_3d_up, size: 13, color: c.inkBlue),
                const SizedBox(width: 6),
                Expanded(
                  child: Text(
                    refLabel(at, l),
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: TextStyle(fontSize: 13, color: c.text2),
                  ),
                ),
                Semantics(
                  button: true,
                  label: l.uisTakeOff(at.title ?? ''),
                  child: GestureDetector(
                    behavior: HitTestBehavior.opaque,
                    onTap: () => ref.read(composerRefProvider(widget.id).notifier).put(null),
                    child: SizedBox.square(
                      dimension: CcSize.mTouch,
                      child: Icon(CupertinoIcons.xmark, size: 13, color: c.text3),
                    ),
                  ),
                ),
              ],
            ),
          Row(
            crossAxisAlignment: CrossAxisAlignment.end,
            children: [
              Container(
                height: 32,
                margin: const EdgeInsets.only(bottom: 2),
                padding: const EdgeInsets.symmetric(horizontal: 8),
                decoration: BoxDecoration(color: c.fill, borderRadius: BorderRadius.circular(10)),
                child: Row(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    Container(
                      width: 20,
                      height: 20,
                      decoration: BoxDecoration(color: c.purple, borderRadius: BorderRadius.circular(6)),
                      child: const Icon(CupertinoIcons.sparkles, size: 12, color: Color(0xFFFFFFFF)),
                    ),
                    const SizedBox(width: 6),
                    Text(
                      l.mTkAi,
                      style: TextStyle(fontSize: 14, fontWeight: FontWeight.w700, color: c.text),
                    ),
                  ],
                ),
              ),
              const SizedBox(width: 6),
              Expanded(
                child: CupertinoTextField(
                  controller: _text,
                  focusNode: _focus,
                  placeholder: !online ? l.mOfflinePlaceholder : (placeholder ?? l.mTkAiPlaceholder),
                  placeholderStyle: TextStyle(fontSize: 15, color: c.text3, overflow: TextOverflow.ellipsis),
                  style: TextStyle(fontSize: 15, color: c.text),
                  decoration: null,
                  padding: const EdgeInsets.symmetric(horizontal: 4, vertical: 9),
                  minLines: 1,
                  // the placeholder keeps to one line (it takes as many as the field may)
                  maxLines: _text.text.isEmpty ? 1 : 4,
                  maxLength: 2000,
                  textInputAction: TextInputAction.send,
                  onSubmitted: (_) => _send(),
                ),
              ),
              const SizedBox(width: 6),
              Semantics(
                button: true,
                label: l.wbAiSend,
                child: GestureDetector(
                  behavior: HitTestBehavior.opaque,
                  onTap: canSend ? _send : null,
                  child: Container(
                    width: 36,
                    height: 36,
                    decoration: BoxDecoration(
                      color: canSend ? c.btnPriBg : tint(c.btnPriBg, .45),
                      borderRadius: BorderRadius.circular(12),
                    ),
                    child: _sending
                        ? const CupertinoActivityIndicator(color: Color(0xFFFFFFFF), radius: 8)
                        : const Icon(CupertinoIcons.arrow_up, size: 18, color: Color(0xFFFFFFFF)),
                  ),
                ),
              ),
            ],
          ),
        ],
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
          _LockedButton(l.mTkAckLocked),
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
