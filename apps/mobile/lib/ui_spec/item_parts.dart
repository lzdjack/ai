// 跟着一件事走的三种内容（docs/10 §8.2），照 packages/ui-spec-react/src/item-parts.tsx：填字段、图片、长文字。
// 数由服务端按看的人现查；填的先不存，点「保存」才存，照样查权限。
import 'package:cupertino_ui/cupertino_ui.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../core/item_fields.dart' show isPickable;
import '../core/session.dart';
import '../core/theme.dart';
import '../core/ticket.dart';
import '../core/tickets.dart';
import '../core/triage.dart';
import '../gen/tokens.dart';
import '../l10n/app_localizations.dart';
import '../pages/attachment_parts.dart' show PicturePage;
import '../pages/item_field_sheet.dart';
import '../tabs/common/evidence_parts.dart' show EvidenceImage;
import '../ui/page_parts.dart';

/// 一项：值是一段文字，或者能选几个的一串
class _Field {
  _Field(Map<String, Object?> j)
    : key = j['key']! as String,
      name = j['name']! as String,
      many = j['many'] == true,
      value = j['value'],
      text = j['text'] as String? ?? '',
      canChange = j['can_change'] == true,
      why = j['why'] as String?,
      type = j['type'] as String?,
      required = j['required'] == true,
      options = [
        for (final o in (j['options'] as List? ?? const []).cast<Map>())
          (value: o['value'] as String, text: o['text'] as String),
      ];
  final String key;
  final String name;
  final bool many;
  final Object? value;
  final String text;
  final bool canChange;
  final String? why;

  /// 团队自己加的字段是哪一种；自带的没有
  final String? type;
  final bool required;
  final List<({String value, String text})> options;

  String say(Object? v) {
    if (v == null || v == '' || (v is List && v.isEmpty)) return '';
    final all = v is List ? v.cast<String>() : ['$v'];
    if (_same(v, value) && text.isNotEmpty) return text;
    if (type case final t? when !isPickable(t)) return all.join();
    return all.map((x) => options.where((o) => o.value == x).firstOrNull?.text ?? x).join('、');
  }
}

bool _same(Object? a, Object? b) => a is List && b is List ? listEquals(a, b) : '${a ?? ''}' == '${b ?? ''}';

class FieldsPart extends ConsumerStatefulWidget {
  const FieldsPart({super.key, required this.data, this.onSaved});
  final Map<String, Object?> data;

  /// 存好了；空着的只能看（草稿里）
  final VoidCallback? onSaved;

  @override
  ConsumerState<FieldsPart> createState() => _FieldsPartState();
}

class _FieldsPartState extends ConsumerState<FieldsPart> {
  final _draft = <String, Object?>{};
  final _errors = <String, String>{};

  /// 存好了、还没重新读到的
  final _saved = <String, Object?>{};
  var _busy = false;

  @override
  void didUpdateWidget(FieldsPart old) {
    super.didUpdateWidget(old);
    if (!identical(old.data, widget.data)) _saved.clear();
  }

  List<_Field> get _items => [for (final x in (widget.data['items'] as List? ?? const [])) _Field((x as Map).cast())];
  Object? _was(_Field f) => _saved.containsKey(f.key) ? _saved[f.key] : f.value;
  Object? _now(_Field f) => _draft.containsKey(f.key) ? _draft[f.key] : _was(f);

  Future<void> _save(List<_Field> changed) async {
    final result = widget.data['result_id'] as String?;
    if (_busy) return;
    setState(() {
      _busy = true;
      _errors.clear();
    });
    final id = widget.data['ticket_id']! as String;
    final n = ref.read(ticketTriageProvider(id).notifier);
    final own = ref.read(ticketProvider(id).notifier);
    var done = 0;
    for (final f in changed) {
      final value = _now(f);
      // 自带的不能清空，也要跟着分诊结果走
      if (f.type == null && (value == null || result == null)) continue;
      try {
        if (f.type == null) {
          await n.change(result!, TriageFieldKey.fromJson(f.key), value!);
        } else {
          final was = _was(f);
          await own.setField(
            f.key,
            value: value is List && value.isEmpty ? null : value,
            was: f.type == 'number' && was is String ? num.tryParse(was) : was,
          );
        }
        done++;
        _saved[f.key] = value;
        _draft.remove(f.key);
      } on ApiFailure catch (e) {
        if (!mounted) return;
        _errors[f.key] = e.offline ? L.of(context).mLoginServerDown : e.message;
      }
    }
    if (!mounted) return;
    setState(() => _busy = false);
    if (done == 0) return;
    // 标题那一行和列表也跟着换，不等通知
    ref.invalidate(ticketProvider(widget.data['ticket_id']! as String));
    ref.invalidate(ticketsProvider);
    widget.onSaved?.call();
  }

