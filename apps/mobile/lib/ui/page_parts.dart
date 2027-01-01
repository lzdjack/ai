// The parts of a pushed page (定稿图 `移动端-插件市场-按来源`, `移动端-插件推荐发布与安装策略`, `移动端-Skills与设置`;
// classes in reference/src/v5/m.css): the nav bar with its back label, section titles, the small tags, the radio
// cards and chips of a choice, inset groups and the floating dock with the page's one button.
import 'dart:math' as math;
import 'dart:ui' show ImageFilter;

import 'package:cupertino_ui/cupertino_ui.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../core/session.dart' show ApiFailure;
import '../core/theme.dart';
import '../gen/tokens.dart';
import '../l10n/app_localizations.dart';
import 'widgets.dart';

/// A page pushed over the tab bar's pages: wallpaper, safe area, and phone width.
class CcPushedPage extends StatelessWidget {
  const CcPushedPage({super.key, required this.child});
  final Widget child;

  @override
  Widget build(BuildContext context) => CupertinoPageScaffold(
    backgroundColor: const Color(0x00000000),
    child: CcWallpaper(
      child: CcPhoneWidth(child: SafeArea(bottom: false, child: child)),
    ),
  );
}

/// A line over the page at its top (「已加入 X」, 记没记成): above the navigator, tapped away or gone after a while.
class CcTopToast extends StatelessWidget {
  const CcTopToast({
    super.key,
    required this.icon,
    required this.color,
    required this.text,
    required this.onTap,
    this.action,
  });
  final IconData icon;
  final Color color;
  final String text;
  final VoidCallback onTap;

  /// what can still be done about it (撤回)
  final (String, VoidCallback)? action;

  @override
  Widget build(BuildContext context) => SafeArea(
    child: Align(
      alignment: Alignment.topCenter,
      child: CcPhoneWidth(
        child: Padding(
          padding: const EdgeInsets.fromLTRB(14, 6, 14, 0),
          child: GestureDetector(
            onTap: onTap,
            // above the navigator there is no page to give the text its style
            child: DefaultTextStyle(
              style: CupertinoTheme.of(context).textTheme.textStyle,
              child: Semantics(
                liveRegion: true,
                child: CcToast(icon: icon, iconColor: color, text: text, action: action),
              ),
            ),
          ),
        ),
      ),
    ),
  );
}

/// `.nav`: 「‹ back」 at the left, the title in the middle, an optional button at the right.
class CcNavBar extends StatelessWidget {
  const CcNavBar({super.key, required this.back, required this.title, this.trailing});
  final String back;
  final String title;
  final Widget? trailing;

  @override
  Widget build(BuildContext context) {
    final c = context.cc;
    return SizedBox(
      height: CcSize.mNavH,
      child: Padding(
        padding: const EdgeInsets.symmetric(horizontal: 12),
        child: Row(
          children: [
            Expanded(
              child: Align(
                alignment: Alignment.centerLeft,
                child: GestureDetector(
                  behavior: HitTestBehavior.opaque,
                  onTap: () => Navigator.of(context).maybePop(),
                  child: ConstrainedBox(
                    constraints: const BoxConstraints(minHeight: CcSize.mTouch),
                    child: Row(
                      mainAxisSize: MainAxisSize.min,
                      children: [
                        Icon(CupertinoIcons.chevron_left, size: 20, color: c.inkBlue),
                        const SizedBox(width: 2),
                        // a long one (English) gives way to the title
                        Flexible(
                          child: Text(
                            back,
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                            style: TextStyle(fontSize: 15, fontWeight: FontWeight.w500, color: c.inkBlue),
                          ),
                        ),
                      ],
                    ),
                  ),
                ),
              ),
            ),
            ConstrainedBox(
              constraints: BoxConstraints(maxWidth: MediaQuery.sizeOf(context).width * .6),
              child: Text(
                title,
                maxLines: 1,
                overflow: TextOverflow.ellipsis,
                style: TextStyle(fontSize: 15, fontWeight: FontWeight.w600, color: c.text),
              ),
            ),
            Expanded(
              child: Align(alignment: Alignment.centerRight, child: trailing ?? const SizedBox.shrink()),
            ),
          ],
        ),
      ),
    );
  }
}

