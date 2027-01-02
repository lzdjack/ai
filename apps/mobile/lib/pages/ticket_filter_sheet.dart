// 筛选 (定稿图 `移动端-工单自定义字段` screens 2–3, 01 §10.19): the button beside the search, a chip per dimension that is
// on, and the sheet — a dimension is one line until it is opened to its values; choosing applies at once, and the
// button under them says how many tickets the list has left.
import 'package:cupertino_ui/cupertino_ui.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../api/export.dart';
import '../core/theme.dart';
import '../core/ticket_filter.dart';
import '../core/triage.dart';
import '../core/work.dart';
import '../gen/tokens.dart';
import '../l10n/app_localizations.dart';
import '../ui/page_parts.dart';
import '../ui/widgets.dart';

/// [of]: what the list asks for besides, so the button under the sheet counts the same list.
Future<void> showTicketFilter(BuildContext context, {required WorkAsk of}) => showCupertinoModalPopup<void>(
  context: context,
  builder: (_) => _FilterSheet(of: of),
);

/// Beside the search: gray, or blue with how many are on. Without network it waits.
class FilterButton extends StatelessWidget {
  const FilterButton({super.key, required this.count, required this.onTap});
  final int count;
  final VoidCallback? onTap;

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    final on = count > 0;
    final ink = on ? c.inkBlue : c.text2;
    return Semantics(
      button: true,
      enabled: onTap != null,
      label: on ? l.wbFilterN(count) : l.wbFilter,
      excludeSemantics: true,
      onTap: onTap,
      child: GestureDetector(
        behavior: HitTestBehavior.opaque,
        onTap: onTap,
        child: Opacity(
          opacity: onTap == null ? .45 : 1,
          child: Container(
            height: CcSize.mInputH,
            constraints: const BoxConstraints(minWidth: CcSize.mInputH),
            padding: const EdgeInsets.symmetric(horizontal: 12),
            decoration: BoxDecoration(
              color: on ? tint(c.blue, .14) : c.well,
              borderRadius: BorderRadius.circular(12),
              border: Border.all(color: on ? tint(c.blue, .14) : c.hair),
            ),
            child: Row(
              mainAxisSize: MainAxisSize.min,
              children: [
                CcFilterIcon(size: 17, color: ink),
                if (on) ...[
                  const SizedBox(width: 5),
                  Text(
                    '$count',
                    style: TextStyle(fontSize: 14, fontWeight: FontWeight.w600, color: ink),
                  ),
                ],
              ],
            ),
          ),
        ),
      ),
    );
  }
}

/// What is on, a chip each; a tap takes it off.
class FilterChips extends ConsumerWidget {
  const FilterChips({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final l = L.of(context);
    final f = ref.watch(ticketFilterProvider);
    void set(TicketFilter v) => ref.read(ticketFilterProvider.notifier).set(v);
    return Wrap(
      spacing: 6,
      runSpacing: 6,
      children: [
        for (final (name, value, off) in [
          if (f.kind case final k?) (l.wbFilterKind, kindText(l, k), f.withKind(null)),
          if (f.phase case final p?) (l.wbFilterPhase, phaseText(l, p), f.withPhase(null)),
          if (f.label case final x?) (l.wbFilterLabel, x, f.withLabel(null)),
          for (final x in f.fields) (x.name, valuesText(l, x.values.values), f.without(x)),
        ])
          _Chip(text: l.wbFilterChip(name, value), onOff: () => set(off)),
      ],
    );
  }
}

class _Chip extends StatelessWidget {
  const _Chip({required this.text, required this.onOff});
  final String text;
  final VoidCallback onOff;

  @override
  Widget build(BuildContext context) {
    final c = context.cc;
    return Semantics(
      button: true,
      label: L.of(context).wbFilterOff(text),
      excludeSemantics: true,
      onTap: onOff,
      child: GestureDetector(
        behavior: HitTestBehavior.opaque,
        onTap: onOff,
        child: Container(
          height: 28,
          padding: const EdgeInsets.symmetric(horizontal: 10),
          decoration: BoxDecoration(color: tint(c.blue, .14), borderRadius: BorderRadius.circular(14)),
          child: Row(
            mainAxisSize: MainAxisSize.min,
            children: [
              Flexible(
                child: Text(
                  text,
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: TextStyle(fontSize: 12, fontWeight: FontWeight.w600, color: c.inkBlue),
                ),
              ),
              const SizedBox(width: 5),
              Icon(CupertinoIcons.xmark, size: 10, color: c.inkBlue),
            ],
          ),
        ),
      ),
    );
  }
}

class _FilterSheet extends ConsumerStatefulWidget {
  const _FilterSheet({required this.of});
  final WorkAsk of;

  @override
  ConsumerState<_FilterSheet> createState() => _FilterSheetState();
}

class _FilterSheetState extends ConsumerState<_FilterSheet> {
  /// the dimensions standing open; null until one is touched: those that are on, or else the first field
  Set<String>? _open;

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    final f = ref.watch(ticketFilterProvider);
    final read = ref.watch(filterFieldsProvider);
    final fields = read.value ?? const <FilterField>[];
    final labels = {...?ref.watch(teamAgentProvider).value?.settings.labels, ?f.label};
    final list = ref.watch(workProvider(widget.of.withMore(f)));

    String idOf(FilterField x) => '${x.connectorId}:${x.key}';
    final on = {
      if (f.kind != null) 'kind',
      if (f.phase != null) 'phase',
      if (f.label != null) 'label',
      for (final x in f.fields) x.id,
    };
    final open = _open ?? (on.isEmpty && fields.isNotEmpty ? {idOf(fields.first)} : on);
    // what stands open stays so as its values go on and off
    void set(TicketFilter v) {
      setState(() => _open = open);
      ref.read(ticketFilterProvider.notifier).set(v);
    }

