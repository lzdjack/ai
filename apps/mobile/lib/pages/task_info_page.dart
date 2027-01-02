// 「打开 › 任务信息」（docs/10 §17.16 第 34 条；定稿图 移动端-项目-进行中与发布）：原来工单页右边那一栏的每一块，和不常用的
// 操作。放哪几块、先后照事项的页面配置，没有内容的不显示；做不了的操作不显示，值得说为什么的写一句。每一块显示什么和电脑一样
// （packages/workbench-ui/src/ticket-map.ts 的 rail、ticket-rail.tsx）。
import 'dart:async';

import 'package:cupertino_ui/cupertino_ui.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:url_launcher/url_launcher.dart';

import '../api/export.dart';
import '../core/evidence.dart' show canRetry;
import '../core/item_page.dart';
import '../core/logs.dart';
import '../core/market.dart' show seenAt;
import '../core/release.dart' show deliveryProvider, waitingReleaseProvider;
import '../core/request.dart';
import '../core/session.dart';
import '../core/settings.dart' show connectorsProvider, platformNamesProvider;
import '../core/theme.dart';
import '../core/ticket.dart';
import '../core/ticket_filter.dart' show kindText, valuesText;
import '../core/triage.dart';
import '../core/work_detail.dart';
import '../gen/tokens.dart';
import '../l10n/app_localizations.dart';
import '../ui/page_parts.dart';
import '../tabs/common/evidence_parts.dart' show showRetrySheet;
import 'acceptance_card.dart';
import 'layout_page.dart' show TeamLayout;
import 'log_parts.dart' show showLookupEntries;
import 'request_page.dart';
import 'request_parts.dart' show swapPage;
import 'review_dock.dart';
import 'round_reopen.dart';
import 'same_parts.dart';
import 'task_parts.dart';
import 'task_rounds.dart';
import 'task_second.dart';
import 'task_tabs.dart';
import 'ticket_page.dart';
import 'ticket_triage_parts.dart' show AssigneePickerSheet;

/// 原单在哪收的：连接器的名字（公司 Jira）和平台自己的名字（Jira）
({String name, String platform}) sourceOf(WidgetRef ref, TicketSource? src) {
  final conn = src == null
      ? null
      : ref.watch(connectorsProvider).value?.where((x) => x.id == src.connectorId).firstOrNull;
  final platform = conn == null ? null : ref.watch(platformNamesProvider).value?[conn.pluginId];
  return (name: conn?.name ?? '', platform: platform ?? conn?.name ?? '');
}

/// 原单的网址，能打开的才有
Uri? sourceLink(TicketDetail d) {
  final url = Uri.tryParse(d.source?.url ?? '');
  return url != null && (url.isScheme('https') || url.isScheme('http')) ? url : null;
}

class TaskInfoPage extends ConsumerStatefulWidget {
  const TaskInfoPage({super.key, required this.id, required this.onUnbuilt});
  final String id;
  final VoidCallback onUnbuilt;

  @override
  ConsumerState<TaskInfoPage> createState() => _TaskInfoPageState();
}

class _TaskInfoPageState extends ConsumerState<TaskInfoPage> {
  /// 正在做的那一下
  String? _busy;

  String get _id => widget.id;
  TicketNotifier get _n => ref.read(ticketProvider(_id).notifier);

  Future<bool> _run(String what, Future<void> Function() act) async {
    if (_busy != null) return false;
    setState(() => _busy = what);
    try {
      await act();
      return true;
    } on Object catch (e) {
      if (mounted) {
        await showFailure(context, e is ApiFailure ? e : ApiFailure('app.error', triageErrorText(L.of(context), e)));
      }
      return false;
    } finally {
      if (mounted) {
        setState(() => _busy = null);
        ref.invalidate(workDetailProvider(ticketWork(_id)));
      }
    }
  }

  void _push(Widget page) => unawaited(Navigator.of(context).push(CupertinoPageRoute<void>(builder: (_) => page)));

  void _tab(String tab) => openTaskTab(context, _id, tab, onUnbuilt: widget.onUnbuilt);

