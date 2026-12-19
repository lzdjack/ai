// JSON 界面库的手机端渲染器（docs/06 §16.19），照 packages/ui-spec-react/src/index.tsx：按 ui-spec 的清单画一张卡。
// 卡里的数据后端校验过，这里只管画；点开引用、站内链接、按钮都交给用的地方。按钮只报「点了哪一块的哪一条」，
// 由用的地方带上引用发进主对话，按点的人走正常的调工具流程（后端从存着的卡里取工具和参数，不信手机端）。
// field 的「采纳 / 改 / 撤销」是界面自己的固定控件，不是 AI 能配的 button，也不做 diff（06 §16.18.15）。
// 认不得的零件（服务端比 App 新）显示「这一块要更新 App 才能看」。
import 'package:cupertino_ui/cupertino_ui.dart';

import '../api/export.dart';
import '../core/theme.dart';
import '../gen/tokens.dart';
import '../l10n/app_localizations.dart';
import '../ui/page_parts.dart';
import '../ui/widgets.dart';

/// 点了按钮：哪一块（元素编号），列表里的是第几条
typedef UiAction = ({String block, int? item, String label});

/// 团队同事的青色渐变圆角头像（tokens/components.css `.cc-avatar-team`）
class CcTeamAvatar extends StatelessWidget {
  const CcTeamAvatar({super.key, this.size = 26});
  final double size;

  @override
  Widget build(BuildContext context) {
    final radius = size >= 36 ? 11.0 : 8.0;
    return Container(
      width: size,
      height: size,
      alignment: Alignment.center,
      decoration: BoxDecoration(
        gradient: const LinearGradient(
          begin: Alignment.topLeft,
          end: Alignment.bottomRight,
          colors: [Color(0xFF5AD4C8), Color(0xFF1A9C9F)],
        ),
        borderRadius: BorderRadius.circular(radius),
      ),
      child: Icon(CupertinoIcons.person_2_fill, size: size * .54, color: const Color(0xFFFFFFFF)),
    );
  }
}

/// 一条 `field` 建议的操作状态（由宿主按当前登录人的权限和后端已存决定算出）
enum UiFieldState { pending, autoApplied, adopted, changed, same }

class UiFieldControl {
  const UiFieldControl({
    required this.state,
    this.statusText,
    this.ruleText,
    this.canAct = true,
    this.disabledTip,
    this.canUndo = false,
    this.showProposeRule = false,
    this.busy = false,
    this.onAdopt,
    this.onChange,
    this.onUndo,
    this.onProposeRule,
  });

  final UiFieldState state;
  final String? statusText;
  final String? ruleText;
  final bool canAct;
  final String? disabledTip;
  final bool canUndo;
  final bool showProposeRule;
  final bool busy;
  final VoidCallback? onAdopt;
  final VoidCallback? onChange;
  final VoidCallback? onUndo;
  final VoidCallback? onProposeRule;
}

/// 卡片内小按钮：视觉 32pt 高，外扩触控区到 44pt（01 §10.17 / 07 AC9e）
class UiCardPill extends StatelessWidget {
  const UiCardPill({
    super.key,
    required this.label,
    this.primary = false,
    this.disabled = false,
    this.onTap,
  });
  final String label;
  final bool primary;
  final bool disabled;
  final VoidCallback? onTap;

  @override
  Widget build(BuildContext context) {
    final c = context.cc;
    final active = !disabled && onTap != null;
    return GestureDetector(
      behavior: HitTestBehavior.opaque,
      onTap: active ? onTap : null,
      child: ConstrainedBox(
        constraints: const BoxConstraints(minWidth: CcSize.mTouch, minHeight: CcSize.mTouch),
        child: Center(
          child: Opacity(
            opacity: disabled ? .45 : 1,
            child: Container(
              height: 32,
              padding: const EdgeInsets.symmetric(horizontal: 12),
              alignment: Alignment.center,
              decoration: BoxDecoration(
                color: primary ? c.btnPriBg : c.glass2,
                borderRadius: BorderRadius.circular(16),
                border: primary ? null : Border.all(color: c.borderCtl),
              ),
              child: Text(
                label,
                style: TextStyle(
                  fontSize: 13,
                  fontWeight: FontWeight.w600,
                  color: primary ? const Color(0xFFFFFFFF) : c.text,
                ),
              ),
            ),
          ),
        ),
      ),
    );
  }
}

