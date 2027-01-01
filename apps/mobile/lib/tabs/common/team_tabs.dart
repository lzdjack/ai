// 团队自己搭的标签和插件的标签（docs/10 §8.2）：放哪儿、叫什么看页面配置，电脑上放好了手机上就有。
import 'dart:convert';

import 'package:cupertino_ui/cupertino_ui.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../api/export.dart';
import '../../core/item_page.dart';
import '../../core/layouts.dart';
import '../../core/plugins.dart';
import '../../core/session.dart';
import '../../core/theme.dart';
import '../../core/ticket.dart';
import '../../l10n/app_localizations.dart';
import '../../pages/layout_page.dart';
import '../../pages/plugin_page.dart';
import '../../ui/plugin_web_view.dart';
import '../../ui/widgets.dart';
import '../tab_card.dart';

TabCard builtTab(PlacedEntry e) => TabCard(
  id: e.id,
  label: (_, _) => e.name ?? '',
  menu: (_) => e.name ?? '',
  view: (at) => Padding(
    key: ValueKey('${at.id}/${e.id}'),
    padding: const EdgeInsets.only(top: 12),
    child: _Built(at: at, tab: e.id),
  ),
  refresh: (ref, _) => ref.read(layoutTurnProvider.notifier).next(),
);

class _Built extends ConsumerWidget {
  const _Built({required this.at, required this.tab});
  final TabPlace at;
  final String tab;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final d = ref.watch(ticketProvider(at.id).select((d) => (no: d.value?.no, kind: d.value?.kind)));
    // 每种事项的页面可以单独改过：里面搭了什么从它自己的那份读
    final slot = ref.watch(itemPageSlotOf(d.kind));
    return d.no == null
        ? const SizedBox.shrink()
        : TeamLayout(key: ValueKey(slot), ticket: d.no, tab: tab, page: slot, onUnbuilt: at.onUnbuilt);
  }
}

TabCard pluginTab(PluginPage p) => TabCard(
  id: p.placeId,
  label: (_, _) => p.view.title,
  menu: (_) => p.view.title,
  fills: p.onPhone && p.view.ui != null,
  view: (at) => p.onPhone && p.view.ui != null
      ? _Theirs(key: ValueKey('${at.id}/${p.key}'), page: p, at: at)
      : Padding(
          key: ValueKey('${at.id}/${p.key}'),
          padding: const EdgeInsets.only(top: 12),
          child: p.onPhone ? _Drawn(page: p, at: at) : PluginDesktopOnly(page: p),
        ),
  refresh: (ref, id) => ref.invalidate(pluginTabContentProvider((page: p, ticket: id))),
);

class _Theirs extends ConsumerWidget {
  const _Theirs({super.key, required this.page, required this.at});
  final PluginPage page;
  final TabPlace at;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final opening = pluginTabOpeningProvider((page: page, ticket: at.id));
    return switch (ref.watch(opening)) {
      AsyncData(:final value) => PluginWebView(page: page, opening: value, ticketId: at.id, onUnbuilt: at.onUnbuilt),
      AsyncError(:final error) => PluginFailed(
        text: error is ApiFailure ? error.message : '$error',
        onRetry: () => ref.invalidate(opening),
      ),
      _ => const Center(child: CupertinoActivityIndicator()),
    };
  }
}

/// 没有自己网页的：几行字和几个按钮，由我们画（和电脑同一份内容）
class _Drawn extends ConsumerStatefulWidget {
  const _Drawn({required this.page, required this.at});
  final PluginPage page;
  final TabPlace at;

  @override
  ConsumerState<_Drawn> createState() => _DrawnState();
}

class _DrawnState extends ConsumerState<_Drawn> {
  int? _busy;
  ({bool ok, String text})? _note;

