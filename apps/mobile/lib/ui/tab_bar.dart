// `.cc-m-tabbar` → CcFloatingTabBar (01 §5, §16.4): floating glass bar, 14 from the sides, 24 from the bottom,
// 70 high, radius 26; colored icons without text; the chosen one grows 1.14× and rises 3px. Four tabs while no
// plugin page fills the extension slot between 发布 and 技能 (M3s, 定稿图 `移动端-插件自带界面`).
import 'dart:ui' show ImageFilter;

import 'package:cupertino_ui/cupertino_ui.dart';
import 'package:flutter_svg/flutter_svg.dart';

import '../core/theme.dart';
import '../gen/tokens.dart';

enum CcTab { ai, project, release, plugin, skills }

/// The AI's colors (定稿图 `.snd.ai`, `.aicmp::before`, the AI orb below): blue, purple, pink. Not among the tokens
/// (tokens/theme.css), so kept here once for the tab bar and the AI colleague's pages.
const ccAiTones = [Color(0xFF4F8BFF), Color(0xFF9B5CFF), Color(0xFFFF5FA8)];

const _aiSvg =
    '<svg viewBox="0 0 24 24" fill="#fff"><path d="M10 3l1.9 5.6 5.6 1.9-5.6 1.9L10 18l-1.9-5.6L2.5 10.5l5.6-1.9z"/>'
    '<path d="M18 13.5l.9 2.6 2.6.9-2.6.9-.9 2.6-.9-2.6-2.6-.9 2.6-.9z" opacity=".8"/></svg>';

/// 「项目」的文件夹（scripts/shell_m.py `tabbar_pj`）
const _projectSvg =
    '<svg viewBox="0 0 24 24"><defs><linearGradient id="pj" x1="0" y1="0" x2="0" y2="1">'
    '<stop offset="0" stop-color="#6CC4FF"/><stop offset="1" stop-color="#1673FF"/></linearGradient></defs>'
    '<path d="M2.6 7.3C2.6 6 3.6 5 4.9 5h4c.6 0 1.2.3 1.6.7l1.3 1.3h7.3c1.3 0 2.3 1 2.3 2.3v2.2H2.6z" fill="#B9DBFF"/>'
    '<rect x="2.6" y="9" width="18.8" height="10.8" rx="2.6" fill="url(#pj)"/></svg>';
const _skillsSvg =
    '<svg viewBox="0 0 24 24"><path d="M12 13.2l8.6-4.4L12 4.4 3.4 8.8z" fill="#fff"/>'
    '<path d="M3.4 12.6L12 17l8.6-4.4" fill="none" stroke="#fff" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" opacity=".75"/>'
    '<path d="M3.4 16.2L12 20.6l8.6-4.4" fill="none" stroke="#fff" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" opacity=".5"/></svg>';

/// A Dock icon tile (`.ap-*` in the mobile design, `.cc-dock-ic.is-*` on PC): same art on both.
class CcDockIcon extends StatelessWidget {
  const CcDockIcon(this.tab, {super.key});
  final CcTab tab;