/// 只画一张结果卡里面的各块，不带外层卡片和标题头（给「动态」收件箱复用，AC7d）
class UiCardBlocks extends StatelessWidget {
  const UiCardBlocks({
    super.key,
    required this.spec,
    this.onRef,
    this.onLink,
    this.onAction,
    this.fieldControls,
    this.missingStatus,
    this.busy = false,
  });
  final UiSpec spec;
  final void Function(String ref)? onRef;
  final void Function(String href)? onLink;
  final void Function(UiAction a)? onAction;
  final Map<String, UiFieldControl>? fieldControls;
  final Widget? missingStatus;
  final bool busy;

  @override
  Widget build(BuildContext context) {
    final host = UiCard(
      spec: spec,
      title: '',
      onRef: onRef,
      onLink: onLink,
      onAction: onAction,
      fieldControls: fieldControls,
      missingStatus: missingStatus,
      busy: busy,
    );
    final blocks = _buildGroupedBlocks(spec, host);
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
    this.team = false,
    this.headerRight,
    this.footer,
    this.onRef,
    this.onLink,
    this.onAction,
    this.fieldControls,
    this.missingStatus,
    this.busy = false,
  });
  final UiSpec spec;

  /// 卡自己没写标题时用这个（定时的名字或团队同事名字）
  final String title;

  /// 标题右边的灰字（照哪份 Skill 出的）
  final String? note;

  /// 团队同事卡用青色渐变图标，不用时钟
  final bool team;

  /// 标题栏最右侧自定义部件（如「重新分诊」）
  final Widget? headerRight;

  /// 卡片底部灰字说明
  final String? footer;

  /// 点了 `ticket:M-12` 这类引用
  final void Function(String ref)? onRef;

  /// 点了站内地址或本回合工具结果里的地址
  final void Function(String href)? onLink;
  final void Function(UiAction a)? onAction;

  /// `field` 零件的操作回调（按 key：project / kind / severity / assignee / labels）
  final Map<String, UiFieldControl>? fieldControls;

  /// `missing` 零件里的状态/动作插槽
  final Widget? missingStatus;

  /// 按钮点过、还在发
  final bool busy;

  @override
  Widget build(BuildContext context) {
    final c = context.cc;
    final root = spec.elements[spec.root];
    final own = root?.props['title'];
    final blocks = _buildGroupedBlocks(spec, this);
    return CcGlass(
      radius: 18,
      padding: const EdgeInsets.all(14),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Row(
            children: [
              if (team)
                const CcTeamAvatar(size: 26)
              else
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
                  title.isNotEmpty ? title : (own is String ? own : ''),
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: TextStyle(fontSize: 15, fontWeight: FontWeight.w700, color: c.text),
                ),
              ),
              if (note != null) ...[
                const SizedBox(width: 8),
                Text(note!, style: TextStyle(fontSize: 12, color: c.text3)),
              ],
              if (headerRight != null) ...[
                const SizedBox(width: 6),
                headerRight!,
              ],
            ],
          ),
          for (final b in blocks) ...[const SizedBox(height: 10), b],
          if (footer != null) ...[
            const SizedBox(height: 10),
            Text(footer!, style: TextStyle(fontSize: 12, color: c.text3, height: 1.45)),
          ],
        ],
      ),
    );
  }
}

/// 相邻的 `field` 零件合在同一个列表容器里，其余块各自成块（照 packages/ui-spec-react/src/index.tsx）
List<Widget> _buildGroupedBlocks(UiSpec spec, UiCard card) {
  final root = spec.elements[spec.root];
  final children = root?.children ?? const <String>[];
  final out = <Widget>[];
  var fields = <(String, UiElement)>[];

  void flushFields() {
    if (fields.isEmpty) return;
    out.add(_FieldGroup(items: fields, card: card));
    fields = [];
  }

  for (final id in children) {
    final el = spec.elements[id];
    if (el == null) continue;
    if (el.type == 'field') {
      fields.add((id, el));
    } else {
      flushFields();
      out.add(UiPart(id: id, el: el, card: card));
    }
  }
  flushFields();
  return out;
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

String _formatFieldValue(Object? v) {
  if (v is List) {
    return [for (final x in v) _str(x)].where((s) => s.isNotEmpty).join('、');
  }
  return _str(v);
}

class _FieldGroup extends StatelessWidget {
  const _FieldGroup({required this.items, required this.card});
  final List<(String, UiElement)> items;
  final UiCard card;

  @override
  Widget build(BuildContext context) {
    final c = context.cc;
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 2),
      decoration: BoxDecoration(color: c.fill, borderRadius: BorderRadius.circular(12)),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          for (final (i, (_, el)) in items.indexed) ...[
            if (i > 0) Container(height: 1, color: c.hair),
            _FieldRow(el: el, card: card),
          ],
        ],
      ),
    );
  }
}

