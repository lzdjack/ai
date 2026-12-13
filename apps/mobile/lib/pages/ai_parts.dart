// What 本单 AI says (定稿图 `移动端-代码与审核`, the computer's 「Bot 提问与本单 AI」 notes in 01 §10): beside a
// purple ✦, with the sources it relied on. At the end of the ticket's conversation it is the caller's work-item topic
// (06 §16.9); the change page's questions about some lines still go to the ticket's own AI until AC3e.
import 'dart:async';

import 'package:cupertino_ui/cupertino_ui.dart' hide Visibility;

import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../api/export.dart';
import '../core/ai.dart';
import '../core/ai_colleague.dart';
import '../core/session.dart';
import '../core/theme.dart';
import '../core/ticket.dart';
import '../gen/tokens.dart';
import '../l10n/app_localizations.dart';

/// The purple ✦ of 本单 AI.
class AiMark extends StatelessWidget {
  const AiMark({super.key, this.size = 28});
  final double size;

  @override
  Widget build(BuildContext context) {
    final c = context.cc;
    return Container(
      width: size,
      height: size,
      decoration: BoxDecoration(color: c.purple, borderRadius: BorderRadius.circular(size * .3)),
      child: Icon(CupertinoIcons.sparkles, size: size * .55, color: const Color(0xFFFFFFFF)),
    );
  }
}

/// An answer's text as it stands: on its way, failed with why, or what it said.
class AiAnswerText extends StatelessWidget {
  const AiAnswerText(this.m, {super.key, this.maxLines, this.thinking});
  final AssistantMessage m;
  final int? maxLines;

  /// what to say while it is on its way (default: looking at the ticket)
  final String? thinking;

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    if (m.status == AssistantMessageStatus.pending) {
      return Row(
        children: [
          const CupertinoActivityIndicator(radius: 7),
          const SizedBox(width: 8),
          Expanded(
            child: Text(thinking ?? l.wbAiThinking, style: TextStyle(fontSize: 14, color: c.text3)),
          ),
        ],
      );
    }
    final failed = m.status == AssistantMessageStatus.failed;
    return Text(
      failed ? aiError(l, m.error) : messageText(m),
      maxLines: maxLines,
      overflow: maxLines == null ? null : TextOverflow.ellipsis,
      style: TextStyle(fontSize: 14.5, color: failed ? c.inkRed : c.text, height: 1.55),
    );
  }
}

/// 「依据：」 and a link for each source; [onTap] opens it (null: the phone has no place for it yet).
class AiSources extends StatelessWidget {
  const AiSources(this.items, {super.key, required this.onTap});
  final List<Citation> items;
  final ValueChanged<Citation> onTap;

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    return Wrap(
      spacing: 8,
      runSpacing: 4,
      crossAxisAlignment: WrapCrossAlignment.center,
      children: [
        Text(l.wbAiSources, style: TextStyle(fontSize: 12.5, color: c.text3)),
        for (final s in items)
          GestureDetector(
            behavior: HitTestBehavior.opaque,
            onTap: () => onTap(s),
            child: Padding(
              padding: const EdgeInsets.symmetric(vertical: 4),
              child: Text(
                s.label,
                style: TextStyle(fontFamily: 'Menlo', fontSize: 12.5, color: c.inkBlue),
              ),
            ),
          ),
      ],
    );
  }
}

/// One answer in the caller's work-item topic at the end of the ticket's conversation (06 §16.9; ticket-map.ts
/// topicFlow): what it said, on its way, or why it stopped.
class TopicAnswerBubble extends StatelessWidget {
  const TopicAnswerBubble(this.a, {super.key});
  final TopicAnswer a;

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    final pending = a.state == TopicAnswerState.pending;
    return Padding(
      padding: const EdgeInsets.only(bottom: 10),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          const AiMark(),
          const SizedBox(width: 8),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Container(
                  width: double.infinity,
                  padding: const EdgeInsets.fromLTRB(14, 11, 14, 12),
                  decoration: BoxDecoration(
                    color: c.glass2,
                    borderRadius: const BorderRadius.only(
                      topLeft: Radius.circular(6),
                      topRight: Radius.circular(18),
                      bottomLeft: Radius.circular(18),
                      bottomRight: Radius.circular(18),
                    ),
                    border: Border.all(color: c.stroke),
                  ),
                  child: pending && a.text.isEmpty
                      ? Row(
                          children: [
                            const CupertinoActivityIndicator(radius: 7),
                            const SizedBox(width: 8),
                            Expanded(
                              child: Text(l.wbAiThinking, style: TextStyle(fontSize: 14, color: c.text3)),
                            ),
                          ],
                        )
                      : Text(
                          a.text,
                          style: TextStyle(
                            fontSize: 14.5,
                            color: a.state == TopicAnswerState.failed ? c.inkRed : c.text,
                            height: 1.55,
                          ),
                        ),
                ),
                if (a.at.isNotEmpty) ...[
                  const SizedBox(height: 4),
                  Text(l.wbAiAnsweredNote(a.at), style: TextStyle(fontSize: 11.5, color: c.text3)),
                ],
              ],
            ),
          ),
        ],
      ),
    );
  }
}

