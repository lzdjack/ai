// 填团队自己加的字段（docs/10 §8.5；定稿图 `移动端-事项的字段` 第 3～6 屏，packages/workbench-ui/src/item-fields-card.tsx）：
// 工单信息里「填的内容」一组，点一行弹出来填；事项页里搭的「填字段」也用同一个弹层。填得对不对、能不能填都由服务端查。
import 'dart:async';

import 'package:cupertino_ui/cupertino_ui.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:url_launcher/url_launcher.dart';

import '../api/export.dart';
import '../core/item_fields.dart';
import '../core/item_kinds.dart';
import '../core/session.dart';
import '../core/theme.dart';
import '../core/ticket.dart';
import '../gen/tokens.dart';
import '../l10n/app_localizations.dart';
import '../ui/page_parts.dart';
import '../ui/widgets.dart';

typedef FieldOption = ({String id, String text});

/// 填一个要知道的：[value] 是现在存着的，[text] 是写成给人看的字
typedef FieldAsk = ({
  String name,
  String type,
  bool required,
  Object? value,
  String text,

  /// 能选哪些；空着的是这个项目的成员，交回空的是还没读到
  List<FieldOption>? Function(WidgetRef ref)? options,
});

/// [save] 抛出来的 [ApiFailure] 写在弹层里；[onTheirs]：别人刚改过，用对方的
Future<void> showFieldSheet(
  BuildContext context, {
  required String ticket,
  required FieldAsk ask,
  required Future<void> Function(Object? value, Object? was) save,
  VoidCallback? onTheirs,
}) => showCupertinoModalPopup<void>(
  context: context,
  builder: (_) => _FieldSheet(ticket: ticket, ask: ask, save: save, onTheirs: onTheirs),
);

/// 日期写成 2026-12-31
String dayText(DateTime d) =>
    '${d.year.toString().padLeft(4, '0')}-${d.month.toString().padLeft(2, '0')}-${d.day.toString().padLeft(2, '0')}';

/// 选一天；写不出来的从今天开始
class DayPicker extends StatelessWidget {
  const DayPicker({super.key, required this.value, required this.onChanged});
  final String value;
  final ValueChanged<String> onChanged;

  @override
  Widget build(BuildContext context) => SizedBox(
    height: 200,
    child: CupertinoDatePicker(
      mode: CupertinoDatePickerMode.date,
      initialDateTime: DateTime.tryParse(value) ?? DateTime.now(),
      minimumYear: 1900,
      maximumYear: 9999,
      onDateTimeChanged: (d) => onChanged(dayText(d)),
    ),
  );
}

/// 弹层的标题，右边能放一个蓝字
class FieldSheetHead extends StatelessWidget {
  const FieldSheetHead({super.key, required this.title, this.action, this.onAction});
  final String title;
  final String? action;
  final VoidCallback? onAction;

  @override
  Widget build(BuildContext context) {
    final c = context.cc;
    return ConstrainedBox(
      constraints: const BoxConstraints(minHeight: CcSize.mTouch),
      child: Row(
        children: [
          Expanded(
            child: Text(
              title,
              style: TextStyle(fontSize: 18, fontWeight: FontWeight.w700, color: c.text),
            ),
          ),
          if (action != null)
            CupertinoButton(
              padding: EdgeInsets.zero,
              minimumSize: const Size(CcSize.mTouch, CcSize.mTouch),
              alignment: Alignment.centerRight,
              onPressed: onAction,
              child: Text(action!, style: TextStyle(fontSize: 14, color: c.inkBlue)),
            ),
        ],
      ),
    );
  }
}

class _FieldSheet extends ConsumerStatefulWidget {
  const _FieldSheet({required this.ticket, required this.ask, required this.save, this.onTheirs});
  final String ticket;
  final FieldAsk ask;
  final Future<void> Function(Object? value, Object? was) save;
  final VoidCallback? onTheirs;

  @override
  ConsumerState<_FieldSheet> createState() => _FieldSheetState();
}

class _FieldSheetState extends ConsumerState<_FieldSheet> {
  late final FieldAsk _f = widget.ask;
  late final _words = TextEditingController(text: _f.value is List || _f.value == null ? '' : '${_f.value}');

  /// 选着的编号
  late List<String> _picked = switch (_f.value) {
    final List<Object?> all => all.cast<String>(),
    final String one when isPickable(_f.type) && one.isNotEmpty => [one],
    _ => const [],
  };
  late String _day = switch (_f.value) {
    final String d when d.isNotEmpty => d,
    _ => dayText(DateTime.now()),
  };
  String? _error;
  ({String by, String name, Object? value, String text})? _theirs;
  var _busy = false;

  @override
  void dispose() {
    _words.dispose();
    super.dispose();
  }

  Object? get _said {
    final words = _words.text.trim();
    return switch (_f.type) {
      'many' => _picked.isEmpty ? null : _picked,
      'one' || 'person' => _picked.firstOrNull,
      'date' => _day,
      _ => words.isEmpty ? null : words,
    };
  }

