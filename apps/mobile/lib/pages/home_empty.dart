// The home list with nothing to show (定稿图 `移动端-空状态` screen 1, `移动端-空状态补充` screen 1, 07 M3g):
// no ticket yet, the Bot waits and says where tickets come from; and a search that found nothing in the
// chosen group, with how many it finds in all of them.
import 'package:cupertino_ui/cupertino_ui.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../core/settings.dart';
import '../core/theme.dart';
import '../gen/tokens.dart';
import '../l10n/app_localizations.dart';
import '../ui/widgets.dart';

/// Bot 在等单: the executors online and each ticket platform's collection, where the caller may see them.
class BotWaiting extends ConsumerWidget {
  const BotWaiting({super.key, required this.onSources});

  /// 去来源采集看看 (not on the phone yet)
  final VoidCallback onSources;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final l = L.of(context);
    final c = context.cc;
    final sources = ref.watch(intakeSourcesProvider).value ?? const [];
    final runners = ref.watch(runnersProvider).value;
    final rules = ref.watch(intakeRulesProvider).value ?? const {};
    final online = runners?.where((r) => r.online).length;
    final failed = sources.where((s) => sourceState(s) == SourceState.failed).length;
    final last = sources
        .map((s) => s.lastRun?.finishedAt ?? s.lastRun?.startedAt)
        .whereType<String>()
        .fold<String?>(null, (a, b) => a == null || b.compareTo(a) > 0 ? b : a);
    return Padding(
      padding: const EdgeInsets.only(top: 6),
      child: CcGlass(
        raised: true,
        padding: const EdgeInsets.fromLTRB(16, 14, 16, 16),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Row(
              children: [
                if (online != null) ...[
                  _Dot(color: online > 0 ? c.green : c.orange),
                  Text(
                    online > 0 ? l.mHomeWaitOnline(online) : l.mSetRunnerOff,
                    style: TextStyle(fontSize: 13, color: c.text2),
                  ),
                  const SizedBox(width: 14),
                ],
                if (sources.isNotEmpty) ...[
                  _Dot(color: failed == 0 ? c.green : c.red),
                  Text(
                    failed == 0 ? l.mHomeWaitIntakeOk : l.ikSrcFailed,
                    style: TextStyle(fontSize: 13, color: c.text2),
                  ),
                ],
              ],
            ),
            const SizedBox(height: 18),
            Center(
              child: Container(
                width: 64,
                height: 64,
                decoration: BoxDecoration(
                  gradient: LinearGradient(colors: [c.blue, c.purple]),
                  borderRadius: BorderRadius.circular(20),
                ),
                child: const Icon(CupertinoIcons.tray, size: 30, color: Color(0xFFFFFFFF)),
              ),
            ),
            const SizedBox(height: 12),
            Center(
              child: Text(
                l.mHomeWaitTitle,
                style: TextStyle(fontSize: 20, fontWeight: FontWeight.w700, color: c.text),
              ),
            ),
            // 开工准备已就绪 only with an executor online (不在线 next to it would contradict it)
            if (online != null && online > 0) ...[
              const SizedBox(height: 4),
              Center(
                child: Text(
                  l.mHomeWaitReady,
                  style: TextStyle(fontSize: 14, fontWeight: FontWeight.w600, color: c.inkGreen),
                ),
              ),
            ],
            const SizedBox(height: 4),
            Center(
              child: Text(
                l.mHomeWaitSub,
                textAlign: TextAlign.center,
                style: TextStyle(fontSize: 13, color: c.text3),
              ),
            ),
            if (sources.isNotEmpty) ...[
              const SizedBox(height: 16),
              Text(
                l.mHomeWaitSources,
                style: TextStyle(fontSize: 13, fontWeight: FontWeight.w700, color: c.text2),
              ),
              const SizedBox(height: 6),
              for (final s in sources)
                Padding(
                  padding: const EdgeInsets.symmetric(vertical: 6),
                  child: Row(
                    children: [
                      Container(
                        width: 28,
                        height: 28,
                        alignment: Alignment.center,
                        decoration: BoxDecoration(color: c.fill, borderRadius: BorderRadius.circular(CcSize.rSm)),
                        child: Text(
                          s.name.characters.first.toUpperCase(),
                          style: TextStyle(fontSize: 13, fontWeight: FontWeight.w700, color: c.text2),
                        ),
                      ),
                      const SizedBox(width: 10),
                      Expanded(
                        child: Column(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          children: [
                            Text(s.name, style: TextStyle(fontSize: 14, color: c.text)),
                            for (final r in {for (final r in rules[s.connectorId] ?? const <IntakeRule>[]) r.text(l)})
                              if (r.isNotEmpty)
                                Padding(
                                  padding: const EdgeInsets.only(top: 2),
                                  child: Text(r, style: TextStyle(fontSize: 13, height: 1.4, color: c.text2)),
                                ),
                          ],
                        ),
                      ),
                      Text(
                        switch (sourceState(s)) {
                          SourceState.failed => l.ikSrcFailed,
                          SourceState.stale => l.ikSrcStale,
                          SourceState.never => l.ikSrcNever,
                          SourceState.ok => l.mHomeWaitIntakeOk,
                        },
                        style: TextStyle(
                          fontSize: 13,
                          color: sourceState(s) == SourceState.ok ? c.inkGreen : c.inkOrange,
                        ),
                      ),
                    ],
                  ),
                ),
              if (last != null) ...[
                const SizedBox(height: 6),
                Row(
                  children: [
                    Text(l.mHomeWaitLast, style: TextStyle(fontSize: 13, color: c.text3)),
                    const Spacer(),
                    Text(ago(l, last), style: TextStyle(fontSize: 13, color: c.text2)),
                  ],
                ),
              ],
              const SizedBox(height: 10),
              GestureDetector(
                behavior: HitTestBehavior.opaque,
                onTap: onSources,
                child: Text(l.mHomeWaitGo, style: TextStyle(fontSize: 14, color: c.inkBlue)),
              ),
            ],
          ],
        ),
      ),
    );
  }
}

