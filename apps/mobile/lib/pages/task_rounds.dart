// 「打开 › 任务信息 › 经过」：每一轮从头到尾（docs/10 §17.16 第 34 条）：什么时候开始、为什么打回、做了哪几步、查过的
// 日志、交出来的是什么。任务页上只有现在这一轮。
import 'package:cupertino_ui/cupertino_ui.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../api/export.dart';
import '../core/logs.dart';
import '../core/theme.dart';
import '../core/ticket.dart';
import '../gen/tokens.dart';
import '../l10n/app_localizations.dart';
import '../ui/page_parts.dart';
import 'ai_teach.dart' show RoundLessons;
import 'log_parts.dart';
import 'review_dock.dart';
import 'task_parts.dart';

class TaskRoundsPage extends ConsumerWidget {
  const TaskRoundsPage({super.key, required this.id, required this.onLog});
  final String id;

  /// 执行日志只有最后一轮的
  final VoidCallback onLog;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final l = L.of(context);
    final read = ref.watch(ticketProvider(id));
    final d = read.value;
    final flow = d == null
        ? const <FlowItem>[]
        : flowOf(d, l, DateTime.now(), ref.watch(ticketLookupsProvider(id)).value ?? const []);
    return TaskSubPage(
      name: l.wbRailHistory,
      title: d?.title ?? '',
      child: d == null
          ? TaskNone(error: read.error, onRetry: () => ref.invalidate(ticketProvider(id)))
          : ListView(
              padding: const EdgeInsets.fromLTRB(16, 0, 16, 40),
              children: [
                for (final x in flow) ...[
                  if (x is FlowBot)
                    for (final r in d.rounds.where((r) => r.roundNo == x.round)) RoundLessons(r.lessons),
                  switch (x) {
                    FlowDivider() => _Divider(x.text),
                    FlowUser() => SaidWords(text: x.text, files: x.files, note: x.note),
                    FlowBot() => _BotRound(x, onLog: x.round == d.rounds.lastOrNull?.roundNo ? onLog : null),
                    FlowLookup() => LookedRow(x.x, hidden: x.hidden, goesOn: true),
                    FlowQueued() => QueuedCard(x),
                  },
                ],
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

/// One look at a server's log, and under the last in a row whether the reader may see what was found.
class LookedRow extends StatelessWidget {
  const LookedRow(this.x, {super.key, required this.hidden, this.goesOn = false});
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
        if (x.delivery != null) DeliveryNote(card: x.delivery!, response: x.response, onLog: onLog),
      ],
    );
  }
}

/// `.dcard`: what the round found and changed, and what was and was not checked.
class DeliveryNote extends StatelessWidget {
  const DeliveryNote({super.key, required this.card, this.response, this.onLog});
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
class QueuedCard extends StatelessWidget {
  const QueuedCard(this.x, {super.key});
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
