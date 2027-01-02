// 底部第二个「项目」（docs/10 §17.16 第 20、39 条；定稿图 `移动端-项目-对话与资料` 第 2、3 屏）：先选项目，再进这个项目的对话。
// 对话就是本人在这个项目里的那一段；右上角进这个项目的任务。
import 'dart:async';

import 'package:cupertino_ui/cupertino_ui.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../api/export.dart';
import '../core/ai_colleague.dart' show aiSessionsProvider;
import '../core/notices.dart';
import '../core/session.dart';
import '../core/settings.dart' show projectsProvider;
import '../core/theme.dart';
import '../core/work.dart';
import '../gen/tokens.dart';
import '../l10n/app_localizations.dart';
import '../ui/tab_bar.dart';
import '../ui/widgets.dart';
import 'ai_colleague_parts.dart';
import 'settings_page.dart';
import 'shell_page.dart' show shellTabProvider;
import 'work_page.dart';
import 'work_parts.dart';

/// 「项目」：选了哪个就是哪个的对话，没选是名单
class ProjectTab extends ConsumerWidget {
  const ProjectTab({super.key, required this.onBell, required this.onUnbuilt});
  final VoidCallback onBell;
  final VoidCallback onUnbuilt;

  @override
  Widget build(BuildContext context, WidgetRef ref) => switch (ref.watch(openProjectProvider.select((o) => o.id))) {
    final id? => ProjectTalk(key: ValueKey(id), id: id, onUnbuilt: onUnbuilt),
    null => ProjectList(onBell: onBell),
  };
}

/// 谁看得到：「你、王芳」「只有你」「你、王芳、李娜 等 7 人」
String projectPeople(L l, ProjectRow p, String? me) {
  final names = [for (final n in p.people.names) n == me ? l.mPjYou : n];
  if (names.remove(l.mPjYou)) names.insert(0, l.mPjYou);
  if (p.people.total <= 1 && names.length == 1 && names.first == l.mPjYou) return l.mPjOnlyYou;
  final text = names.join(l.ikSep);
  return p.people.total > names.length ? l.mPjPeopleMore(p.people.total, text) : text;
}

class ProjectList extends ConsumerStatefulWidget {
  const ProjectList({super.key, required this.onBell});
  final VoidCallback onBell;

  @override
  ConsumerState<ProjectList> createState() => _ProjectListState();
}

class _ProjectListState extends ConsumerState<ProjectList> {
  /// 这次进来时的先后：看着的时候不跳，下次进来再重排
  List<String> _order = const [];

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    final auth = ref.watch(authProvider);
    final me = auth.me?.displayName;
    final unread = (ref.watch(noticesProvider).value?.unread ?? auth.workspace?.unreadNotifications ?? 0) > 0;
    final read = ref.watch(projectsProvider);
    final online = ref.watch(onlineProvider);
    final all = read.value;
    if (all != null) {
      final ids = [for (final p in all) p.id];
      _order = _order.isEmpty
          ? ids
          : [
              for (final id in ids)
                if (!_order.contains(id)) id,
              for (final id in _order)
                if (ids.contains(id)) id,
            ];
    }
    final by = {for (final p in all ?? const <ProjectRow>[]) p.id: p};
    Future<void> again() async {
      ref.invalidate(projectsProvider, asReload: true);
      try {
        await ref.read(projectsProvider.future);
      } on Object {
        // 下面照 provider 的错误显示
      }
    }

    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Row(
          children: [
            Expanded(
              child: TalkHead(
                title: l.mPjTitle,
                bell: Row(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    RoundBell(label: l.mPjNotices, dot: unread, onTap: widget.onBell),
                    const SizedBox(width: 10),
                    Semantics(
                      button: true,
                      label: l.mPjSettings,
                      excludeSemantics: true,
                      onTap: () => unawaited(pushPage<void>(context, const SettingsPage())),
                      child: GestureDetector(
                        onTap: () => unawaited(pushPage<void>(context, const SettingsPage())),
                        child: CcAvatar(name: me ?? '', size: CcSize.mTouch),
                      ),
                    ),
                  ],
                ),
              ),
            ),
          ],
        ),
        Expanded(
          child: all == null
              ? read.hasError
                    ? CenterSay(
                        icon: CupertinoIcons.exclamationmark_triangle,
                        title: l.mPjFailed,
                        sub: switch (ApiFailure.from(read.error!)) {
                          ApiFailure(offline: true) => l.mLoginServerDown,
                          final f => f.message,
                        },
                        action: (l.mWorkAgain, () => unawaited(again())),
                      )
                    : const Padding(padding: EdgeInsets.fromLTRB(18, 10, 18, 0), child: WorkSkeleton(rows: 4))
              : all.isEmpty
              ? CenterSay(icon: CupertinoIcons.folder, title: l.mPjNone, sub: l.mPjNoneSub)
              : CustomScrollView(
                  physics: const BouncingScrollPhysics(parent: AlwaysScrollableScrollPhysics()),
                  slivers: [
                    CupertinoSliverRefreshControl(onRefresh: again),
                    SliverPadding(
                      padding: const EdgeInsets.fromLTRB(18, 10, 18, 24 + CcSize.mTabbarH + 20),
                      sliver: SliverList.list(
                        children: [
                          if (!online)
                            Padding(
                              padding: const EdgeInsets.only(bottom: 10),
                              child: CcPill(
                                icon: CupertinoIcons.wifi_slash,
                                iconColor: c.inkOrange,
                                text: l.mLoginServerDown,
                              ),
                            ),
                          WorkCard(
                            children: [
                              for (final p in _order.map((id) => by[id]!))
                                _ProjectLine(
                                  key: ValueKey(p.id),
                                  p,
                                  people: projectPeople(l, p, me),
                                  onTap: () => ref.read(openProjectProvider.notifier).open(p.id),
                                ),
                            ],
                          ),
                        ],
                      ),
                    ),
                  ],
                ),
        ),
      ],
    );
  }
}

