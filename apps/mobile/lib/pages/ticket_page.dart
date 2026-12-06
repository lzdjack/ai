// One ticket (定稿图 `移动端` screen 2, `移动端-审核与排队` screens 1–2, `移动端-代码与审核` screens 2–3): its header,
// the tabs (only 对话 is built on the phone so far), the conversation, and the dock with 打回 / 审核通过 and 本单 AI.
// An L2 change is approved on a computer (01 §16.4 item 2); the server holds to it too.
import 'package:cupertino_ui/cupertino_ui.dart' hide Visibility;
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../api/export.dart';
import '../core/session.dart';
import '../core/theme.dart';
import '../core/ticket.dart';
import '../gen/tokens.dart';
import '../l10n/app_localizations.dart';
import '../ui/page_parts.dart';
import '../ui/widgets.dart';

class TicketPage extends ConsumerStatefulWidget {
  const TicketPage({super.key, required this.id, required this.onUnbuilt});
  final String id;

  /// what is not built on the phone yet: the other tabs, 本单 AI, the 「…」 menu
  final VoidCallback onUnbuilt;

  @override
  ConsumerState<TicketPage> createState() => _TicketPageState();
}

class _TicketPageState extends ConsumerState<TicketPage> {
  var _busy = false;
  var _saveRule = false;

  TicketNotifier get _n => ref.read(ticketProvider(widget.id).notifier);