/// `.nb2`: a round glass button in the nav bar.
class CcNavButton extends StatelessWidget {
  const CcNavButton({super.key, required this.icon, required this.onTap});
  final IconData icon;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final c = context.cc;
    return GestureDetector(
      behavior: HitTestBehavior.opaque,
      onTap: onTap,
      child: SizedBox.square(
        dimension: CcSize.mTouch,
        child: Center(
          child: Container(
            width: 36,
            height: 36,
            decoration: BoxDecoration(
              color: c.glass,
              shape: BoxShape.circle,
              border: Border.all(color: c.stroke),
            ),
            child: Icon(icon, size: 17, color: c.text2),
          ),
        ),
      ),
    );
  }
}

/// `.sec2`: a section title, with a note at its right.
class CcSection extends StatelessWidget {
  const CcSection(this.title, {super.key, this.note});
  final String title;
  final String? note;

  @override
  Widget build(BuildContext context) {
    final c = context.cc;
    return Padding(
      padding: const EdgeInsets.fromLTRB(4, 14, 4, 7),
      child: Row(
        children: [
          // 名字可以是人起的（插件名），太长时省略
          ConstrainedBox(
            constraints: BoxConstraints(maxWidth: MediaQuery.sizeOf(context).width - 110),
            child: Text(
              title,
              maxLines: 1,
              overflow: TextOverflow.ellipsis,
              style: TextStyle(fontSize: 13, fontWeight: FontWeight.w700, color: c.text2),
            ),
          ),
          const SizedBox(width: 10),
          Expanded(
            child: note == null
                ? const SizedBox.shrink()
                : Text(
                    note!,
                    textAlign: TextAlign.end,
                    style: TextStyle(fontSize: 12, fontWeight: FontWeight.w500, color: c.text3),
                  ),
          ),
        ],
      ),
    );
  }
}

enum CcTagTone { blue, green, orange, red, teal, neutral }

/// `.tag.tg-*`
class CcTag extends StatelessWidget {
  const CcTag(this.label, {super.key, this.tone = CcTagTone.neutral, this.icon});
  final String label;
  final CcTagTone tone;
  final IconData? icon;

  @override
  Widget build(BuildContext context) {
    final c = context.cc;
    final (ink, bg) = switch (tone) {
      CcTagTone.blue => (c.inkBlue, tint(c.blue, .13)),
      CcTagTone.green => (c.inkGreen, tint(c.green, .14)),
      CcTagTone.orange => (c.inkOrange, tint(c.orange, .14)),
      CcTagTone.red => (c.inkRed, tint(c.red, .14)),
      CcTagTone.teal => (c.inkTeal, tint(c.teal, .14)),
      CcTagTone.neutral => (c.text2, c.fill),
    };
    return Container(
      height: 20,
      padding: const EdgeInsets.symmetric(horizontal: 7),
      decoration: BoxDecoration(color: bg, borderRadius: BorderRadius.circular(CcSize.rXs)),
      child: Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          if (icon != null) ...[Icon(icon, size: 10, color: ink), const SizedBox(width: 4)],
          Text(
            label,
            style: TextStyle(fontSize: 11, fontWeight: FontWeight.w600, color: ink, height: 1),
          ),
        ],
      ),
    );
  }
}

/// `.cc-m-radio`
class CcRadio extends StatelessWidget {
  const CcRadio({super.key, required this.on});
  final bool on;

  @override
  Widget build(BuildContext context) {
    final c = context.cc;
    return AnimatedContainer(
      duration: CcDur.fast,
      width: 22,
      height: 22,
      decoration: BoxDecoration(
        shape: BoxShape.circle,
        color: on ? c.btnPriBg : c.glass2,
        border: on ? null : Border.all(color: c.borderCtlHover, width: 1.5),
      ),
      alignment: Alignment.center,
      child: on
          ? Container(
              width: 7,
              height: 7,
              decoration: const BoxDecoration(color: Color(0xFFFFFFFF), shape: BoxShape.circle),
            )
          : null,
    );
  }
}