class _FieldRow extends StatelessWidget {
  const _FieldRow({required this.el, required this.card});
  final UiElement el;
  final UiCard card;

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    final p = el.props;
    final key = _str(p['key']);
    final label = _str(p['label']);
    final current = _formatFieldValue(p['current']);
    final value = _formatFieldValue(p['value']);
    final reason = _str(p['reason']);
    final quote = _str(p['quote']);
    final confidence = _str(p['confidence']);
    final ctrl = card.fieldControls?[key];
    final state = ctrl?.state ?? UiFieldState.pending;
    final low = confidence == 'low';
    final isLabels = key == 'labels' && p['value'] is List;
    final labelChips = isLabels ? [for (final x in p['value']! as List) _str(x)].where((s) => s.isNotEmpty).toList() : const <String>[];

    Widget valueWidget() {
      if (isLabels && labelChips.isNotEmpty) {
        return Wrap(
          spacing: 5,
          runSpacing: 4,
          crossAxisAlignment: WrapCrossAlignment.center,
          children: [
            for (final tag in labelChips) CcTag(tag, tone: CcTagTone.blue),
            if (low) CcTag(l.triageConfidenceLow, tone: CcTagTone.orange),
          ],
        );
      }
      return Wrap(
        spacing: 5,
        runSpacing: 4,
        crossAxisAlignment: WrapCrossAlignment.center,
        children: [
          if (current.isNotEmpty && current != value) ...[
            Text(current, style: TextStyle(fontSize: 13, color: c.text3)),
            Text('→', style: TextStyle(fontSize: 12, color: c.text3)),
          ],
          Text(
            value,
            style: TextStyle(fontSize: 14, fontWeight: FontWeight.w700, color: c.text),
          ),
          if (low) CcTag(l.triageConfidenceLow, tone: CcTagTone.orange),
        ],
      );
    }

    Widget decidedStatusRow() {
      final Color ink = switch (state) {
        UiFieldState.autoApplied || UiFieldState.adopted => c.inkGreen,
        UiFieldState.changed => c.inkBlue,
        UiFieldState.same => c.text3,
        UiFieldState.pending => c.text2,
      };
      final text = ctrl?.statusText ??
          switch (state) {
            UiFieldState.autoApplied => l.triageFieldAutoApplied,
            UiFieldState.same => l.triageFieldNoChange,
            _ => '',
          };
      return Row(
        crossAxisAlignment: CrossAxisAlignment.center,
        children: [
          Text(
            label,
            style: TextStyle(fontSize: 12, fontWeight: FontWeight.w600, color: c.text3),
          ),
          const SizedBox(width: 8),
          Expanded(
            child: text.isNotEmpty
                ? Text(
                    text,
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    textAlign: TextAlign.right,
                    style: TextStyle(fontSize: 12.5, fontWeight: FontWeight.w600, color: ink),
                  )
                : const SizedBox.shrink(),
          ),
          if (ctrl != null && ctrl.canUndo && ctrl.onUndo != null) ...[
            const SizedBox(width: 4),
            GestureDetector(
              behavior: HitTestBehavior.opaque,
              onTap: (card.busy || ctrl.busy) ? null : ctrl.onUndo,
              child: ConstrainedBox(
                constraints: const BoxConstraints(minWidth: CcSize.mTouch, minHeight: CcSize.mTouch),
                child: Center(
                  child: Text(
                    l.triageActionUndo,
                    style: TextStyle(
                      fontSize: 12.5,
                      fontWeight: FontWeight.w600,
                      color: (card.busy || ctrl.busy) ? c.text3 : c.text2,
                    ),
                  ),
                ),
              ),
            ),
          ],
        ],
      );
    }