/// 「让 Bot 改做别的」: what the Bot would be told and how it reaches it, to confirm or cancel; afterwards what
/// became of it.
class BotCard extends ConsumerStatefulWidget {
  const BotCard({super.key, required this.id, required this.a});
  final String id;
  final AssistantActionView a;

  @override
  ConsumerState<BotCard> createState() => _BotCardState();
}

class _BotCardState extends ConsumerState<BotCard> {
  ResolveAssistantActionRequestDecision? _busy;
  String? _error;
  Timer? _expire;

  @override
  void initState() {
    super.initState();
    _arm();
  }

  @override
  void didUpdateWidget(BotCard old) {
    super.didUpdateWidget(old);
    if (old.a.expiresAt != widget.a.expiresAt || old.a.token != widget.a.token) _arm();
  }

  /// its time runs out while it is on screen: read it again then
  void _arm() {
    _expire?.cancel();
    if (widget.a.token == null) return;
    final left = DateTime.parse(widget.a.expiresAt).difference(DateTime.now());
    _expire = Timer(
      left < const Duration(seconds: 1) ? const Duration(seconds: 1) : left + const Duration(milliseconds: 500),
      () => ref.read(ticketAiProvider(widget.id).notifier).reload(),
    );
  }

  @override
  void dispose() {
    _expire?.cancel();
    super.dispose();
  }