  Future<void> _pick(_Field f) async {
    final now = _now(f);
    if (f.type case final type?) {
      return showFieldSheet(
        context,
        ticket: widget.data['ticket_id']! as String,
        ask: (
          name: f.name,
          type: type,
          required: f.required,
          value: now,
          text: f.say(now),
          options: (_) => [for (final o in f.options) (id: o.value, text: o.text)],
        ),
        // 先不存，和别的一起点「保存」
        save: (value, _) async => setState(() {
          _errors.remove(f.key);
          _draft[f.key] = value;
        }),
      );
    }
    final picked = await showCupertinoModalPopup<Object>(
      context: context,
      builder: (_) => _PickSheet(f: f, now: [if (now is List) ...now.cast<String>() else if (now is String) now]),
    );
    if (picked == null || !mounted) return;
    setState(() {
      _errors.remove(f.key);
      _draft[f.key] = picked;
    });
  }

  @override
  Widget build(BuildContext context) {
    final l = L.of(context), c = context.cc;
    final items = _items;
    final open = widget.onSaved != null;
    bool can(_Field f) => f.canChange && open && (f.type != null || widget.data['result_id'] != null);
    final changed = [
      for (final f in items)
        if (f.canChange && !_same(_now(f), _was(f))) f,
    ];
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        for (final (i, f) in items.indexed) ...[
          if (i > 0) Container(height: 1, color: c.hair),
          Semantics(
            button: can(f),
            child: GestureDetector(
              behavior: HitTestBehavior.opaque,
              onTap: can(f) && !_busy ? () => _pick(f) : null,
              child: ConstrainedBox(
                constraints: const BoxConstraints(minHeight: CcSize.mTouch),
                child: Row(
                  children: [
                    Text(f.name, style: TextStyle(fontSize: 14.5, color: c.text3)),
                    const SizedBox(width: 16),
                    Expanded(
                      child: Text(
                        switch (f.say(_now(f))) {
                          '' => l.uisNone,
                          final x => x,
                        },
                        textAlign: TextAlign.right,
                        style: TextStyle(
                          fontSize: 14.5,
                          fontWeight: FontWeight.w600,
                          color: changed.contains(f)
                              ? c.inkBlue
                              : f.say(_now(f)).isEmpty
                              ? c.text3
                              : c.text,
                        ),
                      ),
                    ),
                    if (can(f)) ...[
                      const SizedBox(width: 6),
                      Icon(CupertinoIcons.chevron_right, size: 14, color: c.text3),
                    ],
                  ],
                ),
              ),
            ),
          ),
          if (_errors[f.key] case final e?)
            Padding(
              padding: const EdgeInsets.only(bottom: 8),
              child: Text(e, style: TextStyle(fontSize: 12, color: c.inkRed, height: 1.5)),
            ),
        ],
        for (final why in {for (final f in items) ?f.why})
          Padding(
            padding: const EdgeInsets.only(top: 8),
            child: Text(why, style: TextStyle(fontSize: 12, color: c.text3, height: 1.5)),
          ),
        if (changed.isNotEmpty) ...[
          const SizedBox(height: 8),
          Text(l.uisChangedN(changed.length), style: TextStyle(fontSize: 12, color: c.text3)),
          const SizedBox(height: 8),
          Row(
            children: [
              Expanded(
                child: CupertinoButton(
                  color: c.fill,
                  onPressed: _busy
                      ? null
                      : () => setState(() {
                          _draft.clear();
                          _errors.clear();
                        }),
                  child: Text(l.uisDropChanges, style: TextStyle(color: c.text)),
                ),
              ),
              const SizedBox(width: 10),
              Expanded(
                child: CupertinoButton.filled(
                  onPressed: _busy ? null : () => _save(changed),
                  child: _busy ? const CupertinoActivityIndicator() : Text(l.lySave),
                ),
              ),
            ],
          ),
        ],
      ],
    );
  }
}

class _PickSheet extends StatefulWidget {
  const _PickSheet({required this.f, required this.now});
  final _Field f;
  final List<String> now;

  @override
  State<_PickSheet> createState() => _PickSheetState();
}

class _PickSheetState extends State<_PickSheet> {
  late final _on = [...widget.now];