  Future<void> _run(Future<void> Function() action) async {
    setState(() => _busy = true);
    try {
      await action();
    } on ApiFailure catch (f) {
      if (mounted) await showFailure(context, f);
      // what the page shows may be out of date (someone else answered, the round moved on)
      await _n.reload();
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  void _approve(TicketRound r) {
    if (r.delivery!.checks.every((x) => x.ok)) {
      _run(() => _n.review(approve: true));
      return;
    }
    showCupertinoModalPopup<void>(
      context: context,
      builder: (_) => _ApproveSheet(id: widget.id, round: r),
    );
  }

  void _reject(TicketRound r) => showCupertinoModalPopup<void>(
    context: context,
    builder: (_) => _RejectSheet(id: widget.id, round: r),
  );

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    final async = ref.watch(ticketProvider(widget.id));
    final d = async.value;
    if (d == null) {
      return CcPushedPage(
        child: Column(
          children: [
            CcNavBar(back: l.wbListTitle, title: ''),
            Expanded(
              child: Center(
                child: async.hasError
                    ? Column(
                        mainAxisSize: MainAxisSize.min,
                        children: [
                          Text(l.mHomeLoadFailed, style: TextStyle(fontSize: 15, color: c.text2)),
                          CupertinoButton(onPressed: _n.reload, child: Text(l.mHomeRetry)),
                        ],
                      )
                    : const CupertinoActivityIndicator(),
              ),
            ),
          ],
        ),
      );
    }
    final r = reviewable(d);
    final l2 = r?.delivery?.riskLevel == RiskLevel.l2;
    final card = d.rounds.lastWhere((x) => x.delivery != null, orElse: () => d.rounds.first).delivery;
    final flow = flowOf(d, l, DateTime.now());
    return CcPushedPage(
      child: Stack(
        children: [
          Column(
            children: [
              CcNavBar(
                back: l.wbListTitle,
                title: d.no,
                trailing: CcNavButton(icon: CupertinoIcons.ellipsis, onTap: widget.onUnbuilt),
              ),
              _Header(d: d),
              Padding(
                padding: const EdgeInsets.fromLTRB(16, 12, 16, 0),
                child: CcSegmented<int>(
                  items: [
                    (0, Text(l.wbTabChat)),
                    (1, Text(l.mTkTabCode(card == null ? 0 : changeOf(card).files))),
                    (2, Text(l.mTkTabEvidence(card?.screenshots.length ?? 0))),
                    (3, Text(l.mTkTabLog)),
                    (4, Text(l.wbTabRelease)),
                  ],
                  value: 0,
                  onChanged: (v) => v == 0 ? null : widget.onUnbuilt(),
                ),
              ),
              Expanded(
                child: CustomScrollView(
                  physics: const AlwaysScrollableScrollPhysics(parent: BouncingScrollPhysics()),
                  slivers: [
                    CupertinoSliverRefreshControl(onRefresh: _n.reload),
                    SliverPadding(
                      padding: EdgeInsets.fromLTRB(16, 4, 16, r == null ? 110 : 172),
                      sliver: SliverList.list(
                        children: [
                          for (final x in flow)
                            switch (x) {
                              FlowDivider() => _Divider(x.text),
                              FlowUser() => _UserBubble(x),
                              FlowBot() => _BotRound(x),
                              FlowQueued() => _QueuedCard(x),
                              FlowQuestion() => _QuestionCard(
                                x,
                                busy: _busy,
                                saveRule: _saveRule,
                                onSaveRule: (v) => setState(() => _saveRule = v),
                                onAnswer: (text) => _run(() => _n.answer(x.q.id, text, saveRule: _saveRule)),
                                onUnbuilt: widget.onUnbuilt,
                              ),
                            },
                          if (l2)
                            CcNotice(
                              icon: CupertinoIcons.lock_fill,
                              // the rules it hit (01 §16.4 item 2)
                              title: l.mTkL2Title(
                                r!.delivery!.riskReasons.map((x) => riskReason(l, x)).nonNulls.join('、'),
                              ),
                              sub: l.mTkL2Sub,
                              red: true,
                            ),
                        ],
                      ),
                    ),
                  ],
                ),
              ),
            ],
          ),
          Positioned(
            left: 0,
            right: 0,
            bottom: 0,
            child: Padding(
              padding: const EdgeInsets.fromLTRB(10, 0, 10, 22),
              child: CcGlass(
                blur: true,
                shadow: true,
                radius: CcSize.mBarR,
                padding: const EdgeInsets.all(10),
                child: Column(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    if (r != null) ...[
                      Row(
                        children: [
                          Expanded(
                            flex: 2,
                            child: _TintButton(
                              icon: CupertinoIcons.arrow_uturn_left,
                              label: l.mTkReject,
                              onTap: _busy ? null : () => _reject(r),
                            ),
                          ),
                          const SizedBox(width: 10),
                          Expanded(
                            flex: 3,
                            child: l2
                                ? _LockedButton(l.mTkL2Locked)
                                : CcPrimaryButton(
                                    icon: CupertinoIcons.checkmark_alt,
                                    label: l.wbReviewApprove(changeOf(r.delivery!).sha).trim(),
                                    busy: _busy,
                                    onPressed: () => _approve(r),
                                  ),
                          ),
                        ],
                      ),
                      const SizedBox(height: 10),
                    ],
                    _AiBar(onTap: widget.onUnbuilt),
                  ],
                ),
              ),
            ),
          ),
        ],
      ),
    );
  }
}

