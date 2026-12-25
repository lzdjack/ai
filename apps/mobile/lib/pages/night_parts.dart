// 昨晚修好 N 张 (01 §10.22, 定稿图 `移动端-工单-一次看完结果` screen 1): the first thing the AI colleague says in the
// morning, and the way into going through them one by one.
import 'package:cupertino_ui/cupertino_ui.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../api/export.dart';
import '../core/theme.dart';
import '../core/tickets.dart';
import '../core/triage.dart' show triageProjectsProvider;
import '../gen/tokens.dart';
import '../l10n/app_localizations.dart';
import '../ui/widgets.dart' show CcPrimaryButton;
import 'ai_colleague_parts.dart' show AicLine;
import 'ticket_run_page.dart';

class AicNightBlock extends ConsumerWidget {
  const AicNightBlock(this.night, {super.key, required this.onUnbuilt});
  final LastNight night;
  final VoidCallback onUnbuilt;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final l = L.of(context);
    final c = context.cc;
    final now = DateTime.now();
    final projects = ref.watch(triageProjectsProvider).value ?? const <ProjectRow>[];
    final (n, m) = (night.fixed.length, night.stopped.length);
    final said = m == 0
        ? l.mNightFixed(n)
        : n == 0
        ? l.mNightStopped(m)
        : l.mNightBoth(m, n);
    final all = [...night.fixed, ...night.stopped];
    // the ones that stopped are not results: those are gone through on their own
    void open(TicketSummary of) {
      final run = night.fixed.contains(of) ? night.fixed : night.stopped;
      Navigator.of(context).push(
        CupertinoPageRoute<void>(
          builder: (_) => TicketRunPage(ids: [for (final x in run) x.id], start: run.indexOf(of), onUnbuilt: onUnbuilt),
        ),
      );
    }

    String sub(TicketSummary x) {
      final f = x.finished;
      if (f == null) {
        if (x.missing case final what?) return l.wbStatusMissing(what);
        return x.noCredit ? l.wbListNoCredit : l.wbListTaskAsking;
      }
      final project = projects.where((p) => p.id == f.projectId).firstOrNull?.name;
      return [?project, f.decided > 0 ? l.mNightDecided(f.decided) : l.mNightFiles(f.files)].join(' · ');
    }

    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        AicLine('${l.aicWho} · ${shortTime(night.at.toUtc().toIso8601String(), l, now)}'),
        const SizedBox(height: 6),
        Text('${now.hour < 12 ? l.mNightHi : ''}$said', style: TextStyle(fontSize: 14.5, color: c.text, height: 1.6)),
        const SizedBox(height: 10),
        Container(
          padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 5),
          decoration: BoxDecoration(
            color: c.glass2,
            borderRadius: BorderRadius.circular(CcSize.mGroupR),
            border: Border.all(color: c.stroke),
          ),
          child: Column(
            children: [
              for (final (i, x) in all.indexed)
                GestureDetector(
                  behavior: HitTestBehavior.opaque,
                  onTap: () => open(x),
                  child: Container(
                    constraints: const BoxConstraints(minHeight: 58),
                    padding: const EdgeInsets.symmetric(vertical: 7),
                    decoration: BoxDecoration(
                      border: i == 0 ? null : Border(top: BorderSide(color: c.hair)),
                    ),
                    child: Row(
                      children: [
                        x.finished == null
                            ? Icon(CupertinoIcons.exclamationmark_triangle, size: 17, color: c.inkOrange)
                            : Icon(CupertinoIcons.checkmark_alt, size: 17, color: c.inkGreen),
                        const SizedBox(width: 10),
                        Expanded(
                          child: Column(
                            crossAxisAlignment: CrossAxisAlignment.start,
                            children: [
                              Text(
                                x.title,
                                maxLines: 1,
                                overflow: TextOverflow.ellipsis,
                                style: TextStyle(fontSize: 15, fontWeight: FontWeight.w600, color: c.text),
                              ),
                              const SizedBox(height: 2),
                              Text(
                                sub(x),
                                maxLines: 1,
                                overflow: TextOverflow.ellipsis,
                                style: TextStyle(fontSize: 12, color: c.text3),
                              ),
                            ],
                          ),
                        ),
                        const SizedBox(width: 8),
                        Icon(CupertinoIcons.chevron_right, size: 15, color: c.text3),
                      ],
                    ),
                  ),
                ),
            ],
          ),
        ),
        const SizedBox(height: 10),
        CcPrimaryButton(label: l.mNightGo, onPressed: () => open(all.first)),
      ],
    );
  }
}