  Future<void> _complete(TicketDetail d) async {
    final l = L.of(context);
    final x = d.completion!;
    final trunk = !x.stages.test && !x.stages.production;
    final unconfirmed = x.platformConfirmed == false;
    final remind = !x.delivered && unconfirmed
        ? (trunk ? l.wbRailCompleteRemindTrunkBoth : l.wbRailCompleteRemindBoth)
        : unconfirmed
        ? l.wbRailCompleteRemindPlatform
        : !x.delivered
        ? (trunk ? l.wbRailCompleteRemindTrunk : l.wbRailCompleteRemind)
        : null;
    if (!await confirmDo(
          context,
          remind == null ? l.mTkComplete : l.wbRailCompleteAnyway,
          remind ?? (trunk ? l.wbRailCompleteTrunkHint : l.mTkCompleteSub),
          title: l.mTkComplete,
        ) ||
        !mounted) {
      return;
    }
    await _run('complete', () => _n.complete(confirmUnfinished: remind != null));
  }

  Future<void> _move(TicketDetail d) async {
    final l = L.of(context);
    await _run('move', () async {
      final places = await ref.read(placesProvider.future);
      if (!mounted) return;
      final to = await pickOne(context, l.mTkMove, [
        for (final p in places)
          if (p.id != d.projectId) (p.id, p.name),
      ], none: l.mTkMoveNone);
      if (to != null) await _n.moveTo(to);
    });
  }

  /// 换修的人：和分诊那张卡里改负责人是同一件事
  Future<void> _fixer(TicketDetail d, TicketTriageView view) async {
    final picked = await showCupertinoModalPopup<({String userId, String name, String? always})>(
      context: context,
      builder: (_) => AssigneePickerSheet(candidates: view.assigneeCandidates, ticketNo: d.no),
    );
    if (picked == null || !mounted) return;
    final triage = ref.read(ticketTriageProvider(_id).notifier);
    await _run('fixer', () async {
      await triage.change(view.latest!.id, TriageFieldKey.assignee, picked.userId);
      if (picked.always?.trim() case final always? when always.isNotEmpty) await triage.teach(always);
    });
  }

  Future<void> _recall({required bool keep}) async {
    final l = L.of(context);
    if (!keep && !await confirmDo(context, l.wbRecallCancelSure, l.mTkCancelSub, danger: true, title: l.mTkCancel)) {
      return;
    }
    if (mounted) await _run('recall', () => _n.recall(keep: keep));
  }

  void _toSame(RequestView? said, String? ticket, SameNote? note) {
    // 换成接着修的那一件：这一页和它下面的任务页都换掉
    final nav = Navigator.of(context)..pop();
    swapPage(
      nav.context,
      ticket == null
          ? RequestPage(id: said!.id, onUnbuilt: widget.onUnbuilt)
          : TicketPage(id: ticket, onUnbuilt: widget.onUnbuilt, note: note),
    );
  }

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    final read = ref.watch(ticketProvider(_id));
    final d = read.value;
    if (d == null) {
      return TaskSubPage(
        name: l.mAicTaskInfo,
        title: '',
        child: TaskNone(error: read.error, onRetry: () => ref.invalidate(ticketProvider(_id))),
      );
    }
    final page = ref.watch(itemPageProvider);
    final src = d.source;
    final from = sourceOf(ref, src);
    final opens = placedEntries(page.actions).where((x) => x.id == 'open_source').firstOrNull;
    final link = opens == null ? null : sourceLink(d);
    final delivery = ref.watch(deliveryProvider(_id)).value;
    final triage = ref.watch(ticketTriageProvider(_id)).value;
    final sorted = triage?.latest?.status == TriageResultViewStatus.done;
    final reports = ref.watch(reportsProvider(_id)).value ?? const <RequestView>[];
    final last = d.rounds.lastOrNull;
    final result = resultRound(d);
    final fixers = d.assignees.map((x) => x.displayName).join(l.ikSep);
    final tester = delivery?.people[delivery.testerId];
    final recall = d.sourceRecall;
    final recalled = recall != null && recall.keptAt == null && d.status != TicketDetailStatus.done;
    final noCode =
        d.closeReason == 'no_code_fix' ||
        (d.status == TicketDetailStatus.inReview && last?.delivery?.diagnosis != null);
    final done = d.status == TicketDetailStatus.done;
    final approved = d.status == TicketDetailStatus.approved;
    final confirms = d.platformConfirms;
    final open = [
      for (final x in confirms)
        if (x.status == PlatformConfirmViewStatus.pending) x,
    ];
    final began = d.rounds.firstOrNull?.startedAt;
    final can = {
      for (final a in d.actions)
        if (a.can) a.id,
    };
    final whys = {
      for (final a in d.actions)
        if (!a.can && a.why != null) a.id: a.why!,
    };