  Future<void> _save(Object? value, Object? was) async {
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      await widget.save(value, was);
      if (mounted) Navigator.of(context).pop();
    } on ApiFailure catch (e) {
      if (!mounted) return;
      if (e.code == 'item_field.same') return Navigator.of(context).pop();
      setState(() {
        _busy = false;
        if (e.code == 'item_field.changed' && e.data is Map) {
          final d = (e.data! as Map).cast<String, Object?>();
          _theirs = (by: '${d['by']}', name: '${d['name']}', value: d['value'], text: '${d['text'] ?? ''}');
        } else {
          _error = e.offline ? L.of(context).mLoginServerDown : e.message;
        }
      });
    }
  }

  void _pick(String id) => setState(() {
    _error = null;
    _picked = _f.type != 'many'
        ? [if (id.isNotEmpty) id]
        : _picked.contains(id)
        ? [
            for (final x in _picked)
              if (x != id) x,
          ]
        : [..._picked, id];
  });

  List<Widget> _options(L l) {
    final people = _f.options == null ? ref.watch(fieldPeopleProvider(widget.ticket)) : null;
    if (people != null && !people.hasValue) {
      return [
        if (people.error case final ApiFailure e)
          CcErrorText(e.offline ? l.mLoginServerDown : e.message)
        else
          const Padding(padding: EdgeInsets.symmetric(vertical: 20), child: CupertinoActivityIndicator()),
      ];
    }
    final all = people == null ? _f.options!(ref) : [for (final x in people.value!) (id: x.id, text: x.name)];
    if (all == null) {
      return const [Padding(padding: EdgeInsets.symmetric(vertical: 20), child: CupertinoActivityIndicator())];
    }
    final rows = [
      if (_f.type != 'many' && !_f.required) (id: '', text: l.itemFieldNotFilled),
      ...all,
      // 选着的已经去掉了、人已经不在了：照样列出来
      for (final id in switch (_f.value) {
        final List<Object?> x => x.cast<String>(),
        final String x when x.isNotEmpty => [x],
        _ => const <String>[],
      })
        if (!all.any((o) => o.id == id)) (id: id, text: _f.type == 'many' ? id : _f.text),
    ];
    return [
      for (final o in rows)
        if (_f.type == 'many')
          CcValueRow(name: o.text, on: _picked.contains(o.id), onTap: () => _pick(o.id))
        else
          CcPickRow(
            name: o.text,
            on: o.id.isEmpty ? _picked.isEmpty : _picked.contains(o.id),
            onTap: () => _pick(o.id),
          ),
    ];
  }

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    final theirs = _theirs;
    final words = !isPickable(_f.type) && _f.type != 'date';
    return CcSheet(
      footer: Padding(
        padding: const EdgeInsets.only(top: 16),
        child: theirs == null
            ? CcPrimaryButton(
                label: l.kindsSave,
                busy: _busy,
                onPressed: _busy ? null : () => unawaited(_save(_said, _f.value)),
              )
            : Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                spacing: 10,
                children: [
                  CcPrimaryButton(
                    label: l.kindsStaleUseTheirs,
                    secondary: true,
                    onPressed: _busy
                        ? null
                        : () {
                            widget.onTheirs?.call();
                            Navigator.of(context).pop();
                          },
                  ),
                  CcPrimaryButton(
                    label: l.kindsStaleUseMine,
                    busy: _busy,
                    onPressed: _busy
                        ? null
                        : () {
                            _theirs = null;
                            unawaited(_save(_said, theirs.value));
                          },
                  ),
                ],
              ),
      ),
      children: [
        FieldSheetHead(
          title: _f.type == 'many' ? '${_f.name} · ${l.uisPickMany}' : _f.name,
          // 别的清掉就是选「没填」、删掉字；日期没有这样的
          action: _f.type == 'date' && !_f.required && _f.value != null ? l.wbFilterClear : null,
          onAction: _busy ? null : () => unawaited(_save(null, _f.value)),
        ),
        if (words)
          Semantics(
            label: _f.name,
            child: CcInput(
              controller: _words,
              lines: _f.type == 'text' ? 3 : 1,
              verbatim: _f.type != 'text',
              error: _error != null,
              placeholder: _f.type == 'link' ? 'https://' : null,
              keyboardType: switch (_f.type) {
                'number' => const TextInputType.numberWithOptions(signed: true, decimal: true),
                'link' => TextInputType.url,
                _ => null,
              },
              onSubmitted: _f.type == 'text' ? null : (_) => unawaited(_save(_said, _f.value)),
            ),
          )
        else if (_f.type == 'date')
          DayPicker(value: _day, onChanged: (x) => _day = x)
        else
          ..._options(l),
        if (_error != null) Semantics(liveRegion: true, child: CcErrorText(_error!)),
        if (theirs != null)
          Padding(
            padding: const EdgeInsets.only(top: 10),
            child: Text(
              theirs.text.isEmpty
                  ? l.ifdChangedEmpty(theirs.by, theirs.name)
                  : l.ifdChanged(theirs.by, theirs.name, theirs.text),
              style: TextStyle(fontSize: 14, height: 1.5, color: c.inkOrange),
            ),
          ),
      ],
    );
  }
}

