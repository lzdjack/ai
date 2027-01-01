// 打回时顺手记（SE8，定稿图 `移动端-AI同事-教它一次` screen 5，packages/workbench-ui/src/always.tsx）：审核和复测的
// 打回弹层里那一行勾选，和打回以后页面上边说的那句。
import 'dart:async';

import 'package:cupertino_ui/cupertino_ui.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../core/lessons.dart';
import '../core/theme.dart';
import '../core/ticket.dart';
import '../core/triage.dart' show triageProjectsProvider;
import '../l10n/app_localizations.dart';
import '../ui/page_parts.dart';
import '../ui/widgets.dart';

/// 「以后修审批都这样」：默认不勾，没写意见或写得太长时灰掉；不知道单在哪时不出现
class AlwaysRow extends ConsumerWidget {
  const AlwaysRow({super.key, required this.ticketId, required this.on, required this.text, required this.onChanged});
  final String ticketId;
  final bool on;

  /// 写的意见
  final String text;
  final ValueChanged<bool> onChanged;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final project = ref.watch(ticketProvider(ticketId)).value?.projectId;
    final place = ref.watch(triageProjectsProvider).value?.where((p) => p.id == project).firstOrNull?.name;
    if (place == null) return const SizedBox.shrink();
    final can = canAlways(text);
    return Padding(
      padding: const EdgeInsets.only(top: 12),
      child: CcCheckbox(
        value: on && can,
        strong: true,
        label: L.of(context).wbRejectAlways(place),
        onChanged: can ? onChanged : null,
      ),
    );
  }
}

/// 打回成功以后记这一句；弹层关了也接着做完
void rememberAlways(WidgetRef ref, L l, {required String ticketId, required String text}) {
  final project = ref.read(ticketProvider(ticketId)).value?.projectId;
  if (project == null || !canAlways(text)) return;
  unawaited(ref.read(saidProvider.notifier).always(l, text: text, projectId: project, ticketId: ticketId));
}

/// 记没记成：在页面上边停几秒，点一下就收
class SaidToast extends ConsumerStatefulWidget {
  const SaidToast({super.key});

  @override
  ConsumerState<SaidToast> createState() => _SaidToastState();
}

class _SaidToastState extends ConsumerState<SaidToast> {
  Timer? _away;

  @override
  void dispose() {
    _away?.cancel();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final clear = ref.read(saidProvider.notifier).clear;
    ref.listen(saidProvider, (_, x) {
      _away?.cancel();
      if (x != null) _away = Timer(const Duration(seconds: 6), clear);
    });
    final said = ref.watch(saidProvider);
    if (said == null) return const SizedBox.shrink();
    final c = context.cc;
    final (icon, color) = switch (said.tone) {
      SaidTone.ok => (CupertinoIcons.checkmark_circle_fill, c.inkGreen),
      SaidTone.wait => (CupertinoIcons.clock, c.inkOrange),
      SaidTone.bad => (CupertinoIcons.exclamationmark_triangle, c.inkOrange),
    };
    return CcTopToast(
      icon: icon,
      color: color,
      text: said.text,
      onTap: clear,
      action: said.run == null
          ? null
          : (L.of(context).kindsUndo, () => unawaited(ref.read(saidProvider.notifier).undo(L.of(context), said.run!))),
    );
  }
}
