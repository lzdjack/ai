// One ticket (定稿图 `移动端` screen 2, `移动端-审核与排队` screens 1–2, `移动端-代码与审核` screen 3,
// `移动端-证据报错发布` screens 1–3): its header, the tabs (对话, 证据, 日志 and 发布 here, 改动 opens the change page),
// and the review dock (日志 of a stopped round has 补充后让 Bot 重试 instead; 发布 has what the caller may do with the
// release, when there is something).
import 'package:cupertino_ui/cupertino_ui.dart' hide Visibility;
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../api/export.dart';
import '../core/composer.dart';
import '../core/ai_colleague.dart';
import '../core/change.dart';
import '../core/evidence.dart';
import '../core/outbox.dart';
import '../core/release.dart';
import '../core/session.dart';
import '../core/theme.dart';
import '../core/ticket.dart';
import '../gen/tokens.dart';
import '../l10n/app_localizations.dart';
import '../ui/page_parts.dart';
import '../ui/widgets.dart';
import 'ai_colleague_parts.dart';
import 'ai_parts.dart';
import 'attachment_parts.dart';
import 'change_page.dart';
import 'evidence_parts.dart';
import 'release_page.dart';
import 'review_dock.dart';
import 'no_access_view.dart';
import 'runner_guide.dart';

class TicketPage extends ConsumerStatefulWidget {
  const TicketPage({super.key, required this.id, required this.onUnbuilt, this.tab = 0});
  final String id;

  /// the tab it opens on: 4 发布 for a 可以复测 / 发布失败 push (定稿图 `移动端-通知`「点开通知去哪」)
  final int tab;

  /// what is not built on the phone yet: the other tabs, sources of an answer that lead there
  final VoidCallback onUnbuilt;

  @override
  ConsumerState<TicketPage> createState() => _TicketPageState();
}

class _TicketPageState extends ConsumerState<TicketPage> {
  var _busy = false;

  /// 0 对话, 2 证据, 3 日志, 4 发布 (改动 opens its own page)
  late var _tab = widget.tab;
  final _scroll = ScrollController();

  @override
  void dispose() {
    _scroll.dispose();
    super.dispose();
  }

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

  void _openChange([String? file]) => Navigator.of(context).push(
    CupertinoPageRoute<void>(
      builder: (_) =>
          ChangePage(id: widget.id, file: file, onUnbuilt: widget.onUnbuilt, onLog: () => setState(() => _tab = 3)),
    ),
  );