    Widget pendingActionButtons() {
      final disabled = card.busy || (ctrl != null && (!ctrl.canAct || ctrl.busy));
      return Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          if (ctrl?.onChange != null)
            UiCardPill(
              label: l.triageActionChange,
              disabled: disabled,
              onTap: ctrl!.onChange,
            ),
          if (ctrl?.onAdopt != null) ...[
            const SizedBox(width: 4),
            UiCardPill(
              label: l.triageActionAdopt,
              primary: true,
              disabled: disabled,
              onTap: ctrl!.onAdopt,
            ),
          ],
        ],
      );
    }

    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 8),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          if (state == UiFieldState.pending)
            Row(
              crossAxisAlignment: CrossAxisAlignment.center,
              children: [
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(
                        label,
                        style: TextStyle(fontSize: 12, fontWeight: FontWeight.w600, color: c.text3),
                      ),
                      const SizedBox(height: 3),
                      valueWidget(),
                    ],
                  ),
                ),
                const SizedBox(width: 8),
                pendingActionButtons(),
              ],
            )
          else ...[
            decidedStatusRow(),
            const SizedBox(height: 2),
            valueWidget(),
          ],
          if (reason.isNotEmpty || quote.isNotEmpty || (ctrl?.ruleText?.isNotEmpty ?? false)) ...[
            const SizedBox(height: 5),
            Text.rich(
              TextSpan(
                style: TextStyle(fontSize: 12.5, color: c.text2, height: 1.45),
                children: [
                  if (reason.isNotEmpty) TextSpan(text: reason),
                  if (quote.isNotEmpty)
                    TextSpan(
                      text: '${reason.isNotEmpty ? ' · ' : ''}${l.triageFieldQuoteWrap(quote)}',
                      style: TextStyle(color: c.text3),
                    ),
                  if (ctrl?.ruleText?.isNotEmpty ?? false)
                    TextSpan(
                      text: '${(reason.isNotEmpty || quote.isNotEmpty) ? ' · ' : ''}${l.triageFieldRuleTag(ctrl!.ruleText!)}',
                      style: TextStyle(color: c.inkBlue),
                    ),
                ],
              ),
            ),
          ],
          if (ctrl != null && !ctrl.canAct && state == UiFieldState.pending && (ctrl.disabledTip?.isNotEmpty ?? false)) ...[
            const SizedBox(height: 4),
            Text(ctrl.disabledTip!, style: TextStyle(fontSize: 11.5, color: c.text3)),
          ],
          if (ctrl != null && ctrl.showProposeRule && ctrl.onProposeRule != null) ...[
            const SizedBox(height: 4),
            GestureDetector(
              behavior: HitTestBehavior.opaque,
              onTap: ctrl.onProposeRule,
              child: ConstrainedBox(
                constraints: const BoxConstraints(minHeight: CcSize.mTouch),
                child: Align(
                  alignment: Alignment.centerLeft,
                  child: Text.rich(
                    TextSpan(
                      style: TextStyle(fontSize: 12.5, color: c.text3),
                      children: [
                        TextSpan(text: '${l.triageFieldProposePrompt} '),
                        TextSpan(
                          text: l.triageFieldProposeLink,
                          style: TextStyle(color: c.inkBlue, fontWeight: FontWeight.w600),
                        ),
                      ],
                    ),
                  ),
                ),
              ),
            ),
          ],
        ],
      ),
    );
  }
}

class UiPart extends StatelessWidget {
  const UiPart({super.key, required this.id, required this.el, required this.card});
  final String id;
  final UiElement el;
  final UiCard card;

