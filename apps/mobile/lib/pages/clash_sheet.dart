// 「刚刚被改过」的底部面板（定稿图 `移动端-AI同事-两边同时改`）：盖在所有页面上，看两边再选（core/clash.dart）。
import 'package:cupertino_ui/cupertino_ui.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../core/clash.dart';
import '../core/theme.dart';
import '../core/tickets.dart' show shortTime;
import '../l10n/app_localizations.dart';
import '../ui/page_parts.dart';
import '../ui/widgets.dart';

class ClashHost extends ConsumerWidget {
  const ClashHost({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final at = ref.watch(clashProvider).firstOrNull?.clash;
    if (at == null) return const SizedBox.shrink();
    final l = L.of(context);
    final c = context.cc;
    final pick = ref.read(clashProvider.notifier).pick;
    return Stack(
      children: [
        GestureDetector(
          behavior: HitTestBehavior.opaque,
          onTap: () => pick(false),
          child: ColoredBox(
            color: CupertinoDynamicColor.resolve(kCupertinoModalBarrierColor, context),
            child: const SizedBox.expand(),
          ),
        ),
        Align(
          alignment: Alignment.bottomCenter,
          child: CcSheet(
            footer: Padding(
              padding: const EdgeInsets.only(top: 16),
              child: Row(
                children: [
                  Expanded(
                    child: CcPrimaryButton(label: l.clashKeep, secondary: true, onPressed: () => pick(false)),
                  ),
                  const SizedBox(width: 8),
                  Expanded(
                    child: CcPrimaryButton(label: l.clashUseMine, onPressed: () => pick(true)),
                  ),
                ],
              ),
            ),
            children: [
              Text(
                l.clashTitle,
                style: TextStyle(fontSize: 18, fontWeight: FontWeight.w700, color: c.text),
              ),
              const SizedBox(height: 4),
              Text(
                l.clashSub(at.at == null ? '' : shortTime(at.at!, l, DateTime.now()), at.by ?? l.clashSomeone),
                style: TextStyle(fontSize: 14, height: 1.55, color: c.text2),
              ),
              for (final s in _spots(at)) ...[
                const SizedBox(height: 14),
                Text(
                  _label(l, at, s.key),
                  style: TextStyle(fontSize: 14.5, fontWeight: FontWeight.w600, color: c.text),
                ),
                _Side(label: l.clashNow, text: _text(l, at, s.now)),
                _Side(label: l.clashMine, text: _text(l, at, s.mine), mine: true),
              ],
            ],
          ),
        ),
      ],
    );
  }
}

class _Side extends StatelessWidget {
  const _Side({required this.label, required this.text, this.mine = false});
  final String label;
  final String text;
  final bool mine;

  @override
  Widget build(BuildContext context) {
    final c = context.cc;
    return Container(
      margin: const EdgeInsets.only(top: 10),
      padding: const EdgeInsets.symmetric(horizontal: 13, vertical: 11),
      decoration: BoxDecoration(
        color: c.fill,
        borderRadius: BorderRadius.circular(14),
        border: Border.all(color: mine ? c.focusRing : c.hair),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(label, style: TextStyle(fontSize: 12, color: c.text3)),
          const SizedBox(height: 3),
          Text(text, style: TextStyle(fontSize: 14.5, height: 1.55, color: c.text)),
        ],
      ),
    );
  }
}

/// 一组设置里两边不一样的几项，一项一处
Iterable<({String key, Object? now, Object? mine})> _spots(Clash c) sync* {
  for (final f in c.fields) {
    if (f.now case final Map<Object?, Object?> now when f.mine is Map) {
      final mine = f.mine! as Map<Object?, Object?>;
      for (final k in {...now.keys, ...mine.keys}) {
        yield (key: '$k', now: now[k], mine: mine[k]);
      }
    } else {
      yield (key: f.field, now: f.now, mine: f.mine);
    }
  }
}

/// 手机上能改的几处（电脑上全部的在 packages/workbench-ui/src/oplog-diff.ts）
String _label(L l, Clash c, String key) => switch (key) {
  _ when c.names[key] != null => c.names[key]!,
  'name' => l.olKeyName,
  'description' => l.olKeyDescription,
  'body' => l.olKeyBody,
  'default_branch' => l.olKeyDefaultBranch,
  'package_manager' => l.olKeyPackageManager,
  'build_command' => l.olKeyBuildCommand,
  'test_command' => l.olKeyTestCommand,
  'enabled' => l.olKeyEnabled,
  'ask' => l.olKeyAsk,
  'learn_from_feedback' => l.olFieldLearnFromFeedback,
  'join_same' => l.olFieldJoinSame,
  _ => l.olFieldOther,
};

String _text(L l, Clash c, Object? v) => switch (v) {
  null || '' => l.olValUnset,
  final bool on => on ? l.olValOn : l.olValOff,
  final List<Object?> all => all.map((x) => _text(l, c, x)).join(l.olValSep),
  final Map<Object?, Object?> _ => l.olValSet,
  _ => c.names['$v'] ?? '$v',
};
