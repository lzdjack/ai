// The app root: language and light / dark follow the system (06 §9.1, 01 §5); the sign-in page until a
// session exists.
import 'package:cupertino_ui/cupertino_ui.dart';
import 'package:flutter_localizations/flutter_localizations.dart' show GlobalWidgetsLocalizations;

import 'core/session.dart';
import 'core/theme.dart';
import 'l10n/app_localizations.dart';
import 'pages/login_page.dart';
import 'pages/shell_page.dart';

class CcApp extends StatelessWidget {
  const CcApp({super.key, required this.session});
  final Session session;

  @override
  Widget build(BuildContext context) {
    return CupertinoApp(
      onGenerateTitle: (context) => L.of(context).appName,
      debugShowCheckedModeBanner: false,
      localizationsDelegates: const [
        L.delegate,
        GlobalCupertinoLocalizations.delegate,
        GlobalWidgetsLocalizations.delegate,
      ],
      supportedLocales: L.supportedLocales,
      builder: (context, child) {
        final locale = Localizations.localeOf(context);
        session.locale = locale.languageCode == 'zh' ? 'zh-CN' : 'en-US';
        return CcTheme(dark: MediaQuery.platformBrightnessOf(context) == Brightness.dark, child: child!);
      },
      home: ListenableBuilder(
        listenable: session,
        builder: (context, _) => switch (session.state) {
          SessionState.starting => const CupertinoPageScaffold(child: Center(child: CupertinoActivityIndicator())),
          SessionState.signedOut => LoginPage(session: session),
          SessionState.signedIn => ShellPage(key: ValueKey(session.workspaceId), session: session),
        },
      ),
    );
  }
}