/// `.mopt`: one answer of a choice, as a card with its radio; what it holds shows under its words.
class CcOption extends StatelessWidget {
  const CcOption({
    super.key,
    required this.on,
    required this.title,
    required this.sub,
    required this.onTap,
    this.child,
  });
  final bool on;
  final String title;
  final String sub;
  final VoidCallback onTap;
  final Widget? child;

  @override
  Widget build(BuildContext context) {
    final c = context.cc;
    return GestureDetector(
      behavior: HitTestBehavior.opaque,
      onTap: onTap,
      child: AnimatedContainer(
        duration: CcDur.base,
        padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 11),
        decoration: BoxDecoration(
          color: on ? tint(c.blue, .08) : c.glass2,
          borderRadius: BorderRadius.circular(14),
          border: Border.all(color: on ? tint(c.blue, .45) : c.hair),
        ),
        child: Row(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Padding(
              padding: const EdgeInsets.only(top: 1),
              child: CcRadio(on: on),
            ),
            const SizedBox(width: 11),
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(
                    title,
                    style: TextStyle(fontSize: 14, fontWeight: FontWeight.w600, color: c.text),
                  ),
                  const SizedBox(height: 2),
                  Text(sub, style: TextStyle(fontSize: 12, color: c.text3, height: 1.45)),
                  ?child,
                ],
              ),
            ),
          ],
        ),
      ),
    );
  }
}

/// `.mchip`: a blue one is chosen; the gray one adds.
class CcChip extends StatelessWidget {
  const CcChip({super.key, required this.label, this.icon, this.on = false, this.onTap});
  final String label;
  final IconData? icon;
  final bool on;
  final VoidCallback? onTap;

  @override
  Widget build(BuildContext context) {
    final c = context.cc;
    final ink = on ? c.inkBlue : c.text2;
    return GestureDetector(
      behavior: HitTestBehavior.opaque,
      onTap: onTap,
      child: Container(
        height: 28,
        padding: const EdgeInsets.symmetric(horizontal: 10),
        decoration: BoxDecoration(color: on ? tint(c.blue, .13) : c.fill, borderRadius: BorderRadius.circular(14)),
        child: Row(
          mainAxisSize: MainAxisSize.min,
          children: [
            if (icon != null) ...[Icon(icon, size: 12, color: ink), const SizedBox(width: 4)],
            Text(
              label,
              style: TextStyle(fontSize: 12, fontWeight: FontWeight.w600, color: ink),
            ),
          ],
        ),
      ),
    );
  }
}

/// `.card2`: rows split by hairlines.
class CcCard extends StatelessWidget {
  const CcCard({super.key, required this.children});
  final List<Widget> children;

  @override
  Widget build(BuildContext context) {
    final c = context.cc;
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 2),
      decoration: BoxDecoration(
        color: c.glass2,
        borderRadius: BorderRadius.circular(CcSize.mGroupR),
        border: Border.all(color: c.stroke),
      ),
      child: Column(
        children: [
          for (final (i, w) in children.indexed) ...[if (i > 0) Container(height: 1, color: c.hair), w],
        ],
      ),
    );
  }
}

/// `.mkv`: a name at the left and what it holds at the right, a chevron when it opens something.
class CcKv extends StatelessWidget {
  const CcKv(this.name, this.value, {super.key, this.tone, this.onTap, this.mono = false, this.strong = true});
  final String name;
  final String value;
  final Color? tone;
  final VoidCallback? onTap;
  final bool mono;
  final bool strong;

  @override
  Widget build(BuildContext context) {
    final c = context.cc;
    return GestureDetector(
      behavior: HitTestBehavior.opaque,
      onTap: onTap,
      child: ConstrainedBox(
        constraints: const BoxConstraints(minHeight: CcSize.mRowH),
        child: Row(
          children: [
            Text(name, style: TextStyle(fontSize: 13, color: c.text2)),
            const SizedBox(width: 12),
            Expanded(
              child: Text(
                value,
                textAlign: TextAlign.right,
                maxLines: 1,
                overflow: TextOverflow.ellipsis,
                style: TextStyle(
                  fontSize: 13,
                  fontWeight: strong ? FontWeight.w600 : FontWeight.w500,
                  fontFamily: mono ? 'Menlo' : null,
                  color: tone ?? c.text,
                ),
              ),
            ),
            if (onTap != null) ...[
              const SizedBox(width: 6),
              Icon(CupertinoIcons.chevron_right, size: 15, color: c.text3),
            ],
          ],
        ),
      ),
    );
  }
}

