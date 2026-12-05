// Light or dark follows the system (01 §5); every color comes from tokens/theme.css via lib/gen/tokens.dart.
import 'package:flutter/widgets.dart';

import '../gen/tokens.dart';

class CcTheme extends InheritedWidget {
  const CcTheme({super.key, required this.dark, required super.child});

  final bool dark;
  CcColors get c => dark ? CcColors.dark : CcColors.light;
  CcWall get wall => dark ? CcWall.dark : CcWall.light;

  static CcTheme of(BuildContext context) => context.dependOnInheritedWidgetOfExactType<CcTheme>()!;

  @override
  bool updateShouldNotify(CcTheme old) => old.dark != dark;
}

extension CcThemeX on BuildContext {
  CcColors get cc => CcTheme.of(this).c;
  bool get ccDark => CcTheme.of(this).dark;
}

/// `color-mix(in srgb, <color> N%, transparent)`, the CSS used for tinted pills and soft fills.
Color tint(Color c, double share) => c.withValues(alpha: c.a * share);