/// The server's refusal in a dialog; 「连不上服务」 when there was no answer at all.
Future<void> showFailure(BuildContext context, ApiFailure f) {
  final l = L.of(context);
  return showCupertinoDialog<void>(
    context: context,
    barrierDismissible: true,
    builder: (context) => CupertinoAlertDialog(
      content: Text(f.offline ? l.mLoginServerDown : f.message),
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

/// `.thead`: where the ticket came from, its title, priority and status.
class _Header extends StatelessWidget {
  const _Header({required this.d});
  final TicketDetail d;

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    final s = statusOf(d, l);
    final src = d.source?.connectorId;
    final last = d.rounds.isEmpty ? null : d.rounds.last;
    final queuedNow = queued(d);
    return Padding(
      padding: const EdgeInsets.fromLTRB(16, 4, 16, 0),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Container(
            width: 48,
            height: 48,
            alignment: Alignment.center,
            decoration: BoxDecoration(
              gradient: LinearGradient(
                begin: Alignment.topLeft,
                end: Alignment.bottomRight,
                colors: [c.blue, c.btnPriBg],
              ),
              borderRadius: BorderRadius.circular(CcSize.rXl),
            ),
            child: src == null
                ? const Icon(CupertinoIcons.doc_text_fill, size: 22, color: Color(0xFFFFFFFF))
                : Text(
                    (src.length > 4 ? src.substring(0, 4) : src).toUpperCase(),
                    style: const TextStyle(fontSize: 13, fontWeight: FontWeight.w800, color: Color(0xFFFFFFFF)),
                  ),
          ),
          const SizedBox(width: 12),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  d.title,
                  maxLines: 2,
                  overflow: TextOverflow.ellipsis,
                  style: TextStyle(fontSize: 20, fontWeight: FontWeight.w700, color: c.text, height: 1.3),
                ),
                const SizedBox(height: 6),
                Wrap(
                  spacing: 6,
                  runSpacing: 6,
                  children: [
                    if (d.priority == 'P1') CcTag(d.priority, tone: CcTagTone.red),
                    CcTag(
                      queuedNow ? l.mTkStatusQueued(d.currentRound) : s.text,
                      tone: s.blue
                          ? CcTagTone.blue
                          : s.orange
                          ? CcTagTone.orange
                          : s.green
                          ? CcTagTone.green
                          : CcTagTone.neutral,
                    ),
                    if (queuedNow && last?.cause == 'code_rejected') CcTag(l.mTkReworkTag, tone: CcTagTone.orange),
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

/// `.sep`: a thin line with the words in the middle.
class _Divider extends StatelessWidget {
  const _Divider(this.text);
  final String text;

  @override
  Widget build(BuildContext context) {
    final c = context.cc;
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 12),
      child: Row(
        children: [
          Expanded(child: Container(height: 1, color: c.hair)),
          Flexible(
            flex: 8,
            child: Padding(
              padding: const EdgeInsets.symmetric(horizontal: 10),
              child: Text(
                text,
                textAlign: TextAlign.center,
                style: TextStyle(fontSize: 12.5, color: c.text3),
              ),
            ),
          ),
          Expanded(child: Container(height: 1, color: c.hair)),
        ],
      ),
    );
  }
}

/// `.bub.me`: what a person said, at the right.
class _UserBubble extends StatelessWidget {
  const _UserBubble(this.x);
  final FlowUser x;

  @override
  Widget build(BuildContext context) {
    final c = context.cc;
    return Padding(
      padding: const EdgeInsets.only(bottom: 10),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.end,
        children: [
          Container(
            constraints: const BoxConstraints(maxWidth: 290),
            padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 10),
            decoration: BoxDecoration(
              gradient: LinearGradient(
                begin: Alignment.topCenter,
                end: Alignment.bottomCenter,
                colors: [c.blue, c.btnPriBg],
              ),
              borderRadius: const BorderRadius.only(
                topLeft: Radius.circular(18),
                topRight: Radius.circular(18),
                bottomLeft: Radius.circular(18),
                bottomRight: Radius.circular(6),
              ),
            ),
            child: Text(x.text, style: const TextStyle(fontSize: 15.5, color: Color(0xFFFFFFFF), height: 1.4)),
          ),
          const SizedBox(height: 4),
          if (x.adopted)
            Row(
              mainAxisSize: MainAxisSize.min,
              children: [
                Icon(CupertinoIcons.checkmark_circle_fill, size: 15, color: c.inkGreen),
                const SizedBox(width: 4),
                Text(L.of(context).mTkAdopted, style: TextStyle(fontSize: 12.5, color: c.inkGreen)),
              ],
            )
          else
            Text(x.note, style: TextStyle(fontSize: 11.5, color: c.text3)),
        ],
      ),
    );
  }
}

/// A raised glass card in the conversation.
class _Card extends StatelessWidget {
  const _Card({required this.child, this.border});
  final Widget child;
  final Color? border;

  @override
  Widget build(BuildContext context) {
    final c = context.cc;
    return Container(
      margin: const EdgeInsets.only(bottom: 10),
      padding: const EdgeInsets.all(16),
      decoration: BoxDecoration(
        color: c.glass2,
        borderRadius: BorderRadius.circular(CcSize.mGroupR),
        border: Border.all(color: border ?? c.stroke, width: border == null ? 1 : 2),
      ),
      child: child,
    );
  }
}

/// The Bot's steps of a round in one line, then its delivery.
class _BotRound extends StatelessWidget {
  const _BotRound(this.x);
  final FlowBot x;

  @override
  Widget build(BuildContext context) {
    final c = context.cc;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Container(
          margin: const EdgeInsets.only(bottom: 10),
          padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
          decoration: BoxDecoration(
            color: c.glass,
            borderRadius: BorderRadius.circular(CcSize.rXl),
            border: Border.all(color: c.stroke),
          ),
          child: Row(
            children: [
              Container(
                width: 28,
                height: 28,
                decoration: BoxDecoration(color: c.purple, borderRadius: BorderRadius.circular(8)),
                child: const Icon(CupertinoIcons.cube_box, size: 16, color: Color(0xFFFFFFFF)),
              ),
              const SizedBox(width: 10),
              Expanded(
                child: Wrap(
                  spacing: 10,
                  runSpacing: 6,
                  children: [
                    for (final (i, s) in x.steps.indexed)
                      Row(
                        mainAxisSize: MainAxisSize.min,
                        children: [
                          Icon(
                            x.done[i] ? CupertinoIcons.checkmark_circle_fill : CupertinoIcons.circle,
                            size: 16,
                            color: x.done[i] ? c.inkGreen : c.text3,
                          ),
                          const SizedBox(width: 4),
                          Text(s, style: TextStyle(fontSize: 14, color: c.text2)),
                        ],
                      ),
                  ],
                ),
              ),
            ],
          ),
        ),
        if (x.delivery != null) _DeliveryCard(card: x.delivery!, response: x.response),
      ],
    );
  }
}