    Widget kv(String name, String value, {VoidCallback? onTap, bool dim = false}) =>
        _Row(name, value, dim: dim, onTap: onTap);
    Widget act(String label, String what, VoidCallback go, {bool danger = false, String? sub}) =>
        _Act(label: label, sub: sub, danger: danger, busy: _busy == what, onTap: _busy == null ? go : null);
    Widget say(String text) => Padding(
      padding: const EdgeInsets.symmetric(vertical: 10),
      child: Text(text, style: TextStyle(fontSize: 13.5, color: c.text2, height: 1.6)),
    );

    // 每一块：团队改了名字的用改过的，没有内容的是空的
    final blocks = <String, List<Widget> Function(String? name)>{
      'same': (_) => [SameSection(d: d, reports: reports, onOpen: _toSame)],
      'result': (name) => [
        if (result != null)
          _Group(
            title: name ?? l.wbResultWay,
            rows: [
              kv(l.wbResultStepReceived, [shortTimeOf(began!, l), if (from.name.isNotEmpty) from.name].join(' · ')),
              if (fixers.isNotEmpty) kv(l.wbResultStepOwner(fixers), ''),
              kv(
                result.delivery!.executor == RoundExecutor.human
                    ? l.wbResultStepHuman
                    : result.delivery!.failedChecks?.isNotEmpty ?? false
                    ? l.wbResultStepFixedFailed(result.delivery!.failedChecks!.length)
                    : noCode
                    ? l.wbResultStepNoCode
                    : l.wbResultStepFixed,
                _took(l, result),
              ),
              kv(
                l.wbResultStepWaiting(d.isAssignee ? l.wbResultYou : fixers),
                shortTimeOf(result.delivery!.deliveredAt, l),
              ),
            ],
          ),
      ],
      'logs': (name) => [
        _Group(
          title: name ?? l.logsRailWords,
          rows: [
            for (final x in ref.watch(ticketLookupsProvider(_id)).value ?? const <LogLookup>[])
              kv(
                x.query,
                x.outcome == LogLookupOutcome.found && !x.truncated ? l.logsN(x.found) : lookupResult(l, x),
                dim: x.outcome != LogLookupOutcome.found,
                onTap: x.outcome == LogLookupOutcome.found && x.canSeeRaw
                    ? () => unawaited(showLookupEntries(context, x))
                    : null,
              ),
          ],
        ),
      ],
      'acceptance': (_) => [
        if (last?.acceptance case final x?)
          Padding(
            padding: const EdgeInsets.only(top: 16),
            child: AcceptanceCheckCard(check: x),
          ),
      ],
      'complete': (name) => [
        if (d.completion case final x? when x.can)
          _Group(
            title: name ?? l.ipSideComplete,
            rows: [
              if (x.stages.production)
                kv(
                  l.wbRailCompleteProd,
                  x.prodLive
                      ? l.wbRailCompleteProdLive
                      : x.releasing
                      ? l.wbRailCompleteReleasing
                      : l.wbRailCompleteProdWaiting,
                ),
              if (x.platformConfirmed case final ok?)
                kv(l.wbRailCompletePlatform, ok ? l.wbRailCompletePlatformDone : l.wbRailCompletePlatformWaiting),
              if (!x.releasing) act(l.mTkComplete, 'complete', () => unawaited(_complete(d)), sub: l.mTkCompleteSub),
            ],
          ),
      ],
      'who': (name) => [
        _Group(
          title: name ?? l.wbRailWho,
          rows: [
            kv(
              l.wbRailFixer,
              fixers.isNotEmpty
                  ? fixers
                  : d.missingFixer
                  ? l.wbRailNobody
                  : l.wbRailNone,
              dim: fixers.isEmpty,
              onTap: triage?.latest != null && can.contains('item.change') ? () => unawaited(_fixer(d, triage!)) : null,
            ),
            if (tester != null) kv(l.wbRailTester, tester),
            if (src == null)
              if (d.createdByName case final by?) kv(l.mTiReporter, by),
          ],
        ),
      ],
      'source_fields': (name) => [
        if (d.sourceFields case final f?) ...[
          _Group(
            title: name ?? l.wbRailSourceFields,
            note: from.name.isEmpty ? null : l.wbRailSourceFrom(from.name),
            rows: [
              for (final x in f.items)
                kv(
                  x.name,
                  valuesText(l, x.values.isEmpty ? const [''] : x.values.map((v) => v.text)),
                  dim: x.values.isEmpty,
                ),
            ],
          ),
          Padding(
            padding: const EdgeInsets.fromLTRB(4, 8, 4, 0),
            child: Text(
              // 修完的不再跟着原单变
              done || from.platform.isEmpty
                  ? l.wbRailSourceAtDone(shortTimeOf(f.updatedAt, l))
                  : l.mTiAt(shortTimeOf(f.updatedAt, l), from.platform),
              style: TextStyle(fontSize: 12, color: c.text3, height: 1.6),
            ),
          ),
        ],
      ],
      'plugin_data': (name) => [
        _Group(title: name ?? l.ipSidePluginData, rows: [for (final x in d.pluginData) _Placed(x)]),
      ],
      'came_from': (name) => [
        _Group(
          title: name ?? l.ipSideCameFrom,
          rows: [
            if (link != null)
              kv(
                l.wbRailUsedMaterialSource,
                opens!.name ?? l.mTiOpen(from.platform),
                onTap: () => unawaited(launchUrl(link, mode: LaunchMode.externalApplication)),
              )
            else if (src?.externalKey case final key?)
              kv(l.wbRailUsedMaterialSource, key),
            if (began != null) kv(src == null ? l.mTiCreated : l.mTiCollected, seenAt(DateTime.parse(began), l)),
          ],
        ),
      ],
      'history': (name) => [
        if (d.rounds.isNotEmpty)
          _Group(
            title: name ?? l.wbRailHistory,
            rows: [
              kv(
                l.mTkRounds(d.rounds.length),
                l.mTkSee,
                onTap: () => _push(TaskRoundsPage(id: _id, onLog: () => _tab('log'))),
              ),
              for (final x in d.rounds)
                if (x.review?.result == Result.rejected)
                  kv(
                    d.isAssignee ? l.wbRailRoundRejected(x.roundNo) : l.mTkRoundBack(x.roundNo),
                    shortTimeOf(x.review!.at, l),
                  )
                else if (x.takeover case final t?)
                  kv(l.wbRailTaken(t.byName, x.roundNo), shortTimeOf(t.at, l)),
              if (recalled)
                kv(
                  recall.kind == SourceRecallViewKind.closed ? l.wbRailRecallClosed : l.wbRailRecallRecalled,
                  shortTimeOf(recall.at, l),
                ),
            ],
          ),
      ],
      'fixer_tip': (name) => [
        if (d.missingFixer) _Group(title: name ?? l.wbRailTip, rows: [say(l.wbRailTipBody)]),
      ],
      'env': (name) {
        final envs = delivery?.environments ?? const <Environments>[];
        return [
          _Group(
            title: name ?? l.mTkWhichVersion,
            rows: [for (final x in envs) kv(x.name, x.liveVersion ?? l.wbRailNone, dim: x.liveVersion == null)],
          ),
        ];
      },
      'progress': (name) {
        final trunk = d.stages != null && !d.stages!.test && !d.stages!.production;
        final row = ref.watch(waitingReleaseProvider(_id));
        final release = recalled
            ? (recall.kind == SourceRecallViewKind.closed ? l.wbRailReleaseLockedClosed : l.wbRailReleaseLockedRecalled)
            : noCode
            ? l.wbRailReleaseNone
            : approved || done
            ? (d.completion?.prodLive ?? false ? l.wbRailCompleteProdLive : l.mTkSee)
            : l.wbRailNotStarted;
        final second = last == null ? null : secondState(last);
        return [
          _Group(
            title: name ?? l.wbRailProgress,
            rows: [
              if (noCode || approved || done || d.status == TicketDetailStatus.inReview)
                kv(
                  l.wbRailCodeReview,
                  noCode
                      ? l.wbRailCodeReviewNone
                      : approved || done
                      ? l.wbRailCodeReviewPassed
                      : d.isAssignee
                      ? l.wbRailWaitingYou
                      : l.wbStatusInReviewBy(fixers),
                ),
              if (second != null)
                kv(l.wbRailSecond, switch (second) {
                  SecondState.pending => l.wbRailSecondProgressPending,
                  SecondState.clean => l.wbRailSecondProgressClean,
                  SecondState.failed => l.wbRailSecondProgressFailed,
                  SecondState.found => l.wbRailSecondProgressFound(last!.secondReview!.findings.length),
                }),
              kv(
                trunk ? l.relStepMergeMain : l.wbRailRelease,
                row == null ? release : l.wbRailWaitingYou,
                onTap: (approved || done) && !noCode ? () => _tab('release') : null,
              ),
              for (final x in confirms)
                x.status == PlatformConfirmViewStatus.confirmed
                    ? kv('${x.platform} ${x.key}', l.wbRailPlatformDone(shortTimeOf(x.confirmedAt ?? '', l)))
                    : x.can
                    ? act(
                        l.workDoItemPlatformDone,
                        'platform ${x.externalId}',
                        () => unawaited(_run('platform ${x.externalId}', () => _n.platformDone(x.externalId))),
                        sub: '${x.platform} ${x.key}',
                      )
                    : kv('${x.platform} ${x.key}', l.samePlatformOpen),
              if (confirms.isEmpty)
                kv(
                  l.wbRailPlatform,
                  recalled
                      ? l.wbRailPlatformRecalled
                      : src == null
                      ? l.mTkPlatformNone
                      : noCode || approved || done
                      ? l.wbRailPlatformNotNeeded
                      : l.wbRailNotStarted,
                  dim: true,
                ),
            ],
          ),
        ];
      },
      'used': (name) {
        if (last == null || last.executor != RoundExecutor.bot || done) return const [];
        final env = last.reproEnv;
        final notes = [
          for (final x in last.supplements)
            if (x.requestId == null) x,
        ];
        return [
          _Group(
            title: name ?? l.wbRailUsed,
            rows: [
              kv(l.mTkUsedFrom, src == null ? l.mTkUsedWords : l.wbRailUsedMaterialSource),
              kv(l.wbRailUsedEnv, env.name ?? l.wbRailUsedEnvOff),
              if (env.missing case final gone?)
                say(env.name == null ? l.wbRailUsedEnvMissingNone(gone) : l.wbRailUsedEnvMissing(gone, env.name!)),
              if (notes.isNotEmpty) kv(l.wbRailUsedMine, l.mTkNotes(notes.length)),
              if (last.skills.isNotEmpty)
                kv(
                  l.wbRailUsedRules,
                  last.skills.length == 1
                      ? last.skills.single
                      : l.wbRailUsedRulesMore(last.skills.length, last.skills.first),
                ),
            ],
          ),
        ];
      },
      'next': (name) => [
        _Group(
          title: name ?? l.wbRailNext,
          rows: [
            if (can.contains('item.send_back') && last?.delivery != null)
              act(
                l.mTkReject,
                'back',
                () => unawaited(showRejectSheet(context, _id, last!, words: doubtsDraft(l, last))),
                sub: l.mTkRejectSub,
              ),
            if (canRetry(d)) act(l.mLogRetry, 'retry', () => unawaited(showRetrySheet(context, _id))),
            if (can.contains('item.take_over'))
              act(l.wbTakeoverBtn, 'take', () => unawaited(takeOverHere(context, ref, _id)), sub: l.mTkTakeSub),
            if (can.contains('item.give_back'))
              act(l.mTkGiveBack, 'give', () async {
                final branch = last?.takeover?.branch ?? '';
                if (await confirmDo(context, l.mTkGiveBack, l.wbTakeoverGiveBackBody(branch)) && mounted) {
                  await _run('give', _n.giveBack);
                }
              }),
            if (can.contains('item.restart'))
              act(l.mTkRestart, 'restart', () => unawaited(_run('restart', _n.restart)), sub: l.mTkRestartSub),
            if (can.contains('item.stop'))
              act(l.workDoItemStop, 'stop', () async {
                if (await confirmDo(context, l.workDoItemStop, l.mTkStopSub, danger: true) && mounted) {
                  await _run('stop', _n.stop);
                }
              }),
            if (can.contains('item.move_project')) act(l.mTkMove, 'move', () => unawaited(_move(d))),
            if (recalled && can.contains('item.recall_decide')) ...[
              act(l.wbRecallKeep, 'recall', () => unawaited(_recall(keep: true))),
              act(l.mTkCancel, 'recall', () => unawaited(_recall(keep: false)), danger: true),
            ],
            if (can.contains('item.send_to_pc') && last?.delivery != null)
              act(l.mTkSendToPc, 'pc', () => unawaited(sendToPc(context, ref, _id))),
          ],
        ),
        // 人会找的两样，做不了时说为什么
        for (final k in const ['item.move_project', 'item.take_over'])
          if (!done && d.isAssignee && whys[k] != null)
            Padding(
              padding: const EdgeInsets.fromLTRB(4, 8, 4, 0),
              child: Text(
                '${k == 'item.take_over' ? l.wbTakeoverBtn : l.mTkMove}：${whys[k]}',
                style: TextStyle(fontSize: 12, color: c.text3, height: 1.6),
              ),
            ),
      ],
      'reopen': (name) => [
        if (d.reopen case final x? when can.contains('item.reopen') && last != null)
          _Group(
            title: name ?? l.wbReopenBtn,
            rows: [
              act(
                l.wbReopenBtn,
                'reopen',
                () => unawaited(showReopenSheet(context, _id, last.roundNo, x)),
                sub: x.outdated ? l.wbReopenOutdated : l.wbReopenReady,
              ),
            ],
          ),
      ],
      'recall_tip': (name) => [
        if (recalled && d.isAssignee)
          _Group(
            title: name ?? l.wbRailRecallTip,
            rows: [
              say(
                '${l.wbRecallKeep}${l.wbRailRecallTipKeep}\n${l.mTkCancel}${l.wbRailRecallTipCancel}\n'
                '${l.wbRailRecallTipClosed}',
              ),
            ],
          ),
      ],
      'doubt_tip': (name) => [
        if (last != null && can.contains('item.mark_doubt') && secondState(last) == SecondState.found)
          _Group(title: name ?? l.wbRailDoubtTip, rows: [say(l.wbRailDoubtTipBody)]),
      ],
      'after_confirm': (name) => [
        if (open.isNotEmpty)
          _Group(
            title: name ?? l.wbRailAfterConfirm,
            rows: [
              say(l.wbRailAfterConfirmBody({for (final x in open) x.platform}.join(l.obListSep))),
            ],
          ),
      ],
      'triage_tip': (name) => [
        if (sorted) _Group(title: name ?? l.wbRailTriageTip, rows: [say(l.wbRailTriageTipBody)]),
      ],
      'team': (_) => [
        Padding(
          padding: const EdgeInsets.only(top: 16),
          child: TeamLayout(ticket: d.no, onUnbuilt: widget.onUnbuilt),
        ),
      ],
    };
    final project = ref.watch(placeNamesProvider)[d.projectId];
    return TaskSubPage(
      name: l.mAicTaskInfo,
      title: d.title,
      child: CustomScrollView(
        physics: const AlwaysScrollableScrollPhysics(parent: BouncingScrollPhysics()),
        slivers: [
          CupertinoSliverRefreshControl(
            onRefresh: () {
              ref
                ..invalidate(ticketTriageProvider(_id))
                ..invalidate(reportsProvider(_id))
                ..invalidate(deliveryProvider(_id))
                ..invalidate(ticketLookupsProvider(_id), asReload: true);
              return _n.reload();
            },
          ),
          SliverPadding(
            padding: const EdgeInsets.fromLTRB(16, 0, 16, 40),
            sliver: SliverList.list(
              children: [
                Text(
                  [src?.externalKey ?? d.no, kindText(l, d.kind), d.priority, ?project, ...d.labels].join(' · '),
                  textAlign: TextAlign.center,
                  style: TextStyle(fontSize: 12.5, color: c.text3),
                ),
                for (final e in placedEntries(page.side, kept: keptSide))
                  KeyedSubtree(
                    key: ValueKey(e.id),
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.stretch,
                      children: blocks[e.id]?.call(e.name) ?? const [],
                    ),
                  ),
                if (d.cancelled != null) say(l.workLineDropped),
              ],
            ),
          ),
        ],
      ),
    );
  }

  /// 用了多久，中间停过、断过几次
  String _took(L l, TicketRound r) {
    if ((r.stops ?? 0) > 0) return l.wbResultStepStopped(r.stops!);
    if (r.resumed > 0) return l.wbResultStepResumed(r.resumed);
    final min = DateTime.parse(r.delivery!.deliveredAt).difference(DateTime.parse(r.startedAt)).inMinutes;
    return l.wbResultStepTook(min ~/ 60, min % 60);
  }
}

