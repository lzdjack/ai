// One ticket (定稿图 `移动端` screen 2, `移动端-审核与排队` screens 1–2, `移动端-代码与审核` screen 3,
// `移动端-证据报错发布` screens 1–3): its header, the tabs (对话, 证据, 日志 and 发布 here, 改动 opens the change page),
// and the review dock (日志 of a stopped round has 补充后让 Bot 重试 instead; 发布 has what the caller may do with the
// release, when there is something).
import 'dart:async';
import 'dart:math' as math;

import 'package:cupertino_ui/cupertino_ui.dart' hide Visibility;
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../api/export.dart';
import '../core/composer.dart';
import '../core/ai_colleague.dart';
import '../core/attachments.dart';
import '../core/change.dart';
import '../core/evidence.dart';
import '../core/item_page.dart';
import '../core/logs.dart';
import '../core/outbox.dart';
import '../core/plugins.dart';
import '../core/release.dart';
import '../core/request.dart';
import '../core/session.dart';
import '../core/theme.dart';
import '../core/ticket.dart';
import '../core/tickets.dart';
import '../core/triage.dart';
import '../gen/tokens.dart';
import '../l10n/app_localizations.dart';
import '../tabs/tab_card.dart';
import '../ui/page_parts.dart';
import '../ui/tab_bar.dart' show CcTab;
import '../ui/widgets.dart';
import 'acceptance_card.dart';
import 'ai_colleague_page.dart' show openAiSession;
import 'ai_colleague_parts.dart';
import 'ai_parts.dart';
import 'ai_teach.dart' show RoundLessons;
import 'attachment_parts.dart';
import '../tabs/code/change_page.dart';
import '../tabs/common/evidence_parts.dart';
import 'layout_page.dart';
import 'log_parts.dart';
import 'release_page.dart';
import 'shell_page.dart' show shellTabProvider;
import 'request_page.dart';
import 'request_parts.dart';
import 'review_dock.dart';
import 'same_parts.dart';
import 'no_access_view.dart';
import 'onboarding_envs_page.dart' show addTestAccount;
import 'ticket_info_page.dart';
import 'ticket_result_parts.dart';
import 'ticket_triage_parts.dart';
import 'work_parts.dart' show backLabel;

class TicketPage extends ConsumerStatefulWidget {
  const TicketPage({super.key, required this.id, required this.onUnbuilt, this.tab = 'chat', this.place, this.note});
  final String id;

  /// where it is among the ones gone through (「1 / 5」); null: opened alone, its number is there instead
  final String? place;

  /// why it is this one that opened (06 §16.22)
  final SameNote? note;

  /// the tab it opens on: `release` for a 可以复测 / 发布失败 push (定稿图 `移动端-通知`「点开通知去哪」)
  final String tab;

  /// what is not built on the phone yet: the other tabs, sources of an answer that lead there
  final VoidCallback onUnbuilt;

  @override
  ConsumerState<TicketPage> createState() => _TicketPageState();
}

class _TicketPageState extends ConsumerState<TicketPage> {
  late var _tab = widget.tab;

  /// 正在看的标签刚被团队去掉：叫什么、第几版去掉的
  ({String name, int? no})? _gone;
  final _scroll = ScrollController();

  /// the result has no input under it until one is asked for (定稿图 `移动端-工单-一次看完结果` screen 2)
  var _talk = false;

  @override
  void dispose() {
    _scroll.dispose();
    super.dispose();
  }

  TicketNotifier get _n => ref.read(ticketProvider(widget.id).notifier);

  void _openChange([String? file]) => Navigator.of(context).push(
    CupertinoPageRoute<void>(
      builder: (_) =>
          ChangePage(id: widget.id, file: file, onUnbuilt: widget.onUnbuilt, onLog: () => setState(() => _tab = 'log')),
    ),
  );

  void _openTicketRef(String raw) {
    final clean = raw.startsWith('ticket:') ? raw.substring(7) : raw;
    final list = ref.read(ticketsProvider).value ?? const <TicketSummary>[];
    final hit = list.where((t) => t.id == clean || t.no == clean || t.source?.externalKey == clean).firstOrNull;
    final targetId = hit?.id ?? (clean.contains('-') && clean.length >= 20 ? clean : null);
    if (targetId == null || targetId == widget.id) return;
    Navigator.of(context).push(
      CupertinoPageRoute<void>(
        builder: (_) => TicketPage(id: targetId, onUnbuilt: widget.onUnbuilt),
      ),
    );
  }

