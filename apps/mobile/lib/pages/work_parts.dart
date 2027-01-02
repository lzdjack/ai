// 全局 AI、项目、任务列表三处共用的零件（docs/10 §17.16 第 39 条；定稿图 `移动端-项目-对话与资料`、`移动端-项目-各种状态`）。
import 'dart:async';

import 'package:cupertino_ui/cupertino_ui.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../api/export.dart';
import '../core/session.dart' show ApiFailure;
import '../core/settings.dart' show ago;
import '../core/theme.dart';
import '../core/work.dart';
import '../gen/tokens.dart';
import '../l10n/app_localizations.dart';
import '../ui/tab_bar.dart';
import '../ui/widgets.dart';
import 'shell_page.dart' show shellTabProvider;

/// 推一页上去；[title] 给下一页的返回按钮用（[backLabel]）
Future<T?> pushPage<T>(BuildContext context, Widget page, {String? title}) =>
    Navigator.of(context).push<T>(CupertinoPageRoute<T>(title: title, builder: (_) => page));

/// 返回按钮写什么：上一页的名字；上一页是底部那几页时，写正看着的项目或那一页
String backLabel(BuildContext context) {
  final l = L.of(context);
  final route = ModalRoute.of(context);
  if (route is CupertinoRouteTransitionMixin && !route.isFirst) {
    if (route.previousTitle.value case final String t) return t;
  }
  final app = ProviderScope.containerOf(context, listen: false);
  return switch (app.read(shellTabProvider)) {
    CcTab.project => switch (app.read(openProjectProvider).id) {
      final id? => app.read(projectNameProvider(id)) ?? l.mPjTitle,
      null => l.mPjTitle,
    },
    CcTab.release => l.shellDockRelease,
    CcTab.skills => l.shellDockSkills,
    _ => l.mGlTitle,
  };
}

/// 蓝底的件数
class WorkCount extends StatelessWidget {
  const WorkCount(this.n, {super.key, this.size = 20});
  final int n;
  final double size;

  @override
  Widget build(BuildContext context) => Container(
    constraints: BoxConstraints(minWidth: size),
    height: size,
    padding: const EdgeInsets.symmetric(horizontal: 5),
    alignment: Alignment.center,
    decoration: BoxDecoration(color: context.cc.btnPriBg, borderRadius: BorderRadius.circular(size / 2)),
    child: Text(
      n > 99 ? '99+' : '$n',
      style: const TextStyle(fontSize: 12, height: 1, fontWeight: FontWeight.w700, color: Color(0xFFFFFFFF)),
    ),
  );
}

/// 对话上面那一行：名字（能返回的前面有箭头）、别的按钮、「任务」
class TalkHead extends StatelessWidget {
  const TalkHead({super.key, required this.title, this.onBack, this.bell, this.waiting = 0, this.onTasks});
  final String title;
  final VoidCallback? onBack;
  final Widget? bell;
  final int waiting;
  final VoidCallback? onTasks;

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    return Padding(
      padding: const EdgeInsets.fromLTRB(18, 4, 18, 0),
      child: SizedBox(
        height: 48,
        child: Row(
          children: [
            Expanded(
              child: Semantics(
                button: onBack != null,
                header: onBack == null,
                child: GestureDetector(
                  behavior: HitTestBehavior.opaque,
                  onTap: onBack,
                  child: SizedBox(
                    height: CcSize.mTouch,
                    child: Row(
                      children: [
                        if (onBack != null) ...[
                          Icon(CupertinoIcons.chevron_left, size: 22, color: c.inkBlue),
                          const SizedBox(width: 4),
                        ],
                        Flexible(
                          child: Text(
                            title,
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                            style: TextStyle(fontSize: 22, fontWeight: FontWeight.w700, color: c.text),
                          ),
                        ),
                      ],
                    ),
                  ),
                ),
              ),
            ),
            if (bell case final b?) ...[const SizedBox(width: 10), b],
            if (onTasks != null) ...[
              const SizedBox(width: 10),
              Semantics(
                button: true,
                label: waiting > 0 ? l.mWorkTasksN(waiting) : l.mWorkTasks,
                excludeSemantics: true,
                onTap: onTasks,
                child: GestureDetector(
                  behavior: HitTestBehavior.opaque,
                  onTap: onTasks,
                  child: Container(
                    height: CcSize.mTouch,
                    padding: const EdgeInsets.symmetric(horizontal: 15),
                    decoration: _round(c),
                    child: Row(
                      children: [
                        Icon(CupertinoIcons.list_bullet, size: 16, color: c.text),
                        const SizedBox(width: 6),
                        Text(
                          l.mWorkTasks,
                          style: TextStyle(fontSize: 14.5, fontWeight: FontWeight.w600, color: c.text),
                        ),
                        if (waiting > 0) ...[const SizedBox(width: 7), WorkCount(waiting)],
                      ],
                    ),
                  ),
                ),
              ),
            ],
          ],
        ),
      ),
    );
  }
}