/// `.dcard`: what the round found and changed, and what was and was not checked.
class _DeliveryCard extends StatelessWidget {
  const _DeliveryCard({required this.card, this.response});
  final DeliveryCard card;
  final String? response;

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    final ch = changeOf(card);
    final body = TextStyle(fontSize: 15, color: c.text2, height: 1.5);
    final bold = TextStyle(fontWeight: FontWeight.w700, color: c.text);
    return _Card(
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              Expanded(
                child: Text(
                  card.diagnosis != null ? l.mTkDeliveryNoCode(card.roundNo) : l.mTkDeliveryTitle(card.roundNo),
                  style: TextStyle(fontSize: 17, fontWeight: FontWeight.w700, color: c.text),
                ),
              ),
              Text(shortTimeOf(card.deliveredAt, l), style: TextStyle(fontSize: 13, color: c.text3)),
            ],
          ),
          const SizedBox(height: 8),
          Text.rich(
            TextSpan(
              style: body,
              children: [
                TextSpan(text: '${l.wbDeliveryRootCause}  ', style: bold),
                TextSpan(text: card.rootCause),
              ],
            ),
          ),
          if (response != null) ...[
            const SizedBox(height: 6),
            Text.rich(
              TextSpan(
                style: body,
                children: [
                  TextSpan(text: '${l.wbDeliveryResponse}  ', style: bold),
                  TextSpan(text: response),
                  TextSpan(
                    text: ' ${l.wbDeliveryHandled}',
                    style: TextStyle(color: c.inkGreen, fontWeight: FontWeight.w700),
                  ),
                ],
              ),
            ),
          ],
          const SizedBox(height: 10),
          for (final x in card.checks) _CheckLine(x),
          const SizedBox(height: 8),
          Wrap(
            spacing: 6,
            runSpacing: 6,
            children: [
              if (card.diagnosis == null) ...[CcTag(l.wbDeliveryFiles(ch.files)), CcTag('+${ch.added} −${ch.deleted}')],
              CcTag(
                l.wbDeliveryRisk(card.riskLevel.json ?? ''),
                tone: switch (card.riskLevel) {
                  RiskLevel.l2 => CcTagTone.red,
                  RiskLevel.l1 => CcTagTone.orange,
                  _ => CcTagTone.neutral,
                },
              ),
            ],
          ),
        ],
      ),
    );
  }
}

