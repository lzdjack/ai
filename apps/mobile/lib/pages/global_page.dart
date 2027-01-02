// 底部第一个「全局 AI」（docs/10 §17.16 第 8、14、39 条；定稿图 `移动端-项目-对话与资料` 第 1 屏、`移动端-项目-各种状态`
// 第 3 屏）：只查和分派，要改的交给那个项目去做。右上角是动态和所有项目里和我有关的任务。
import 'dart:async';

import 'package:cupertino_ui/cupertino_ui.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../api/export.dart';
import '../core/ai_colleague.dart';
import '../core/settings.dart' show projectsProvider;
import '../core/theme.dart';
import '../core/tickets.dart' show lastNight, ticketsProvider;
import '../core/work.dart';
import '../gen/tokens.dart';
import '../l10n/app_localizations.dart';
import '../ui/widgets.dart';
import 'ai_colleague_parts.dart';
import 'ai_feed_page.dart';
import 'ai_teach.dart' show TeamTaughtRow;
import 'work_page.dart';
import 'work_parts.dart';

/// 第一次打开给的例子：点了直接问；有 [fill] 的先写进输入框等人补
typedef _Example = ({String label, String? fill});

/// 照你有的项目写；没有项目时只剩一个
List<_Example> _examples(List<ProjectRow> projects, L l) => [
  if (projects.firstOrNull case final p?) (label: l.mGlExFix(p.name), fill: l.mGlExFixFill(p.name)),
  (label: l.mGlExWaiting, fill: null),
  if (projects.elementAtOrNull(1) ?? projects.firstOrNull case final p?)
    (label: l.mGlExReleased(p.name), fill: null),
];

class GlobalTab extends ConsumerWidget {
  const GlobalTab({super.key, required this.onUnbuilt});
  final VoidCallback onUnbuilt;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final l = L.of(context);
    final c = context.cc;
    final sessions = ref.watch(aiSessionsProvider);
    final main = sessions.value?.where((s) => s.kind == AiSessionSummaryKind.main).firstOrNull;
    final news = ref.watch(aiFeedProvider(Filter.all)).value?.unreadCount ?? 0;
    final v = main == null ? null : ref.watch(aiSessionProvider(main.id));
    // 第一次打开：什么都没说过，也没有别的东西要摆在对话里（定时的结果、昨晚做完的、AI 要问的）
    final first =
        ref.watch(mainOffersProvider).isEmpty &&
        lastNight(ref.watch(ticketsProvider).value ?? const [], DateTime.now()) == null &&
        (ref.watch(aiRoutinesProvider).value?.isEmpty ?? false) &&
        v?.detail != null &&
        v!.detail!.items.isEmpty &&
        v.detail!.queued.isEmpty &&
        v.detail!.turn == null &&
        v.sent.isEmpty;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        TalkHead(
          title: l.mGlTitle,
          bell: RoundBell(
            label: news > 0 ? l.mGlFeedN(news) : l.aicFeedTitle,
            n: news,
            onTap: () => unawaited(pushPage<void>(context, AiFeedPage(onUnbuilt: onUnbuilt), title: l.aicFeedTitle)),
          ),
          waiting: ref.watch(workWaitingProvider),
          onTasks: () => unawaited(pushPage<void>(context, WorkPage(onUnbuilt: onUnbuilt), title: l.mWorkTasks)),
        ),
        Expanded(
          child: main == null
              ? Center(
                  child: sessions.hasError
                      ? CupertinoButton(
                          onPressed: () => ref.invalidate(aiSessionsProvider),
                          child: Text(l.aicFailed, style: TextStyle(fontSize: 14, color: c.text2)),
                        )
                      : const CupertinoActivityIndicator(),
                )
              : Stack(
                  children: [
                    Positioned.fill(
                      child: first
                          ? _FirstOpen(sessionId: main.id)
                          : AicFeed(
                              sessionId: main.id,
                              hello: true,
                              onUnbuilt: onUnbuilt,
                              // 输入框离底 106，下面是菜单
                              bottom: 106 + CcSize.mInputH + 14,
                            ),
                    ),
                    Positioned(
                      left: 14,
                      right: 14,
                      bottom: 106,
                      child: AicComposer(sessionId: main.id, placeholder: l.mGlPh),
                    ),
                  ],
                ),
        ),
      ],
    );
  }
}

class _FirstOpen extends ConsumerStatefulWidget {
  const _FirstOpen({required this.sessionId});
  final String sessionId;

  @override
  ConsumerState<_FirstOpen> createState() => _FirstOpenState();
}

class _FirstOpenState extends ConsumerState<_FirstOpen> {
  var _busy = false;
  String? _error;

  Future<void> _ask(String q) async {
    if (_busy) return;
    final l = L.of(context);
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      await ref.read(aiSessionProvider(widget.sessionId).notifier).send(q);
    } on Object catch (e) {
      if (mounted) setState(() => _error = aicError(l, e));
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    final projects = ref.watch(projectsProvider).value ?? const <ProjectRow>[];
    return ListView(
      padding: const EdgeInsets.fromLTRB(18, 70, 18, 106 + CcSize.mInputH + 14),
      children: [
        Text(
          l.mGlFirstTitle,
          style: TextStyle(fontSize: 24, fontWeight: FontWeight.w700, color: c.text),
        ),
        const SizedBox(height: 8),
        Text(l.mGlFirstSub, style: TextStyle(fontSize: 14.5, height: 1.6, color: c.text2)),
        const SizedBox(height: 18),
        for (final x in _examples(projects, l))
          Padding(
            padding: const EdgeInsets.only(bottom: 10),
            child: Semantics(
              button: true,
              child: GestureDetector(
                behavior: HitTestBehavior.opaque,
                onTap: _busy
                    ? null
                    : x.fill == null
                    ? () => unawaited(_ask(x.label))
                    : () => ref.read(aiDraftProvider(widget.sessionId).notifier).put(x.fill!),
                child: CcGlass(
                  raised: true,
                  padding: const EdgeInsets.symmetric(horizontal: 15, vertical: 13),
                  child: Text(x.label, style: TextStyle(fontSize: 15, height: 1.4, color: c.text)),
                ),
              ),
            ),
          ),
        if (_error case final e?) Text(e, style: TextStyle(fontSize: 13, color: c.inkRed)),
        const Padding(padding: EdgeInsets.only(top: 8), child: TeamTaughtRow()),
      ],
    );
  }
}