  @override
  Widget build(BuildContext context) {
    final dark = context.ccDark;
    final (Gradient? bg, Color? solid, Widget art) = switch (tab) {
      CcTab.ai => (null, const Color(0xFF141530), SvgPicture.string(_aiSvg, width: 24, height: 24)),
      CcTab.project => (
        LinearGradient(
          begin: Alignment.topCenter,
          end: Alignment.bottomCenter,
          colors: dark ? const [Color(0xFF3A4157), Color(0xFF262B3C)] : const [Color(0xFFFFFFFF), Color(0xFFE8EEF7)],
        ),
        null,
        SvgPicture.string(_projectSvg, width: 28, height: 28),
      ),
      CcTab.release => (
        const LinearGradient(
          begin: Alignment(-.35, -1),
          end: Alignment(.35, 1),
          colors: [Color(0xFFFFC54D), Color(0xFFFF9A1F), Color(0xFFFF7A00)],
          stops: [0, .55, 1],
        ),
        null,
        SvgPicture.asset('assets/dock-release.svg', width: 24, height: 24),
      ),
      CcTab.skills || CcTab.plugin => (
        const LinearGradient(
          begin: Alignment(-.35, -1),
          end: Alignment(.35, 1),
          colors: [Color(0xFFC58BFF), Color(0xFF8E5CFF), Color(0xFF6A3DF0)],
          stops: [0, .55, 1],
        ),
        null,
        SvgPicture.string(_skillsSvg, width: 24, height: 24),
      ),
    };
    return ClipRRect(
      borderRadius: BorderRadius.circular(12),
      child: Container(
        width: 42,
        height: 42,
        decoration: BoxDecoration(color: solid, gradient: bg),
        child: Stack(
          alignment: Alignment.center,
          children: [
            if (tab == CcTab.ai)
              Positioned.fill(
                child: Padding(
                  padding: const EdgeInsets.all(6),
                  child: ImageFiltered(
                    imageFilter: ImageFilter.blur(sigmaX: 2.5, sigmaY: 2.5),
                    child: const DecoratedBox(
                      decoration: BoxDecoration(
                        shape: BoxShape.circle,
                        gradient: SweepGradient(
                          startAngle: 0,
                          transform: GradientRotation(2.09), // conic-gradient(from 210deg …)
                          colors: [...ccAiTones, Color(0xFFFFB14A), Color(0xFF4FD1FF), Color(0xFF4F8BFF)],
                        ),
                      ),
                    ),
                  ),
                ),
              ),
            // the top highlight (`::before`)
            Positioned(
              left: 0,
              right: 0,
              top: 0,
              height: 21,
              child: DecoratedBox(
                decoration: BoxDecoration(
                  gradient: LinearGradient(
                    begin: Alignment.topCenter,
                    end: Alignment.bottomCenter,
                    colors: [const Color(0x47FFFFFF), const Color(0x00FFFFFF)],
                  ),
                ),
              ),
            ),
            art,
          ],
        ),
      ),
    );
  }
}

class CcFloatingTabBar extends StatelessWidget {
  const CcFloatingTabBar({
    super.key,
    required this.active,
    required this.onSelect,
    required this.labels,
    this.badges = const {},
    this.plugin,
  });
  final CcTab active;
  final ValueChanged<CcTab> onSelect;

  /// for screen readers: the tabs themselves show no text
  final Map<CcTab, String> labels;
  final Map<CcTab, int> badges;

  /// the icon of the plugin page in the extension slot; no slot while null
  final Widget? plugin;