  @override
  Widget build(BuildContext context) {
    final l = L.of(context), c = context.cc;
    final f = widget.f;
    return CcSheet(
      children: [
        Row(
          children: [
            Expanded(
              child: Text(
                f.many ? '${f.name} · ${l.uisPickMany}' : f.name,
                style: TextStyle(fontSize: 16, fontWeight: FontWeight.w700, color: c.text),
              ),
            ),
            GestureDetector(
              behavior: HitTestBehavior.opaque,
              onTap: () => Navigator.of(context).pop(f.many ? _on : null),
              child: ConstrainedBox(
                constraints: const BoxConstraints(minWidth: CcSize.mTouch, minHeight: CcSize.mTouch),
                child: Center(
                  child: Text(
                    f.many ? l.uisPickDone : l.plActionCancel,
                    style: TextStyle(fontSize: 15, color: c.inkBlue),
                  ),
                ),
              ),
            ),
          ],
        ),
        const SizedBox(height: 6),
        CcCard(
          children: [
            for (final o in [
              ...f.options,
              // 已经填着、不在能选的里面的，也留着给人看
              for (final x in widget.now)
                if (!f.options.any((o) => o.value == x)) (value: x, text: f.many ? x : f.say(x)),
            ])
              GestureDetector(
                behavior: HitTestBehavior.opaque,
                onTap: () => f.many
                    ? setState(() => _on.remove(o.value) ? null : _on.add(o.value))
                    : Navigator.of(context).pop(o.value),
                child: ConstrainedBox(
                  constraints: const BoxConstraints(minHeight: CcSize.mRowH),
                  child: Row(
                    children: [
                      Expanded(
                        child: Text(o.text, style: TextStyle(fontSize: 15, color: c.text)),
                      ),
                      CcRadio(on: _on.contains(o.value)),
                    ],
                  ),
                ),
              ),
          ],
        ),
      ],
    );
  }
}

/// 图片：来源里带的那几张，一排两张，点开看大图
class ImagePart extends StatelessWidget {
  const ImagePart({super.key, required this.items});
  final List<Map<String, Object?>> items;

  @override
  Widget build(BuildContext context) {
    final c = context.cc;
    return LayoutBuilder(
      builder: (context, box) {
        final w = items.length < 2 ? box.maxWidth : (box.maxWidth - 8) / 2;
        return Wrap(
          spacing: 8,
          runSpacing: 8,
          children: [
            for (final (id, name) in [for (final x in items) ('${x['id']}', '${x['name']}')])
              GestureDetector(
                onTap: () => Navigator.of(context).push(
                  CupertinoPageRoute<void>(
                    builder: (_) => PicturePage(evidenceId: id, name: name),
                  ),
                ),
                child: Semantics(
                  label: name,
                  image: true,
                  child: Container(
                    width: w,
                    height: items.length < 2 ? 160 : 92,
                    clipBehavior: Clip.antiAlias,
                    decoration: BoxDecoration(
                      borderRadius: BorderRadius.circular(12),
                      border: Border.all(color: c.hair),
                    ),
                    child: EvidenceImage(id),
                  ),
                ),
              ),
          ],
        );
      },
    );
  }
}

/// 长文字：长的先收起来，点「展开全部」
class LongText extends StatefulWidget {
  const LongText(this.text, {super.key});
  final String text;

  @override
  State<LongText> createState() => _LongTextState();
}

class _LongTextState extends State<LongText> {
  var _all = false;

  @override
  Widget build(BuildContext context) {
    final l = L.of(context), c = context.cc;
    final long = widget.text.length > 400 || '\n'.allMatches(widget.text).length >= 8;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Text(
          widget.text,
          maxLines: long && !_all ? 8 : null,
          overflow: long && !_all ? TextOverflow.ellipsis : null,
          style: TextStyle(fontSize: 14.5, color: c.text, height: 1.65),
        ),
        if (long)
          Align(
            alignment: Alignment.centerLeft,
            child: GestureDetector(
              behavior: HitTestBehavior.opaque,
              onTap: () => setState(() => _all = !_all),
              child: ConstrainedBox(
                constraints: const BoxConstraints(minHeight: CcSize.mTouch),
                child: Align(
                  alignment: Alignment.centerLeft,
                  widthFactor: 1,
                  child: Text(
                    _all ? l.uisLess : l.uisAll,
                    style: TextStyle(fontSize: 14, fontWeight: FontWeight.w600, color: c.inkBlue),
                  ),
                ),
              ),
            ),
          ),
      ],
    );
  }
}
