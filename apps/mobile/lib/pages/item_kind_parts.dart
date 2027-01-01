// 改一种事项的几个页面共用的小块（item_kind_page.dart、item_field_page.dart）
import 'package:cupertino_ui/cupertino_ui.dart';
import 'package:flutter/services.dart';

import '../core/theme.dart';
import '../gen/tokens.dart';
import '../ui/page_parts.dart';

class KindSheetTitle extends StatelessWidget {
  const KindSheetTitle(this.text, {super.key});
  final String text;
  @override
  Widget build(BuildContext context) => Text(
    text,
    style: TextStyle(fontSize: 18, fontWeight: FontWeight.w700, color: context.cc.text),
  );
}

class KindSheetName extends StatelessWidget {
  const KindSheetName(this.text, {super.key});
  final String text;
  @override
  Widget build(BuildContext context) => Text(
    text,
    style: TextStyle(fontSize: 14.5, fontWeight: FontWeight.w600, color: context.cc.text),
  );
}

class KindSheetText extends StatelessWidget {
  const KindSheetText(this.text, {super.key});
  final String text;
  @override
  Widget build(BuildContext context) => Padding(
    padding: const EdgeInsets.only(top: 6),
    child: Text(text, style: TextStyle(fontSize: 15, height: 1.6, color: context.cc.text2)),
  );
}

/// 一组：上边是名字，下边是一句说明
class KindGroup extends StatelessWidget {
  const KindGroup({super.key, required this.name, required this.rows, this.note, this.bad = false});
  final String name;
  final String? note;
  final bool bad;
  final List<Widget> rows;

  @override
  Widget build(BuildContext context) {
    final c = context.cc;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Padding(
          padding: const EdgeInsets.fromLTRB(4, 16, 4, 8),
          child: Text(name, style: TextStyle(fontSize: 13, color: c.text2)),
        ),
        CcCard(children: rows),
        if (note != null)
          Padding(
            padding: const EdgeInsets.fromLTRB(4, 8, 4, 0),
            child: Semantics(
              liveRegion: bad,
              child: Text(note!, style: TextStyle(fontSize: 12, height: 1.5, color: bad ? c.inkRed : c.text3)),
            ),
          ),
      ],
    );
  }
}

/// 名字在左，字在右边直接写
class KindTypeRow extends StatelessWidget {
  const KindTypeRow({
    super.key,
    required this.name,
    required this.input,
    required this.ph,
    required this.max,
    this.letters = false,
    this.enabled = true,
  });
  final String name;
  final TextEditingController input;
  final String ph;
  final int max;

  /// 编号开头的字母：不改字，大写键盘
  final bool letters;
  final bool enabled;

  @override
  Widget build(BuildContext context) {
    final c = context.cc;
    return ConstrainedBox(
      constraints: const BoxConstraints(minHeight: CcSize.mRowH),
      child: Row(
        children: [
          Text(name, style: TextStyle(fontSize: 15, color: c.text)),
          const SizedBox(width: 12),
          Expanded(
            child: Semantics(
              label: name,
              child: CupertinoTextField.borderless(
                controller: input,
                enabled: enabled,
                decoration: const BoxDecoration(),
                textAlign: TextAlign.right,
                autocorrect: !letters,
                enableSuggestions: !letters,
                textCapitalization: letters ? TextCapitalization.characters : TextCapitalization.none,
                keyboardType: letters ? TextInputType.visiblePassword : null,
                inputFormatters: [LengthLimitingTextInputFormatter(max)],
                padding: const EdgeInsets.symmetric(vertical: 10),
                placeholder: ph,
                placeholderStyle: TextStyle(fontSize: 15, color: c.text3),
                style: TextStyle(fontSize: 15, color: enabled ? c.text : c.text3),
              ),
            ),
          ),
        ],
      ),
    );
  }
}

/// 点了去别处，或者就是一件事（没有 [value] 的）
class KindRow extends StatelessWidget {
  const KindRow({
    super.key,
    required this.name,
    this.value,
    this.action,
    this.label,
    this.danger = false,
    this.dim = false,
    required this.onTap,
  });
  final String name;
  final String? value;

  /// 右边的蓝字：点这一行就是做它；[label] 是读屏念的
  final String? action;
  final String? label;
  final bool danger;

  /// 去掉了的
  final bool dim;
  final VoidCallback? onTap;

  @override
  Widget build(BuildContext context) {
    final c = context.cc;
    return Semantics(
      button: true,
      enabled: onTap != null,
      label: label,
      excludeSemantics: label != null,
      onTap: label == null ? null : onTap,
      child: GestureDetector(
        behavior: HitTestBehavior.opaque,
        onTap: onTap,
        child: ConstrainedBox(
          constraints: const BoxConstraints(minHeight: CcSize.mRowH),
          child: Row(
            children: [
              Text(name, style: TextStyle(fontSize: 15, color: danger ? c.inkRed : (dim ? c.text3 : c.text))),
              const SizedBox(width: 12),
              Expanded(
                child: Text(
                  action ?? value ?? '',
                  textAlign: TextAlign.right,
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: TextStyle(
                    fontSize: 15,
                    color: action == null ? c.text2 : tint(c.inkBlue, onTap == null ? .45 : 1),
                  ),
                ),
              ),
              if (value != null) ...[
                const SizedBox(width: 4),
                Icon(CupertinoIcons.chevron_right, size: 13, color: c.text2),
              ],
            ],
          ),
        ),
      ),
    );
  }
}

/// 加一个：蓝字，前面一个加号
class KindAddRow extends StatelessWidget {
  const KindAddRow({super.key, required this.name, required this.onTap});
  final String name;
  final VoidCallback? onTap;

  @override
  Widget build(BuildContext context) {
    final c = context.cc;
    final ink = tint(c.inkBlue, onTap == null ? .45 : 1);
    return Semantics(
      button: true,
      enabled: onTap != null,
      child: GestureDetector(
        behavior: HitTestBehavior.opaque,
        onTap: onTap,
        child: ConstrainedBox(
          constraints: const BoxConstraints(minHeight: CcSize.mRowH),
          child: Row(
            children: [
              SizedBox(
                width: 26,
                child: Align(
                  alignment: Alignment.centerLeft,
                  child: Icon(CupertinoIcons.add, size: 17, color: ink),
                ),
              ),
              Text(
                name,
                style: TextStyle(fontSize: 15, fontWeight: FontWeight.w600, color: ink),
              ),
            ],
          ),
        ),
      ),
    );
  }
}

/// 只能看的一行：定了就不能改
class KindFixedRow extends StatelessWidget {
  const KindFixedRow({super.key, required this.name, required this.value});
  final String name;
  final String value;

  @override
  Widget build(BuildContext context) {
    final c = context.cc;
    return MergeSemantics(
      child: ConstrainedBox(
        constraints: const BoxConstraints(minHeight: CcSize.mRowH),
        child: Row(
          children: [
            Text(name, style: TextStyle(fontSize: 15, color: c.text)),
            const Spacer(),
            Text(value, style: TextStyle(fontSize: 15, color: c.text3)),
          ],
        ),
      ),
    );
  }
}