BoxDecoration _round(CcColors c) => BoxDecoration(
  color: c.glass2,
  borderRadius: BorderRadius.circular(CcSize.mTouch / 2),
  border: Border.all(color: c.stroke),
);

/// 右上角的铃铛；[n] 写数，[dot] 只点个红点
class RoundBell extends StatelessWidget {
  const RoundBell({super.key, required this.label, required this.onTap, this.n = 0, this.dot = false});
  final String label;
  final VoidCallback onTap;
  final int n;
  final bool dot;

  @override
  Widget build(BuildContext context) {
    final c = context.cc;
    return Semantics(
      button: true,
      label: label,
      excludeSemantics: true,
      onTap: onTap,
      child: GestureDetector(
        behavior: HitTestBehavior.opaque,
        onTap: onTap,
        child: Stack(
          clipBehavior: Clip.none,
          children: [
            Container(
              width: CcSize.mTouch,
              height: CcSize.mTouch,
              decoration: _round(c),
              child: Icon(CupertinoIcons.bell, size: 19, color: c.text2),
            ),
            if (n > 0) Positioned(right: -3, top: -3, child: WorkCount(n, size: 18)),
            if (dot)
              Positioned(
                right: 11,
                top: 10,
                child: Container(
                  width: 8,
                  height: 8,
                  decoration: BoxDecoration(color: c.red, shape: BoxShape.circle),
                ),
              ),
          ],
        ),
      ),
    );
  }
}

/// 项目的方块：名字的第一个字
class ProjectTile extends StatelessWidget {
  const ProjectTile(this.name, {super.key, this.size = 38});
  final String name;
  final double size;

  @override
  Widget build(BuildContext context) {
    final c = context.cc;
    return Container(
      width: size,
      height: size,
      alignment: Alignment.center,
      decoration: BoxDecoration(color: tint(c.blue, .15), borderRadius: BorderRadius.circular(size * .29)),
      child: Text(
        name.isEmpty ? '' : name.characters.first.toUpperCase(),
        style: TextStyle(fontSize: size * .42, fontWeight: FontWeight.w700, color: c.inkBlue),
      ),
    );
  }
}

/// 整页只有一句话的：空的、看不到的、没读到的
class CenterSay extends StatelessWidget {
  const CenterSay({super.key, required this.icon, required this.title, this.sub = '', this.action});
  final IconData icon;
  final String title;
  final String sub;
  final (String, VoidCallback)? action;

  @override
  Widget build(BuildContext context) {
    final c = context.cc;
    return Center(
      child: SingleChildScrollView(
        padding: const EdgeInsets.fromLTRB(30, 20, 30, 120),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            Container(
              width: 56,
              height: 56,
              decoration: BoxDecoration(color: c.fill, borderRadius: BorderRadius.circular(18)),
              child: Icon(icon, size: 26, color: c.text2),
            ),
            const SizedBox(height: 16),
            Text(
              title,
              textAlign: TextAlign.center,
              style: TextStyle(fontSize: 19, fontWeight: FontWeight.w700, color: c.text),
            ),
            if (sub.isNotEmpty) ...[
              const SizedBox(height: 8),
              Text(
                sub,
                textAlign: TextAlign.center,
                style: TextStyle(fontSize: 14.5, height: 1.6, color: c.text2),
              ),
            ],
            if (action case (final label, final onTap)) ...[
              const SizedBox(height: 18),
              ConstrainedBox(
                constraints: const BoxConstraints(maxWidth: 220),
                child: CcPrimaryButton(label: label, onPressed: onTap),
              ),
            ],
          ],
        ),
      ),
    );
  }
}