/// A check the Bot ran (green) or could not run (orange: someone has to test it).
class _CheckLine extends StatelessWidget {
  const _CheckLine(this.x);
  final Checks x;

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    final label = checkLabel(l, x.key);
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 3),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Icon(
            x.ok ? CupertinoIcons.checkmark_circle_fill : CupertinoIcons.exclamationmark_circle_fill,
            size: 19,
            color: x.ok ? c.inkGreen : c.orange,
          ),
          const SizedBox(width: 8),
          Expanded(
            child: Text(
              x.ok ? label : l.mTkUntestedItem(label),
              style: TextStyle(fontSize: 15, color: x.ok ? c.text : c.inkOrange),
            ),
          ),
        ],
      ),
    );
  }
}

/// 排队中: the round has not started; it starts by itself.
class _QueuedCard extends StatelessWidget {
  const _QueuedCard(this.x);
  final FlowQueued x;

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    return _Card(
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              CcTag(l.wbStatusPending),
              const SizedBox(width: 8),
              Expanded(
                child: Text(
                  l.mTkQueuedTitle(x.round),
                  style: TextStyle(fontSize: 16, fontWeight: FontWeight.w700, color: c.text),
                ),
              ),
            ],
          ),
          if (x.since != null) ...[
            const SizedBox(height: 8),
            Text(l.wbWaitingSince(x.since!), style: TextStyle(fontSize: 15, color: c.text2)),
          ],
          Container(height: 1, color: c.hair, margin: const EdgeInsets.symmetric(vertical: 12)),
          Row(
            children: [
              Icon(CupertinoIcons.bell, size: 16, color: c.text3),
              const SizedBox(width: 8),
              Expanded(
                child: Text(l.mTkQueuedAuto, style: TextStyle(fontSize: 14, color: c.text2)),
              ),
            ],
          ),
        ],
      ),
    );
  }
}