  /// The 「…」 menu: beside the result it also leads to what the tabs lead to.
  Future<void> _menu({required bool plain, required bool result}) => showTicketMenu(
    context,
    ref,
    widget.id,
    more: [
      if (plain) ...[
        if (result && !_talk) (L.of(context).mTkMenuAsk, () => setState(() => _talk = true)),
        for (final (e, x) in _bar())
          if (x.menu case final said?)
            // 团队改过名字的用改过的
            (e.name ?? said(L.of(context)), () => _show(x.id)),
        (
          L.of(context).mTkMenuInfo,
          () => Navigator.of(context).push(CupertinoPageRoute<void>(builder: (_) => TicketInfoPage(id: widget.id))),
        ),
      ],
      (L.of(context).ipPointHint, _point),
      if (ref.read(canEditItemPageProvider)) (L.of(context).ipSayPage, () => unawaited(_say())),
    ],
    note: ref.read(canEditItemPageProvider) ? L.of(context).ipPhoneNote : null,
  );

  void _show(String tab) => setState(() {
    _tab = tab;
    _gone = null;
  });

  List<(PlacedEntry, TabCard)> _bar() =>
      tabBar(ref.read(itemPageProvider), ref.read(pluginTabsProvider), _tab, ref.read(ticketProvider(widget.id)).value);

  /// 指着这一页问 AI：只带编号，AI 按这个人的权限自己去看（docs/10 §4.2）
  void _point() {
    final d = ref.read(ticketProvider(widget.id)).value;
    if (d == null) return;
    final l = L.of(context);
    final card = d.rounds.where((x) => x.delivery != null).lastOrNull?.delivery;
    final on = _bar().where((x) => x.$2.id == _tab).firstOrNull;
    setState(() => _talk = true);
    ref
        .read(composerRefProvider(widget.id).notifier)
        .put(
          AiRef(
            kind: AiRefKind.page,
            workItemId: d.id,
            tab: _tab,
            title: [d.no, if (on != null) on.$2.text(l, on.$1, card)].join(' · '),
          ),
        );
  }

  /// 说一句话改这页的样子：到「AI 同事」里说，开头先写好
  Future<void> _say() async {
    final text = L.of(context).ipAskText;
    try {
      final sessions = await ref.read(aiSessionsProvider.future);
      if (!mounted) return;
      final main = sessions.firstWhere((x) => x.kind == AiSessionSummaryKind.main);
      ref.read(aiDraftProvider(main.id).notifier).put(text);
      ref.read(shellTabProvider.notifier).select(CcTab.ai);
      Navigator.of(context).popUntil((x) => x.isFirst);
    } on Object catch (e) {
      if (mounted) await showFailure(context, ApiFailure.from(e));
    }
  }

  /// 正在看的标签没了：回到第一个，说一声
  void _follow(List<(PlacedEntry, TabCard)> was, List<(PlacedEntry, TabCard)> now) {
    if (now.any((x) => x.$2.id == _tab)) return;
    final old = was.where((x) => x.$2.id == _tab).firstOrNull;
    // 早就去掉的自带标签，是从「看日志」这类地方点进来的
    if (old == null && isOwnTab(_tab)) return;
    setState(() {
      _tab = now.firstWhere((x) => x.$2.open == null).$2.id;
      _gone = old == null
          ? null
          : (name: old.$1.name ?? old.$2.label(L.of(context), 0), no: ref.read(itemPageNoProvider));
    });
  }

  /// 不是这里: the same ticket goes on elsewhere, or it is looked for again without one
  void _moved(RequestView r) {
    if (r.ticket?.id == widget.id) {
      ref.invalidate(reportsProvider(widget.id), asReload: true);
      _n.reload();
      return;
    }
    swapPage(context, RequestPage(id: r.id, onUnbuilt: widget.onUnbuilt));
  }

  /// 不是同一个, 合到一起: what goes on with it, in place of this one (06 §16.22)
  void _toSame(RequestView? said, String? ticket, SameNote? note) => swapPage(
    context,
    ticket == null
        ? RequestPage(id: said!.id, onUnbuilt: widget.onUnbuilt)
        : TicketPage(id: ticket, onUnbuilt: widget.onUnbuilt, note: note),
  );