/// 灰色占位，等了一会儿才出现
class WorkSkeleton extends StatefulWidget {
  const WorkSkeleton({super.key, this.rows = 5});
  final int rows;

  @override
  State<WorkSkeleton> createState() => _WorkSkeletonState();
}

class _WorkSkeletonState extends State<WorkSkeleton> {
  var _on = false;
  late final Timer _wait;

  @override
  void initState() {
    super.initState();
    _wait = Timer(const Duration(milliseconds: 300), () => setState(() => _on = true));
  }

  @override
  void dispose() {
    _wait.cancel();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    if (!_on) return const SizedBox(height: 60);
    final c = context.cc;
    Widget bar(double part, double h) => FractionallySizedBox(
      alignment: Alignment.centerLeft,
      widthFactor: part,
      child: Container(
        height: h,
        decoration: BoxDecoration(color: c.fill, borderRadius: BorderRadius.circular(7)),
      ),
    );
    return WorkCard(
      key: const ValueKey('work-skeleton'),
      children: [
        for (var i = 0; i < widget.rows; i++)
          SizedBox(
            height: 60,
            child: Row(
              children: [
                Container(
                  width: 38,
                  height: 38,
                  decoration: BoxDecoration(color: c.fill, shape: BoxShape.circle),
                ),
                const SizedBox(width: 10),
                Expanded(
                  child: Column(
                    mainAxisAlignment: MainAxisAlignment.center,
                    crossAxisAlignment: CrossAxisAlignment.stretch,
                    spacing: 8,
                    children: [bar(.6, 14), bar(.82, 11)],
                  ),
                ),
              ],
            ),
          ),
      ],
    );
  }
}

/// `.dcard`：白底的一组行
class WorkCard extends StatelessWidget {
  const WorkCard({super.key, required this.children});
  final List<Widget> children;

  @override
  Widget build(BuildContext context) {
    final c = context.cc;
    return CcGlass(
      raised: true,
      padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 2),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          for (final (i, w) in children.indexed) ...[if (i > 0) Container(height: 1, color: c.hair), w],
        ],
      ),
    );
  }
}

/// 一组的名字，后面是件数或者一个能点的词
class WorkHead extends StatelessWidget {
  const WorkHead(this.title, {super.key, this.n, this.action});
  final String title;
  final int? n;
  final (String, VoidCallback)? action;

  @override
  Widget build(BuildContext context) {
    final c = context.cc;
    final style = TextStyle(fontSize: 13, fontWeight: FontWeight.w700, color: c.text2);
    return Padding(
      // 有按钮的那行给够点的高度，字还在原来的位置
      padding: action == null ? const EdgeInsets.fromLTRB(4, 16, 4, 6) : const EdgeInsets.fromLTRB(4, 4, 4, 0),
      child: Row(
        children: [
          Expanded(
            child: Row(
              children: [
                Flexible(
                  child: Semantics(header: true, child: Text(title, style: style)),
                ),
                if (n != null) ...[const SizedBox(width: 6), Text('$n', style: style.copyWith(color: c.text3))],
              ],
            ),
          ),
          if (action case (final label, final onTap))
            CupertinoButton(
              padding: const EdgeInsets.only(left: 16),
              minimumSize: const Size(CcSize.mTouch, CcSize.mTouch),
              onPressed: onTap,
              child: Text(
                label,
                style: TextStyle(fontSize: 14, fontWeight: FontWeight.w600, color: c.inkBlue),
              ),
            ),
        ],
      ),
    );
  }
}

/// 资料里的一行：图标、名字、一句说明
class DataLine extends StatelessWidget {
  const DataLine({super.key, required this.icon, required this.title, this.sub = '', this.warn = false, this.onTap});
  final IconData icon;
  final String title;
  final String sub;
  final bool warn;
  final VoidCallback? onTap;