/// The Bot's question: one tap on an option answers it; the open one has an orange frame.
class _QuestionCard extends StatelessWidget {
  const _QuestionCard(
    this.x, {
    required this.busy,
    required this.saveRule,
    required this.onSaveRule,
    required this.onAnswer,
    required this.onUnbuilt,
  });
  final FlowQuestion x;
  final bool busy;
  final bool saveRule;
  final ValueChanged<bool> onSaveRule;
  final ValueChanged<String> onAnswer;
  final VoidCallback onUnbuilt;

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    final q = x.q;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        _Card(
          border: x.open ? tint(c.orange, .55) : null,
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Row(
                children: [
                  Container(
                    width: 28,
                    height: 28,
                    decoration: BoxDecoration(color: c.btnWarnBg, borderRadius: BorderRadius.circular(8)),
                    child: const Icon(CupertinoIcons.question, size: 17, color: Color(0xFFFFFFFF)),
                  ),
                  const SizedBox(width: 10),
                  Expanded(
                    child: Text(
                      q.title,
                      style: TextStyle(fontSize: 17, fontWeight: FontWeight.w700, color: c.text),
                    ),
                  ),
                ],
              ),
              const SizedBox(height: 8),
              Text(q.why, style: TextStyle(fontSize: 15, color: c.text2, height: 1.55)),
              if (q.tried != null && q.tried!.isNotEmpty) ...[
                const SizedBox(height: 6),
                Text(l.wbQuestionTried(q.tried!), style: TextStyle(fontSize: 13, color: c.text3)),
              ],
              if (x.open && !x.canAnswer) ...[
                const SizedBox(height: 10),
                Text(l.wbQuestionWaitAssignee, style: TextStyle(fontSize: 13, color: c.text3)),
              ],
              if (x.canAnswer) ...[
                const SizedBox(height: 12),
                Wrap(
                  spacing: 8,
                  runSpacing: 8,
                  children: [
                    for (final o in q.options) _OptionPill(label: o, onTap: busy ? null : () => onAnswer(o)),
                    _OptionPill(label: l.wbQuestionReproduced, gray: true, onTap: onUnbuilt),
                  ],
                ),
              ],
            ],
          ),
        ),
        if (x.canAnswer)
          GestureDetector(
            behavior: HitTestBehavior.opaque,
            onTap: () => onSaveRule(!saveRule),
            child: Container(
              margin: const EdgeInsets.only(bottom: 10),
              padding: const EdgeInsets.symmetric(horizontal: 14),
              decoration: BoxDecoration(
                color: c.glass,
                borderRadius: BorderRadius.circular(CcSize.rXl),
                border: Border.all(color: c.stroke),
              ),
              child: Row(
                children: [
                  CcCheckbox(value: saveRule, onChanged: onSaveRule, label: l.mTkSaveRule),
                  const Spacer(),
                  Text(saveRule ? l.mTkRuleDraft : l.mTkRuleOnce, style: TextStyle(fontSize: 12.5, color: c.text3)),
                ],
              ),
            ),
          ),
      ],
    );
  }
}

class _OptionPill extends StatelessWidget {
  const _OptionPill({required this.label, this.onTap, this.gray = false});
  final String label;
  final VoidCallback? onTap;
  final bool gray;

  @override
  Widget build(BuildContext context) {
    final c = context.cc;
    return GestureDetector(
      behavior: HitTestBehavior.opaque,
      onTap: onTap,
      child: Container(
        constraints: const BoxConstraints(minHeight: 40),
        padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 9),
        decoration: BoxDecoration(
          color: gray ? c.fill : tint(c.blue, .06),
          borderRadius: BorderRadius.circular(20),
          border: Border.all(color: gray ? c.stroke : tint(c.blue, .35)),
        ),
        child: Text(
          label,
          style: TextStyle(fontSize: 15, fontWeight: FontWeight.w600, color: gray ? c.text2 : c.inkBlue),
        ),
      ),
    );
  }
}

/// `.btn-reject`: the tinted 打回 next to the blue button.
class _TintButton extends StatelessWidget {
  const _TintButton({required this.icon, required this.label, this.onTap});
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

/// A button that cannot be pressed yet, with a lock: why is said next to it.
class _LockedButton extends StatelessWidget {
  const _LockedButton(this.label);
  final String label;

