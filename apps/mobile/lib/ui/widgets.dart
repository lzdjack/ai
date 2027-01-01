// Mobile primitives, one per `.cc-m-*` class in tokens/components.css §11 (01 §16.4 item 3): sizes, radii and
// colors only from lib/gen/tokens.dart. Real blur only on floating layers (≤ 3 per screen); cards in a
// scrolling list use the translucent color and the 1px stroke instead.
import 'dart:ui' show ImageFilter, PathMetric;

import 'package:cupertino_ui/cupertino_ui.dart';
import 'package:flutter_svg/flutter_svg.dart';

import '../core/theme.dart';
import '../gen/tokens.dart';

/// The page background `--wall`: soft light spots over a base color.
class CcWallpaper extends StatelessWidget {
  const CcWallpaper({super.key, required this.child});
  final Widget child;

  @override
  Widget build(BuildContext context) => CustomPaint(painter: _WallPainter(CcTheme.of(context).wall), child: child);
}

class _WallPainter extends CustomPainter {
  _WallPainter(this.wall);
  final CcWall wall;

  @override
  void paint(Canvas canvas, Size size) {
    canvas.drawRect(Offset.zero & size, Paint()..color = wall.base);
    for (final s in wall.spots) {
      // CSS `radial-gradient(Wpx Hpx at X% Y%, c 0%, transparent 60%)`: an ellipse with radii W×H
      canvas.save();
      canvas.translate(s.x * size.width, s.y * size.height);
      canvas.scale(s.w / s.h, 1);
      final shader = RadialGradient(
        colors: [s.color, s.color.withValues(alpha: 0)],
        stops: const [0, .6],
      ).createShader(Rect.fromCircle(center: Offset.zero, radius: s.h));
      canvas.drawCircle(Offset.zero, s.h, Paint()..shader = shader);
      canvas.restore();
    }
  }

  @override
  bool shouldRepaint(_WallPainter old) => old.wall != wall;
}

/// A glass surface. `blur` for floating bars and sheets only.
class CcGlass extends StatelessWidget {
  const CcGlass({
    super.key,
    required this.child,
    this.radius = CcSize.mGroupR,
    this.raised = false,
    this.overlay = false,
    this.blur = false,
    this.padding,
    this.shadow = false,
  });
  final Widget child;
  final double radius;

  /// `--glass-2` (a card lifted off the panel) instead of `--glass`
  final bool raised;

  /// `--glass-overlay` (nearly opaque): a popover over what the glass can't blur, such as a plugin's page
  final bool overlay;
  final bool blur;
  final bool shadow;
  final EdgeInsetsGeometry? padding;

  @override
  Widget build(BuildContext context) {
    final c = context.cc;
    final r = BorderRadius.circular(radius);
    Widget box = Container(
      padding: padding,
      decoration: BoxDecoration(
        color: overlay ? c.glassOverlay : (raised ? c.glass2 : c.glass),
        borderRadius: r,
        border: Border.all(color: c.stroke),
        boxShadow: shadow ? _shadow(context.ccDark) : null,
      ),
      child: child,
    );
    if (!blur) return box;
    return DecoratedBox(
      decoration: BoxDecoration(borderRadius: r, boxShadow: shadow ? _shadow(context.ccDark) : null),
      child: ClipRRect(
        borderRadius: r,
        child: BackdropFilter(
          filter: ImageFilter.blur(sigmaX: CcBlur.panel / 2, sigmaY: CcBlur.panel / 2),
          child: box,
        ),
      ),
    );
  }
}

/// `--shadow`
List<BoxShadow> _shadow(bool dark) => dark
    ? const [
        BoxShadow(color: Color(0xB3000000), offset: Offset(0, 30), blurRadius: 60, spreadRadius: -24),
        BoxShadow(color: Color(0x4D000000), offset: Offset(0, 2), blurRadius: 6),
      ]
    : const [
        BoxShadow(color: Color(0x5928325A), offset: Offset(0, 30), blurRadius: 60, spreadRadius: -30),
        BoxShadow(color: Color(0x0F28325A), offset: Offset(0, 2), blurRadius: 6),
      ];