  /// down to the newest words once a question goes in
  void _toEnd() => WidgetsBinding.instance.addPostFrameCallback((_) {
    if (!_scroll.hasClients) return;
    _scroll.animateTo(
      _scroll.position.maxScrollExtent,
      duration: const Duration(milliseconds: 250),
      curve: Curves.easeOut,
    );
  });

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    final async = ref.watch(ticketProvider(widget.id));
    final d = async.value;
    // the caller's work-item topic at the end of the conversation (06 §16.9; ticket-map.ts topicFlow)
    final topic = ref.watch(workItemTopicProvider(widget.id));
    final topicView = topic == null ? null : ref.watch(aiSessionProvider(topic));
    final asked = topicView == null ? const <TopicEntry>[] : topicFlow(topicView, l);
    if (topic != null) {
      ref.listen(aiSessionProvider(topic), (was, now) {
        int said(AiSessionView? v) => (v?.detail?.items.length ?? 0) + (v?.sent.length ?? 0);
        if (said(now) > said(was) && was?.detail != null) _toEnd();
      });
    }
    final saveRule = ref.watch(saveRuleProvider(widget.id));
    // 没联网 (定稿图 `移动端-离线` screens 2–3): what was written waits under the conversation
    final online = ref.watch(onlineProvider);
    final queued = [
      for (final x in ref.watch(outboxProvider))
        if (x.ticket == widget.id) x,
    ];
    final unsent = queued.where((x) => x.state == QueuedState.failed).length;
    // 无权查看 (定稿图 `移动端-运行态补充` screen 2): hidden from this account, so nothing of it shows
    final err = async.error;
    if (d == null && err is ApiFailure && (err.code == 'ticket.not_found' || err.code == 'auth.forbidden')) {
      return const CcPushedPage(child: NoAccessView());
    }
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
    // 暂无在线执行器: nothing online runs this ticket's engine
    final noRunner = d.waitingRunner != null && d.waitingRunner!.onlineName == null;
    final retrying = _tab == 3 && canRetry(d);
    final rvm = _tab == 4 ? watchReleaseVM(ref, widget.id, l, null) : null;
    final release = rvm == null ? null : ReleaseDock(id: widget.id, vm: rvm);
    final releasing = release != null && release.has;
    return DefaultTabSwitch(
      onTab: (v) => setState(() => _tab = v),
      child: CcPushedPage(
        child: Stack(
          children: [
            Column(
              children: [
                CcNavBar(
                  back: l.wbListTitle,
                  title: d.no,
                  trailing: CcNavButton(
                    icon: CupertinoIcons.ellipsis,
                    onTap: () => showTicketMenu(context, ref, widget.id),
                  ),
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
                    value: _tab,
                    onChanged: (v) => switch (v) {
                      0 || 2 || 3 || 4 => setState(() => _tab = v),
                      1 when card != null => _openChange(),
                      _ => widget.onUnbuilt(),
                    },
                  ),
                ),
                Expanded(
                  child: CustomScrollView(
                    controller: _scroll,
                    physics: const AlwaysScrollableScrollPhysics(parent: BouncingScrollPhysics()),
                    slivers: [
                      CupertinoSliverRefreshControl(onRefresh: _refresh),
                      SliverPadding(
                        padding: EdgeInsets.fromLTRB(
                          16,
                          4,
                          16,
                          retrying
                              ? ccDockRoom
                              : releasing
                              ? release.room
                              : reviewDockRoom(d),
                        ),
                        sliver: SliverList.list(
                          children: [
                            if (!online)
                              Padding(
                                padding: const EdgeInsets.only(top: 10, bottom: 4),
                                child: CcPill(
                                  icon: CupertinoIcons.wifi_slash,
                                  iconColor: c.inkOrange,
                                  text: r != null
                                      ? l.mOfflineReview
                                      : l.mOfflineList(
                                          shortTimeOf((_n.readAt ?? DateTime.now()).toUtc().toIso8601String(), l),
                                        ),
                                ),
                              )
                            else if (unsent > 0)
                              Padding(
                                padding: const EdgeInsets.only(top: 10, bottom: 4),
                                child: CcToast(
                                  icon: CupertinoIcons.exclamationmark_triangle,
                                  iconColor: c.inkOrange,
                                  text: l.mOfflineUnsent(unsent),
                                ),
                              ),
                            if (_tab == 2) EvidenceTab(id: widget.id, onUnbuilt: widget.onUnbuilt),
                            if (_tab == 3) LogTab(id: widget.id),
                            if (_tab == 4)
                              ReleaseTab(id: widget.id, onUnbuilt: widget.onUnbuilt, onChange: _openChange),
                            if (_tab == 0) ...[
                              for (final x in flow)
                                switch (x) {
                                  FlowDivider() => _Divider(x.text),
                                  FlowUser() => _UserBubble(x),
                                  FlowBot() => _BotRound(
                                    x,
                                    // 日志 shows the latest round only
                                    onLog: x.round == d.rounds.lastOrNull?.roundNo
                                        ? () => setState(() => _tab = 3)
                                        : null,
                                  ),
                                  FlowQueued() => noRunner ? RunnerGuide(d.waitingRunner!) : _QueuedCard(x),
                                  FlowQuestion() => _QuestionCard(
                                    x,
                                    busy: _busy,
                                    saveRule: saveRule,
                                    onSaveRule: ref.read(saveRuleProvider(widget.id).notifier).set,
                                    onAnswer: (text) => online
                                        ? _run(() => _n.answer(x.q.id, text, saveRule: saveRule))
                                        : ref
                                              .read(outboxProvider.notifier)
                                              .put(widget.id, text, question: x.q.id, saveRule: saveRule),
                                    onReproduced: () => ref
                                        .read(composerDraftProvider(widget.id).notifier)
                                        .put(l.wbQuestionReproducedPrefix),
                                  ),
                                },
                              if (noRunner && !flow.any((x) => x is FlowQueued)) RunnerGuide(d.waitingRunner!),
                              if (l2)
                                CcNotice(
                                  icon: CupertinoIcons.lock_fill,
                                  // the rules it hit (01 §16.4 item 2)
                                  title: l.mTkL2Title(
                                    r!.delivery!.riskReasons.map((x) => riskReason(l, x)).nonNulls.join('、'),
                                  ),
                                  sub: d.mobileL2Approve ? l.mTkL2SubUnlock(changeOf(r.delivery!).files) : l.mTkL2Sub,
                                  red: true,
                                  // 01 §16.4 item 2: 「发到 PC 逐行审 ›」, or the files to go through on the phone
                                  link: d.mobileL2Approve
                                      ? ('${l.mTkL2GoCode} ›', _openChange)
                                      : ('${l.mTkSendToPc} ›', () => sendToPc(context, ref, widget.id)),
                                ),
                              // the caller's own topic about this ticket: after the conversation, only they see it
                              for (final x in asked)
                                switch (x) {
                                  TopicAsked() => _UserBubble(
                                    FlowUser(x.text, x.note),
                                    dim: x.dim,
                                    footer: x.withdraw == null
                                        ? null
                                        : _Withdraw(
                                            note: x.note,
                                            onTap: () async {
                                              await ref.read(aiSessionProvider(topic!).notifier).withdraw(x.withdraw!);
                                              // back in the input, so nothing typed is lost
                                              ref.read(composerDraftProvider(widget.id).notifier).put(x.text);
                                            },
                                          ),
                                  ),
                                  TopicAnswer() => TopicAnswerBubble(x),
                                  TopicCard(:final card) => Padding(
                                    padding: const EdgeInsets.only(left: 30, bottom: 10),
                                    child: AicCard(
                                      key: ValueKey(card.id),
                                      card: card,
                                      onDecide: (approve) async => decidedNote(
                                        await ref.read(aiSessionProvider(topic!).notifier).decide(card.id, approve),
                                        l,
                                      ),
                                    ),
                                  ),
                                },
                              for (final x in queued)
                                _UserBubble(
                                  FlowUser(x.text, ''),
                                  dim: true,
                                  footer: _QueuedNote(
                                    x,
                                    onWithdraw: () {
                                      ref.read(outboxProvider.notifier).remove(x.id);
                                      // back in the input, so nothing typed is lost
                                      ref.read(composerDraftProvider(widget.id).notifier).put(x.text);
                                    },
                                    onRetry: () => ref.read(outboxProvider.notifier).retry(x.id),
                                    onDelete: () => ref.read(outboxProvider.notifier).remove(x.id),
                                  ),
                                ),
                            ],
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
              // the round stopped: 日志 sends the Bot back with a note instead (定稿图 `移动端-证据报错发布` screen 2)
              child: retrying
                  ? RetryDock(id: widget.id, onTakeover: widget.onUnbuilt)
                  : releasing
                  ? release
                  : ReviewDock(id: widget.id, onLog: () => setState(() => _tab = 3)),
            ),
          ],
        ),
      ),
    );
  }

  /// Pull to refresh: the ticket, and the round 证据 or 日志 shows.
  Future<void> _refresh() async {
    final d = ref.read(ticketProvider(widget.id)).value;
    final r = d == null
        ? null
        : (_tab == 3
              ? d.rounds.lastOrNull
              : _tab == 2
              ? evidenceRound(d)
              : null);
    if (r != null) ref.invalidate(roundProvider((id: widget.id, no: r.roundNo)));
    if (_tab == 4) ref.invalidate(deliveryProvider(widget.id));
    await _n.reload();
  }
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

/// Under a question still waiting to be read: 「排队中 · 撤回」.
class _Withdraw extends StatefulWidget {
  const _Withdraw({required this.note, required this.onTap});
  final String note;
  final Future<void> Function() onTap;

  @override
  State<_Withdraw> createState() => _WithdrawState();
}

class _WithdrawState extends State<_Withdraw> {
  String? _error;

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    return Row(
      mainAxisSize: MainAxisSize.min,
      children: [
        Text(
          '${_error ?? widget.note} · ',
          style: TextStyle(fontSize: 11.5, color: _error == null ? c.text3 : c.inkRed),
        ),
        GestureDetector(
          behavior: HitTestBehavior.opaque,
          onTap: () async {
            try {
              await widget.onTap();
            } on Object catch (e) {
              if (mounted) setState(() => _error = aicError(l, e));
            }
          },
          child: Padding(
            padding: const EdgeInsets.symmetric(vertical: 4),
            child: Text(
              l.aicWithdraw,
              style: TextStyle(fontSize: 12, fontWeight: FontWeight.w600, color: c.inkBlue),
            ),
          ),
        ),
      ],
    );
  }
}

/// `.bub.me`: what a person said, at the right.
class _UserBubble extends StatelessWidget {
  const _UserBubble(this.x, {this.dim = false, this.footer});
  final FlowUser x;

  /// not sent yet (定稿图 `移动端-离线`): faded, with [footer] under it in place of the time
  final bool dim;
  final Widget? footer;

  @override
  Widget build(BuildContext context) {
    final c = context.cc;
    return Padding(
      padding: const EdgeInsets.only(bottom: 10),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.end,
        children: [
          Opacity(
            opacity: dim ? .6 : 1,
            child: Container(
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
          ),
          if (x.pictures.isNotEmpty) ...[const SizedBox(height: 6), AttachedPictures(x.pictures)],
          const SizedBox(height: 4),
          if (footer != null)
            footer!
          else if (x.adopted)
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
  const _BotRound(this.x, {this.onLog});
  final FlowBot x;
  final VoidCallback? onLog;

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
        if (x.delivery != null) _DeliveryCard(card: x.delivery!, response: x.response, onLog: onLog),
      ],
    );
  }
}

/// `.dcard`: what the round found and changed, and what was and was not checked.
class _DeliveryCard extends StatelessWidget {
  const _DeliveryCard({required this.card, this.response, this.onLog});
  final DeliveryCard card;
  final String? response;
  final VoidCallback? onLog;

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    final ch = changeOf(card);
    final failed = card.failedChecks ?? const <FailedCheck>[];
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
                  card.diagnosis != null
                      ? l.mTkDeliveryNoCode(card.roundNo)
                      : failed.isNotEmpty
                      ? l.mTkDeliveryUnchecked(card.roundNo, failed.length)
                      : l.mTkDeliveryTitle(card.roundNo),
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
          for (final x in card.checks.where((x) => x.ok)) CheckLine(x),
          if (failed.isNotEmpty) ...[
            const SizedBox(height: 8),
            FailedChecks(failed, note: l.wbCheckFailedWhy, onLog: onLog),
          ],
          SizedBox(height: failed.isEmpty ? 8 : 12),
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
    required this.onReproduced,
  });
  final FlowQuestion x;
  final bool busy;
  final bool saveRule;
  final ValueChanged<bool> onSaveRule;
  final ValueChanged<String> onAnswer;

  /// 「我来人工复现」: the input at the bottom takes the start of the answer
  final VoidCallback onReproduced;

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
                    _OptionPill(label: l.wbQuestionReproduced, gray: true, onTap: busy ? null : onReproduced),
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

/// Under words not sent yet: waiting for the network (撤回), on their way, or turned down (重发 / 删除).
class _QueuedNote extends StatelessWidget {
  const _QueuedNote(this.x, {required this.onWithdraw, required this.onRetry, required this.onDelete});
  final Queued x;
  final VoidCallback onWithdraw;
  final VoidCallback onRetry;
  final VoidCallback onDelete;

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    Widget link(String text, VoidCallback onTap) => GestureDetector(
      behavior: HitTestBehavior.opaque,
      onTap: onTap,
      child: Padding(
        padding: const EdgeInsets.symmetric(vertical: 4),
        child: Text(
          text,
          style: TextStyle(fontSize: 12, fontWeight: FontWeight.w600, color: c.inkBlue),
        ),
      ),
    );
    return switch (x.state) {
      QueuedState.waiting => Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          Icon(CupertinoIcons.clock, size: 13, color: c.text3),
          const SizedBox(width: 6),
          Text('${l.mOfflineWaiting} · ', style: TextStyle(fontSize: 12, color: c.text3)),
          link(l.mOfflineWithdraw, onWithdraw),
        ],
      ),
      QueuedState.sending => Text(l.mOfflineSending, style: TextStyle(fontSize: 12, color: c.text3)),
      QueuedState.failed => Column(
        crossAxisAlignment: CrossAxisAlignment.end,
        children: [
          Row(
            mainAxisSize: MainAxisSize.min,
            children: [
              Icon(CupertinoIcons.exclamationmark_triangle, size: 13, color: c.inkRed),
              const SizedBox(width: 6),
              Flexible(
                child: Text(
                  (x.error ?? '').isEmpty ? l.mOfflineFailedPlain : l.mOfflineFailed(x.error!),
                  style: TextStyle(fontSize: 12, color: c.inkRed),
                ),
              ),
            ],
          ),
          Row(
            mainAxisSize: MainAxisSize.min,
            children: [link(l.mOfflineResend, onRetry), const SizedBox(width: 12), link(l.mOfflineDelete, onDelete)],
          ),
        ],
      ),
    };
  }
}