  @override
  Widget build(BuildContext context) {
    final c = context.cc;
    return Container(
      height: CcSize.mBtnH,
      decoration: BoxDecoration(color: c.fill, borderRadius: BorderRadius.circular(16)),
      child: Row(
        mainAxisAlignment: MainAxisAlignment.center,
        children: [
          Icon(CupertinoIcons.lock, size: 16, color: c.text3),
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
    );
  }
}

/// `.cbar`: 本单 AI at the bottom (not built on the phone yet).
class _AiBar extends StatelessWidget {
  const _AiBar({required this.onTap});
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    return GestureDetector(
      behavior: HitTestBehavior.opaque,
      onTap: onTap,
      child: Container(
        height: CcSize.mTouch,
        padding: const EdgeInsets.only(left: 6, right: 4),
        decoration: BoxDecoration(
          color: c.glass2,
          borderRadius: BorderRadius.circular(14),
          border: Border.all(color: c.stroke),
        ),
        child: Row(
          children: [
            Container(
              height: 32,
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
            const SizedBox(width: 10),
            Expanded(
              child: Text(
                l.mTkAiPlaceholder,
                maxLines: 1,
                overflow: TextOverflow.ellipsis,
                style: TextStyle(fontSize: 15, color: c.text3),
              ),
            ),
            Container(
              width: 36,
              height: 36,
              decoration: BoxDecoration(color: c.btnPriBg, borderRadius: BorderRadius.circular(12)),
              child: const Icon(CupertinoIcons.arrow_up, size: 18, color: Color(0xFFFFFFFF)),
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

/// 审核通过 with checks the Bot could not run: the box 「我知道有 N 项没测」 has to be ticked first.
class _ApproveSheet extends ConsumerStatefulWidget {
  const _ApproveSheet({required this.id, required this.round});
  final String id;
  final TicketRound round;

  @override
  ConsumerState<_ApproveSheet> createState() => _ApproveSheetState();
}

class _ApproveSheetState extends ConsumerState<_ApproveSheet> {
  var _ack = false;
  var _busy = false;
  String? _error;

  Future<void> _approve() async {
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      await ref.read(ticketProvider(widget.id).notifier).review(approve: true);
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
    final untested = card.checks.where((x) => !x.ok).toList();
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
            child: Column(children: [for (final x in ok) _CheckLine(x)]),
          ),
        const SizedBox(height: 14),
        Text(
          l.mTkUntestedTitle(untested.length),
          style: TextStyle(fontSize: 13, fontWeight: FontWeight.w700, color: c.inkOrange),
        ),
        for (final x in untested)
          CcNotice(icon: CupertinoIcons.exclamationmark_circle_fill, title: checkLabel(l, x.key), sub: l.mTkFocusText),
        const SizedBox(height: 12),
        Row(
          children: [
            CcTag(l.mTkFocusTag, tone: CcTagTone.orange),
            const SizedBox(width: 8),
            Expanded(
              child: Text(l.mTkFocusText, style: TextStyle(fontSize: 13, color: c.text2)),
            ),
          ],
        ),
        const SizedBox(height: 8),
        Row(
          children: [
            CcCheckbox(value: _ack, onChanged: (v) => setState(() => _ack = v), label: l.mTkAck(untested.length)),
            const Spacer(),
            Text(l.mTkAckRequired, style: TextStyle(fontSize: 12, color: c.text3)),
          ],
        ),
        const SizedBox(height: 10),
        if (_ack)
          CcPrimaryButton(
            icon: CupertinoIcons.checkmark_alt,
            label: l.wbReviewApprove(ch.sha).trim(),
            busy: _busy,
            onPressed: _approve,
          )
        else
          _LockedButton(l.mTkAckLocked),
        if (_error != null) CcErrorText(_error!),
        const SizedBox(height: 10),
        Center(
          child: Text(l.mTkApproveNote, style: TextStyle(fontSize: 12, color: c.text3)),
        ),
      ],
    );
  }
}

/// 打回: the reason goes to the Bot as it is written; a kind can be picked under it.
class _RejectSheet extends ConsumerStatefulWidget {
  const _RejectSheet({required this.id, required this.round});
  final String id;
  final TicketRound round;

  @override
  ConsumerState<_RejectSheet> createState() => _RejectSheetState();
}

class _RejectSheetState extends ConsumerState<_RejectSheet> {
  final _text = TextEditingController();
  ReviewRequestRejectCategory? _cat;
  var _busy = false;
  String? _error;

  @override
  void initState() {
    super.initState();
    _text.addListener(() => setState(() {}));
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
      await ref
          .read(ticketProvider(widget.id).notifier)
          .review(approve: false, comment: _text.text.trim(), category: _cat);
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
    final sha = changeOf(widget.round.delivery!).sha;
    final ready = _text.text.trim().isNotEmpty && !_busy;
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
          child: Text(l.mTkRejectNote, style: TextStyle(fontSize: 12, color: c.text3)),
        ),
      ],
    );
  }
}