/// 从几个里选一个
Future<String?> pickOne(BuildContext context, String title, List<(String, String)> options, {required String none}) =>
    showCupertinoModalPopup<String>(
      context: context,
      builder: (sheet) {
        final c = sheet.cc;
        return CcSheet(
          children: [
            Padding(
              padding: const EdgeInsets.fromLTRB(4, 2, 4, 10),
              child: Text(
                title,
                style: TextStyle(fontSize: 20, fontWeight: FontWeight.w700, color: c.text),
              ),
            ),
            if (options.isEmpty)
              Padding(
                padding: const EdgeInsets.all(12),
                child: Text(none, style: TextStyle(fontSize: 14, color: c.text3)),
              )
            else
              CcCard(
                children: [
                  for (final (id, name) in options)
                    _Act(label: name, plain: true, onTap: () => Navigator.of(sheet).pop(id)),
                ],
              ),
          ],
        );
      },
    );

/// 一组：安静的标题，下面几行；没有行就不显示
class _Group extends StatelessWidget {
  const _Group({required this.title, required this.rows, this.note});
  final String title;
  final String? note;
  final List<Widget> rows;

  @override
  Widget build(BuildContext context) {
    final c = context.cc;
    if (rows.isEmpty) return const SizedBox.shrink();
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Padding(
          padding: const EdgeInsets.fromLTRB(4, 16, 4, 7),
          child: Row(
            children: [
              Expanded(
                child: Text(title, style: TextStyle(fontSize: 13, color: c.text3)),
              ),
              if (note != null) Text(note!, style: TextStyle(fontSize: 12, color: c.text3)),
            ],
          ),
        ),
        CcCard(children: rows),
      ],
    );
  }
}

