// 区块只接收服务端按当前查看者填好数的界面。分栏在手机上顺序排列。
import 'package:cupertino_ui/cupertino_ui.dart';

import '../api/export.dart';
import '../core/theme.dart';
import '../l10n/app_localizations.dart';
import '../ui/widgets.dart';
import 'ui_card.dart';

/// 卡片里能放的，和 packages/ui-spec 的 `LAYOUT_CHILDREN.card` 一样
const _parts = ['stats', 'text', 'fields', 'image', 'longtext', 'list', 'table', 'link', 'button'];

class UiLayout extends StatefulWidget {
  const UiLayout({
    super.key,
    required this.view,
    this.folded = false,
    this.onFold,
    this.onRetry,
    this.onRef,
    this.onLink,
    this.onAction,
    this.onSaved,
  });
  final LayoutView? view;
  final bool folded;
  final VoidCallback? onFold;
  final VoidCallback? onRetry;
  final ValueChanged<String>? onRef, onLink;
  final ValueChanged<UiAction>? onAction;

  /// 填字段的存好了；空着的只能看
  final VoidCallback? onSaved;
  @override
  State<UiLayout> createState() => _UiLayoutState();
}

class _UiLayoutState extends State<UiLayout> {
  String? tab;
  @override
  Widget build(BuildContext context) {
    final l = L.of(context), c = context.cc;
    final spec = widget.view?.spec;
    if (spec == null) {
      return CcGlass(
        padding: const EdgeInsets.all(16),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          spacing: 8,
          children: [
            for (final n in [1.0, 0.8, 0.6])
              FractionallySizedBox(
                widthFactor: n,
                child: Container(height: 14, color: c.fill),
              ),
          ],
        ),
      );
    }
    final e = spec.elements;
    final card = UiCard(
      spec: spec,
      title: '',
      onRef: widget.onRef,
      onLink: widget.onLink,
      onAction: widget.onAction,
      onSaved: widget.onSaved,
    );
    final old = Text(l.uisOld, style: TextStyle(color: c.text3, fontSize: 13));
    // 工单区块的折叠入口跟着当前标签下第一张卡，折叠后只留它的标题。
    bool headerShown = false;
    Widget draw(String id) {
      final x = e[id];
      if (x == null) return old;
      final ids = x.children ?? const <String>[];
      final title = x.props['title'];
      final note = x.props['note'];
      final state = x.props['state'];
      final header = widget.onFold != null && !headerShown && x.type == 'card';
      if (header) headerShown = true;
      final label = Row(
        children: [
          Expanded(
            child: Text(
              title is String ? title : '',
              style: TextStyle(fontSize: 15, color: c.text, fontWeight: FontWeight.w600),
            ),
          ),
          if (header) ...[
            Text(l.lyTicketSide, style: TextStyle(color: c.text3, fontSize: 12)),
            Icon(widget.folded ? CupertinoIcons.chevron_down : CupertinoIcons.chevron_up, size: 14, color: c.text3),
          ] else if (note is String)
            Text(note, style: TextStyle(color: c.text3, fontSize: 12)),
        ],
      );
      if (x.type == 'tabs' && ids.isNotEmpty) {
        final key = ids.contains(tab) ? tab! : ids.first;
        if (widget.folded) return draw(key);
        return Column(
          spacing: 12,
          children: [
            CcSegmented<String>(
              items: [
                for (final k in ids)
                  (k, Text(e[k]?.props['label'] as String? ?? '', maxLines: 1, overflow: TextOverflow.ellipsis)),
              ],
              value: key,
              onChanged: (v) => setState(() => tab = v),
            ),
            draw(key),
          ],
        );
      }
      if (['page', 'tab', 'group', 'cols'].contains(x.type)) {
        if (widget.folded && ids.isNotEmpty) return draw(ids.first);
        return Column(
          spacing: 12,
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [if (title is String) label, ...ids.map(draw)],
        );
      }
      if (x.type != 'card') return old;
      final unknown = ids.any((key) => !_parts.contains(e[key]?.type));
      return CcGlass(
        raised: true,
        padding: const EdgeInsets.all(14),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          spacing: 10,
          children: [
            if (header)
              CupertinoButton(padding: EdgeInsets.zero, onPressed: widget.onFold, child: label)
            else if (title != null || note != null)
              label,
            if (!widget.folded) ...[
              if (unknown)
                old
              else if (state == 'empty')
                Center(
                  child: Text(
                    x.props['empty'] as String? ??
                        (ids.isNotEmpty && ids.every((k) => e[k]?.type == 'image') ? l.uisNoImages : l.lyEmpty),
                    style: TextStyle(color: c.text3, fontSize: 13),
                  ),
                )
              else if (state == 'failed')
                Row(
                  children: [
                    Icon(CupertinoIcons.exclamationmark_triangle, color: c.inkOrange, size: 16),
                    Expanded(
                      child: Text(l.lyFailed, style: TextStyle(color: c.text2, fontSize: 13)),
                    ),
                    CupertinoButton(onPressed: widget.onRetry, child: Text(l.lyRetry)),
                  ],
                )
              else
                for (final key in ids) UiPart(id: key, el: e[key]!, card: card),
            ],
          ],
        ),
      );
    }

    return draw(spec.root);
  }
}