  Future<void> _run(ResolveAssistantActionRequestDecision d) async {
    setState(() {
      _busy = d;
      _error = null;
    });
    try {
      await ref.read(ticketAiProvider(widget.id).notifier).resolve(widget.a, d);
    } on ApiFailure catch (f) {
      if (mounted) setState(() => _error = f.offline ? L.of(context).mLoginServerDown : f.message);
    } finally {
      if (mounted) setState(() => _busy = null);
    }
  }

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    final a = widget.a;
    final live = a.token != null;
    final included = a.items.where((i) => i.included).toList();
    final how = included.firstOrNull?.how;
    final reject = how == BotInstructWay.reject;
    final changed = a.items.any((i) => i.error == 'assistant_action.changed');
    final failed = included
        .where((i) => i.result == AssistantActionItemResult.failed || i.result == AssistantActionItemResult.skipped)
        .firstOrNull;
    final retry = a.status == AssistantActionViewStatus.partialFailed;
    final foot = live
        ? null
        : a.status == AssistantActionViewStatus.executed
        ? switch (how) {
            BotInstructWay.reject => l.astCardBotExecutedReject,
            BotInstructWay.retry => l.astCardBotExecutedRetry,
            _ => l.astCardBotExecutedSupplement,
          }
        : a.status == AssistantActionViewStatus.cancelled
        ? l.astCardBotCancelled
        : changed
        ? l.astCardBotChanged
        : l.astCardBotExpired;
    final (statusText, tone) = switch (a.status) {
      AssistantActionViewStatus.pending => (l.astCardStatusPending, c.inkOrange),
      AssistantActionViewStatus.executed => (l.astCardStatusExecuted, c.inkGreen),
      AssistantActionViewStatus.partialFailed => (l.astCardStatusPartialFailed, c.inkRed),
      AssistantActionViewStatus.expired => (l.astCardStatusExpired, c.text3),
      _ => (l.astCardStatusCancelled, c.text3),
    };
    Widget banner(String text, Color color) => Container(
      margin: const EdgeInsets.only(top: 10),
      padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 8),
      decoration: BoxDecoration(color: tint(color, .1), borderRadius: BorderRadius.circular(10)),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Icon(CupertinoIcons.exclamationmark_triangle_fill, size: 14, color: color),
          const SizedBox(width: 6),
          Expanded(
            child: Text(text, style: TextStyle(fontSize: 12.5, color: color, height: 1.45)),
          ),
        ],
      ),
    );
    return Container(
      padding: const EdgeInsets.all(14),
      decoration: BoxDecoration(
        color: c.glass2,
        borderRadius: BorderRadius.circular(CcSize.rXl),
        border: Border.all(color: c.stroke),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              Container(
                width: 26,
                height: 26,
                decoration: BoxDecoration(
                  color: reject ? c.btnDangerBg : c.btnPriBg,
                  borderRadius: BorderRadius.circular(8),
                ),
                child: Icon(
                  reject ? CupertinoIcons.arrow_uturn_left : CupertinoIcons.paperplane_fill,
                  size: 14,
                  color: const Color(0xFFFFFFFF),
                ),
              ),
              const SizedBox(width: 8),
              Expanded(
                child: Text(
                  l.astCardBotTitle,
                  style: TextStyle(fontSize: 15, fontWeight: FontWeight.w700, color: c.text),
                ),
              ),
              Text(
                statusText,
                style: TextStyle(fontSize: 12, fontWeight: FontWeight.w600, color: tone),
              ),
            ],
          ),
          if (a.comment != null && a.comment!.isNotEmpty) ...[
            const SizedBox(height: 10),
            Container(
              width: double.infinity,
              padding: const EdgeInsets.all(10),
              decoration: BoxDecoration(color: c.fill, borderRadius: BorderRadius.circular(10)),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(l.astCardBotComment, style: TextStyle(fontSize: 11.5, color: c.text3)),
                  const SizedBox(height: 3),
                  Text(a.comment!, style: TextStyle(fontSize: 14, color: c.text, height: 1.45)),
                ],
              ),
            ),
          ],
          if (live && how != null) ...[
            const SizedBox(height: 10),
            Text(switch (how) {
              BotInstructWay.reject => l.astCardBotWayReject,
              BotInstructWay.retry => l.astCardBotWayRetry,
              _ => l.astCardBotWaySupplement,
            }, style: TextStyle(fontSize: 13, color: c.text2, height: 1.5)),
          ],
          if (live && failed != null) banner(cardItemError(l, failed.error), c.inkRed),
          if (live && a.drifted) banner(l.astCardBotDrifted, c.inkOrange),
          if (live && _error != null) banner(_error!, c.inkRed),
          if (live) ...[
            const SizedBox(height: 12),
            Row(
              children: [
                _CardButton(
                  label: _busy == ResolveAssistantActionRequestDecision.confirm
                      ? l.astCardRunning
                      : retry
                      ? l.astCardBotAgain
                      : switch (how) {
                          BotInstructWay.reject => l.astCardBotConfirmReject,
                          BotInstructWay.retry => l.astCardBotConfirmRetry,
                          _ => l.astCardBotConfirmSupplement,
                        },
                  color: reject ? c.btnDangerBg : c.btnPriBg,
                  onTap: _busy != null || a.drifted ? null : () => _run(ResolveAssistantActionRequestDecision.confirm),
                ),
                const SizedBox(width: 8),
                _CardButton(
                  label: l.astCardCancel,
                  onTap: _busy != null ? null : () => _run(ResolveAssistantActionRequestDecision.cancel),
                ),
                const Spacer(),
                Text(l.astCardValid(shortTimeOf(a.expiresAt, l)), style: TextStyle(fontSize: 11.5, color: c.text3)),
              ],
            ),
          ] else if (foot != null) ...[
            const SizedBox(height: 10),
            Text(foot, style: TextStyle(fontSize: 12.5, color: c.text3)),
          ],
        ],
      ),
    );
  }
}

class _CardButton extends StatelessWidget {
  const _CardButton({required this.label, this.color, this.onTap});
  final String label;

  /// a filled button; null: the plain one
  final Color? color;
  final VoidCallback? onTap;

  @override
  Widget build(BuildContext context) {
    final c = context.cc;
    return GestureDetector(
      behavior: HitTestBehavior.opaque,
      onTap: onTap,
      child: Opacity(
        opacity: onTap == null ? .5 : 1,
        child: Container(
          height: 36,
          padding: const EdgeInsets.symmetric(horizontal: 14),
          alignment: Alignment.center,
          decoration: BoxDecoration(color: color ?? c.fill, borderRadius: BorderRadius.circular(10)),
          child: Text(
            label,
            style: TextStyle(
              fontSize: 13.5,
              fontWeight: FontWeight.w600,
              color: color == null ? c.text : const Color(0xFFFFFFFF),
            ),
          ),
        ),
      ),
    );
  }
}

/// Where a source of an answer leads on the phone: the change opens on its file; the rest are not built yet.
void openSource(Citation s, {required void Function(String? file) onChange, required VoidCallback onUnbuilt}) {
  if (s.kind == CitationKind.diff || s.kind == CitationKind.delivery || s.kind == CitationKind.review) {
    onChange(s.kind == CitationKind.diff ? s.target : null);
  } else {
    onUnbuilt();
  }
}