/// The soft gradient per person (`.cc-av-N`, picked from the name like PC's `avatarTone`).
const _avatarTones = [
  [Color(0xFF7FB2FF), Color(0xFF4C7DF0)],
  [Color(0xFFFFC38A), Color(0xFFF08A5D)],
  [Color(0xFFF5A3C7), Color(0xFFD96BA0)],
  [Color(0xFF8FD8C9), Color(0xFF3FAE9A)],
  [Color(0xFFC3A8FF), Color(0xFF8E6BEA)],
  [Color(0xFF9EDB9A), Color(0xFF4FB06A)],
];

int avatarTone(String name) {
  var h = 0;
  for (final r in name.runes) {
    h = (h * 31 + r) & 0xFFFFFFFF;
  }
  return h % 6;
}

class CcAvatar extends StatelessWidget {
  const CcAvatar({super.key, required this.name, this.size = 40, this.dot});
  final String name;
  final double size;

  /// the status dot at the lower right (`.cc-avatar > i`)
  final Color? dot;

  @override
  Widget build(BuildContext context) {
    final tone = _avatarTones[avatarTone(name)];
    final label = name.characters.take(2).toString();
    return SizedBox.square(
      dimension: size,
      child: Stack(
        clipBehavior: Clip.none,
        children: [
          Container(
            alignment: Alignment.center,
            decoration: BoxDecoration(
              shape: BoxShape.circle,
              gradient: LinearGradient(colors: tone, begin: const Alignment(-.5, -1), end: const Alignment(.5, 1)),
            ),
            child: Text(
              label,
              style: TextStyle(color: const Color(0xFFFFFFFF), fontSize: size * .33, fontWeight: FontWeight.w700),
            ),
          ),
          if (dot != null)
            Positioned(
              right: -1,
              bottom: -1,
              child: Container(
                width: 12,
                height: 12,
                decoration: BoxDecoration(
                  color: dot,
                  shape: BoxShape.circle,
                  border: Border.all(color: context.cc.glass2, width: 2.5),
                ),
              ),
            ),
        ],
      ),
    );
  }
}

/// `.cc-m-input`: sunken well; focus lifts it with the blue ring, an error turns the ring red.
class CcInput extends StatefulWidget {
  const CcInput({
    super.key,
    required this.controller,
    this.icon,
    this.placeholder,
    this.obscure = false,
    this.error = false,
    this.keyboardType,
    this.trailing,
    this.onSubmitted,
    this.autofillHints,
    this.mono = false,
    this.code = false,
    this.lines = 1,
    this.verbatim = false,
    this.enabled = true,
  });
  final TextEditingController controller;

  /// a command, an address or a cookie: fixed-width, and typed as it is ([verbatim])
  final bool code;

  /// more than one: a taller box that takes line breaks
  final int lines;

  /// no autocorrection, no suggestions, no capitals (an account name)
  final bool verbatim;

  /// false: shown and kept, not edited (an address the invitation fixed)
  final bool enabled;
  final IconData? icon;
  final String? placeholder;
  final bool obscure;
  final bool error;
  final bool mono;
  final TextInputType? keyboardType;
  final Widget? trailing;
  final ValueChanged<String>? onSubmitted;
  final Iterable<String>? autofillHints;

  @override
  State<CcInput> createState() => _CcInputState();
}

class _CcInputState extends State<CcInput> {
  final _focus = FocusNode();

  /// the eye; only counts while the field is a secret one, so a reused state never masks a plain field
  var _hidden = true;

  @override
  void initState() {
    super.initState();
    _focus.addListener(() => setState(() {}));
  }