/// `.dock2`: the floating glass bar at the bottom with the page's button (and a line under it).
class CcDock extends StatelessWidget {
  const CcDock({super.key, required this.child, this.note});
  final Widget child;
  final String? note;

  @override
  Widget build(BuildContext context) {
    final c = context.cc;
    return Padding(
      padding: const EdgeInsets.fromLTRB(10, 0, 10, 22),
      child: CcGlass(
        blur: true,
        shadow: true,
        radius: CcSize.mBarR,
        padding: const EdgeInsets.all(10),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            child,
            if (note != null) ...[
              const SizedBox(height: 8),
              Text(note!, style: TextStyle(fontSize: 11, color: c.text3)),
            ],
          ],
        ),
      ),
    );
  }
}

/// How high the dock stands, for the room a scrolling page leaves under its content.
const ccDockRoom = 22 + 20 + CcSize.mBtnH + 40;

/// A line of red text under a form, for what the server said.
class CcErrorText extends StatelessWidget {
  const CcErrorText(this.text, {super.key});
  final String text;

  @override
  Widget build(BuildContext context) => Padding(
    padding: const EdgeInsets.only(top: 8),
    child: Text(text, style: TextStyle(fontSize: 13, color: context.cc.inkRed)),
  );
}

/// A tinted notice box with an icon, a bold line and the text under it (orange by default; a link at its end).
class CcNotice extends StatelessWidget {
  const CcNotice({
    super.key,
    required this.icon,
    required this.title,
    required this.sub,
    this.blue = false,
    this.red = false,
    this.link,
  });
  final IconData icon;
  final String title;
  final String sub;
  final bool blue;

  /// `.cc-m-l2-lock`: a high-risk lock
  final bool red;
  final (String, VoidCallback)? link;

  @override
  Widget build(BuildContext context) {
    final c = context.cc;
    final ink = blue
        ? c.inkBlue
        : red
        ? c.inkRed
        : c.inkOrange;
    return Container(
      margin: const EdgeInsets.only(top: 10),
      padding: const EdgeInsets.symmetric(horizontal: 13, vertical: 11),
      decoration: BoxDecoration(
        color: blue
            ? tint(c.blue, .09)
            : red
            ? tint(c.red, .10)
            : tint(c.orange, .12),
        borderRadius: BorderRadius.circular(CcSize.rXl),
        border: Border.all(
          color: blue
              ? tint(c.blue, .22)
              : red
              ? tint(c.red, .28)
              : tint(c.orange, .30),
        ),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              Icon(icon, size: 14, color: ink),
              const SizedBox(width: 6),
              Expanded(
                child: Text(
                  title,
                  style: TextStyle(fontSize: 13, fontWeight: FontWeight.w700, color: blue ? c.text : ink),
                ),
              ),
            ],
          ),
          const SizedBox(height: 4),
          GestureDetector(
            behavior: HitTestBehavior.opaque,
            onTap: link?.$2,
            child: Text.rich(
              TextSpan(
                style: TextStyle(fontSize: 12, color: c.text2, height: 1.55),
                children: [
                  TextSpan(text: sub),
                  if (link != null)
                    TextSpan(
                      text: ' ${link!.$1}',
                      style: TextStyle(color: c.inkBlue, fontWeight: FontWeight.w600),
                    ),
                ],
              ),
            ),
          ),
        ],
      ),
    );
  }
}

/// The bottom sheet's glass: a grabber on top, its lines under it, scrolling when they do not fit; [footer] stays
/// under them.
class CcSheet extends StatelessWidget {
  const CcSheet({super.key, required this.children, this.footer});
  final List<Widget> children;
  final Widget? footer;

