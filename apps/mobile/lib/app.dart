// The app root: signed in, the account's language (06 §9.1); before that, and for 跟随系统, the phone's. Light /
// dark follow the system (01 §5). The sign-in page until a session exists.
import 'package:cupertino_ui/cupertino_ui.dart';
import 'package:flutter_localizations/flutter_localizations.dart' show GlobalWidgetsLocalizations;
import 'package:flutter_riverpod/flutter_riverpod.dart';

import 'core/domain_join.dart';
import 'core/push.dart';
import 'core/session.dart';
import 'core/theme.dart';
import 'l10n/app_localizations.dart';
import 'pages/always.dart' show SaidToast;
import 'pages/clash_sheet.dart';
import 'pages/domain_join_page.dart';
import 'pages/invite_sheet.dart' show JoinedToast;
import 'pages/login_page.dart';
import 'pages/shell_page.dart';

class CcApp extends ConsumerWidget {
  const CcApp({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final auth = ref.watch(authProvider);
    final join = ref.watch(domainJoinProvider);
    // signed in (started, signed up or in): a remembered request an admin has since decided
    ref.listen(authProvider.select((a) => a.status), (was, now) {
      if (now == AuthStatus.signedIn && was != AuthStatus.signedIn) {
        ref.read(domainJoinProvider.notifier).check();
      }
    });
    // signs the phone up for pushes once signed in, and keeps a tapped push until the shell opens it
    ref.read(pushProvider);
    return CupertinoApp(
      onGenerateTitle: (context) => L.of(context).appName,
      debugShowCheckedModeBanner: false,
      localizationsDelegates: const [
        L.delegate,
        GlobalCupertinoLocalizations.delegate,
        GlobalWidgetsLocalizations.delegate,
      ],
      supportedLocales: L.supportedLocales,
      locale: switch (auth.me?.locale) {
        'zh-CN' => const Locale('zh'),
        'en-US' => const Locale('en'),
        _ => null,
      },
      builder: (context, child) {
        final locale = Localizations.localeOf(context);
        ref.read(authProvider.notifier).locale = locale.languageCode == 'zh' ? 'zh-CN' : 'en-US';
        return MediaQuery(
          data: _saneInsets(MediaQuery.of(context)),
          child: CcTheme(
            dark: MediaQuery.platformBrightnessOf(context) == Brightness.dark,
            child: Stack(children: [child!, const ClashHost(), const JoinedToast(), const SaidToast()]),
          ),
        );
      },
      home: switch (auth.status) {
        AuthStatus.starting => const CupertinoPageScaffold(child: Center(child: CupertinoActivityIndicator())),
        AuthStatus.signedOut => const LoginPage(),
        AuthStatus.signedIn when join != null => DomainJoinPage(key: ValueKey(join.id), join: join),
        AuthStatus.signedIn => ShellPage(key: ValueKey(auth.workspaceId)),
      },
    );
  }
}

/// While the keyboard closes and frames are late, iOS may report its height far below zero (-3674 seen) and, from
/// it, a bottom padding taller than the screen. A page scaffold pads by that height; a negative one throws and
/// leaves the tree broken, a red screen once the page changes.
MediaQueryData _saneInsets(MediaQueryData m) => m.viewInsets.isNonNegative
    ? m
    : m.copyWith(
        viewInsets: m.viewInsets.clamp(EdgeInsets.zero, EdgeInsetsGeometry.infinity).resolve(TextDirection.ltr),
        padding: m.padding.clamp(EdgeInsets.zero, m.viewPadding).resolve(TextDirection.ltr),
      );