  @override
  Widget build(BuildContext context) {
    final c = context.cc;
    final l = L.of(context);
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
      case 'missing':
        final missingItems = [
          for (final x in p['items'] is List ? p['items']! as List : const []) _str(x),
        ].where((s) => s.isNotEmpty).toList();
        final note = _str(p['note']);
        return Container(
          padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
          decoration: BoxDecoration(
            color: tint(c.orange, .10),
            borderRadius: BorderRadius.circular(12),
            border: Border.all(color: tint(c.orange, .28)),
          ),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Row(
                children: [
                  Icon(CupertinoIcons.exclamationmark_triangle_fill, size: 14, color: c.inkOrange),
                  const SizedBox(width: 6),
                  Expanded(
                    child: Text(
                      l.triageMissingTitle(missingItems.length),
                      style: TextStyle(fontSize: 13, fontWeight: FontWeight.w700, color: c.inkOrange),
                    ),
                  ),
                ],
              ),
              if (missingItems.isNotEmpty) ...[
                const SizedBox(height: 7),
                Wrap(
                  spacing: 6,
                  runSpacing: 6,
                  children: [
                    for (final item in missingItems) CcTag(_missingLabel(l, item), tone: CcTagTone.orange),
                  ],
                ),
              ],
              if (note.isNotEmpty) ...[
                const SizedBox(height: 6),
                Text(note, style: TextStyle(fontSize: 12.5, color: c.text2, height: 1.45)),
              ],
              if (card.missingStatus != null) ...[
                const SizedBox(height: 8),
                card.missingStatus!,
              ],
            ],
          ),
        );
      case 'link':
        if (card.onLink == null) return const SizedBox.shrink();
        return Align(
          alignment: Alignment.centerLeft,
          child: GestureDetector(
            behavior: HitTestBehavior.opaque,
            onTap: () => card.onLink!(_str(p['href'])),
            child: Padding(
              padding: const EdgeInsets.symmetric(vertical: 4),
              child: Row(
                mainAxisSize: MainAxisSize.min,
                children: [
                  Flexible(
                    child: Text(
                      _str(p['label']),
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: TextStyle(fontSize: 13.5, fontWeight: FontWeight.w500, color: c.inkBlue),
                    ),
                  ),
                  const SizedBox(width: 3),
                  Icon(CupertinoIcons.chevron_right, size: 12, color: c.inkBlue),
                ],
              ),
            ),
          ),
        );
      case 'button':
        if (card.onAction == null) return const SizedBox.shrink();
        return Align(alignment: Alignment.centerLeft, child: action(_str(p['label']), null));
      default:
        return Text(l.uisOld, style: TextStyle(fontSize: 12, color: c.text3));
    }
  }
}

String _missingLabel(L l, String key) => switch (key) {
  'repro_steps' => l.triageAskNameReproSteps,
  'account' => l.triageAskNameAccount,
  'environment' => l.triageAskNameEnvironment,
  'expected' => l.triageAskNameExpected,
  'frequency' => l.triageAskNameFrequency,
  'screenshot' => l.triageAskNameScreenshot,
  'error_text' => l.triageAskNameErrorText,
  _ => key,
};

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

// ---------- `form` 场合（站内补充信息卡，06 §16.19 & 移动端-工单-团队同事分诊卡 screen 4） ----------

const _otherSentinel = '__other__';

/// 按 `form` 场合的 UiSpec 渲染交互表单卡：`text`、`input`、`select`（含 `allow_other`）、`checkbox`。
class UiFormCard extends StatefulWidget {
  const UiFormCard({
    super.key,
    required this.spec,
    this.title,
    this.note,
    this.team = true,
    this.busy = false,
    this.readOnly = false,
    this.initialValues,
    this.onSubmit,
    this.onSkip,
    this.errorText,
  });

  final UiSpec spec;
  final String? title;
  final String? note;
  final bool team;
  final bool busy;
  final bool readOnly;
  final Map<String, Object?>? initialValues;
  final Future<void> Function(Map<String, Object?> values)? onSubmit;
  final Future<void> Function()? onSkip;
  final String? errorText;

  @override
  State<UiFormCard> createState() => _UiFormCardState();
}

class _UiFormCardState extends State<UiFormCard> {
  final _controllers = <String, TextEditingController>{};
  final _otherControllers = <String, TextEditingController>{};
  final _selectValues = <String, String>{};
  final _checkValues = <String, bool>{};
  final _errors = <String, String>{};
  var _submitting = false;

  List<UiElement> get _elements {
    final root = widget.spec.elements[widget.spec.root];
    return [
      for (final id in root?.children ?? const <String>[]) ?widget.spec.elements[id],
    ];
  }

  @override
  void initState() {
    super.initState();
    _initFields();
  }