  @override
  void dispose() {
    _focus.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final c = context.cc;
    final on = _focus.hasFocus || widget.error;
    final plain = widget.code || widget.verbatim || widget.obscure;
    final size = widget.code ? 14.0 : 16.0;
    return AnimatedContainer(
      duration: CcDur.base,
      height: widget.lines > 1 ? null : CcSize.mInputH,
      padding: EdgeInsets.symmetric(horizontal: 13, vertical: widget.lines > 1 ? 12 : 0),
      decoration: BoxDecoration(
        color: on ? c.glass2 : c.well,
        borderRadius: BorderRadius.circular(CcSize.rLg),
        border: Border.all(color: widget.error ? c.red : (_focus.hasFocus ? c.focusRing : c.hair)),
        boxShadow: on ? [BoxShadow(color: widget.error ? c.errorHalo : c.focusHalo, spreadRadius: 3)] : null,
      ),
      child: Row(
        children: [
          if (widget.icon != null) ...[Icon(widget.icon, size: 18, color: c.text3), const SizedBox(width: 9)],
          Expanded(
            child: CupertinoTextField.borderless(
              controller: widget.controller,
              focusNode: _focus,
              enabled: widget.enabled,
              // a locked field keeps the input's own fill (the borderless field paints a white box when disabled)
              decoration: const BoxDecoration(),
              obscureText: widget.obscure && _hidden,
              keyboardType: widget.keyboardType,
              minLines: widget.lines > 1 ? widget.lines : null,
              maxLines: widget.lines > 1 ? widget.lines + 3 : 1,
              autocorrect: !plain,
              enableSuggestions: !plain,
              textCapitalization: TextCapitalization.none,
              autofillHints: widget.autofillHints,
              onSubmitted: widget.onSubmitted,
              padding: EdgeInsets.zero,
              placeholder: widget.placeholder,
              placeholderStyle: TextStyle(color: c.text3, fontSize: size),
              style: TextStyle(
                color: widget.enabled ? c.text : c.text2,
                fontSize: size,
                fontFamily: widget.code ? 'Menlo' : null,
                fontWeight: widget.mono ? FontWeight.w600 : FontWeight.w400,
                letterSpacing: widget.mono ? 3 : 0,
              ),
              cursorColor: c.focusRing,
            ),
          ),
          if (widget.trailing != null) widget.trailing!,
          if (widget.obscure)
            CupertinoButton(
              padding: EdgeInsets.zero,
              minimumSize: const Size.square(CcSize.mTouch),
              onPressed: () => setState(() => _hidden = !_hidden),
              child: Icon(_hidden ? CupertinoIcons.eye : CupertinoIcons.eye_slash, size: 20, color: c.text3),
            ),
        ],
      ),
    );
  }
}

/// `.cc-m-seg`
class CcSegmented<T> extends StatelessWidget {
  const CcSegmented({super.key, required this.items, required this.value, required this.onChanged});
  final List<(T, Widget)> items;
  final T value;
  final ValueChanged<T> onChanged;

  @override
  Widget build(BuildContext context) {
    final c = context.cc;
    return Container(
      height: CcSize.mSegH,
      padding: const EdgeInsets.all(3),
      decoration: BoxDecoration(
        color: c.well,
        borderRadius: BorderRadius.circular(CcSize.rLg),
        border: Border.all(color: c.hair),
      ),
      child: Row(
        children: [
          for (final (v, label) in items)
            Expanded(
              child: GestureDetector(
                behavior: HitTestBehavior.opaque,
                onTap: () => onChanged(v),
                child: AnimatedContainer(
                  duration: CcDur.base,
                  alignment: Alignment.center,
                  decoration: v == value
                      ? BoxDecoration(
                          color: c.segThumb,
                          borderRadius: BorderRadius.circular(9),
                          boxShadow: const [BoxShadow(color: Color(0x1F000000), offset: Offset(0, 1), blurRadius: 3)],
                        )
                      : null,
                  child: DefaultTextStyle.merge(
                    style: TextStyle(
                      fontSize: 14,
                      fontWeight: v == value ? FontWeight.w600 : FontWeight.w500,
                      color: v == value ? c.text : c.text2,
                    ),
                    child: label,
                  ),
                ),
              ),
            ),
        ],
      ),
    );
  }
}

/// `.cc-m-btn-lg.cc-m-btn-pri` (`.bigbtn.sec` with [secondary])
class CcPrimaryButton extends StatelessWidget {
  const CcPrimaryButton({
    super.key,
    required this.label,
    this.onPressed,
    this.busy = false,
    this.icon,
    this.trailing,
    this.danger = false,
    this.tinted = false,
    this.secondary = false,
    this.leading,
  });
  final String label;

  /// red, for what cannot be taken back (停用并交接); red words on grey when [secondary] (删掉)
  final bool danger;

  /// with [danger]: red words on a light red fill, for what can be brought back (`.cc-m-btn-red`)
  final bool tinted;

