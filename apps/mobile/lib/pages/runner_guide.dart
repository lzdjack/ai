// 暂无在线执行器 (定稿图 `移动端-插件市场与执行器` screen 3, 07 M3f): a ticket waits for an executor and none
// that runs its engine is online. The phone cannot start one, so it says which ones there are and how to
// get the Bot going from the PC. 「执行器上线后提醒我」 has nothing behind it yet and is left out.
import 'package:cupertino_ui/cupertino_ui.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../api/export.dart';
import '../core/settings.dart';
import '../core/theme.dart';
import '../gen/tokens.dart';
import '../l10n/app_localizations.dart';
import '../ui/page_parts.dart';
import '../ui/widgets.dart';

class RunnerGuide extends ConsumerWidget {
  const RunnerGuide(this.w, {super.key});
  final WaitingRunnerView w;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final l = L.of(context);
    final c = context.cc;
    // the workspace's executors when the caller may list them; else the last one that ran this engine
    final runners = ref.watch(runnersProvider).value?.where((r) => r.status != RunnerSummaryStatus.revoked).toList();
    final rows = <(String, String, bool)>[
      if (runners != null)
        for (final r in runners)
          (
            r.name,
            <String>[
              r.host?.os ?? '',
              if (!r.online && r.lastHeartbeatAt != null) l.mRnLastSeen(ago(l, r.lastHeartbeatAt!.toIso8601String())),
            ].where((x) => x.isNotEmpty).join(' · '),
            r.online,
          )
      else if (w.last != null)
        (w.last!.name, l.mRnLastSeen(ago(l, w.last!.at)), false),
    ];
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        CcGlass(
          raised: true,
          padding: const EdgeInsets.fromLTRB(16, 18, 16, 18),
          child: Column(
            children: [
              Container(
                width: 58,
                height: 58,
                decoration: BoxDecoration(color: c.teal, borderRadius: BorderRadius.circular(16)),
                child: const Icon(CupertinoIcons.desktopcomputer, size: 28, color: Color(0xFFFFFFFF)),
              ),
              const SizedBox(height: 12),
              Text(
                l.mRnTitle,
                style: TextStyle(fontSize: 18, fontWeight: FontWeight.w700, color: c.text),
              ),
              const SizedBox(height: 6),
              Text(
                l.mRnSub(w.engineName),
                textAlign: TextAlign.center,
                style: TextStyle(fontSize: 13, color: c.text2, height: 1.55),
              ),
            ],
          ),
        ),
        CcSection(l.mSetRunner),
        if (rows.isEmpty)
          CcCard(
            children: [
              Padding(
                padding: const EdgeInsets.symmetric(vertical: 12),
                child: Text(l.mRnNone, style: TextStyle(fontSize: 14, color: c.text2)),
              ),
            ],
          )
        else
          CcCard(
            children: [
              for (final (name, sub, on) in rows)
                Padding(
                  padding: const EdgeInsets.symmetric(vertical: 10),
                  child: Row(
                    children: [
                      Container(
                        width: 32,
                        height: 32,
                        decoration: BoxDecoration(color: c.blue, borderRadius: BorderRadius.circular(CcSize.rSm)),
                        child: const Icon(CupertinoIcons.desktopcomputer, size: 17, color: Color(0xFFFFFFFF)),
                      ),
                      const SizedBox(width: 11),
                      Expanded(
                        child: Column(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          children: [
                            Text(
                              name,
                              style: TextStyle(fontSize: 15, fontWeight: FontWeight.w600, color: c.text),
                            ),
                            if (sub.isNotEmpty) Text(sub, style: TextStyle(fontSize: 12, color: c.text3)),
                          ],
                        ),
                      ),
                      Text(
                        on ? l.mRnOn : l.mRnOff,
                        style: TextStyle(
                          fontSize: 14,
                          fontWeight: FontWeight.w600,
                          color: on ? c.inkGreen : c.inkOrange,
                        ),
                      ),
                    ],
                  ),
                ),
            ],
          ),
        CcSection(l.mRnHow),
        CcCard(
          children: [
            for (final (i, t) in [l.mRnStep1, l.mRnStep2].indexed)
              Padding(
                padding: const EdgeInsets.symmetric(vertical: 10),
                child: Row(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Container(
                      width: 20,
                      height: 20,
                      alignment: Alignment.center,
                      decoration: BoxDecoration(color: i == 0 ? c.btnPriBg : c.btnOkBg, shape: BoxShape.circle),
                      child: Text(
                        '${i + 1}',
                        style: const TextStyle(fontSize: 11, fontWeight: FontWeight.w700, color: Color(0xFFFFFFFF)),
                      ),
                    ),
                    const SizedBox(width: 10),
                    Expanded(
                      child: Text(t, style: TextStyle(fontSize: 14, color: c.text2, height: 1.5)),
                    ),
                  ],
                ),
              ),
          ],
        ),
        Padding(
          padding: const EdgeInsets.fromLTRB(4, 10, 4, 0),
          child: Text(l.mTkQueuedAuto, style: TextStyle(fontSize: 12, color: c.text3)),
        ),
      ],
    );
  }
}
