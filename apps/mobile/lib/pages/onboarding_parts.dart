// What steps 2 and 3 of 首次使用步骤器 share (定稿图 `移动端-步骤器-2-授权项目与代码`, `移动端-步骤器-3-环境与账号补充`):
// the page with its step number and buttons, the empty card, the red box, the pills and the sheet's head.
import 'package:cupertino_ui/cupertino_ui.dart';

import '../core/session.dart';
import '../core/theme.dart';
import '../gen/tokens.dart';
import '../l10n/app_localizations.dart';
import '../ui/page_parts.dart';
import '../ui/widgets.dart';

String obFailText(L l, Object e) {
  final f = ApiFailure.from(e);
  return f.offline || f.message.isEmpty ? l.mLoginServerDown : f.message;
}

/// One step: 「‹ 步骤」 and n / 4, its title, [children] scrolling, and 上一步 / [next] at the bottom.
class ObStepPage extends StatelessWidget {
  const ObStepPage({
    super.key,
    required this.n,
    required this.eyebrow,
    required this.title,
    required this.children,
    required this.onRefresh,
    required this.next,
    this.onNext,
    this.onBack,
    this.above,
  });
  final int n;
  final String eyebrow;
  final String title;
  final List<Widget> children;
  final Future<void> Function() onRefresh;
  final String next;
  final VoidCallback? onNext;

  /// null: no 上一步
  final VoidCallback? onBack;

  /// over the buttons (已移出 … 撤销)
  final Widget? above;

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    return CcPushedPage(
      child: Stack(
        children: [
          Column(
            children: [
              CcNavBar(
                back: l.mObSteps,
                title: '',
                trailing: Text('$n / 4', style: TextStyle(fontSize: 14, color: c.text3)),
              ),
              Expanded(
                child: CustomScrollView(
                  physics: const BouncingScrollPhysics(parent: AlwaysScrollableScrollPhysics()),
                  slivers: [
                    CupertinoSliverRefreshControl(onRefresh: onRefresh),
                    SliverPadding(
                      padding: EdgeInsets.fromLTRB(16, 4, 16, ccDockRoom + (above == null ? 0 : 60)),
                      sliver: SliverList.list(
                        children: [
                          Text(
                            eyebrow,
                            style: TextStyle(fontSize: 13, fontWeight: FontWeight.w700, color: c.inkBlue),
                          ),
                          const SizedBox(height: 4),
                          Text(
                            title,
                            style: TextStyle(fontSize: 20, fontWeight: FontWeight.w700, color: c.text),
                          ),
                          ...children,
                        ],
                      ),
                    ),
                  ],
                ),
              ),
            ],
          ),
          Positioned(
            left: 0,
            right: 0,
            bottom: 0,
            child: Column(
              mainAxisSize: MainAxisSize.min,
              children: [
                if (above != null) Padding(padding: const EdgeInsets.fromLTRB(16, 0, 16, 10), child: above),
                CcDock(
                  child: Row(
                    children: [
                      if (onBack != null) ...[
                        SizedBox(
                          width: 96,
                          child: CcPrimaryButton(label: l.mObBack, secondary: true, onPressed: onBack),
                        ),
                        const SizedBox(width: 10),
                      ],
                      Expanded(
                        child: CcPrimaryButton(label: next, onPressed: onNext),
                      ),
                    ],
                  ),
                ),
              ],
            ),
          ),
        ],
      ),
    );
  }
}

/// `.emp`: what is missing, why, and the button that helps.
class ObEmpty extends StatelessWidget {
  const ObEmpty({super.key, required this.icon, required this.title, required this.body, this.action});
  final IconData icon;
  final String title;
  final String body;
  final Widget? action;

  @override
  Widget build(BuildContext context) {
    final c = context.cc;
    return Padding(
      padding: const EdgeInsets.only(top: 14),
      child: CcGlass(
        raised: true,
        shadow: true,
        padding: const EdgeInsets.fromLTRB(24, 26, 24, 24),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Center(
              child: Container(
                width: 52,
                height: 52,
                decoration: BoxDecoration(color: tint(c.blue, .13), borderRadius: BorderRadius.circular(CcSize.rXl)),
                child: Icon(icon, size: 24, color: c.inkBlue),
              ),
            ),
            const SizedBox(height: 14),
            Text(
              title,
              textAlign: TextAlign.center,
              style: TextStyle(fontSize: 16, fontWeight: FontWeight.w700, color: c.text),
            ),
            const SizedBox(height: 6),
            Text(
              body,
              textAlign: TextAlign.center,
              style: TextStyle(fontSize: 13, color: c.text2, height: 1.6),
            ),
            if (action != null) ...[const SizedBox(height: 16), Center(child: IntrinsicWidth(child: action))],
          ],
        ),
      ),
    );
  }
}

/// `.err`: what went wrong, in a box; what was typed or shown stays.
class ObBox extends StatelessWidget {
  const ObBox(this.text, {super.key, this.tone = CcTagTone.red, this.link});
  final String text;
  final CcTagTone tone;
  final (String, VoidCallback)? link;