  var _left = false;
  void _toMerged(Object? data) {
    if (_left || data is! Map) return;
    _left = true;
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!mounted) return;
      _toSame(null, data['ticket_id'] as String, SameMovedNote(was: data['was'] as String, no: data['no'] as String));
    });
  }

  Future<void> _addAccount(TicketDetail d) async {
    if (await addTestAccount(context, ref, d.projectId, d.rounds.lastOrNull?.reproEnv.name)) await _n.reload();
  }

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
        // a result is read from the top: what the AI says while nobody asked does not move it
        if (d != null && resultRound(d) != null && !_talk) return;
        if (said(now) > said(was) && was?.detail != null) _toEnd();
      });
    }
    // 没联网 (定稿图 `移动端-离线` screens 2–3): what was written waits under the conversation
    final online = ref.watch(onlineProvider);
    final queued = [
      for (final x in ref.watch(outboxProvider))
        if (x.ticket == widget.id) x,
    ];
    final unsent = queued.where((x) => x.state == QueuedState.failed).length;
    // 无权查看 (定稿图 `移动端-运行态补充` screen 2): hidden from this account, so nothing of it shows
    final err = async.error;
    // put with another ticket since: that one opens, and says why (06 §16.22)
    if (err is ApiFailure && err.code == 'ticket.merged') {
      _toMerged(err.data);
      return CcPushedPage(
        child: Column(
          children: [
            CcNavBar(back: backLabel(context), title: ''),
            const Expanded(child: Center(child: CupertinoActivityIndicator())),
          ],
        ),
      );
    }
    if (d == null && err is ApiFailure && (err.code == 'ticket.not_found' || err.code == 'auth.forbidden')) {
      return const CcPushedPage(child: NoAccessView());
    }
    // where the AI found it, for one that began with something said (第 34 条)
    final began = ref.watch(reportsProvider(widget.id));
    final reports = began.value ?? const <RequestView>[];
    final report = reports.where((r) => r.joined == null).firstOrNull;
    // the reader's own words, when somebody had said it before them (06 §16.22)
    final mine = mineOf(reports, ref.watch(authProvider.select((a) => a.me?.id)));
    final joined = mine?.joined == null ? null : mine;
    // it is being fixed for the first time, and nothing waits for anyone (定稿图 `移动端-新建工单-说一句` screens 3–4)
    final first = d != null && _tab == 'chat' && _firstFix(d);
    // which of the two it looks like is known once that is read: it does not jump
    final waits = first && began.isLoading && !began.hasValue && !began.hasError;
    if (d == null || waits) {
      return CcPushedPage(
        child: Column(
          children: [
            CcNavBar(back: backLabel(context), title: ''),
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
    final bar = tabBar(ref.watch(itemPageProvider), ref.watch(pluginTabsProvider), _tab, d);
    ref.listen(itemPageProvider, (was, now) {
      final plugins = ref.read(pluginTabsProvider);
      _follow(tabBar(was ?? now, plugins), tabBar(now, plugins));
    });
    ref.listen(pluginTabsProvider, (was, now) {
      final page = ref.read(itemPageProvider);
      _follow(tabBar(page, was ?? now), tabBar(page, now));
    });
    final on = bar.where((x) => x.$2.id == _tab).firstOrNull?.$2;
    final r = reviewable(d);
    final l2 = r?.delivery?.riskLevel == RiskLevel.l2;
    final card = d.rounds.isEmpty
        ? null
        : d.rounds.lastWhere((x) => x.delivery != null, orElse: () => d.rounds.first).delivery;
    // what the caller's own topic looked up is said there
    final own = {for (final x in asked.whereType<TopicLookup>()) x.x.id};
    final lookups = ref.watch(ticketLookupsProvider(widget.id)).value ?? const <LogLookup>[];
    final flow = flowOf(d, l, DateTime.now(), [
      for (final x in lookups)
        if (!own.contains(x.id)) x,
    ]);
    // what it came to, or what it stopped for, before the conversation (01 §10.22)
    final result = resultRound(d);
    final halted = haltedOf(d, l);
    final stopped = halted?.what == null ? null : halted;
    final fresh = first && report != null;
    final plain = _tab == 'chat' && (result != null || stopped != null || fresh);
    final talk = (result == null && !fresh) || _tab != 'chat' || _talk;
    final acc = result == null ? d.rounds.lastOrNull?.acceptance : null;
    final noCode = result?.delivery?.diagnosis != null;
    final opening = flow.indexWhere((x) => x is FlowUser && x.opening);
    final retrying = _tab == 'log' && canRetry(d);
    final rvm = _tab == 'release' ? watchReleaseVM(ref, widget.id, l, null) : null;
    final release = rvm == null ? null : ReleaseDock(id: widget.id, vm: rvm, reopen: d.reopen);
    final releasing = release != null && release.has;
    final same = SameSection(d: d, reports: reports, note: widget.note, onOpen: _toSame);
    Widget l2Notice() => Padding(
      padding: const EdgeInsets.only(bottom: 10),
      child: CcNotice(
        icon: CupertinoIcons.lock_fill,
        // the rules it hit (01 §16.4 item 2)
        title: l.mTkL2Title(r!.delivery!.riskReasons.map((x) => riskReason(l, x)).nonNulls.join('、')),
        sub: d.mobileL2Approve ? l.mTkL2SubUnlock(changeOf(r.delivery!).files) : l.mTkL2Sub,
        red: true,
        // 01 §16.4 item 2: 「发到 PC 逐行审 ›」, or the files to go through on the phone
        link: d.mobileL2Approve
            ? ('${l.mTkL2GoCode} ›', _openChange)
            : ('${l.mTkSendToPc} ›', () => sendToPc(context, ref, widget.id)),
      ),
    );
    final TabPlace at = (id: widget.id, onUnbuilt: widget.onUnbuilt, onChange: _openChange);
    return DefaultTabSwitch(
      onTab: (v) => setState(() => _tab = v),
      child: CcPushedPage(
        child: Stack(
          children: [
            Column(
              children: [
                CcNavBar(
                  back: backLabel(context),
                  title: widget.place ?? d.no,
                  trailing: CcNavButton(
                    icon: CupertinoIcons.ellipsis,
                    onTap: () => _menu(plain: plain, result: result != null || fresh),
                  ),
                ),
                if (fresh)
                  RequestHeader(
                    title: d.title,
                    state: _fixing(d) ? l.requestStFixing : l.requestStPending,
                    tone: CcTagTone.teal,
                  )
                else if (plain)
                  RequestHeader(
                    title: d.title,
                    state: statusOf(d, l).text,
                    tone: statusOf(d, l).orange ? CcTagTone.orange : CcTagTone.blue,
                  )
                else
                  _Header(d: d, onRelease: () => setState(() => _tab = 'release')),
                if (!plain)
                  Padding(
                    padding: const EdgeInsets.fromLTRB(16, 12, 16, 0),
                    child: _TabStrip(
                      items: [for (final (e, x) in bar) (x.id, x.text(l, e, card))],
                      value: _tab,
                      onChanged: (v) => switch (bar.firstWhere((x) => x.$2.id == v).$2.open) {
                        null => _show(v),
                        final open => open(context, at, card),
                      },
                    ),
                  ),
                if (_gone case (:final name, :final no?))
                  Padding(
                    padding: const EdgeInsets.fromLTRB(16, 10, 16, 0),
                    child: GestureDetector(
                      onTap: () => setState(() => _gone = null),
                      child: Semantics(
                        liveRegion: true,
                        child: CcToast(
                          icon: CupertinoIcons.square_stack_3d_up,
                          iconColor: c.inkBlue,
                          text: l.ipTabGone(name, no),
                        ),
                      ),
                    ),
                  ),
                if (on != null && on.fills)
                  Expanded(
                    child: Padding(
                      padding: EdgeInsets.fromLTRB(16, 12, 16, reviewDockRoom(d, talk: talk)),
                      child: on.view!(at),
                    ),
                  )
                else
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
                                : fresh && !talk
                                ? 40
                                : reviewDockRoom(d, talk: talk),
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
                              ?on?.view?.call(at),
                              if (_tab == 'chat') ...[
                                if (plain) const SizedBox(height: 14),
                                if (!fresh || opening < 0) same,
                                if (result != null) ...[
                                  LateReports(
                                    d: d,
                                    reports: reports,
                                    onRedo: r == null || !d.isAssignee
                                        ? null
                                        : (words) => showRejectSheet(context, widget.id, r, words: words),
                                  ),
                                  if (noCode) _DeliveryCard(card: result.delivery!),
                                  ResultCard(
                                    d: d,
                                    round: result,
                                    onCode: _openChange,
                                    onLog: () => setState(() => _tab = 'log'),
                                  ),
                                ],
                                if (stopped != null) HaltedCard(d: d, h: stopped, onAddAccount: () => _addAccount(d)),
                                if (halted?.plan ?? false)
                                  _PlanReady(
                                    onOpen: halted!.session == null
                                        ? null
                                        : () => openAiSession(
                                            Navigator.of(context),
                                            halted.session!,
                                            kind: AiSessionSummaryKind.task,
                                            onUnbuilt: widget.onUnbuilt,
                                          ),
                                  ),
                                if (l2) l2Notice(),
                                if (placedEntries(ref.watch(itemPageProvider).side).any((x) => x.id == 'team'))
                                  TeamLayout(ticket: d.no, onUnbuilt: widget.onUnbuilt),
                                // where it was found and the triage follow what came in
                                if (opening < 0) ...[
                                  if (report != null) _found(report),
                                  TicketTriageSection(ticket: d, onOpenTicketRef: _openTicketRef),
                                ],
                                for (final (i, x) in flow.indexed) ...[
                                  if (x is FlowBot)
                                    for (final r in d.rounds.where((r) => r.roundNo == x.round))
                                      RoundLessons(r.lessons),
                                  switch (x) {
                                    FlowDivider() when fresh => const SizedBox.shrink(),
                                    FlowUser() when fresh && x.opening => SaidBlock(
                                      text: joined?.text ?? x.text,
                                      files: joined == null ? x.files : [for (final f in joined.files) f.attached],
                                    ),
                                    FlowBot() when fresh => _Fixing(since: d.rounds.last.startedAt),
                                    FlowDivider() => _Divider(x.text),
                                    FlowUser() => _UserBubble(x),
                                    FlowBot() => _BotRound(
                                      x,
                                      // its delivery is the result above
                                      told: x.round == result?.roundNo,
                                      // 日志 shows the latest round only
                                      onLog: x.round == d.rounds.lastOrNull?.roundNo
                                          ? () => setState(() => _tab = 'log')
                                          : null,
                                    ),
                                    FlowLookup() => _Looked(x.x, hidden: x.hidden, goesOn: true),
                                    FlowQueued() => _QueuedCard(x),
                                  },
                                  if (i == opening) ...[
                                    if (report != null && !(fresh && joined != null)) _found(report),
                                    if (fresh) same,
                                    TicketTriageSection(ticket: d, onOpenTicketRef: _openTicketRef, gap: 10),
                                  ],
                                ],
                                if (acc != null) AcceptanceCheckCard(check: acc),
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
                                                await ref
                                                    .read(aiSessionProvider(topic!).notifier)
                                                    .withdraw(x.withdraw!);
                                                // back in the input, so nothing typed is lost
                                                ref.read(composerDraftProvider(widget.id).notifier).put(x.text);
                                              },
                                            ),
                                    ),
                                    TopicAnswer() => TopicAnswerBubble(x),
                                    TopicLookup() => _Looked(x.x, hidden: x.hidden),
                                    TopicCard(:final card) => Padding(
                                      padding: const EdgeInsets.only(left: 30, bottom: 10),
                                      child: AicCard(key: ValueKey(card.id), card: card, sessionId: topic!),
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
                  : fresh && !talk
                  ? const SizedBox.shrink()
                  : ReviewDock(id: widget.id, talk: talk, onLog: () => setState(() => _tab = 'log')),
            ),
          ],
        ),
      ),
    );
  }

  Widget _found(RequestView r) => foundWorthSaying(r)
      ? Padding(
          padding: const EdgeInsets.only(bottom: 10),
          child: FoundCard(r: r, onNext: _moved),
        )
      : const SizedBox.shrink();

  /// Pull to refresh: the ticket, and the round 证据 or 日志 shows.
  Future<void> _refresh() async {
    final d = ref.read(ticketProvider(widget.id)).value;
    final card = _bar().where((x) => x.$2.id == _tab).firstOrNull?.$2;
    final r = d == null ? null : card?.round?.call(d);
    if (r != null) ref.invalidate(roundProvider((id: widget.id, no: r.roundNo)));
    card?.refresh?.call(ref, widget.id);
    ref.invalidate(ticketTriageProvider(widget.id));
    ref.invalidate(reportsProvider(widget.id));
    ref.invalidate(ticketLookupsProvider(widget.id), asReload: true);
    await _n.reload();
  }
}

/// 标签条：放得下就平分，放不下就横着滑，字不挤在一起
class _TabStrip extends StatelessWidget {
  const _TabStrip({required this.items, required this.value, required this.onChanged});
  final List<(String, String)> items;
  final String value;
  final ValueChanged<String> onChanged;

  @override
  Widget build(BuildContext context) => LayoutBuilder(
    builder: (context, box) {
      final style = DefaultTextStyle.of(context).style
          .merge(const TextStyle(fontSize: 14, fontWeight: FontWeight.w600));
      double wide(String x) => (TextPainter(
        text: TextSpan(text: x, style: style),
        textScaler: MediaQuery.textScalerOf(context),
        textDirection: TextDirection.ltr,
      )..layout()).width;
      // 每个左右至少留 4，外框 8
      final one = [for (final (_, x) in items) wide(x)].fold(0.0, math.max) + 8;
      final strip = CcSegmented<String>(
        items: [for (final (id, x) in items) (id, Text(x, maxLines: 1, overflow: TextOverflow.ellipsis))],
        value: value,
        onChanged: onChanged,
      );
      if (one * items.length + 8 <= box.maxWidth) return strip;
      return SingleChildScrollView(
        scrollDirection: Axis.horizontal,
        child: SizedBox(width: (one + 12) * items.length + 8, child: strip),
      );
    },
  );
}

/// 计划写好了，等负责人点头（10 §17.15）；负责人去任务里看计划
class _PlanReady extends StatelessWidget {
  const _PlanReady({required this.onOpen});
  final VoidCallback? onOpen;

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    return Padding(
      padding: const EdgeInsets.only(bottom: 10),
      child: CcGlass(
        raised: true,
        padding: const EdgeInsets.all(14),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          spacing: 10,
          children: [
            Text(
              l.wbPlanWaiting,
              style: TextStyle(fontSize: 14, fontWeight: FontWeight.w600, color: context.cc.text, height: 1.5),
            ),
            if (onOpen != null) CcPrimaryButton(label: l.wbPlanOpen, onPressed: onOpen),
          ],
        ),
      ),
    );
  }
}