/// 一个操作，按钮是一行字
class _Act extends StatelessWidget {
  const _Act({
    required this.label,
    required this.onTap,
    this.sub,
    this.danger = false,
    this.busy = false,
    this.plain = false,
  });
  final String label;
  final String? sub;
  final bool danger;
  final bool busy;
  final bool plain;
  final VoidCallback? onTap;

  @override
  Widget build(BuildContext context) {
    final c = context.cc;
    return MergeSemantics(
      child: Semantics(
        button: true,
        child: GestureDetector(
          behavior: HitTestBehavior.opaque,
          onTap: onTap,
          child: ConstrainedBox(
            constraints: const BoxConstraints(minHeight: CcSize.mRowH),
            child: Row(
              children: [
                Expanded(
                  child: Padding(
                    padding: const EdgeInsets.symmetric(vertical: 9),
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text(
                          label,
                          style: TextStyle(
                            fontSize: 15,
                            fontWeight: FontWeight.w500,
                            color: danger
                                ? c.inkRed
                                : plain
                                ? c.text
                                : c.inkBlue,
                          ),
                        ),
                        if (sub case final s?) Text(s, style: TextStyle(fontSize: 12.5, color: c.text3, height: 1.5)),
                      ],
                    ),
                  ),
                ),
                if (busy) const CupertinoActivityIndicator(radius: 8),
              ],
            ),
          ),
        ),
      ),
    );
  }
}