  /// the quieter one under a primary button: grey fill, dark words (用单点登录, 重新打开)
  final bool secondary;

  /// an icon before the words (`.bigbtn` with an icon)
  final IconData? icon;

  /// a drawn icon before the words, where the icon font has none ([CcKeyIcon])
  final Widget? leading;

  /// an icon after the words (继续：… ›)
  final IconData? trailing;
  final VoidCallback? onPressed;
  final bool busy;

  @override
  Widget build(BuildContext context) {
    final c = context.cc;
    final quiet = secondary || tinted;
    final ink = !quiet
        ? const Color(0xFFFFFFFF)
        : danger
        ? c.inkRed
        : c.text;
    final enabled = onPressed != null && !busy;
    return GestureDetector(
      onTap: enabled ? onPressed : null,
      child: AnimatedOpacity(
        duration: CcDur.fast,
        opacity: onPressed == null ? .5 : 1,
        child: Container(
          height: CcSize.mBtnH,
          alignment: Alignment.center,
          decoration: BoxDecoration(
            color: tinted
                ? tint(c.red, context.ccDark ? .18 : .13)
                : secondary
                ? c.fill
                : (danger ? c.btnDangerBg : c.btnPriBg),
            borderRadius: BorderRadius.circular(16),
            boxShadow: [
              if (!quiet)
                BoxShadow(
                  color: tint(danger ? c.btnDangerBg : c.btnPriBg, .85),
                  offset: const Offset(0, 8),
                  blurRadius: 20,
                  spreadRadius: -10,
                ),
            ],
          ),
          child: busy
              ? CupertinoActivityIndicator(color: quiet ? c.text2 : const Color(0xFFFFFFFF))
              : Row(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    if (icon != null) ...[
                      Icon(icon, size: 17, color: ink),
                      const SizedBox(width: 7),
                    ] else if (leading != null) ...[
                      IconTheme(
                        data: IconThemeData(size: 17, color: ink),
                        child: leading!,
                      ),
                      const SizedBox(width: 7),
                    ],
                    // a narrow button (half a dock) cuts a long label short instead of overflowing
                    Flexible(
                      child: Text(
                        label,
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                        style: TextStyle(color: ink, fontSize: 16, fontWeight: FontWeight.w600),
                      ),
                    ),
                    if (trailing != null) ...[const SizedBox(width: 7), Icon(trailing, size: 17, color: ink)],
                  ],
                ),
        ),
      ),
    );
  }
}

/// `.cc-m-checkbox` with its label; the whole row is the hit area.
class CcCheckbox extends StatelessWidget {
  const CcCheckbox({super.key, required this.value, required this.onChanged, required this.label, this.strong = false});
  final bool value;

  /// null: greyed, not to be ticked now
  final ValueChanged<bool>? onChanged;
  final String label;

  /// a confirmation that unlocks the button under it
  final bool strong;