  @override
  Widget build(BuildContext context) {
    final c = context.cc;
    final (ink, base) = switch (tone) {
      CcTagTone.green => (c.inkGreen, c.green),
      CcTagTone.orange => (c.inkOrange, c.orange),
      _ => (c.inkRed, c.red),
    };
    return Container(
      margin: const EdgeInsets.only(top: 12),
      padding: const EdgeInsets.symmetric(horizontal: 13, vertical: 11),
      decoration: BoxDecoration(
        color: tint(base, .10),
        borderRadius: BorderRadius.circular(CcSize.rLg),
        border: Border.all(color: tint(base, .28)),
      ),
      child: Row(
        children: [
          Expanded(
            child: Text(text, style: TextStyle(fontSize: 13, color: ink, height: 1.5)),
          ),
          if (link != null) ObLink(link!.$1, onTap: link!.$2),
        ],
      ),
    );
  }
}

/// `.ec`: one of a row of pills.
class ObPill extends StatelessWidget {
  const ObPill({super.key, this.label, this.icon, this.on = false, required this.onTap});
  final String? label;
  final IconData? icon;
  final bool on;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final c = context.cc;
    final ink = on ? const Color(0xFFFFFFFF) : c.text2;
    return GestureDetector(
      behavior: HitTestBehavior.opaque,
      onTap: onTap,
      child: SizedBox(
        height: CcSize.mTouch,
        child: Center(
          child: Container(
            height: 36,
            padding: const EdgeInsets.symmetric(horizontal: 13),
            decoration: BoxDecoration(color: on ? c.btnPriBg : c.fill, borderRadius: BorderRadius.circular(18)),
            alignment: Alignment.center,
            child: icon != null
                ? Icon(icon, size: 14, color: ink)
                : Text(
                    label!,
                    style: TextStyle(fontSize: 13, fontWeight: FontWeight.w600, color: ink),
                  ),
          ),
        ),
      ),
    );
  }
}

/// Pills in one row that scrolls sideways when they do not fit.
class ObPills extends StatelessWidget {
  const ObPills({super.key, required this.children});
  final List<Widget> children;

  @override
  Widget build(BuildContext context) => SingleChildScrollView(
    scrollDirection: Axis.horizontal,
    child: Row(
      children: [
        for (final (i, w) in children.indexed) ...[if (i > 0) const SizedBox(width: 8), w],
      ],
    ),
  );
}

/// Words to tap, 44 high.
class ObLink extends StatelessWidget {
  const ObLink(this.label, {super.key, this.onTap, this.color});
  final String label;
  final VoidCallback? onTap;
  final Color? color;

  @override
  Widget build(BuildContext context) {
    final c = context.cc;
    return CupertinoButton(
      padding: const EdgeInsets.symmetric(horizontal: 4),
      minimumSize: const Size(CcSize.mTouch, CcSize.mTouch),
      onPressed: onTap,
      child: Text(label, style: TextStyle(fontSize: 14, color: onTap == null ? c.text3 : (color ?? c.inkBlue))),
    );
  }
}

/// The sheet's title and 取消.
class ObSheetHead extends StatelessWidget {
  const ObSheetHead(this.title, {super.key});
  final String title;

  @override
  Widget build(BuildContext context) {
    final c = context.cc;
    return Row(
      children: [
        Expanded(
          child: Text(
            title,
            maxLines: 1,
            overflow: TextOverflow.ellipsis,
            style: TextStyle(fontSize: 18, fontWeight: FontWeight.w700, color: c.text),
          ),
        ),
        ObLink(L.of(context).obCancel, color: c.text2, onTap: () => Navigator.of(context).pop()),
      ],
    );
  }
}

/// `.flb`: the name over a field.
class ObLabel extends StatelessWidget {
  const ObLabel(this.text, {super.key});
  final String text;

  @override
  Widget build(BuildContext context) => Padding(
    padding: const EdgeInsets.fromLTRB(2, 14, 2, 7),
    child: Text(
      text,
      style: TextStyle(fontSize: 13, fontWeight: FontWeight.w600, color: context.cc.text2),
    ),
  );
}

/// `.hin`: a line under a field.
class ObHint extends StatelessWidget {
  const ObHint(this.text, {super.key, this.red = false});
  final String text;
  final bool red;

  @override
  Widget build(BuildContext context) => Padding(
    padding: const EdgeInsets.fromLTRB(2, 7, 2, 0),
    child: Text(
      text,
      style: TextStyle(fontSize: 12.5, color: red ? context.cc.inkRed : context.cc.text3, height: 1.55),
    ),
  );
}

/// An icon and its word, for the halves of a segment.
Widget obSeg(IconData icon, String label) => Row(
  mainAxisSize: MainAxisSize.min,
  children: [
    // the colour of the word beside it, not the theme blue
    Builder(builder: (context) => Icon(icon, size: 13, color: DefaultTextStyle.of(context).style.color)),
    const SizedBox(width: 5),
    Flexible(child: Text(label, maxLines: 1, overflow: TextOverflow.ellipsis)),
  ],
);

/// What an environment is for, in words (`ob.tier.*`, as on the PC).
String obTier(L l, String tier) => switch (tier) {
  'test_gate' => l.obTierTestGate,
  'production' => l.obTierProduction,
  _ => l.obTierDev,
};