/// 工单信息里「填的内容」：一行一个，点一行就能填；没资格的看得到，下面写清为什么
class ItemFieldsGroup extends ConsumerWidget {
  const ItemFieldsGroup({super.key, required this.d, this.title});
  final TicketDetail d;

  /// 团队改过的名字
  final String? title;

  void _fill(BuildContext context, WidgetRef ref, ItemFieldShown f) {
    List<FieldOption>? options(WidgetRef ref) {
      final kinds = ref.watch(itemKindsProvider);
      if (kinds == null) return null;
      final def = kinds.items
          .where((k) => k.kind == d.kind)
          .firstOrNull
          ?.itemFields
          .where((x) => x.key == f.key)
          .firstOrNull;
      return [
        for (final o in def?.options ?? const <ItemFieldOption>[])
          if (!optionOff(o)) (id: o.id, text: o.text),
        // 选着、后来去掉了的：能留着，也能取消
        for (final o in f.gone ?? const <SourceFieldOption>[]) (id: o.id, text: o.text),
      ];
    }

    unawaited(
      showFieldSheet(
        context,
        ticket: d.id,
        ask: (
          name: f.name,
          type: f.type.json ?? '',
          required: f.requiredValue,
          value: f.value,
          text: f.text,
          options: f.type == ItemFieldShownType.person ? null : options,
        ),
        save: (value, was) => ref.read(ticketProvider(d.id).notifier).setField(f.key, value: value, was: was),
        onTheirs: () => unawaited(ref.read(ticketProvider(d.id).notifier).reload()),
      ),
    );
  }

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final l = L.of(context);
    final c = context.cc;
    if (d.itemFields.isEmpty) return const SizedBox.shrink();
    final why = d.itemFieldsWhy;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Padding(
          padding: const EdgeInsets.fromLTRB(4, 16, 4, 7),
          child: Text(title ?? l.ifdTitle, style: TextStyle(fontSize: 13, color: c.text3)),
        ),
        CcCard(
          children: [
            for (final f in d.itemFields) _FieldRow(f: f, onTap: why == null ? () => _fill(context, ref, f) : null),
          ],
        ),
        if (why != null)
          Padding(
            padding: const EdgeInsets.fromLTRB(4, 8, 4, 0),
            child: Text(why, style: TextStyle(fontSize: 12, height: 1.5, color: c.text3)),
          ),
      ],
    );
  }
}

class _FieldRow extends StatelessWidget {
  const _FieldRow({required this.f, required this.onTap});
  final ItemFieldShown f;
  final VoidCallback? onTap;

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    final url = f.type == ItemFieldShownType.link ? Uri.tryParse(f.text) : null;
    final link = url != null && (url.isScheme('https') || url.isScheme('http')) ? url : null;
    final value = Text(
      f.text.isEmpty
          ? l.ifdNotFilled
          : link == null
          ? f.text
          : f.text.replaceFirst(RegExp('^https?://'), '').replaceFirst(RegExp(r'/$'), ''),
      textAlign: TextAlign.right,
      maxLines: link == null ? 4 : 1,
      overflow: TextOverflow.ellipsis,
      style: TextStyle(
        fontSize: 15,
        color: f.text.isEmpty
            ? (f.requiredValue ? c.inkOrange : c.text3)
            : link == null
            ? c.text2
            : c.inkBlue,
      ),
    );
    return Semantics(
      button: onTap != null,
      child: GestureDetector(
        behavior: HitTestBehavior.opaque,
        onTap: onTap,
        child: Container(
          constraints: const BoxConstraints(minHeight: CcSize.mRowH),
          padding: const EdgeInsets.symmetric(vertical: 8),
          child: Row(
            children: [
              ConstrainedBox(
                constraints: const BoxConstraints(maxWidth: 150),
                child: Text(f.name, style: TextStyle(fontSize: 15, color: c.text)),
              ),
              const SizedBox(width: 16),
              Expanded(
                child: Align(
                  alignment: Alignment.centerRight,
                  // 网址点字打开，点这一行别的地方是填
                  child: link == null
                      ? value
                      : Semantics(
                          link: true,
                          child: GestureDetector(
                            behavior: HitTestBehavior.opaque,
                            onTap: () => unawaited(launchUrl(link, mode: LaunchMode.externalApplication)),
                            child: Padding(padding: const EdgeInsets.symmetric(vertical: 6), child: value),
                          ),
                        ),
                ),
              ),
              if (onTap != null) ...[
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
