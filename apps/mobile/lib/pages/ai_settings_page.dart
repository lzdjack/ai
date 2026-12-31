// 设置 → 全局 AI (定稿图 `移动端-设置-项目和全局AI` screen 3): whether the model answers, what Bot may do, the
// limits, today's numbers and what each AI is told (ai_role_page.dart). Read only: they are changed on the computer (packages/workbench-ui/src/settings-ai.tsx).
import 'package:cupertino_ui/cupertino_ui.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:intl/intl.dart' show NumberFormat;

import '../api/export.dart';
import '../core/lessons.dart';
import '../core/session.dart';
import '../core/theme.dart';
import '../core/tickets.dart' show shortTime;
import '../l10n/app_localizations.dart';
import '../ui/page_parts.dart';
import 'ai_actions_page.dart';
import 'ai_role_page.dart';

class AiSettingsPage extends ConsumerWidget {
  const AiSettingsPage({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final l = L.of(context);
    final c = context.cc;
    final roles = ref.watch(aiRolesProvider);
    final guard = ref.watch(aiGuardProvider).value?.guard;
    return CcReadPage<AiSettingsView>(
      back: l.setTitle,
      title: l.setNavAi,
      value: ref.watch(aiSettingsProvider),
      onRetry: () => ref.invalidate(aiSettingsProvider),
      foot: l.mSetAiPc,
      rows: (v) {
        final g = v.gateway;
        final tried = v.lastTry;
        String seconds(num ms) => l.aiSeconds((ms / 1000).toStringAsFixed(1));
        // 2460万 Token / 24.6M tokens
        String tokens(num n) => l.aiCardAiTokens(NumberFormat.compact(locale: l.localeName).format(n));
        String most(num? n) => n == null || n == 0 ? l.aiuNone : tokens(n);
        final failedTry = v.proxyOnline && tried != null && !tried.ok;
        return [
          CcSection(l.aiConn),
          CcCard(
            children: [
              if (!v.proxyOnline)
                CcTwoLines(title: l.mSetState, sub: l.aiProxyOff, subColor: c.inkRed)
              else if (v.mainDownSince case final at?)
                CcTwoLines(title: l.mSetState, sub: l.aiDown(shortTime(at, l, DateTime.now())), subColor: c.inkOrange)
              else if (tried == null)
                CcKv(l.mSetState, l.aiTriedNone, tone: c.text3)
              else if (failedTry)
                CcTwoLines(
                  title: l.mSetState,
                  sub: l.aiTriedBad(shortTime(tried.at, l, DateTime.now()), tried.error ?? ''),
                  subColor: c.inkRed,
                )
              else
                CcKv(
                  l.mSetState,
                  l.aiTried(shortTime(tried.at, l, DateTime.now()), seconds(tried.ms)),
                  tone: c.inkGreen,
                ),
              g.model == null
                  ? CcTwoLines(title: l.aiModel, sub: l.aiModelNone, subColor: c.inkOrange)
                  : CcKv(l.aiModel, g.model!, mono: true, strong: false),
              if (g.model != null) CcKv(l.aiSee, v.visionModels.contains(g.model) ? l.mSetOn : l.aiSeeNot),
              CcKv(l.aiHow, switch (g.api) {
                'openai-completions' => l.aiApiOpenaiCompletions,
                'openai-responses' => l.aiApiOpenaiResponses,
                'anthropic-messages' => l.aiApiAnthropicMessages,
                _ => g.source == AiGatewayViewSource.server ? l.aiFromServer : l.aiKeyNone,
              }),
              switch (g.source) {
                AiGatewayViewSource.own => CcKv(l.aiKey, g.keyHint ?? '', mono: true, strong: false),
                AiGatewayViewSource.server => CcKv(l.aiKey, l.aiKeyServer, tone: c.text3),
                _ => CcKv(l.aiKey, l.aiKeyNone, tone: c.text3),
              },
            ],
          ),
          CcSection(l.aiExtra),
          CcCard(
            children: [
              v.fastModel == null
                  ? CcTwoLines(title: l.aiFast, sub: l.aiFastUnset)
                  : CcKv(l.aiFast, v.fastModel!, mono: true, strong: false),
              switch (v.backup) {
                null => CcTwoLines(title: l.aiBackup, sub: l.aiBackupUnset),
                final b when !b.examined => CcTwoLines(
                  title: '${l.aiBackup} · ${b.model}',
                  sub: l.aiBackupUnexamined,
                  subColor: c.inkOrange,
                ),
                final b => CcKv(l.aiBackup, b.model, mono: true, strong: false),
              },
            ],
          ),
          if (guard != null) ...[
            CcSection(l.aicWho),
            CcCard(
              children: [
                CcKv(
                  l.aiLookOnly,
                  guard.readOnly ? l.mSetOn : l.aiLookOnlyOff,
                  tone: guard.readOnly ? c.inkOrange : c.text3,
                ),
                CcKv(l.aigMaxChanges, '${guard.maxChanges}'),
              ],
            ),
          ],
          CcSection(l.aiAct),
          CcCard(
            children: [
              CcKv(l.aiActRepro, v.browserRepro ? l.mSetOn : l.aiSeeNot, tone: v.browserRepro ? c.inkGreen : c.text3),
              CcKv(l.aiActCode, l.taCapAlwaysOn),
              CcKv(l.aiActMr, l.taCapAlwaysOn),
              CcKv(l.aiActTest, l.mSetByHand, tone: c.text3),
              CcKv(l.aiActProduction, l.mSetByHand, tone: c.text3),
            ],
          ),
          CcSection(l.airTitle),
          if (roles.value case final all?)
            CcCard(
              children: [
                for (final r in all)
                  CcTwoLines(
                    title: r.name,
                    sub: r.description,
                    trailing: AiRoleTag(r),
                    onTap: () =>
                        Navigator.of(context).push(CupertinoPageRoute<void>(builder: (_) => AiRolePage(r.role))),
                  ),
                CcTwoLines(
                  title: l.airAct,
                  sub: l.airActSub,
                  onTap: () =>
                      Navigator.of(context).push(CupertinoPageRoute<void>(builder: (_) => const AiActionsPage())),
                ),
              ],
            )
          else if (roles.hasError)
            CcErrorText(ApiFailure.from(roles.error!).message),
          CcSection(l.aiLim),
          CcCard(
            children: [
              CcKv(l.aiLimTimeoutMinutes, '${v.limits.timeoutMinutes}'),
              CcKv(l.aiLimMaxRequests, '${v.limits.maxRequests}'),
              CcKv(l.aiLimAutoRetry, '${v.limits.autoRetry}'),
            ],
          ),
          CcSection(l.aiu),
          CcCard(
            children: [
              if (v.canEdit)
                if (ref.watch(aiUsageProvider).value?.month case final m?)
                  CcKv(l.mAiuMonth, tokens(m.input + m.output)),
              CcKv(l.aiuMonthTokens, most(v.limits.monthTokens)),
              CcKv(l.aiuPersonDayTokens, most(v.limits.personDayTokens)),
              CcKv(l.aiuAtOnce, l.aiuJobs(v.limits.atOnce ?? 0)),
            ],
          ),
          CcSection(l.aiRun),
          CcCard(
            children: [
              CcKv(l.aiRunOnline, l.aiRunN(v.stats.runnersOnline)),
              CcKv(l.aiRunCalls, l.aiRunTimes(v.stats.requests)),
              CcKv(l.aiRunFailed, l.aiRunTimes(v.stats.failed), tone: v.stats.failed > 0 ? c.inkRed : null),
              CcKv(l.aiRunAvg, v.stats.avgMs == null ? l.aiRunNoAvg : seconds(v.stats.avgMs!)),
            ],
          ),
        ];
      },
    );
  }
}