/// 插件放在这件上的一样东西（docs/10 §7.5）：是谁的、什么时候改的写在下面
class _Placed extends StatelessWidget {
  const _Placed(this.x);
  final PluginItemData x;

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    final long = x.type == PluginItemDataType.text;
    final value = switch (x.value) {
      true => l.mkLkYes,
      false => l.mkLkNo,
      final v when x.type == PluginItemDataType.datetime => shortTimeOf('$v', l),
      final v => '$v',
    };
    final note = [
      x.moduleName,
      if (x.live) ...[?x.by, shortTimeOf(x.updatedAt, l)] else l.wbRailPluginDataOff,
    ].join(' · ');
    return MergeSemantics(
      child: Padding(
        padding: const EdgeInsets.symmetric(vertical: 10),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          spacing: 3,
          children: [
            Row(
              children: [
                Expanded(
                  child: Text(x.title, style: TextStyle(fontSize: 15, color: c.text)),
                ),
                if (!long)
                  Text(
                    value,
                    style: TextStyle(fontSize: 15, fontWeight: FontWeight.w600, color: c.text),
                  ),
              ],
            ),
            if (long) Text(value, style: TextStyle(fontSize: 15, color: c.text2, height: 1.45)),
            Text(note, style: TextStyle(fontSize: 12, color: c.text3)),
          ],
        ),
      ),
    );
  }
}

