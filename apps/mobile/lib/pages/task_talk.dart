// 任务页下半截：和 AI 说过的（docs/10 §17.16 第 25 条）。话去了修它的那段对话，就显示那段里人说的和答的；去了项目对话，
// 就把项目对话里说这件事的那几句也放在这里。没联网时写的先排在最后。
import 'dart:async';

import 'package:cupertino_ui/cupertino_ui.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../api/export.dart';
import '../core/ai_colleague.dart';
import '../core/composer.dart';
import '../core/outbox.dart';
import '../core/theme.dart';
import '../core/ticket.dart' show shortTimeOf;
import '../core/work_detail.dart';
import '../l10n/app_localizations.dart';
import 'ai_colleague_parts.dart';
import 'task_parts.dart';
import 'task_rounds.dart' show LookedRow;

/// 修它的那段对话里只看人说的和 AI 接着答的第一句，它一路做了什么在步骤里
bool Function(AiItem) _answers() {
  var on = false;
  return (x) {
    if (x.kind == AiItemKind.user) return on = true;
    final was = on;
    if (x.kind == AiItemKind.assistant && x.text.isNotEmpty) on = false;
    return was;
  };
}

class TaskTalk extends ConsumerWidget {
  const TaskTalk({super.key, required this.at, this.head = true});
  final WorkKey at;

  /// 是不是写「在项目对话里说过的」
  final bool head;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final l = L.of(context);
    final w = ref.watch(workDetailProvider(at)).value;
    final session = ref.watch(workTalkProvider(at));
    final v = session == null ? null : ref.watch(aiSessionProvider(session));
    final inTask = w?.say?.to.kind == Kind5.task;
    final no = w?.row.no;
    final entries = v == null
        ? const <TopicEntry>[]
        : topicFlow(
            v,
            l,
            only: inTask ? _answers() : saidAbout(at, no),
            queued: inTask ? null : (refs) => (refs ?? const []).any((r) => refersTo(r, at, no)),
          );
    // 修它的那段正在说的一句
    final going = inTask && v?.running == true && entries.every((x) => x is! TopicAnswer || x.text.isEmpty)
        ? v!.detail!.items.where((x) => x.kind == AiItemKind.assistant && x.text.isNotEmpty).lastOrNull
        : null;
    final have = {for (final x in v?.detail?.items ?? const <AiItem>[]) x.id};
    final first = v?.detail?.items.firstOrNull?.id;
    // 对话没读到，或者那几句已经翻到上面去了：用服务端挑好的
    final older = [
      for (final x in w?.said ?? const <WorkSaid>[])
        if (!have.contains(x.id) && (inTask || first == null || x.id < first)) x,
    ];
    final queued = [
      for (final x in ref.watch(outboxProvider))
        if (at.type == WorkRefType.ticket && x.ticket == at.id) x,
    ];
    final project = older.isNotEmpty || (!inTask && entries.isNotEmpty);
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        if (going != null) AiWords(going.text, at: going.at == null ? '' : shortTimeOf(going.at!, l)),
        if (project && head)
          Padding(
            padding: const EdgeInsets.fromLTRB(4, 8, 4, 10),
            child: Text(
              l.workSaid,
              style: TextStyle(fontSize: 13, fontWeight: FontWeight.w600, color: context.cc.text3),
            ),
          ),
        for (final x in older)
          x.by == WorkSaidBy.me
              ? SaidWords(text: x.text, note: x.at == null ? '' : shortTimeOf(x.at!, l))
              : AiWords(x.text, at: x.at == null ? '' : shortTimeOf(x.at!, l)),
        for (final x in entries)
          switch (x) {
            TopicAsked() => Opacity(
              opacity: x.dim ? .7 : 1,
              child: SaidWords(
                text: x.text,
                note: x.note,
                footer: x.withdraw == null
                    ? null
                    : _Withdraw(
                        note: x.note,
                        onTap: () async {
                          await ref.read(aiSessionProvider(session!).notifier).withdraw(x.withdraw!);
                          // back in the input, so nothing typed is lost
                          ref.read(composerDraftProvider(at.id).notifier).put(x.text);
                        },
                      ),
              ),
            ),
            TopicAnswer(state: TopicAnswerState.pending, text: '') => const Padding(
              padding: EdgeInsets.only(bottom: 12),
              child: Align(alignment: Alignment.centerLeft, child: CupertinoActivityIndicator()),
            ),
            TopicAnswer(state: TopicAnswerState.failed) => Padding(
              padding: const EdgeInsets.only(bottom: 12),
              child: Text(x.text, style: TextStyle(fontSize: 14, color: context.cc.inkRed, height: 1.5)),
            ),
            TopicAnswer() => AiWords(x.text, at: x.at),
            TopicLookup() => LookedRow(x.x, hidden: x.hidden),
            TopicCard(:final card) => Padding(
              padding: const EdgeInsets.only(bottom: 12),
              child: AicCard(key: ValueKey(card.id), card: card, sessionId: session!),
            ),
          },
        for (final x in queued)
          Opacity(
            opacity: .75,
            child: SaidWords(
              text: x.text,
              footer: _QueuedNote(
                x,
                onWithdraw: () {
                  unawaited(ref.read(outboxProvider.notifier).remove(x.id));
                  // back in the input, so nothing typed is lost
                  ref.read(composerDraftProvider(at.id).notifier).put(x.text);
                },
                onRetry: () => unawaited(ref.read(outboxProvider.notifier).retry(x.id)),
                onDelete: () => unawaited(ref.read(outboxProvider.notifier).remove(x.id)),
              ),
            ),
          ),
      ],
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