  @override
  Widget build(BuildContext context) {
    final c = context.cc;
    final screen = MediaQuery.sizeOf(context).height;
    final keyboard = MediaQuery.viewInsetsOf(context).bottom;
    // with the keyboard up it still ends under the status bar
    final room = screen - keyboard - MediaQuery.viewPaddingOf(context).top - 8;
    return Padding(
      padding: EdgeInsets.only(bottom: keyboard),
      child: CcPhoneWidth(
        child: ConstrainedBox(
          constraints: BoxConstraints(maxHeight: math.max(0, math.min(screen * .88, room))),
          // blurred like every sheet, or the page's dock shows through the nearly opaque glass
          child: ClipRRect(
            borderRadius: const BorderRadius.vertical(top: Radius.circular(CcSize.mSheetR)),
            child: BackdropFilter(
              filter: ImageFilter.blur(sigmaX: CcBlur.panel / 2, sigmaY: CcBlur.panel / 2),
              child: Container(
                decoration: BoxDecoration(
                  color: c.glassOverlay,
                  borderRadius: const BorderRadius.vertical(top: Radius.circular(CcSize.mSheetR)),
                  border: Border(top: BorderSide(color: c.stroke)),
                ),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    Flexible(
                      child: SingleChildScrollView(
                        padding: EdgeInsets.fromLTRB(16, 8, 16, footer == null ? CcSize.mSafeB : 0),
                        child: Column(
                          crossAxisAlignment: CrossAxisAlignment.stretch,
                          mainAxisSize: MainAxisSize.min,
                          children: [
                            Center(
                              child: Container(
                                width: 38,
                                height: 5,
                                margin: const EdgeInsets.only(bottom: 10),
                                decoration: BoxDecoration(
                                  color: tint(c.text3, .4),
                                  borderRadius: BorderRadius.circular(3),
                                ),
                              ),
                            ),
                            ...children,
                          ],
                        ),
                      ),
                    ),
                    if (footer != null)
                      Padding(padding: const EdgeInsets.fromLTRB(16, 0, 16, CcSize.mSafeB), child: footer),
                  ],
                ),
              ),
            ),
          ),
        ),
      ),
    );
  }
}

/// `.cc-m-group`: inset rows on glass, split by hairlines after the icon.
class CcGroup extends StatelessWidget {
  const CcGroup({super.key, required this.rows});
  final List<Widget> rows;

  @override
  Widget build(BuildContext context) {
    final c = context.cc;
    return CcGlass(
      raised: true,
      padding: const EdgeInsets.all(4),
      child: Column(
        children: [
          for (final (i, r) in rows.indexed) ...[
            if (i > 0) Container(height: 1, margin: const EdgeInsets.only(left: 52, right: 8), color: c.hair),
            r,
          ],
        ],
      ),
    );
  }
}

/// `.cc-m-row` in a [CcGroup]: a colored icon, the name, what it holds now, and the chevron.
class CcIconRow extends StatelessWidget {
  const CcIconRow({
    super.key,
    required this.icon,
    required this.color,
    required this.label,
    this.onTap,
    this.value,
    this.trailing,
    this.badge,
  });
  final IconData icon;
  final Color color;
  final String label;
  final String? value;

  /// in place of the value and the chevron (a switch)
  final Widget? trailing;

  /// a red count before the value
  final int? badge;
  final VoidCallback? onTap;

  @override
  Widget build(BuildContext context) {
    final c = context.cc;
    return GestureDetector(
      behavior: HitTestBehavior.opaque,
      onTap: onTap,
      child: ConstrainedBox(
        constraints: const BoxConstraints(minHeight: 56),
        child: Padding(
          padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 8),
          child: Row(
            children: [
              Container(
                width: 30,
                height: 30,
                decoration: BoxDecoration(color: color, borderRadius: BorderRadius.circular(CcSize.rSm)),
                child: Icon(icon, size: 17, color: const Color(0xFFFFFFFF)),
              ),
              const SizedBox(width: 12),
              Expanded(
                child: Text(label, style: TextStyle(fontSize: 16, color: c.text)),
              ),
              if (badge != null && badge! > 0) ...[CcCount(badge!), const SizedBox(width: 6)],
              if (trailing != null)
                trailing!
              else ...[
                if (value != null) ...[
                  Text(value!, style: TextStyle(fontSize: 14, color: c.text2)),
                  const SizedBox(width: 6),
                ],
                Icon(CupertinoIcons.chevron_right, size: 15, color: c.text3),
              ],
            ],
          ),
        ),
      ),
    );
  }
}

