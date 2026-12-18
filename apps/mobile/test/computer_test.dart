// 手机端「我的电脑」与团队执行器电脑（06 §16.2 D4 AC8c）：本人登记电脑在线优先，离线切到团队执行器上的个人电脑，
// 不把任务工作区误当成我的电脑；runner 提供方的个人电脑和任务工作区在弹层里正常渲染。
import 'package:cloudcraft/api/export.dart';
import 'package:cloudcraft/core/ai_colleague.dart';
import 'package:cloudcraft/core/computer.dart';
import 'package:cloudcraft/core/theme.dart';
import 'package:cloudcraft/l10n/app_localizations.dart';
import 'package:cloudcraft/pages/ai_computer_parts.dart';
import 'package:cupertino_ui/cupertino_ui.dart';
import 'package:flutter_localizations/flutter_localizations.dart' show GlobalWidgetsLocalizations;
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

ComputerSummary _pc({
  required String id,
  required String kind,
  String provider = 'runner',
  String state = 'online',
  String isolation = 'gvisor',
  String? lastActiveAt = '2026-12-18T05:00:00Z',
}) => ComputerSummary.fromJson({
  'id': id,
  'kind': kind,
  'provider': provider,
  'state': state,
  'isolation': isolation,
  'executor_version': '0.1.0',
  'last_active_at': lastActiveAt,
});

class _StubSession extends AiSessionNotifier {
  _StubSession(super.sessionId);

  @override
  AiSessionView build() => const AiSessionView();
}

void main() {
  test('myComputer prefers online device, otherwise runner personal computer, never task', () {
    final devOn = _pc(id: 'dev', kind: 'device', provider: 'local-host', state: 'online');
    final devOff = _pc(id: 'dev', kind: 'device', provider: 'local-host', state: 'offline');
    final personal = _pc(id: 'per', kind: 'personal', provider: 'runner', state: 'online');
    final task = _pc(
      id: 'tsk',
      kind: 'task',
      provider: 'runner',
      state: 'online',
      lastActiveAt: '2026-12-18T06:00:00Z',
    );

    expect(personal.provider, ComputerSummaryProvider.runner);
    expect(myComputer([personal, devOn])?.id, 'dev');
    expect(myComputer([devOff, task, personal])?.id, 'per');
    expect(myComputer([devOff, task])?.id, 'dev');
    expect(taskComputers([devOff, task, personal]).map((c) => c.id), ['tsk']);
  });

  testWidgets('AicComputerSheet renders runner personal and task computers in light and dark mode', (tester) async {
    final items = [
      _pc(id: 'dev', kind: 'device', provider: 'local-host', state: 'offline'),
      _pc(id: 'per', kind: 'personal', provider: 'runner', state: 'online'),
      _pc(id: 'tsk', kind: 'task', provider: 'runner', state: 'online'),
    ];
    for (final dark in [false, true]) {
      tester.view.physicalSize = const Size(1179, 2556);
      tester.view.devicePixelRatio = 3;
      addTearDown(tester.view.reset);
      await tester.pumpWidget(
        ProviderScope(
          overrides: [
            computersProvider.overrideWith((ref) async => items),
            aiSessionProvider('s1').overrideWith(() => _StubSession('s1')),
          ],
          child: CupertinoApp(
            key: ValueKey(dark),
            locale: const Locale('zh'),
            localizationsDelegates: const [
              L.delegate,
              GlobalCupertinoLocalizations.delegate,
              GlobalWidgetsLocalizations.delegate,
            ],
            supportedLocales: L.supportedLocales,
            builder: (context, child) => CcTheme(dark: dark, child: child!),
            home: const CupertinoPageScaffold(
              child: SafeArea(child: AicComputerChip(sessionId: 's1')),
            ),
          ),
        ),
      );
      await tester.pumpAndSettle();
      final l = lookupL(const Locale('zh'));
      // 本机离线 → 小标签显示团队执行器上的个人电脑「电脑开着」，而不是「本机离线」
      expect(find.text(l.mAicPcOn), findsOneWidget);
      await tester.tap(find.text(l.mAicPcOn));
      await tester.pumpAndSettle();
      expect(find.text(l.mAicPcMine), findsOneWidget);
      expect(find.text(l.mAicPcTasks), findsOneWidget);
      // 个人电脑卡和任务电脑行各显示一条「开着」
      expect(find.text(l.aicPcOn), findsNWidgets(2));
    }
  });
}
