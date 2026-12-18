// JSON 界面库的手机端渲染器（docs/06 §16.19），照 packages/ui-spec-react/src/index.tsx：按 ui-spec 的清单画一张卡。
// 卡里的数据后端校验过，这里只管画；点开引用、站内链接、按钮都交给用的地方。按钮只报「点了哪一块的哪一条」，
// 由用的地方带上引用发进主对话，按点的人走正常的调工具流程（后端从存着的卡里取工具和参数，不信手机端）。
// 认不得的零件（服务端比 App 新）显示「这一块要更新 App 才能看」。
import 'package:cupertino_ui/cupertino_ui.dart';

import '../api/export.dart';
import '../core/theme.dart';
import '../gen/tokens.dart';
import '../l10n/app_localizations.dart';
import '../ui/widgets.dart';

/// 点了按钮：哪一块（元素编号），列表里的是第几条
typedef UiAction = ({String block, int? item, String label});

/// 只画一张结果卡里面的各块，不带外层卡片和标题头（给「动态」收件箱复用，AC7d）
class UiCardBlocks extends StatelessWidget {
  const UiCardBlocks({
    super.key,
    required this.spec,
    this.onRef,
    this.onLink,
    this.onAction,
    this.busy = false,
  });
  final UiSpec spec;
  final void Function(String ref)? onRef;
  final void Function(String href)? onLink;
  final void Function(UiAction a)? onAction;
  final bool busy;

  @override
  Widget build(BuildContext context) {
    final root = spec.elements[spec.root];
    final host = UiCard(
      spec: spec,
      title: '',
      onRef: onRef,
      onLink: onLink,
      onAction: onAction,
      busy: busy,
    );
    final blocks = [
      for (final id in root?.children ?? const <String>[])
        if (spec.elements[id] case final el?) _Block(id: id, el: el, card: host),
    ];
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        for (final (i, b) in blocks.indexed) ...[if (i > 0) const SizedBox(height: 10), b],
      ],
    );
  }
}

class UiCard extends StatelessWidget {
  const UiCard({
    super.key,
    required this.spec,
    required this.title,
    this.note,
    this.onRef,
    this.onLink,
    this.onAction,
    this.busy = false,
  });
  final UiSpec spec;

  /// 卡自己没写标题时用这个（定时的名字）
  final String title;

  /// 标题右边的灰字（照哪份 Skill 出的）
  final String? note;

  /// 点了 `ticket:M-12` 这类引用
  final void Function(String ref)? onRef;

  /// 点了站内地址或本回合工具结果里的地址
  final void Function(String href)? onLink;
  final void Function(UiAction a)? onAction;

  /// 按钮点过、还在发
  final bool busy;

  @override
  Widget build(BuildContext context) {
    final c = context.cc;
    final root = spec.elements[spec.root];
    final own = root?.props['title'];
    final blocks = [
      for (final id in root?.children ?? const <String>[])
        if (spec.elements[id] case final el?) _Block(id: id, el: el, card: this),
    ];
    return CcGlass(
      radius: 18,
      padding: const EdgeInsets.all(14),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Row(
            children: [
              Container(
                width: 26,
                height: 26,
                alignment: Alignment.center,
                decoration: BoxDecoration(color: c.fill, borderRadius: BorderRadius.circular(8)),
                child: Icon(CupertinoIcons.clock, size: 14, color: c.text2),
              ),
              const SizedBox(width: 8),
              Expanded(
                child: Text(
                  own is String ? own : title,
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: TextStyle(fontSize: 15, fontWeight: FontWeight.w700, color: c.text),
                ),
              ),
              if (note != null) ...[
                const SizedBox(width: 8),
                Text(note!, style: TextStyle(fontSize: 12, color: c.text3)),
              ],
            ],
          ),
          for (final b in blocks) ...[const SizedBox(height: 10), b],
        ],
      ),
    );
  }
}

Color _tone(CcColors c, Object? t, Color base) => switch (t) {
  'blue' => c.inkBlue,
  'green' => c.inkGreen,
  'orange' => c.inkOrange,
  'red' => c.inkRed,
  _ => base,
};

List<Map<String, Object?>> _items(Object? v) => [
  if (v is List)
    for (final x in v)
      if (x is Map) x.cast<String, Object?>(),
];