class _Dot extends StatelessWidget {
  const _Dot({required this.color});
  final Color color;

  @override
  Widget build(BuildContext context) => Container(
    width: 7,
    height: 7,
    margin: const EdgeInsets.only(right: 6),
    decoration: BoxDecoration(color: color, shape: BoxShape.circle),
  );
}

/// 搜索没有结果: where it looked, and 在全部里找 when other groups have matches.
class SearchNone extends StatelessWidget {
  const SearchNone({
    super.key,
    required this.query,
    this.where,
    required this.inAll,
    required this.onAll,
    required this.onAsk,
  });
  final String query;

  /// the chosen group; null when searching all
  final String? where;
  final int inAll;
  final VoidCallback onAll;

  /// 问 AI 同事: the question goes into its input, sent by the person
  final void Function(String question) onAsk;

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    final question = l.mHomeNoneAskQ(query);
    return Padding(
      padding: const EdgeInsets.only(top: 24),
      child: Column(
        children: [
          Container(
            width: 56,
            height: 56,
            decoration: BoxDecoration(
              color: c.text3.withValues(alpha: 0.6),
              borderRadius: BorderRadius.circular(CcSize.rLg + 4),
            ),
            child: const Icon(CupertinoIcons.search, size: 28, color: Color(0xFFFFFFFF)),
          ),
          const SizedBox(height: 14),
          Text(
            [if (where != null) l.mHomeNoneIn(where!), l.mHomeNoneQ(query)].join('\n'),
            textAlign: TextAlign.center,
            style: TextStyle(fontSize: 20, height: 1.45, fontWeight: FontWeight.w700, color: c.text),
          ),
          const SizedBox(height: 6),
          Text(l.mHomeNoneScope, style: TextStyle(fontSize: 13, color: c.text2)),
          if (where != null && inAll > 0) ...[
            const SizedBox(height: 18),
            SizedBox(
              width: double.infinity,
              child: CcPrimaryButton(label: l.mHomeNoneAll(inAll), onPressed: onAll),
            ),
          ],
          const SizedBox(height: 14),
          GestureDetector(
            behavior: HitTestBehavior.opaque,
            onTap: () => onAsk(question),
            child: CcGlass(
              raised: true,
              padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 11),
              child: Row(
                children: [
                  Container(
                    width: 28,
                    height: 28,
                    decoration: BoxDecoration(
                      gradient: LinearGradient(colors: [c.blue, c.purple]),
                      borderRadius: BorderRadius.circular(CcSize.rSm),
                    ),
                    child: const Icon(CupertinoIcons.sparkles, size: 15, color: Color(0xFFFFFFFF)),
                  ),
                  const SizedBox(width: 10),
                  Expanded(
                    child: Text(
                      l.mHomeNoneAsk(question),
                      maxLines: 2,
                      overflow: TextOverflow.ellipsis,
                      style: TextStyle(fontSize: 14, height: 1.4, color: c.text2),
                    ),
                  ),
                  const SizedBox(width: 8),
                  Icon(CupertinoIcons.chevron_right, size: 14, color: c.text3),
                ],
              ),
            ),
          ),
          const SizedBox(height: 10),
          Text(
            l.mHomeNoneFoot,
            textAlign: TextAlign.center,
            style: TextStyle(fontSize: 12, color: c.text3),
          ),
        ],
      ),
    );
  }
}