    void flip(String key) => setState(() => _open = open.contains(key) ? open.difference({key}) : {...open, key});

    List<Widget> dimension(String key, String name, String now, String sub, List<Widget> values) => open.contains(key)
        ? [_Head(name: name, sub: sub, onTap: () => flip(key)), ...values]
        : [_Closed(name: name, now: now.isEmpty ? l.wbFilterAny : now, onTap: () => flip(key))];

    return CcSheet(
      footer: Padding(
        padding: const EdgeInsets.only(top: 12),
        child: CcPrimaryButton(
          label: list.hasError || !list.hasValue
              ? l.mFltSeeAny
              : l.mFltSee(workTotal(list.value!.counts, widget.of.group)),
          busy: list.isLoading,
          onPressed: () => Navigator.of(context).pop(),
        ),
      ),
      children: [
        SizedBox(
          height: CcSize.mTouch,
          child: Row(
            children: [
              Expanded(
                child: Text(
                  l.wbFilter,
                  style: TextStyle(fontSize: 18, fontWeight: FontWeight.w700, color: c.text),
                ),
              ),
              if (f.any)
                CupertinoButton(
                  padding: EdgeInsets.zero,
                  minimumSize: const Size(CcSize.mTouch, CcSize.mTouch),
                  alignment: Alignment.centerRight,
                  onPressed: () => set(const TicketFilter()),
                  child: Text(l.wbFilterClear, style: TextStyle(fontSize: 14, color: c.inkBlue)),
                ),
            ],
          ),
        ),
        ...dimension('kind', l.wbFilterKind, f.kind == null ? '' : kindText(l, f.kind!), '', [
          for (final k in const [TicketKind.bug, TicketKind.requirement, TicketKind.other])
            _Value(
              name: kindText(l, k),
              on: f.kind == k,
              one: true,
              onTap: () => set(f.withKind(f.kind == k ? null : k)),
            ),
        ]),
        ...dimension('phase', l.wbFilterPhase, f.phase == null ? '' : phaseText(l, f.phase!), '', [
          for (final p in const [Phase.todo, Phase.doing, Phase.waiting, Phase.done])
            _Value(
              name: phaseText(l, p),
              on: f.phase == p,
              one: true,
              onTap: () => set(f.withPhase(f.phase == p ? null : p)),
            ),
        ]),
        if (labels.isNotEmpty)
          ...dimension('label', l.wbFilterLabel, f.label ?? '', '', [
            for (final x in labels)
              _Value(name: x, on: f.label == x, one: true, onTap: () => set(f.withLabel(f.label == x ? null : x))),
          ]),
        for (final x in fields)
          ...dimension(idOf(x), x.name, valuesText(l, f.chosen(x).values), x.connectorName, [
            for (final o in x.options)
              _Value(
                name: valuesText(l, [o.text]),
                on: f.chosen(x).containsKey(o.id),
                count: o.count,
                onTap: () => set(f.toggle(x, o)),
              ),
          ]),
        if (read.isLoading && !read.hasValue)
          const Padding(padding: EdgeInsets.symmetric(vertical: 14), child: CupertinoActivityIndicator())
        else if (read.hasError)
          _Closed(name: l.mFltFieldsFailed, now: l.mHomeRetry, onTap: () => ref.invalidate(filterFieldsProvider)),
      ],
    );
  }
}

/// A dimension opened: its name, and whose field it is; a tap closes it.
class _Head extends StatelessWidget {
  const _Head({required this.name, required this.sub, required this.onTap});
  final String name;
  final String sub;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final c = context.cc;
    return Semantics(
      button: true,
      expanded: true,
      child: GestureDetector(
        behavior: HitTestBehavior.opaque,
        onTap: onTap,
        child: Padding(
          padding: const EdgeInsets.only(top: 14, bottom: 6),
          child: Row(
            children: [
              Expanded(
                child: Text(
                  name,
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: TextStyle(fontSize: 13, color: c.text3),
                ),
              ),
              const SizedBox(width: 8),
              Text(sub, style: TextStyle(fontSize: 12, color: c.text3)),
            ],
          ),
        ),
      ),
    );
  }
}

/// A dimension in one line: its name and what is chosen.
class _Closed extends StatelessWidget {
  const _Closed({required this.name, required this.now, required this.onTap});
  final String name;
  final String now;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final c = context.cc;
    return Semantics(
      button: true,
      expanded: false,
      child: GestureDetector(
        behavior: HitTestBehavior.opaque,
        onTap: onTap,
        child: _Line(
          children: [
            Expanded(
              child: Text(name, style: TextStyle(fontSize: 15, color: c.text)),
            ),
            const SizedBox(width: 10),
            ConstrainedBox(
              constraints: const BoxConstraints(maxWidth: 200),
              child: Text(
                now,
                maxLines: 1,
                overflow: TextOverflow.ellipsis,
                style: TextStyle(fontSize: 15, color: c.text2),
              ),
            ),
            const SizedBox(width: 4),
            Icon(CupertinoIcons.chevron_right, size: 13, color: c.text2),
          ],
        ),
      ),
    );
  }
}

/// One value: a box when several may be chosen, a bare tick when only one may ([one]).
class _Value extends StatelessWidget {
  const _Value({required this.name, required this.on, required this.onTap, this.count, this.one = false});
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
        child: _Line(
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

class _Line extends StatelessWidget {
  const _Line({required this.children});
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