String _str(Object? v) => v is String ? v : (v is num ? (v == v.roundToDouble() ? '${v.toInt()}' : '$v') : '');

class _Block extends StatelessWidget {
  const _Block({required this.id, required this.el, required this.card});
  final String id;
  final UiElement el;
  final UiCard card;

  @override
  Widget build(BuildContext context) {
    final c = context.cc;
    final p = el.props;
    final md = TextStyle(fontSize: 14, color: c.text);
    Widget action(String label, int? item) => GestureDetector(
      behavior: HitTestBehavior.opaque,
      onTap: card.busy ? null : () => card.onAction!((block: id, item: item, label: label)),
      child: Container(
        height: 28,
        padding: const EdgeInsets.symmetric(horizontal: 12),
        alignment: Alignment.center,
        decoration: BoxDecoration(
          color: c.glass2,
          borderRadius: BorderRadius.circular(999),
          border: Border.all(color: c.borderCtl),
        ),
        child: Text(
          label,
          style: TextStyle(fontSize: 13, fontWeight: FontWeight.w600, color: card.busy ? c.text3 : c.text),
        ),
      ),
    );
    switch (el.type) {
      case 'stats':
        final items = _items(p['items']);
        return Row(
          children: [
            for (final (i, s) in items.indexed) ...[
              if (i > 0) const SizedBox(width: 8),
              Expanded(
                child: Container(
                  padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 9),
                  decoration: BoxDecoration(color: c.fill, borderRadius: BorderRadius.circular(12)),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(
                        _str(s['value']),
                        style: TextStyle(fontSize: 20, fontWeight: FontWeight.w700, color: _tone(c, s['tone'], c.text)),
                      ),
                      const SizedBox(height: 2),
                      Text(
                        _str(s['label']),
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                        style: TextStyle(fontSize: 12, color: c.text3),
                      ),
                    ],
                  ),
                ),
              ),
            ],
          ],
        );
      case 'text':
        return Text(_str(p['text']), style: TextStyle(fontSize: 14, color: _tone(c, p['tone'], c.text2), height: 1.55));
      case 'list':
        final items = _items(p['items']);
        final button = p['button'] is Map ? (p['button']! as Map)['label'] : null;
        return Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            if (p['title'] case final String t) ...[
              Text(
                t,
                style: TextStyle(fontSize: 12, fontWeight: FontWeight.w600, color: c.text3),
              ),
              const SizedBox(height: 6),
            ],
            Container(
              padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 2),
              decoration: BoxDecoration(color: c.fill, borderRadius: BorderRadius.circular(12)),
              child: Column(
                children: [
                  for (final (i, r) in items.indexed)
                    Container(
                      constraints: const BoxConstraints(minHeight: 44),
                      padding: const EdgeInsets.symmetric(vertical: 6),
                      decoration: BoxDecoration(
                        border: i == 0 ? null : Border(top: BorderSide(color: c.hair)),
                      ),
                      child: Row(
                        children: [
                          Expanded(
                            child: GestureDetector(
                              behavior: HitTestBehavior.opaque,
                              onTap: r['ref'] is String && card.onRef != null
                                  ? () => card.onRef!(r['ref']! as String)
                                  : null,
                              child: Column(
                                crossAxisAlignment: CrossAxisAlignment.start,
                                children: [
                                  Text(
                                    _str(r['title']),
                                    maxLines: 1,
                                    overflow: TextOverflow.ellipsis,
                                    style: md.copyWith(color: _tone(c, r['tone'], c.text)),
                                  ),
                                  if (r['sub'] case final String sub)
                                    Text(
                                      sub,
                                      maxLines: 1,
                                      overflow: TextOverflow.ellipsis,
                                      style: TextStyle(fontSize: 12, color: c.text3),
                                    ),
                                ],
                              ),
                            ),
                          ),
                          if (button is String && card.onAction != null) ...[
                            const SizedBox(width: 8),
                            action(button, i),
                          ],
                        ],
                      ),
                    ),
                ],
              ),
            ),
          ],
        );
      case 'table':
        final cols = [for (final x in p['columns'] is List ? p['columns']! as List : const []) _str(x)];
        final rows = [
          for (final r in p['rows'] is List ? p['rows']! as List : const [])
            if (r is List) r,
        ];
        Widget cell(String s, {bool head = false}) => Expanded(
          child: Text(
            s,
            maxLines: 1,
            overflow: TextOverflow.ellipsis,
            style: head ? TextStyle(fontSize: 12, fontWeight: FontWeight.w600, color: c.text3) : md,
          ),
        );
        return Container(
          padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 4),
          decoration: BoxDecoration(color: c.fill, borderRadius: BorderRadius.circular(12)),
          child: Column(
            children: [
              Padding(
                padding: const EdgeInsets.symmetric(vertical: 6),
                child: Row(children: [for (final x in cols) cell(x, head: true)]),
              ),
              for (final r in rows)
                Container(
                  padding: const EdgeInsets.symmetric(vertical: 8),
                  decoration: BoxDecoration(
                    border: Border(top: BorderSide(color: c.hair)),
                  ),
                  child: Row(children: [for (var j = 0; j < cols.length; j++) cell(j < r.length ? _str(r[j]) : '')]),
                ),
            ],
          ),
        );
      case 'progress':
        // 手机上每步平分一行，名字写在圆点下面；走到过的连线是绿的（和任务卡的步骤条一样）
        final steps = [for (final x in _items(p['steps'])) _str(x['state'])];
        final labels = [for (final x in _items(p['steps'])) _str(x['label'])];
        Widget line(bool on) => Expanded(child: Container(height: 2, color: on ? c.green : c.hair));
        return Row(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            for (final (i, st) in steps.indexed)
              Expanded(
                child: Column(
                  children: [
                    Row(
                      children: [
                        if (i == 0) const Spacer() else line(st != 'todo'),
                        _Dot(st),
                        if (i == steps.length - 1) const Spacer() else line(steps[i + 1] != 'todo'),
                      ],
                    ),
                    const SizedBox(height: 5),
                    Text(
                      labels[i],
                      textAlign: TextAlign.center,
                      maxLines: 2,
                      overflow: TextOverflow.ellipsis,
                      style: TextStyle(fontSize: 12, fontWeight: FontWeight.w600, color: _stepInk(c, st)),
                    ),
                  ],
                ),
              ),
          ],
        );
      case 'link':
        if (card.onLink == null) return const SizedBox.shrink();
        return Align(
          alignment: Alignment.centerLeft,
          child: GestureDetector(
            behavior: HitTestBehavior.opaque,
            onTap: () => card.onLink!(_str(p['href'])),
            child: Row(
              mainAxisSize: MainAxisSize.min,
              children: [
                Text(
                  _str(p['label']),
                  style: TextStyle(fontSize: 14, fontWeight: FontWeight.w500, color: c.inkBlue),
                ),
                const SizedBox(width: 3),
                Icon(CupertinoIcons.chevron_right, size: 12, color: c.inkBlue),
              ],
            ),
          ),
        );
      case 'button':
        if (card.onAction == null) return const SizedBox.shrink();
        return Align(alignment: Alignment.centerLeft, child: action(_str(p['label']), null));
      default:
        return Text(L.of(context).uisOld, style: TextStyle(fontSize: 12, color: c.text3));
    }
  }
}