  @override
  Widget build(BuildContext context) {
    final c = context.cc;
    return GestureDetector(
      behavior: HitTestBehavior.opaque,
      onTap: onChanged == null ? null : () => onChanged!(!value),
      child: Opacity(
        opacity: onChanged == null ? .5 : 1,
        // a long label wraps under itself; the row keeps at least the touch height
        child: ConstrainedBox(
          constraints: const BoxConstraints(minHeight: CcSize.mTouch),
          child: Row(
            mainAxisSize: MainAxisSize.min,
            children: [
              CcCheckMark(on: value),
              const SizedBox(width: 9),
              Flexible(
                child: Text(
                  label,
                  style: strong
                      ? TextStyle(fontSize: 15, fontWeight: FontWeight.w600, color: c.text)
                      : TextStyle(fontSize: 15, color: c.text2),
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}

/// `.cc-m-checkbox`: the box alone, for a row that has its words elsewhere.
class CcCheckMark extends StatelessWidget {
  const CcCheckMark({super.key, required this.on});
  final bool on;

  @override
  Widget build(BuildContext context) {
    final c = context.cc;
    return AnimatedContainer(
      duration: CcDur.fast,
      width: 22,
      height: 22,
      decoration: BoxDecoration(
        color: on ? c.btnPriBg : c.glass2,
        borderRadius: BorderRadius.circular(6),
        border: on ? null : Border.all(color: c.borderCtlHover, width: 1.5),
      ),
      child: on ? const Icon(CupertinoIcons.checkmark_alt, size: 16, color: Color(0xFFFFFFFF)) : null,
    );
  }
}

/// A small square icon chip as in the 登录 / 注册 segments.
class CcIconChip extends StatelessWidget {
  const CcIconChip({super.key, required this.icon, required this.colors});
  final IconData icon;
  final List<Color> colors;

  @override
  Widget build(BuildContext context) => Container(
    width: 20,
    height: 20,
    decoration: BoxDecoration(
      borderRadius: BorderRadius.circular(5),
      gradient: LinearGradient(colors: colors, begin: Alignment.topLeft, end: Alignment.bottomRight),
    ),
    child: Icon(icon, size: 13, color: const Color(0xFFFFFFFF)),
  );
}

/// Text painted with `--brand-grad`.
class CcBrandText extends StatelessWidget {
  const CcBrandText(this.text, {super.key, required this.style});
  final String text;
  final TextStyle style;

  @override
  Widget build(BuildContext context) => ShaderMask(
    blendMode: BlendMode.srcIn,
    shaderCallback: (r) => LinearGradient(colors: context.cc.brandGrad).createShader(r),
    child: Text(text, style: style),
  );
}

/// A count in a gray capsule, after a group title.
class CcCount extends StatelessWidget {
  const CcCount(this.n, {super.key});
  final int n;

  @override
  Widget build(BuildContext context) {
    final c = context.cc;
    return Container(
      constraints: const BoxConstraints(minWidth: 22),
      height: 22,
      padding: const EdgeInsets.symmetric(horizontal: 6),
      alignment: Alignment.center,
      decoration: BoxDecoration(color: c.fill, borderRadius: BorderRadius.circular(11)),
      child: Text(
        '$n',
        style: TextStyle(fontSize: 12, fontWeight: FontWeight.w600, color: c.text2),
      ),
    );
  }
}

/// Keeps a phone-width column on wide screens (desktop builds, tablets).
class CcPhoneWidth extends StatelessWidget {
  const CcPhoneWidth({super.key, required this.child});
  final Widget child;

  @override
  Widget build(BuildContext context) => MediaQuery.sizeOf(context).width < 600
      ? child
      : Center(
          child: ConstrainedBox(constraints: const BoxConstraints(maxWidth: 430), child: child),
        );
}

/// `.cc-m-ptr`: a small capsule over the content saying where it stands (没联网 · 显示的是 10:32 同步的工单).
class CcPill extends StatelessWidget {
  const CcPill({super.key, required this.icon, required this.iconColor, required this.text});
  final IconData icon;
  final Color iconColor;
  final String text;

  @override
  Widget build(BuildContext context) {
    final c = context.cc;
    return Center(
      child: Container(
        height: 30,
        padding: const EdgeInsets.symmetric(horizontal: 12),
        decoration: BoxDecoration(
          color: c.glass2,
          borderRadius: BorderRadius.circular(999),
          border: Border.all(color: c.borderCtl),
        ),
        child: Row(
          mainAxisSize: MainAxisSize.min,
          children: [
            Icon(icon, size: 14, color: iconColor),
            const SizedBox(width: 7),
            Flexible(
              child: Text(
                text,
                maxLines: 1,
                overflow: TextOverflow.ellipsis,
                style: TextStyle(fontSize: 12, fontWeight: FontWeight.w600, color: c.text2),
              ),
            ),
          ],
        ),
      ),
    );
  }
}

/// `.cc-m-toast`: a raised line over the content (已联网 · 有 1 条没发出去, or an action error).
class CcToast extends StatelessWidget {
  const CcToast({
    super.key,
    required this.icon,
    required this.iconColor,
    required this.text,
    this.danger = false,
    this.action,
  });
  final IconData icon;
  final Color iconColor;
  final String text;

  /// red border and tint for failed actions (01 §10.18)
  final bool danger;
  final (String, VoidCallback)? action;

  @override
  Widget build(BuildContext context) {
    final c = context.cc;
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 10),
      decoration: BoxDecoration(
        color: danger ? tint(c.red, .1) : c.glassOverlay,
        borderRadius: BorderRadius.circular(14),
        border: Border.all(color: danger ? tint(c.red, .45) : c.borderCtl),
        boxShadow: danger ? null : _shadow(context.ccDark),
      ),
      child: Row(
        children: [
          Icon(icon, size: 15, color: iconColor),
          const SizedBox(width: 8),
          Expanded(
            child: Text(
              text,
              style: TextStyle(fontSize: 13, fontWeight: FontWeight.w600, color: danger ? c.inkRed : c.text),
            ),
          ),
          if (action case (final label, final onTap)?)
            Semantics(
              button: true,
              child: GestureDetector(
                behavior: HitTestBehavior.opaque,
                onTap: onTap,
                child: Padding(
                  padding: const EdgeInsets.fromLTRB(14, 6, 0, 6),
                  child: Text(
                    label,
                    style: TextStyle(fontSize: 13, fontWeight: FontWeight.w600, color: c.inkBlue),
                  ),
                ),
              ),
            ),
        ],
      ),
    );
  }
}

/// The key of 用单点登录: ui-kit's `KeyIcon`.
class CcKeyIcon extends _LineIcon {
  const CcKeyIcon({super.key, super.size, super.color})
    : super('<circle cx="7.5" cy="15.5" r="4.5"/><path d="M10.7 12.3L21 2M16 7l3 3M18 5l2 2"/>');
}

/// The funnel of 筛选: ui-kit's `FilterIcon`.
class CcFilterIcon extends _LineIcon {
  const CcFilterIcon({super.key, super.size, super.color}) : super('<path d="M22 3H2l8 9.46V19l4 2v-8.54z"/>');
}

/// A server's log: ui-kit's `TerminalIcon`.
class CcTerminalIcon extends _LineIcon {
  const CcTerminalIcon({super.key, super.size, super.color}) : super('<path d="M4 17l6-5-6-5M12 19h8"/>');
}

/// The branch of a repository: ui-kit's `BranchIcon`.
class CcBranchIcon extends _LineIcon {
  const CcBranchIcon({super.key, super.size, super.color})
    : super(
        '<circle cx="6" cy="5" r="2.2"/><circle cx="6" cy="19" r="2.2"/><circle cx="18" cy="7" r="2.2"/>'
        '<path d="M6 7.2v9.6M18 9.2c0 5-6 4-12 7.6"/>',
      );
}

/// An icon of packages/ui-kit/src/icons.tsx which the icon font lacks.
/// Size and colour from [size]/[color], else the surrounding [IconTheme].
abstract class _LineIcon extends StatelessWidget {
  const _LineIcon(this.shape, {super.key, this.size, this.color});
  final String shape;
  final double? size;
  final Color? color;

  @override
  Widget build(BuildContext context) {
    final t = IconTheme.of(context);
    final s = size ?? t.size ?? 17;
    return SvgPicture.string(
      '<svg viewBox="0 0 24 24" fill="none" stroke="#000" stroke-width="1.8" stroke-linecap="round" '
      'stroke-linejoin="round">$shape</svg>',
      width: s,
      height: s,
      colorFilter: ColorFilter.mode(color ?? t.color ?? context.cc.text, BlendMode.srcIn),
    );
  }
}

/// A dashed edge around a rounded box (`border: 1px dashed`), drawn over it as a foreground painter.
class DashedEdge extends CustomPainter {
  const DashedEdge(this.color, this.radius, {this.width = 1});
  final Color color;
  final double radius;
  final double width;

  @override
  void paint(Canvas canvas, Size size) {
    final paint = Paint()
      ..color = color
      ..style = PaintingStyle.stroke
      ..strokeWidth = width;
    final edge = Path()
      ..addRRect(RRect.fromRectAndRadius((Offset.zero & size).deflate(width / 2), Radius.circular(radius)));
    for (final PathMetric m in edge.computeMetrics()) {
      for (var d = 0.0; d < m.length; d += 7) {
        canvas.drawPath(m.extractPath(d, d + 4), paint);
      }
    }
  }

  @override
  bool shouldRepaint(DashedEdge old) => old.color != color || old.radius != radius || old.width != width;
}