/// 名字和它的内容；长的换行，蓝色的点得开
class _Row extends StatelessWidget {
  const _Row(this.name, this.value, {this.dim = false, this.onTap});
  final String name;
  final String value;
  final bool dim;
  final VoidCallback? onTap;

  @override
  Widget build(BuildContext context) {
    final c = context.cc;
    final row = Container(
      constraints: const BoxConstraints(minHeight: 44),
      padding: const EdgeInsets.symmetric(vertical: 8),
      child: Row(
        children: [
          if (value.isEmpty)
            Expanded(
              child: Text(name, style: TextStyle(fontSize: 15, color: c.text)),
            )
          else ...[
            ConstrainedBox(
              constraints: const BoxConstraints(maxWidth: 180),
              child: Text(name, style: TextStyle(fontSize: 15, color: c.text)),
            ),
            const SizedBox(width: 16),
            Expanded(
              child: Text(
                value,
                textAlign: TextAlign.right,
                style: TextStyle(
                  fontSize: 15,
                  color: onTap != null
                      ? c.inkBlue
                      : dim
                      ? c.text3
                      : c.text2,
                ),
              ),
            ),
          ],
        ],
      ),
    );
    if (onTap == null) return MergeSemantics(child: row);
    return MergeSemantics(
      child: Semantics(
        button: true,
        child: GestureDetector(behavior: HitTestBehavior.opaque, onTap: onTap, child: row),
      ),
    );
  }
}
