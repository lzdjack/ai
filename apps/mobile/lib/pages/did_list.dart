// 「做过的事」（docs/10 §6.8；图 移动端-AI同事-撤回和一起撤回，packages/workbench-ui/src/did-list.tsx）：一次对话做了
// 哪些，哪些能一起撤回。登录钥匙做的在电脑上看。
import 'dart:async';

import 'package:cupertino_ui/cupertino_ui.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../api/export.dart';
import '../core/session.dart';
import '../core/theme.dart';
import '../l10n/app_localizations.dart';
import '../ui/page_parts.dart';
import '../ui/widgets.dart';

/// 在这里点过「撤回」的现在怎么样，不等重读对话就变
final takenBackProvider = NotifierProvider.autoDispose.family<TakenBackNotifier, Map<String, DidItemState>, String>(
  TakenBackNotifier.new,
);

class TakenBackNotifier extends Notifier<Map<String, DidItemState>> {
  TakenBackNotifier(this.sessionId);
  final String sessionId;

  @override
  Map<String, DidItemState> build() => const {};

  /// 撤回这几件；撤不成的不动，状态里看得出来
  Future<void> undo(List<String> runs) async {
    final DidList back;
    try {
      back = await ref
          .read(apiProvider)
          .actionRuns
          .postWorkspacesActionRunsUndo(
            ws: ref.read(authProvider).workspaceId!,
            body: UndoRunsRequest(runs: runs),
          );
    } on Object catch (e) {
      throw ApiFailure.from(e);
    }
    if (ref.mounted) state = {...state, for (final x in back.items) x.id: x.state};
  }
}

/// 从下面出来的清单
Future<void> showDidSheet(BuildContext context, String sessionId) =>
    showCupertinoModalPopup<void>(context: context, builder: (_) => DidSheet(sessionId: sessionId));

class DidSheet extends ConsumerStatefulWidget {
  const DidSheet({super.key, required this.sessionId});
  final String sessionId;

  @override
  ConsumerState<DidSheet> createState() => _DidSheetState();
}

class _DidSheetState extends ConsumerState<DidSheet> {
  DidList? _list;
  final _off = <String>{};

  /// 点过「撤回」了
  var _tried = false;
  var _busy = false;
  String? _error;

  @override
  void initState() {
    super.initState();
    unawaited(_run(_load));
  }

  Future<void> _load() async {
    final DidList x;
    try {
      x = await ref
          .read(apiProvider)
          .actionRuns
          .getWorkspacesActionRuns(ws: ref.read(authProvider).workspaceId!, sessionId: widget.sessionId);
    } on Object catch (e) {
      throw ApiFailure.from(e);
    }
    if (mounted) setState(() => _list = x);
  }

  Future<void> _run(Future<void> Function() fn) async {
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      await fn();
    } on ApiFailure catch (f) {
      if (mounted) setState(() => _error = f.offline ? L.of(context).mLoginServerDown : f.message);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _undo(List<String> runs) => _run(() async {
    await ref.read(takenBackProvider(widget.sessionId).notifier).undo(runs);
    _tried = true;
    await _load();
  });

  @override
  Widget build(BuildContext context) {
    // 关掉以后对话里那几行还要看它
    ref.watch(takenBackProvider(widget.sessionId));
    final l = L.of(context);
    final c = context.cc;
    final items = _list?.items ?? const <DidItem>[];
    final picked = _tried
        ? const <String>[]
        : [
            for (final x in items)
              if (x.state == DidItemState.can && !_off.contains(x.id)) x.id,
          ];

    Widget row(DidItem x) {
      final can = x.state == DidItemState.can && !_tried;
      final under = [x.text, x.why ?? ''].where((s) => s.isNotEmpty).join(' · ');
      final on = !_off.contains(x.id);
      return Semantics(
        checked: can ? on : null,
        child: GestureDetector(
          behavior: HitTestBehavior.opaque,
          onTap: can && !_busy ? () => setState(() => on ? _off.add(x.id) : _off.remove(x.id)) : null,
          child: Container(
            constraints: const BoxConstraints(minHeight: 48),
            padding: const EdgeInsets.symmetric(vertical: 8),
            decoration: BoxDecoration(border: Border(top: BorderSide(color: c.hair))),
            child: Row(
              children: [
                if (can) ...[CcCheckMark(on: on), const SizedBox(width: 10)],
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(
                        x.title,
                        style: TextStyle(fontSize: 14.5, fontWeight: FontWeight.w600, color: c.text),
                      ),
                      if (under.isNotEmpty)
                        Text(under, style: TextStyle(fontSize: 12, height: 1.5, color: c.text3)),
                    ],
                  ),
                ),
              ],
            ),
          ),
        ),
      );
    }

    final groups = [
      (DidItemState.can, l.didGroupCan),
      (DidItemState.undone, l.didGroupUndone),
      (DidItemState.changed, _tried ? l.didGroupLeft : l.didGroupChanged),
      (DidItemState.no, l.didGroupNo),
    ];
    final note = TextStyle(fontSize: 12.5, color: c.text3);
    return CcSheet(
      footer: picked.isNotEmpty
          ? CcPrimaryButton(
              label: l.didUndoN(picked.length),
              busy: _busy,
              onPressed: () => unawaited(_undo(picked)),
            )
          : CcPrimaryButton(label: l.obClose, secondary: true, onPressed: () => Navigator.of(context).pop()),
      children: [
        Text(
          l.didChat,
          style: TextStyle(fontSize: 18, fontWeight: FontWeight.w700, color: c.text),
        ),
        if (_list == null && _error == null)
          const Padding(
            padding: EdgeInsets.symmetric(vertical: 20),
            child: CupertinoActivityIndicator(),
          ),
        if (_list != null && items.isEmpty)
          Padding(
            padding: const EdgeInsets.only(top: 10),
            child: Text(l.didNone, style: note),
          ),
        for (final (state, name) in groups)
          if (items.any((x) => x.state == state)) ...[
            Padding(
              padding: const EdgeInsets.only(top: 14, bottom: 6),
              child: Text(name, style: note.copyWith(fontWeight: FontWeight.w600)),
            ),
            for (final x in items)
              if (x.state == state) row(x),
          ],
        if (_list?.hasMore ?? false)
          Padding(
            padding: const EdgeInsets.only(top: 12),
            child: Text(l.didMore, style: note),
          ),
        if (_error != null) CcErrorText(_error!),
        const SizedBox(height: 12),
      ],
    );
  }
}