  Future<void> _press(PluginViewAction a, int i) async {
    final l = L.of(context);
    if (a.fields?.isNotEmpty ?? false) {
      setState(() => _note = (ok: false, text: l.mPluginFillOnPc(a.label)));
      return;
    }
    if (a.confirm case final ask?) {
      final go = await showCupertinoDialog<bool>(
        context: context,
        builder: (context) => CupertinoAlertDialog(
          title: Text(a.label),
          content: Text(ask),
          actions: [
            CupertinoDialogAction(onPressed: () => Navigator.of(context).pop(false), child: Text(l.plActionCancel)),
            CupertinoDialogAction(onPressed: () => Navigator.of(context).pop(true), child: Text(l.plActionGo)),
          ],
        ),
      );
      if (go != true || !mounted) return;
    }
    setState(() {
      _busy = i;
      _note = null;
    });
    ({bool ok, String text}) note;
    try {
      final said = await ref
          .read(pluginCallsProvider)
          .call(widget.page.view.moduleId, a.tool, a.arguments, '', ticketId: widget.at.id, fromApp: false);
      final r = jsonDecode(jsonEncode(said)) as Map;
      final text = [for (final x in (r['content'] as List? ?? const [])) (x as Map)['text'] ?? ''].join('\n').trim();
      final ok = r['isError'] != true;
      note = (ok: ok, text: text.isNotEmpty ? text : (ok ? l.plActionDone : l.plActionFailed));
    } on PluginRefusal catch (e) {
      note = (ok: false, text: e.text);
    }
    if (!mounted) return;
    setState(() {
      _busy = null;
      _note = note;
    });
    ref.invalidate(pluginTabContentProvider((page: widget.page, ticket: widget.at.id)));
  }

  @override
  Widget build(BuildContext context) {
    final l = L.of(context), c = context.cc;
    final content = pluginTabContentProvider((page: widget.page, ticket: widget.at.id));
    final read = ref.watch(content);
    if (read.hasError && !read.isLoading) {
      final e = read.error;
      return PluginFailed(text: e is ApiFailure ? e.message : '$e', onRetry: () => ref.invalidate(content));
    }
    if (!read.hasValue) return const Center(child: CupertinoActivityIndicator());
    final x = read.value;
    return CcGlass(
      radius: 18,
      padding: const EdgeInsets.all(14),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        spacing: 10,
        children: [
          Text(
            x?.title ?? widget.page.view.title,
            style: TextStyle(fontSize: 15, fontWeight: FontWeight.w700, color: c.text),
          ),
          if (x == null) Text(l.plEmpty, style: TextStyle(fontSize: 14, color: c.text3)),
          if (x?.text case final text?) Text(text, style: TextStyle(fontSize: 14, color: c.text2, height: 1.55)),
          for (final f in x?.fields ?? const <RenderViewResultContentFields>[])
            Row(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(f.label, style: TextStyle(fontSize: 14, color: c.text3)),
                const SizedBox(width: 16),
                Expanded(
                  child: Text(
                    f.value,
                    textAlign: TextAlign.right,
                    style: TextStyle(fontSize: 14, fontWeight: FontWeight.w600, color: c.text),
                  ),
                ),
              ],
            ),
          for (final (i, a) in (x?.actions ?? const <PluginViewAction>[]).indexed)
            CupertinoButton(
              color: a.primary == true ? CupertinoTheme.of(context).primaryColor : c.fill,
              onPressed: _busy != null ? null : () => _press(a, i),
              child: _busy == i
                  ? const CupertinoActivityIndicator()
                  : Text(a.label, style: TextStyle(color: a.primary == true ? const Color(0xFFFFFFFF) : c.text)),
            ),
          if (_note case (:final ok, :final text))
            Semantics(
              liveRegion: true,
              child: Text(text, style: TextStyle(fontSize: 13, color: ok ? c.text2 : c.inkRed, height: 1.5)),
            ),
          Text(
            l.plProvided(widget.page.view.moduleName, widget.page.view.moduleVersion),
            style: TextStyle(fontSize: 12, color: c.text3),
          ),
        ],
      ),
    );
  }
}