/// A page of 设置 that shows what the server holds (`移动端-设置-*`): waiting, what went wrong with a way to read
/// again, or the rows with where they are changed under them; the page's one button floats at the bottom.
class CcReadPage<T> extends StatelessWidget {
  const CcReadPage({
    super.key,
    required this.back,
    required this.title,
    required this.value,
    required this.onRetry,
    required this.rows,
    required this.foot,
    this.dock,
  });
  final String back;
  final String title;
  final AsyncValue<T> value;
  final VoidCallback onRetry;
  final List<Widget> Function(T value) rows;
  final String foot;
  final Widget? dock;

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    // read again behind what is shown: the old rows stay
    final v = value.value;
    final body = v == null
        ? Center(
            child: value.hasError
                ? Column(
                    mainAxisSize: MainAxisSize.min,
                    children: [
                      CcErrorText(ApiFailure.from(value.error!).message),
                      CupertinoButton(onPressed: onRetry, child: Text(l.mHomeRetry)),
                    ],
                  )
                : const CupertinoActivityIndicator(),
          )
        : ListView(
            padding: EdgeInsets.fromLTRB(16, 4, 16, dock == null ? 40 : ccDockRoom),
            children: [
              ...rows(v),
              Padding(
                padding: const EdgeInsets.fromLTRB(6, 12, 6, 0),
                child: Text(foot, style: TextStyle(fontSize: 12, color: c.text3, height: 1.55)),
              ),
            ],
          );
    return CcPushedPage(
      child: Column(
        children: [
          CcNavBar(back: back, title: title),
          Expanded(
            child: dock == null
                ? body
                : Stack(
                    children: [
                      Positioned.fill(child: body),
                      Align(
                        alignment: Alignment.bottomCenter,
                        child: CcDock(child: dock!),
                      ),
                    ],
                  ),
          ),
        ],
      ),
    );
  }
}

/// A row of a [CcCard]: a name with a line under it, what it is at the right, a chevron when it opens something.
class CcTwoLines extends StatelessWidget {
  const CcTwoLines({
    super.key,
    required this.title,
    this.sub = '',
    this.subColor,
    this.dot,
    this.trailing,
    this.onTap,
    this.mono = false,
    this.large = false,
  });
  final String title;
  final String sub;
  final Color? subColor;
  final Color? dot;
  final Widget? trailing;
  final VoidCallback? onTap;

  /// the line under is code (a branch, a command)
  final bool mono;

  /// what the page opens with: a bigger name, not cut
  final bool large;

  @override
  Widget build(BuildContext context) {
    final c = context.cc;
    return GestureDetector(
      behavior: HitTestBehavior.opaque,
      onTap: onTap,
      child: ConstrainedBox(
        constraints: const BoxConstraints(minHeight: 52),
        child: Padding(
          padding: EdgeInsets.symmetric(vertical: large ? 12 : 8),
          child: Row(
            children: [
              if (dot != null) ...[
                Container(
                  width: 8,
                  height: 8,
                  decoration: BoxDecoration(color: dot, shape: BoxShape.circle),
                ),
                const SizedBox(width: 10),
              ],
              Expanded(
                child: Column(
                  mainAxisSize: MainAxisSize.min,
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      title,
                      maxLines: large ? null : 1,
                      overflow: large ? null : TextOverflow.ellipsis,
                      style: TextStyle(
                        fontSize: large ? 15 : 14,
                        height: large ? 1.4 : null,
                        fontWeight: large ? FontWeight.w700 : FontWeight.w600,
                        color: c.text,
                      ),
                    ),
                    if (sub.isNotEmpty) ...[
                      SizedBox(height: large ? 4 : 2),
                      Text(
                        sub,
                        style: TextStyle(
                          fontSize: large ? 13 : 12,
                          height: 1.5,
                          fontFamily: mono ? 'Menlo' : null,
                          color: subColor ?? (large ? c.text2 : c.text3),
                        ),
                      ),
                    ],
                  ],
                ),
              ),
              if (trailing != null) ...[const SizedBox(width: 10), trailing!],
              if (onTap != null) ...[
                const SizedBox(width: 8),
                Icon(CupertinoIcons.chevron_right, size: 15, color: c.text3),
              ],
            ],
          ),
        ),
      ),
    );
  }
}

