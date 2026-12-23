// 重新开一轮 (06 §5.1a, 设计图 移动端-工单-审核通过后重新开一轮): an approved ticket whose delivery has not started goes
// through the project's workflow of now — with the same change, or after the Bot worked on it again.
import 'package:cupertino_ui/cupertino_ui.dart' hide Visibility;
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../api/export.dart';
import '../core/session.dart';
import '../core/theme.dart';
import '../core/ticket.dart';
import '../gen/tokens.dart';
import '../l10n/app_localizations.dart';
import '../ui/page_parts.dart';
import '../ui/widgets.dart';

/// The bottom sheet with the two ways; true when a round was started.
Future<bool> showReopenSheet(BuildContext context, String id, int round, TicketReopen reopen) async =>
    await showCupertinoModalPopup<bool>(
      context: context,
      builder: (_) => _ReopenSheet(id: id, round: round, reopen: reopen),
    ) ??
    false;

class _ReopenSheet extends ConsumerStatefulWidget {
  const _ReopenSheet({required this.id, required this.round, required this.reopen});
  final String id;
  final int round;
  final TicketReopen reopen;

  @override
  ConsumerState<_ReopenSheet> createState() => _ReopenSheetState();
}

class _ReopenSheetState extends ConsumerState<_ReopenSheet> {
  final _text = TextEditingController();
  late var _redo = widget.reopen.keep == null;
  late String? _from = widget.reopen.restart.defaultValue;
  var _busy = false;
  String? _error;

  @override
  void initState() {
    super.initState();
    _text.addListener(() => setState(() {}));
  }

  @override
  void dispose() {
    _text.dispose();
    super.dispose();
  }

  Future<void> _go() async {
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      await ref
          .read(ticketProvider(widget.id).notifier)
          .reopen(widget.round, comment: _redo ? _text.text.trim() : null, restartFrom: _redo ? _from : null);
      if (mounted) Navigator.of(context).pop(true);
    } on ApiFailure catch (f) {
      if (mounted) setState(() => _error = f.offline ? L.of(context).mLoginServerDown : f.message);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _pickFrom() async {
    final l = L.of(context);
    final pick = await showCupertinoModalPopup<String>(
      context: context,
      builder: (ctx) => CupertinoActionSheet(
        title: Text(l.wbReopenFrom),
        actions: [
          for (final n in widget.reopen.restart.nodes.where((n) => n.selectable))
            CupertinoActionSheetAction(
              isDefaultAction: n.key == _from,
              onPressed: () => Navigator.of(ctx).pop(n.key),
              child: Text(_stepName(n, l)),
            ),
        ],
        cancelButton: CupertinoActionSheetAction(onPressed: () => Navigator.of(ctx).pop(), child: Text(l.mkCancel)),
      ),
    );
    if (pick != null && mounted) setState(() => _from = pick);
  }

  String _stepName(RestartOption n, L l) =>
      n.key == widget.reopen.restart.defaultValue ? '${n.title} · ${l.wbRejectDefault}' : n.title;

  String _blocked(KeepBlocked b, L l) => switch (b.reason) {
    Reason.newAiStep => l.wbReopenBlockedNewAiStep(b.steps.join(l.obListSep)),
    Reason.humanDelivery => l.wbReopenBlockedHumanDelivery,
    Reason.freshRun => l.wbReopenBlockedFreshRun,
    _ => l.wbReopenBlockedNoCheck,
  };

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    final TicketReopen(:keep, keepBlocked: blocked, :restart) = widget.reopen;
    final from = restart.nodes.where((n) => n.key == _from).firstOrNull;
    final written = _text.text.trim().isNotEmpty;
    return CcSheet(
      children: [
        Text(
          l.wbReopenBtn,
          style: TextStyle(fontSize: 20, fontWeight: FontWeight.w700, color: c.text),
        ),
        const SizedBox(height: 4),
        Text(l.wbReopenSub(widget.round), style: TextStyle(fontSize: 13, color: c.text3)),
        const SizedBox(height: 14),
        if (keep != null || blocked != null) ...[
          Opacity(
            opacity: keep == null ? .5 : 1,
            child: CcOption(
              on: !_redo,
              title: l.wbReopenKeep,
              sub: keep != null ? l.wbReopenKeepDesc(keep.title) : _blocked(blocked!, l),
              onTap: () {
                if (keep != null) setState(() => _redo = false);
              },
            ),
          ),
          const SizedBox(height: 10),
        ],
        CcOption(
          on: _redo,
          title: l.wbReopenRedo,
          sub: l.wbReopenRedoDesc,
          onTap: () => setState(() => _redo = true),
          child: !_redo
              ? null
              : Column(
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  children: [
                    const SizedBox(height: 10),
                    CupertinoTextField(
                      controller: _text,
                      minLines: 2,
                      maxLines: 5,
                      placeholder: l.wbRejectPlaceholder,
                      padding: const EdgeInsets.all(12),
                      style: TextStyle(fontSize: 16, color: c.text, height: 1.5),
                      placeholderStyle: TextStyle(fontSize: 16, color: c.text3, height: 1.5),
                      decoration: BoxDecoration(
                        color: c.glass2,
                        borderRadius: BorderRadius.circular(CcSize.rXl),
                        border: Border.all(color: c.hair),
                      ),
                    ),
                    if (from != null)
                      GestureDetector(
                        behavior: HitTestBehavior.opaque,
                        onTap: _pickFrom,
                        child: SizedBox(
                          height: 44,
                          child: Row(
                            children: [
                              Text(l.wbReopenFrom, style: TextStyle(fontSize: 14, color: c.text)),
                              const SizedBox(width: 10),
                              Expanded(
                                child: Text(
                                  _stepName(from, l),
                                  maxLines: 1,
                                  overflow: TextOverflow.ellipsis,
                                  textAlign: TextAlign.right,
                                  style: TextStyle(fontSize: 14, color: c.text2),
                                ),
                              ),
                              const SizedBox(width: 6),
                              Icon(CupertinoIcons.chevron_right, size: 13, color: c.text3),
                            ],
                          ),
                        ),
                      ),
                  ],
                ),
        ),
        const SizedBox(height: 14),
        Text(
          !_redo
              ? l.wbReopenFootKeep(widget.round)
              : written
              ? l.wbReopenFootRedo(widget.round)
              : l.wbReopenFootReason,
          textAlign: TextAlign.center,
          style: TextStyle(fontSize: 12, color: c.text3),
        ),
        const SizedBox(height: 10),
        CcPrimaryButton(
          label: _redo ? l.wbReopenSubmitRedo(widget.round + 1) : l.wbReopenSubmitKeep(widget.round + 1),
          busy: _busy,
          onPressed: _redo && !written ? null : _go,
        ),
        if (_error != null) CcErrorText(_error!),
        const SizedBox(height: 10),
      ],
    );
  }
}