  void _initFields() {
    final init = widget.initialValues ?? const <String, Object?>{};
    for (final el in _elements) {
      final p = el.props;
      final name = _str(p['name']);
      if (name.isEmpty) continue;
      if (el.type == 'input') {
        final v = _str(init[name]);
        _controllers.putIfAbsent(name, () => TextEditingController(text: v));
      } else if (el.type == 'select') {
        final opts = _selectOptions(p['options']);
        final v = _str(init[name]);
        if (v.isNotEmpty) {
          final matched = opts.any((o) => o.value == v);
          if (matched) {
            _selectValues[name] = v;
          } else if (p['allow_other'] == true) {
            _selectValues[name] = _otherSentinel;
            _otherControllers.putIfAbsent(name, () => TextEditingController(text: v));
          }
        }
        _otherControllers.putIfAbsent(name, () => TextEditingController());
      } else if (el.type == 'checkbox') {
        _checkValues[name] = init[name] == true;
      }
    }
  }

  @override
  void dispose() {
    for (final c in _controllers.values) {
      c.dispose();
    }
    for (final c in _otherControllers.values) {
      c.dispose();
    }
    super.dispose();
  }

  Future<void> _submit() async {
    if (_submitting || widget.busy || widget.readOnly || widget.onSubmit == null) return;
    final l = L.of(context);
    final nextErrors = <String, String>{};
    final out = <String, Object?>{};

    for (final el in _elements) {
      final p = el.props;
      final name = _str(p['name']);
      if (name.isEmpty) continue;
      final required = p['required'] == true;
      if (el.type == 'input') {
        final v = (_controllers[name]?.text ?? '').trim();
        if (required && v.isEmpty) {
          nextErrors[name] = l.triageFormRequired;
        } else if (v.isNotEmpty) {
          out[name] = v;
        }
      } else if (el.type == 'select') {
        final sel = _selectValues[name] ?? '';
        if (sel == _otherSentinel) {
          final custom = (_otherControllers[name]?.text ?? '').trim();
          if (custom.isEmpty) {
            if (required) nextErrors[name] = l.triageFormOtherRequired;
          } else {
            out[name] = custom;
          }
        } else if (sel.isEmpty) {
          if (required) nextErrors[name] = l.triageFormRequired;
        } else {
          out[name] = sel;
        }
      } else if (el.type == 'checkbox') {
        out[name] = _checkValues[name] ?? false;
      }
    }

    setState(() {
      _errors
        ..clear()
        ..addAll(nextErrors);
    });
    if (nextErrors.isNotEmpty) return;

    setState(() => _submitting = true);
    try {
      await widget.onSubmit!(out);
    } finally {
      if (mounted) setState(() => _submitting = false);
    }
  }

  Future<void> _pickSelect(String name, String label, List<_SelectOption> options, bool allowOther) async {
    final l = L.of(context);
    final c = context.cc;
    final current = _selectValues[name];
    final picked = await showCupertinoModalPopup<String>(
      context: context,
      builder: (ctx) => CcSheet(
        children: [
          Row(
            children: [
              Expanded(
                child: Text(label, style: TextStyle(fontSize: 16, fontWeight: FontWeight.w700, color: c.text)),
              ),
              GestureDetector(
                behavior: HitTestBehavior.opaque,
                onTap: () => Navigator.of(ctx).pop(),
                child: ConstrainedBox(
                  constraints: const BoxConstraints(minWidth: CcSize.mTouch, minHeight: CcSize.mTouch),
                  child: Center(
                    child: Text(l.plActionCancel, style: TextStyle(fontSize: 15, color: c.inkBlue)),
                  ),
                ),
              ),
            ],
          ),
          const SizedBox(height: 6),
          CcCard(
            children: [
              for (final opt in options)
                _SelectSheetRow(
                  label: opt.label,
                  selected: current == opt.value,
                  onTap: () => Navigator.of(ctx).pop(opt.value),
                ),
              if (allowOther)
                _SelectSheetRow(
                  label: l.triageFormOther,
                  selected: current == _otherSentinel,
                  onTap: () => Navigator.of(ctx).pop(_otherSentinel),
                ),
            ],
          ),
        ],
      ),
    );
    if (picked != null && mounted) {
      setState(() {
        _selectValues[name] = picked;
        _errors.remove(name);
      });
    }
  }

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    final root = widget.spec.elements[widget.spec.root];
    final own = root?.props['title'];
    final head = widget.title ?? (own is String ? own : '');
    final locked = widget.busy || _submitting || widget.readOnly;