  @override
  Widget build(BuildContext context) {
    final c = context.cc;
    final dark = context.ccDark;
    return ClipRRect(
      borderRadius: BorderRadius.circular(CcSize.mBarR),
      child: BackdropFilter(
        filter: ImageFilter.blur(sigmaX: CcBlur.panel / 2, sigmaY: CcBlur.panel / 2),
        child: Container(
          height: CcSize.mTabbarH,
          padding: const EdgeInsets.symmetric(horizontal: 10),
          decoration: BoxDecoration(
            color: c.glass,
            borderRadius: BorderRadius.circular(CcSize.mBarR),
            border: Border.all(color: c.stroke),
          ),
          child: Row(
            mainAxisAlignment: MainAxisAlignment.spaceAround,
            children: [
              for (final t in CcTab.values)
                if (t != CcTab.plugin || plugin != null)
                  Semantics(
                    button: true,
                    selected: t == active,
                    label: labels[t],
                    child: GestureDetector(
                      behavior: HitTestBehavior.opaque,
                      onTap: () => onSelect(t),
                      child: SizedBox(
                        width: 56,
                        height: CcSize.mTabbarH,
                        child: Center(
                          child: AnimatedSlide(
                            duration: CcDur.base,
                            curve: Curves.easeOutCubic,
                            offset: Offset(0, t == active ? -3 / 42 : 0),
                            child: AnimatedScale(
                              duration: CcDur.base,
                              curve: Curves.easeOutCubic,
                              scale: t == active ? 1.14 : .92,
                              child: AnimatedContainer(
                                duration: CcDur.base,
                                decoration: BoxDecoration(
                                  borderRadius: BorderRadius.circular(12),
                                  boxShadow: t == active
                                      ? [
                                          BoxShadow(
                                            color: dark ? const Color(0xCC000000) : const Color(0x8C143278),
                                            offset: const Offset(0, 14),
                                            blurRadius: 24,
                                            spreadRadius: -8,
                                          ),
                                        ]
                                      : const [
                                          BoxShadow(
                                            color: Color(0x66000000),
                                            offset: Offset(0, 6),
                                            blurRadius: 14,
                                            spreadRadius: -6,
                                          ),
                                        ],
                                ),
                                child: Stack(
                                  clipBehavior: Clip.none,
                                  children: [
                                    if (t == CcTab.plugin) plugin! else CcDockIcon(t),
                                    if ((badges[t] ?? 0) > 0)
                                      Positioned(
                                        top: -4,
                                        right: -5,
                                        child: Container(
                                          constraints: const BoxConstraints(minWidth: 18),
                                          height: 18,
                                          padding: const EdgeInsets.symmetric(horizontal: 5),
                                          alignment: Alignment.center,
                                          decoration: BoxDecoration(
                                            color: c.btnDangerBg,
                                            borderRadius: BorderRadius.circular(9),
                                            border: Border.all(color: c.glass2, width: 2),
                                          ),
                                          child: Text(
                                            '${badges[t]}',
                                            style: const TextStyle(
                                              color: Color(0xFFFFFFFF),
                                              fontSize: 11,
                                              fontWeight: FontWeight.w600,
                                            ),
                                          ),
                                        ),
                                      ),
                                  ],
                                ),
                              ),
                            ),
                          ),
                        ),
                      ),
                    ),
                  ),
            ],
          ),
        ),
      ),
    );
  }
}

/// A plugin's icon in the tab bar and the page list, as the computer's Dock draws it (`PluginMark` in
/// packages/workbench-ui/src/plugin-slots.tsx, `.pl-tone-*` in styles/plugins.css): the plugin's own SVG, else
/// the first letter of its name on a gradient picked from its id.
class CcPluginMark extends StatelessWidget {
  const CcPluginMark({super.key, required this.moduleId, required this.name, this.svg, this.size = 42});
  final String moduleId;
  final String name;
  final String? svg;
  final double size;

  static const _tones = [
    [Color(0xFF7DD3FC), Color(0xFF3B82F6), Color(0xFF2563EB)],
    [Color(0xFFF9A8D4), Color(0xFFEC4899), Color(0xFFDB2777)],
    [Color(0xFF5EEAD4), Color(0xFF14B8A6), Color(0xFF0D9488)],
    [Color(0xFFA5B4FC), Color(0xFF6366F1), Color(0xFF4F46E5)],
    [Color(0xFFFCD34D), Color(0xFFF59E0B), Color(0xFFEA7A0C)],
  ];

  @override
  Widget build(BuildContext context) {
    var h = 0;
    for (final u in moduleId.codeUnits) {
      h = (h * 31 + u) & 0xFFFFFFFF;
    }
    final own = svg;
    return ClipRRect(
      borderRadius: BorderRadius.circular((size * .27).roundToDouble()),
      child: SizedBox(
        width: size,
        height: size,
        child: own != null
            ? SvgPicture.string(own, fit: BoxFit.contain)
            : DecoratedBox(
                decoration: BoxDecoration(
                  gradient: LinearGradient(
                    begin: const Alignment(-.35, -1),
                    end: const Alignment(.35, 1),
                    colors: _tones[h % 5],
                    stops: const [0, .55, 1],
                  ),
                ),
                child: Center(
                  child: Text(
                    name.isEmpty ? '' : name.substring(0, 1).toUpperCase(),
                    style: TextStyle(
                      color: const Color(0xFFFFFFFF),
                      fontSize: (size * .4).roundToDouble(),
                      fontWeight: FontWeight.w800,
                      height: 1,
                    ),
                  ),
                ),
              ),
      ),
    );
  }
}
