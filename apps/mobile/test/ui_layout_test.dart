import 'package:cloudcraft/api/export.dart';
import 'package:cloudcraft/core/theme.dart';
import 'package:cloudcraft/l10n/app_localizations.dart';
import 'package:cloudcraft/ui_spec/ui_layout.dart';
import 'package:cupertino_ui/cupertino_ui.dart';
import 'package:flutter_localizations/flutter_localizations.dart' show GlobalWidgetsLocalizations;
import 'package:flutter_test/flutter_test.dart';

Future<L> _pump(WidgetTester tester, Widget child, {bool dark = false}) async {
  tester.view.physicalSize = const Size(1179, 2556);
  tester.view.devicePixelRatio = 3;
  addTearDown(tester.view.reset);
  await tester.pumpWidget(
    CupertinoApp(
      locale: const Locale('zh'),
      localizationsDelegates: const [
        L.delegate,
        GlobalCupertinoLocalizations.delegate,
        GlobalWidgetsLocalizations.delegate,
      ],
      supportedLocales: L.supportedLocales,
      builder: (context, child) => CcTheme(dark: dark, child: child!),
      home: CupertinoPageScaffold(child: SingleChildScrollView(child: child)),
    ),
  );
  await tester.pump();
  return lookupL(const Locale('zh'));
}

void main() {
  for (final dark in [true, false]) {
    testWidgets('一张卡认不得的零件不影响其他卡，暗色 $dark', (tester) async {
      final view = LayoutView(
        layout: null,
        canEdit: false,
        resolvedAt: DateTime.now(),
        spec: const UiSpec(
          root: 'p',
          elements: {
            'p': UiElement(type: 'page', props: {}, children: ['a', 'b', 'c', 'd']),
            'a': UiElement(type: 'card', props: {'title': '卡标题'}, children: ['x', 't']),
            'b': UiElement(type: 'card', props: {}, children: ['t']),
            'x': UiElement(type: 'new_kind', props: {}),
            't': UiElement(type: 'text', props: {'text': '另一张卡'}),
            'c': UiElement(type: 'card', props: {'state': 'empty'}),
            'd': UiElement(type: 'card', props: {'state': 'failed'}),
          },
        ),
      );
      var n = 0;
      final l = await _pump(
        tester,
        UiLayout(view: view, onRetry: () => n++),
        dark: dark,
      );
      expect(find.text('卡标题'), findsOneWidget);
      expect(find.text(l.uisOld), findsOneWidget);
      expect(find.text('另一张卡'), findsOneWidget);
      expect(find.text(l.lyEmpty), findsOneWidget);
      await tester.tap(find.text(l.lyRetry));
      expect(n, 1);
      var folded = false;
      await _pump(
        tester,
        StatefulBuilder(
          builder: (context, set) => UiLayout(view: view, folded: folded, onFold: () => set(() => folded = !folded)),
        ),
        dark: dark,
      );
      expect(find.text(l.lyTicketSide), findsOneWidget);
      await tester.tap(find.text(l.lyTicketSide));
      await tester.pump();
      expect(find.text('卡标题'), findsOneWidget);
      expect(find.text('另一张卡'), findsNothing);
      await tester.tap(find.text(l.lyTicketSide));
      await tester.pump();
      expect(find.text('另一张卡'), findsOneWidget);
    });
  }
}