/// What a page says when it has nothing to list.
class CcEmptyLine extends StatelessWidget {
  const CcEmptyLine(this.text, {super.key});
  final String text;

  @override
  Widget build(BuildContext context) => Padding(
    padding: const EdgeInsets.fromLTRB(4, 14, 4, 0),
    child: Text(text, style: TextStyle(fontSize: 14, color: context.cc.text2)),
  );
}

/// One value: a box when several may be chosen, a bare tick when only one may ([one]).
class CcValueRow extends StatelessWidget {
  const CcValueRow({
    super.key,
    required this.name,
    required this.on,
    required this.onTap,
    this.count,
    this.one = false,
  });
  final String name;
  final bool on;
  final VoidCallback onTap;
  final int? count;
  final bool one;

  @override
  Widget build(BuildContext context) {
    final c = context.cc;
    return Semantics(
      button: one,
      enabled: true,
      checked: one ? null : on,
      selected: one ? on : null,
      inMutuallyExclusiveGroup: one,
      child: GestureDetector(
        behavior: HitTestBehavior.opaque,
        onTap: onTap,
        child: CcSheetLine(
          children: [
            Expanded(
              child: Text(name, style: TextStyle(fontSize: 15, color: c.text)),
            ),
            if (count != null) ...[
              const SizedBox(width: 10),
              Text('$count', style: TextStyle(fontSize: 13, color: c.text3)),
            ],
            const SizedBox(width: 10),
            if (one)
              SizedBox(width: 22, child: on ? Icon(CupertinoIcons.checkmark_alt, size: 20, color: c.inkBlue) : null)
            else
              CcCheckMark(on: on),
          ],
        ),
      ),
    );
  }
}

/// 只选一个的一行：勾在左边，选着的是蓝字（`移动端-事项的字段` 第 4 屏）
class CcPickRow extends StatelessWidget {
  const CcPickRow({super.key, required this.name, required this.on, required this.onTap, this.note});
  final String name;
  final bool on;
  final VoidCallback onTap;

  /// 右边的小字
  final String? note;

  @override
  Widget build(BuildContext context) {
    final c = context.cc;
    return Semantics(
      button: true,
      selected: on,
      inMutuallyExclusiveGroup: true,
      child: GestureDetector(
        behavior: HitTestBehavior.opaque,
        onTap: onTap,
        child: CcSheetLine(
          children: [
            SizedBox(
              width: 26,
              child: on
                  ? Align(
                      alignment: Alignment.centerLeft,
                      child: Icon(CupertinoIcons.checkmark_alt, size: 18, color: c.inkBlue),
                    )
                  : null,
            ),
            Expanded(
              child: Text(
                name,
                style: TextStyle(
                  fontSize: 15,
                  fontWeight: on ? FontWeight.w600 : FontWeight.w400,
                  color: on ? c.inkBlue : c.text,
                ),
              ),
            ),
            if (note != null) ...[
              const SizedBox(width: 10),
              Text(note!, style: TextStyle(fontSize: 13, color: c.text3)),
            ],
          ],
        ),
      ),
    );
  }
}

/// A line of a sheet, under a hairline.
class CcSheetLine extends StatelessWidget {
  const CcSheetLine({super.key, required this.children});
  final List<Widget> children;

  @override
  Widget build(BuildContext context) => Container(
    constraints: const BoxConstraints(minHeight: 46),
    padding: const EdgeInsets.symmetric(vertical: 4),
    decoration: BoxDecoration(
      border: Border(top: BorderSide(color: context.cc.hair)),
    ),
    child: Row(children: children),
  );
}