Color _stepInk(CcColors c, String state) => switch (state) {
  'done' => c.inkGreen,
  'current' => c.inkTeal,
  'failed' => c.inkRed,
  _ => c.text3,
};

/// 一步的圆点，和任务卡的步骤条同一个样子：做完打勾、走到这一步、没过打叉、没到空着
class _Dot extends StatelessWidget {
  const _Dot(this.state);
  final String state;

  @override
  Widget build(BuildContext context) {
    final c = context.cc;
    final (bg, glyph) = switch (state) {
      'done' => (c.btnOkBg, CupertinoIcons.checkmark),
      'current' => (c.btnRunBg, CupertinoIcons.arrow_2_circlepath),
      'failed' => (c.btnDangerBg, CupertinoIcons.xmark),
      _ => (c.fill, null),
    };
    return Container(
      width: 18,
      height: 18,
      margin: const EdgeInsets.symmetric(horizontal: 4),
      alignment: Alignment.center,
      decoration: BoxDecoration(
        shape: BoxShape.circle,
        color: bg,
        boxShadow: state == 'current' ? [BoxShadow(color: c.teal.withValues(alpha: .22), spreadRadius: 3)] : null,
      ),
      child: glyph == null ? null : Icon(glyph, size: 11, color: const Color(0xFFFFFFFF)),
    );
  }
}