/// Its first round, the AI's, is on its way or about to be.
bool _firstFix(TicketDetail d) =>
    d.rounds.length <= 1 &&
    !d.missingFixer &&
    (d.status == TicketDetailStatus.pending || d.status == TicketDetailStatus.fixing) &&
    d.rounds.lastOrNull?.executor != RoundExecutor.human &&
    haltedOf(d) == null &&
    !unpaidOf(d);

/// a round is going, not only queued
bool _fixing(TicketDetail d) => d.status == TicketDetailStatus.fixing && !queued(d);

/// 正在修, and for how long already.
class _Fixing extends StatefulWidget {
  const _Fixing({required this.since});
  final String since;

  @override
  State<_Fixing> createState() => _FixingState();
}

class _FixingState extends State<_Fixing> {
  late final _tick = Timer.periodic(const Duration(seconds: 30), (_) => setState(() {}));

  @override
  void initState() {
    super.initState();
    _tick;
  }

  @override
  void dispose() {
    _tick.cancel();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final n = DateTime.now().difference(DateTime.parse(widget.since)).inMinutes;
    return GoingCard(title: l.requestStFixing, sub: n < 1 ? l.mReqFixingNow : l.mReqFixingFor(n));
  }
}

/// `.thead`: where the ticket came from, its title, priority and status.
class _Header extends ConsumerWidget {
  const _Header({required this.d, required this.onRelease});
  final TicketDetail d;
  final VoidCallback onRelease;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final project = (ref.watch(triageProjectsProvider).value ?? const <ProjectRow>[])
        .where((p) => p.id == d.projectId)
        .firstOrNull
        ?.name;
    final l = L.of(context);
    final c = context.cc;
    final s = statusOf(d, l);
    final mine = d.status == TicketDetailStatus.approved ? ref.watch(waitingReleaseProvider(d.id)) : null;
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
                // 手动建的单是灰底铅笔，和 PC 的 .ic-man 同色
                colors: src == null ? const [Color(0xFF9AA3B2), Color(0xFF5E6778)] : [c.blue, c.btnPriBg],
              ),
              borderRadius: BorderRadius.circular(CcSize.rXl),
            ),
            child: src == null
                ? const Icon(CupertinoIcons.pencil, size: 22, color: Color(0xFFFFFFFF))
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
                // the title opens 工单信息 (定稿图 `移动端-工单自定义字段` screen 4)
                Semantics(
                  button: true,
                  child: GestureDetector(
                    behavior: HitTestBehavior.opaque,
                    onTap: () =>
                        Navigator.of(context).push(CupertinoPageRoute<void>(builder: (_) => TicketInfoPage(id: d.id))),
                    child: Row(
                      children: [
                        Flexible(
                          child: Text(
                            d.title,
                            maxLines: 2,
                            overflow: TextOverflow.ellipsis,
                            style: TextStyle(fontSize: 20, fontWeight: FontWeight.w700, color: c.text, height: 1.3),
                          ),
                        ),
                        const SizedBox(width: 3),
                        Icon(CupertinoIcons.chevron_right, size: 15, color: c.text3),
                      ],
                    ),
                  ),
                ),
                const SizedBox(height: 6),
                Wrap(
                  spacing: 6,
                  runSpacing: 6,
                  children: [
                    if (d.missingFixer) CcTag(l.mTriageWaitingOwnerShort, tone: CcTagTone.orange),
                    if (mine != null)
                      Semantics(
                        button: true,
                        child: GestureDetector(
                          behavior: HitTestBehavior.opaque,
                          onTap: onRelease,
                          child: CcTag(
                            '${releaseRowVM(mine, const {}, l, DateTime.now()).note} ›',
                            tone: CcTagTone.orange,
                          ),
                        ),
                      )
                    else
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
                    CcTag(project == null ? d.priority : '${d.priority} · $project', tone: CcTagTone.neutral),
                    for (final tag in d.labels.take(3)) CcTag(tag, tone: CcTagTone.neutral),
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
          ConstrainedBox(
            constraints: BoxConstraints(maxWidth: MediaQuery.sizeOf(context).width * .75),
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

/// One look at a server's log, and under the last in a row whether the reader may see what was found.
class _Looked extends StatelessWidget {
  const _Looked(this.x, {required this.hidden, this.goesOn = false});
  final LogLookup x;
  final bool hidden;
  final bool goesOn;

  @override
  Widget build(BuildContext context) => Padding(
    padding: const EdgeInsets.only(bottom: 10),
    child: Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        LookupRow(x, goesOn: goesOn),
        if (hidden) ...[const SizedBox(height: 10), const LookupHiddenNote()],
      ],
    ),
  );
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
          if (x.text.isNotEmpty)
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
          if (x.files.isNotEmpty) ...[const SizedBox(height: 6), AttachedFiles(x.files)],
          const SizedBox(height: 4),
          if (footer != null) footer! else Text(x.note, style: TextStyle(fontSize: 11.5, color: c.text3)),
        ],
      ),
    );
  }
}

/// A raised glass card in the conversation.
class _Card extends StatelessWidget {
  const _Card({required this.child});
  final Widget child;

  @override
  Widget build(BuildContext context) {
    final c = context.cc;
    return Container(
      margin: const EdgeInsets.only(bottom: 10),
      padding: const EdgeInsets.all(16),
      decoration: BoxDecoration(
        color: c.glass2,
        borderRadius: BorderRadius.circular(CcSize.mGroupR),
        border: Border.all(color: c.stroke),
      ),
      child: child,
    );
  }
}

/// The Bot's steps of a round in one line, then its delivery.
class _BotRound extends StatelessWidget {
  const _BotRound(this.x, {this.onLog, this.told = false});
  final FlowBot x;
  final bool told;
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
        if (x.delivery != null && !told) _DeliveryCard(card: x.delivery!, response: x.response, onLog: onLog),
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
                      ? l.mTkDeliveryUnchecked(failed.length, card.roundNo)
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
          for (final x in card.checks.where((x) => x.ok)) CheckLine(x.key),
          if (card.repro.noPage case final x?) NoPageLine(noPageLine(l, x), size: 15),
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