    return CcGlass(
      radius: 18,
      padding: const EdgeInsets.all(14),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Row(
            children: [
              if (widget.team) const CcTeamAvatar(size: 26),
              if (widget.team) const SizedBox(width: 8),
              Expanded(
                child: Text(
                  head,
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: TextStyle(fontSize: 15, fontWeight: FontWeight.w700, color: c.text),
                ),
              ),
              if (widget.note != null) ...[
                const SizedBox(width: 8),
                Text(widget.note!, style: TextStyle(fontSize: 12, color: c.text3)),
              ],
            ],
          ),
          for (final el in _elements) ...[
            const SizedBox(height: 10),
            _buildField(context, el, locked),
          ],
          if (widget.errorText != null) CcErrorText(widget.errorText!),
          if (!widget.readOnly) ...[
            const SizedBox(height: 12),
            Row(
              children: [
                Expanded(
                  child: Text(
                    l.mTriageCanSkipHint,
                    style: TextStyle(fontSize: 12, color: c.text3),
                  ),
                ),
                if (widget.onSkip != null)
                  UiCardPill(
                    label: l.mTriageSkipShort,
                    disabled: locked,
                    onTap: () => widget.onSkip!(),
                  ),
                if (widget.onSubmit != null) ...[
                  const SizedBox(width: 6),
                  UiCardPill(
                    label: l.triageFormSubmit,
                    primary: true,
                    disabled: locked,
                    onTap: _submit,
                  ),
                ],
              ],
            ),
          ],
        ],
      ),
    );
  }

  Widget _buildField(BuildContext context, UiElement el, bool locked) {
    final l = L.of(context);
    final c = context.cc;
    final p = el.props;
    final name = _str(p['name']);
    final label = _str(p['label']);
    final required = p['required'] == true;
    final err = _errors[name];

    switch (el.type) {
      case 'text':
        return Text(_str(p['text']), style: TextStyle(fontSize: 13.5, color: _tone(c, p['tone'], c.text2), height: 1.5));
      case 'input':
        final multi = p['multiline'] == true;
        final placeholder = _str(p['placeholder']);
        final maxLen = p['max_length'] is int ? p['max_length']! as int : (p['max_length'] is num ? (p['max_length']! as num).toInt() : null);
        final ctrl = _controllers.putIfAbsent(name, () => TextEditingController());
        return Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            _FieldLabel(label: label, required: required),
            const SizedBox(height: 5),
            Container(
              decoration: BoxDecoration(
                color: c.well,
                borderRadius: BorderRadius.circular(CcSize.rMd),
                border: Border.all(color: err != null ? c.red : c.hair),
              ),
              child: CupertinoTextField.borderless(
                controller: ctrl,
                enabled: !locked,
                minLines: multi ? 3 : 1,
                maxLines: multi ? 5 : 1,
                maxLength: maxLen,
                padding: const EdgeInsets.symmetric(horizontal: 11, vertical: 10),
                placeholder: placeholder.isNotEmpty ? placeholder : null,
                placeholderStyle: TextStyle(color: c.text3, fontSize: 14),
                style: TextStyle(color: c.text, fontSize: 14, height: 1.45),
                onChanged: (_) {
                  if (_errors.containsKey(name)) setState(() => _errors.remove(name));
                },
              ),
            ),
            if (err != null) CcErrorText(err),
          ],
        );
      case 'select':
        final opts = _selectOptions(p['options']);
        final allowOther = p['allow_other'] == true;
        final sel = _selectValues[name];
        final display = sel == _otherSentinel
            ? l.triageFormOther
            : opts.where((o) => o.value == sel).firstOrNull?.label ?? '';
        final otherCtrl = _otherControllers.putIfAbsent(name, () => TextEditingController());
        return Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            _FieldLabel(label: label, required: required),
            const SizedBox(height: 5),
            GestureDetector(
              behavior: HitTestBehavior.opaque,
              onTap: locked ? null : () => _pickSelect(name, label, opts, allowOther),
              child: Container(
                constraints: const BoxConstraints(minHeight: 48),
                padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
                decoration: BoxDecoration(
                  color: c.well,
                  borderRadius: BorderRadius.circular(CcSize.rMd),
                  border: Border.all(color: err != null ? c.red : c.hair),
                ),
                child: Row(
                  children: [
                    Expanded(
                      child: Text(
                        display.isNotEmpty ? display : l.triageFormChoose,
                        style: TextStyle(fontSize: 14, color: display.isNotEmpty ? c.text : c.text3),
                      ),
                    ),
                    Icon(CupertinoIcons.chevron_down, size: 15, color: c.text3),
                  ],
                ),
              ),
            ),
            if (sel == _otherSentinel) ...[
              const SizedBox(height: 6),
              Container(
                decoration: BoxDecoration(
                  color: c.well,
                  borderRadius: BorderRadius.circular(CcSize.rMd),
                  border: Border.all(color: err != null ? c.red : c.hair),
                ),
                child: CupertinoTextField.borderless(
                  controller: otherCtrl,
                  enabled: !locked,
                  padding: const EdgeInsets.symmetric(horizontal: 11, vertical: 10),
                  placeholder: l.triageFormOtherRequired,
                  placeholderStyle: TextStyle(color: c.text3, fontSize: 14),
                  style: TextStyle(color: c.text, fontSize: 14),
                  onChanged: (_) {
                    if (_errors.containsKey(name)) setState(() => _errors.remove(name));
                  },
                ),
              ),
            ],
            if (err != null) CcErrorText(err),
          ],
        );
      case 'checkbox':
        final checked = _checkValues[name] ?? false;
        return GestureDetector(
          behavior: HitTestBehavior.opaque,
          onTap: locked ? null : () => setState(() => _checkValues[name] = !checked),
          child: ConstrainedBox(
            constraints: const BoxConstraints(minHeight: 48),
            child: Row(
              children: [
                AnimatedContainer(
                  duration: CcDur.fast,
                  width: 22,
                  height: 22,
                  alignment: Alignment.center,
                  decoration: BoxDecoration(
                    color: checked ? c.btnPriBg : c.glass2,
                    borderRadius: BorderRadius.circular(6),
                    border: checked ? null : Border.all(color: c.borderCtlHover, width: 1.5),
                  ),
                  child: checked ? const Icon(CupertinoIcons.checkmark_alt, size: 14, color: Color(0xFFFFFFFF)) : null,
                ),
                const SizedBox(width: 10),
                Expanded(
                  child: Text(label, style: TextStyle(fontSize: 14, color: c.text)),
                ),
              ],
            ),
          ),
        );
      default:
        return Text(l.uisOld, style: TextStyle(fontSize: 12, color: c.text3));
    }
  }
}