class _ProjectLine extends StatelessWidget {
  const _ProjectLine(this.p, {super.key, required this.people, required this.onTap});
  final ProjectRow p;
  final String people;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final c = context.cc;
    return Semantics(
      button: true,
      child: GestureDetector(
        behavior: HitTestBehavior.opaque,
        onTap: onTap,
        child: ConstrainedBox(
          constraints: const BoxConstraints(minHeight: 60),
          child: Row(
            children: [
              ExcludeSemantics(child: ProjectTile(p.name)),
              const SizedBox(width: 12),
              Expanded(
                child: Padding(
                  padding: const EdgeInsets.symmetric(vertical: 8),
                  child: Column(
                    mainAxisSize: MainAxisSize.min,
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(
                        p.name,
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                        style: TextStyle(fontSize: 16, fontWeight: FontWeight.w600, color: c.text),
                      ),
                      const SizedBox(height: 1),
                      Text(
                        people,
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                        style: TextStyle(fontSize: 12.5, color: c.text3),
                      ),
                    ],
                  ),
                ),
              ),
              if (p.needsYou > 0) ...[const SizedBox(width: 10), WorkCount(p.needsYou, size: 22)],
            ],
          ),
        ),
      ),
    );
  }
}

/// 一个项目的对话
class ProjectTalk extends ConsumerWidget {
  const ProjectTalk({super.key, required this.id, required this.onUnbuilt});
  final String id;
  final VoidCallback onUnbuilt;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final l = L.of(context);
    final open = ref.watch(openProjectProvider);
    final name = ref.watch(projectNameProvider(id)) ?? '';
    final row = ref.watch(projectsProvider).value?.where((p) => p.id == id).firstOrNull;
    final made = ref.watch(projectSessionProvider(id));
    final lost = made.hasError && !ApiFailure.from(made.error!).offline && _gone(ApiFailure.from(made.error!));
    // 说过话的项目，没等打开的回话就先显示
    final known = ref
        .watch(aiSessionsProvider)
        .value
        ?.where((s) => s.kind == AiSessionSummaryKind.project && s.project?.id == id)
        .firstOrNull
        ?.id;
    final session = lost ? null : made.value ?? known;
    void back() {
      ref.read(openProjectProvider.notifier).close();
      if (open.fromHome) ref.read(shellTabProvider.notifier).select(CcTab.ai);
    }

    return PopScope(
      canPop: false,
      onPopInvokedWithResult: (did, _) {
        if (!did) back();
      },
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          TalkHead(
            title: name.isEmpty ? l.mPjTitle : name,
            onBack: back,
            waiting: row?.needsYou ?? 0,
            onTasks: lost
                ? null
                : () => unawaited(
                    pushPage<void>(
                      context,
                      WorkPage(project: id, onUnbuilt: onUnbuilt),
                      title: l.mWorkTasks,
                    ),
                  ),
          ),
          Expanded(
            child: session != null
                ? Stack(
                    children: [
                      Positioned.fill(
                        child: AicFeed(
                          sessionId: session,
                          onUnbuilt: onUnbuilt,
                          project: id,
                          at: open.at,
                          onAt: ref.read(openProjectProvider.notifier).arrived,
                          bottom: 106 + CcSize.mInputH + 14,
                        ),
                      ),
                      Positioned(
                        left: 14,
                        right: 14,
                        bottom: 106,
                        child: AicComposer(sessionId: session, placeholder: name.isEmpty ? l.mAicPh : l.mPjPh(name)),
                      ),
                    ],
                  )
                : lost
                ? CenterSay(
                    icon: CupertinoIcons.eye_slash,
                    title: l.mPjGone,
                    sub: l.mPjGoneSub,
                    action: (
                      l.mPjBack,
                      () {
                        ref.invalidate(projectsProvider);
                        ref.read(openProjectProvider.notifier).close();
                      },
                    ),
                  )
                : made.hasError
                ? CenterSay(
                    icon: CupertinoIcons.exclamationmark_triangle,
                    title: l.aicFailed,
                    sub: switch (ApiFailure.from(made.error!)) {
                      ApiFailure(offline: true) => l.mLoginServerDown,
                      final f => f.message,
                    },
                    action: (l.mWorkAgain, () => ref.invalidate(projectSessionProvider(id))),
                  )
                : const Center(child: CupertinoActivityIndicator()),
          ),
        ],
      ),
    );
  }
}

/// 删了，或者不在这个项目里：服务端说同一句
bool _gone(ApiFailure f) => f.code.endsWith('.not_found') || f.code == 'http.404';