  @override
  Widget build(BuildContext context) {
    final c = context.cc;
    return Semantics(
      button: onTap != null,
      child: GestureDetector(
        behavior: HitTestBehavior.opaque,
        onTap: onTap,
        child: ConstrainedBox(
          constraints: const BoxConstraints(minHeight: 56),
          child: Row(
            children: [
              SizedBox(width: 24, child: Icon(icon, size: 18, color: c.text2)),
              const SizedBox(width: 10),
              Expanded(
                child: Padding(
                  padding: const EdgeInsets.symmetric(vertical: 8),
                  child: Column(
                    mainAxisSize: MainAxisSize.min,
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(
                        title,
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                        style: TextStyle(fontSize: 15, fontWeight: FontWeight.w600, color: c.text),
                      ),
                      if (sub.isNotEmpty) ...[
                        const SizedBox(height: 1),
                        Text(
                          sub,
                          maxLines: 2,
                          overflow: TextOverflow.ellipsis,
                          style: TextStyle(fontSize: 12.5, color: warn ? c.inkOrange : c.text3),
                        ),
                      ],
                    ],
                  ),
                ),
              ),
              if (onTap != null) ...[
                const SizedBox(width: 8),
                Icon(CupertinoIcons.chevron_right, size: 15, color: c.text3),
              ],
            ],
          ),
        ),
      ),
    );
  }
}