class _FieldLabel extends StatelessWidget {
  const _FieldLabel({required this.label, required this.required});
  final String label;
  final bool required;

  @override
  Widget build(BuildContext context) {
    final c = context.cc;
    return Row(
      children: [
        Flexible(
          child: Text(
            label,
            style: TextStyle(fontSize: 13, fontWeight: FontWeight.w600, color: c.text),
          ),
        ),
        if (required) ...[
          const SizedBox(width: 3),
          Text('*', style: TextStyle(fontSize: 13, fontWeight: FontWeight.w700, color: c.inkRed)),
        ],
      ],
    );
  }
}

class _SelectOption {
  const _SelectOption(this.value, this.label);
  final String value;
  final String label;
}

List<_SelectOption> _selectOptions(Object? raw) {
  final out = <_SelectOption>[];
  if (raw is List) {
    for (final item in raw) {
      if (item is String && item.isNotEmpty) {
        out.add(_SelectOption(item, item));
      } else if (item is Map) {
        final v = _str(item['value']);
        final l = _str(item['label']);
        if (v.isNotEmpty) out.add(_SelectOption(v, l.isNotEmpty ? l : v));
      }
    }
  }
  return out;
}

class _SelectSheetRow extends StatelessWidget {
  const _SelectSheetRow({required this.label, required this.selected, required this.onTap});
  final String label;
  final bool selected;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final c = context.cc;
    return GestureDetector(
      behavior: HitTestBehavior.opaque,
      onTap: onTap,
      child: ConstrainedBox(
        constraints: const BoxConstraints(minHeight: 48),
        child: Padding(
          padding: const EdgeInsets.symmetric(vertical: 10),
          child: Row(
            children: [
              Expanded(
                child: Text(
                  label,
                  style: TextStyle(
                    fontSize: 15,
                    fontWeight: selected ? FontWeight.w600 : FontWeight.w400,
                    color: c.text,
                  ),
                ),
              ),
              CcRadio(on: selected),
            ],
          ),
        ),
      ),
    );
  }
}