/// 一件任务：谁提的、标题、第二行写它现在怎么样；[inProject] 在标题下先写是哪个项目的
class WorkTile extends StatelessWidget {
  const WorkTile(this.row, {super.key, required this.inProject, required this.now, required this.onTap});
  final WorkRow row;
  final bool inProject;
  final DateTime now;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    final line = [
      if (inProject) ?row.project?.name,
      workLineText(l, row.line, now),
    ].where((x) => x.isNotEmpty).join(' · ');
    return Semantics(
      button: true,
      child: GestureDetector(
        behavior: HitTestBehavior.opaque,
        onTap: onTap,
        child: ConstrainedBox(
          constraints: const BoxConstraints(minHeight: 60),
          child: Row(
            children: [
              ExcludeSemantics(
                child: CcAvatar(
                  name: row.by ?? row.title,
                  size: 38,
                  dot: row.warn
                      ? c.orange
                      : switch (row.group) {
                          WorkRowGroup.needsYou => c.blue,
                          WorkRowGroup.going => c.teal,
                          WorkRowGroup.stopped => c.text3,
                          _ => c.green,
                        },
                ),
              ),
              const SizedBox(width: 10),
              Expanded(
                child: Padding(
                  padding: const EdgeInsets.symmetric(vertical: 8),
                  child: Column(
                    mainAxisSize: MainAxisSize.min,
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(
                        row.title,
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                        style: TextStyle(fontSize: 15, fontWeight: FontWeight.w600, color: c.text),
                      ),
                      const SizedBox(height: 2),
                      Text(
                        line,
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                        style: TextStyle(fontSize: 13, color: row.warn ? c.inkOrange : c.text2),
                      ),
                    ],
                  ),
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}

/// 分好组的任务；件数用服务端数的，没翻完也对
class WorkGroups extends StatelessWidget {
  const WorkGroups(this.view, {super.key, required this.inProject, required this.onTap, this.counted = true});
  final WorkView view;
  final bool inProject;
  final ValueChanged<WorkRow> onTap;

  /// 假的时候只数显示出来的（没联网，在手机上自己搜）
  final bool counted;

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final now = DateTime.now();
    final n = view.counts;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        for (final (g, rows) in view.groups) ...[
          WorkHead(
            workGroupText(l, g),
            n: !counted
                ? rows.length
                : switch (g) {
                    WorkRowGroup.needsYou => n.needsYou,
                    WorkRowGroup.going => n.going,
                    WorkRowGroup.stopped => n.stopped,
                    _ => n.done,
                  },
          ),
          WorkCard(
            children: [
              for (final x in rows)
                WorkTile(
                  x,
                  key: ValueKey('${x.ref.type.json}/${x.ref.id}'),
                  inProject: inProject,
                  now: now,
                  onTap: () => onTap(x),
                ),
            ],
          ),
        ],
      ],
    );
  }
}

/// 「没读到新的，下面是 2 分钟前的」：已经有的不清空
class WorkStale extends StatelessWidget {
  const WorkStale({super.key, required this.at, required this.onRetry});
  final DateTime at;
  final VoidCallback onRetry;

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    return Container(
      margin: const EdgeInsets.only(top: 10),
      padding: const EdgeInsets.fromLTRB(14, 8, 8, 8),
      decoration: BoxDecoration(
        color: c.glass2,
        borderRadius: BorderRadius.circular(CcSize.mGroupR),
        border: Border.all(color: tint(c.orange, .45)),
      ),
      child: Row(
        children: [
          Expanded(
            child: Text(
              l.mWorkStale(ago(l, at.toUtc().toIso8601String())),
              style: TextStyle(fontSize: 14, height: 1.5, color: c.text),
            ),
          ),
          const SizedBox(width: 10),
          SoftButton(l.mWorkAgain, onTap: onRetry),
        ],
      ),
    );
  }
}

/// `.chip`：灰底的小按钮
class SoftButton extends StatelessWidget {
  const SoftButton(this.label, {super.key, required this.onTap});
  final String label;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final c = context.cc;
    return Semantics(
      button: true,
      child: GestureDetector(
        behavior: HitTestBehavior.opaque,
        onTap: onTap,
        child: Container(
          constraints: const BoxConstraints(minHeight: CcSize.mTouch),
          padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 10),
          decoration: BoxDecoration(color: c.fill, borderRadius: BorderRadius.circular(14)),
          child: Row(
            mainAxisSize: MainAxisSize.min,
            children: [
              Flexible(
                child: Text(
                  label,
                  style: TextStyle(fontSize: 14, fontWeight: FontWeight.w600, color: c.text),
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}

/// 一份任务列表的各种样子：正在读、没读到、空的、有的。没读到时已经有的留着，上面说一声
class WorkState extends StatelessWidget {
  const WorkState({super.key, required this.read, required this.onRetry, required this.empty, required this.child});
  final AsyncValue<WorkView> read;
  final VoidCallback onRetry;

  /// 一件都没有时
  final Widget empty;
  final Widget Function(WorkView v) child;

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final v = read.value;
    if (v == null) {
      if (!read.hasError) return const Padding(padding: EdgeInsets.only(top: 14), child: WorkSkeleton());
      final f = ApiFailure.from(read.error!);
      return CenterSay(
        icon: f.offline ? CupertinoIcons.wifi_slash : CupertinoIcons.exclamationmark_triangle,
        title: l.mWorkFailed,
        sub: f.offline ? l.mLoginServerDown : f.message,
        action: (l.mWorkAgain, onRetry),
      );
    }
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        if (v.old || (read.hasError && !read.isLoading)) WorkStale(at: v.at, onRetry: onRetry),
        if (v.items.isEmpty) empty else child(v),
      ],
    );
  }
}

/// 搜索框
class WorkSearch extends StatelessWidget {
  const WorkSearch({super.key, required this.controller, required this.placeholder, this.autofocus = false});
  final TextEditingController controller;
  final String placeholder;
  final bool autofocus;

  @override
  Widget build(BuildContext context) {
    final c = context.cc;
    return Container(
      height: CcSize.mInputH,
      padding: const EdgeInsets.symmetric(horizontal: 13),
      decoration: BoxDecoration(
        color: c.well,
        borderRadius: BorderRadius.circular(12),
        border: Border.all(color: c.hair),
      ),
      child: Row(
        children: [
          Icon(CupertinoIcons.search, size: 18, color: c.text3),
          const SizedBox(width: 9),
          Expanded(
            child: CupertinoTextField.borderless(
              controller: controller,
              autofocus: autofocus,
              padding: EdgeInsets.zero,
              placeholder: placeholder,
              placeholderStyle: TextStyle(color: c.text3, fontSize: 15.5),
              style: TextStyle(color: c.text, fontSize: 15.5),
              cursorColor: c.focusRing,
            ),
          ),
        ],
      ),
    );
  }
}
