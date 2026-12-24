// 先填你的发布账号 (定稿图 `移动端-运行态与异常补齐` screen 1, 07 M3g): over the release, right where the action
// needs the account. Saved, it closes and the action goes on.
import 'package:cupertino_ui/cupertino_ui.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../core/release_account.dart';
import '../core/session.dart';
import '../core/theme.dart';
import '../gen/tokens.dart';
import '../l10n/app_localizations.dart';
import '../ui/page_parts.dart';
import '../ui/widgets.dart';

/// True once the account is saved. [action]: the words of the button that was pressed.
Future<bool> askAccount(BuildContext context, String connectorId, String action) async =>
    await showCupertinoModalPopup<bool>(
      context: context,
      builder: (_) => _AccountSheet(connectorId: connectorId, action: action),
    ) ??
    false;

class _AccountSheet extends ConsumerStatefulWidget {
  const _AccountSheet({required this.connectorId, required this.action});
  final String connectorId;
  final String action;

  @override
  ConsumerState<_AccountSheet> createState() => _AccountSheetState();
}

class _AccountSheetState extends ConsumerState<_AccountSheet> {
  final _text = <String, TextEditingController>{};
  var _busy = false;
  String? _error;

  @override
  void dispose() {
    for (final t in _text.values) {
      t.dispose();
    }
    super.dispose();
  }

  TextEditingController _of(AccountField f) =>
      _text.putIfAbsent(f.key, () => TextEditingController()..addListener(() => setState(() {})));

  String _why(L l, Object e) {
    final f = ApiFailure.from(e);
    return f.offline ? l.mLoginServerDown : f.message;
  }

  Future<void> _save(AccountForm form) async {
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      await ref.read(releaseAccountProvider(widget.connectorId).notifier).save({
        // a password goes as typed, an account name without the spaces a keyboard adds
        for (final f in form.fields) f.key: f.secret ? _of(f).text : _of(f).text.trim(),
      });
      if (mounted) Navigator.of(context).pop(true);
    } on Object catch (e) {
      if (mounted) {
        setState(() {
          _busy = false;
          _error = _why(L.of(context), e);
        });
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    final async = ref.watch(releaseAccountProvider(widget.connectorId));
    final form = async.value;
    final release = form?.release ?? true;
    final ready = form != null && form.fields.every((f) => _of(f).text.trim().isNotEmpty);
    return CcSheet(
      children: [
        Row(
          children: [
            Container(
              width: 36,
              height: 36,
              decoration: BoxDecoration(color: c.orange, borderRadius: BorderRadius.circular(CcSize.rMd)),
              child: const Center(child: CcKeyIcon(size: 18, color: Color(0xFFFFFFFF))),
            ),
            const SizedBox(width: 10),
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(
                    release ? l.mAcctTitle : l.mAcctTitleMerge,
                    style: TextStyle(fontSize: 17, fontWeight: FontWeight.w700, color: c.text),
                  ),
                  const SizedBox(height: 2),
                  Text(release ? l.mAcctSub : l.mAcctSubMerge, style: TextStyle(fontSize: 13, color: c.text3)),
                ],
              ),
            ),
            CupertinoButton(
              padding: EdgeInsets.zero,
              minimumSize: const Size(CcSize.mTouch, CcSize.mTouch),
              onPressed: _busy ? null : () => Navigator.of(context).pop(false),
              child: Text(l.mkCancel, style: TextStyle(fontSize: 15, color: c.text2)),
            ),
          ],
        ),
        const SizedBox(height: 14),
        if (async.isLoading && !async.hasValue)
          const Padding(padding: EdgeInsets.symmetric(vertical: 28), child: CupertinoActivityIndicator())
        else if (async.hasError)
          CcErrorText(_why(l, async.error!))
        else if (form == null || form.fields.isEmpty || form.sealed)
          Padding(
            padding: const EdgeInsets.only(bottom: 14),
            child: Text(
              form?.sealed ?? false ? l.mAcctSealed : l.mAcctAskAdmin,
              style: TextStyle(fontSize: 14, height: 1.6, color: c.text2),
            ),
          )
        else ...[
          for (final (i, f) in form.fields.indexed) ...[
            Padding(
              padding: EdgeInsets.only(left: 2, top: i == 0 ? 0 : 12, bottom: 6),
              child: Text(
                i == 0 && form.fields.length > 1 ? '${form.name} ${f.label(l)}' : f.label(l),
                style: TextStyle(fontSize: 13, fontWeight: FontWeight.w600, color: c.text2),
              ),
            ),
            CcInput(key: ValueKey(f.key), controller: _of(f), obscure: f.secret, verbatim: true, enabled: !_busy),
          ],
          if (_error != null) ...[const SizedBox(height: 8), CcErrorText(_error!)],
          const SizedBox(height: 12),
          Row(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Padding(
                padding: const EdgeInsets.only(top: 2),
                child: Icon(CupertinoIcons.lock, size: 14, color: c.text3),
              ),
              const SizedBox(width: 6),
              Expanded(
                child: Text(l.mAcctWhere, style: TextStyle(fontSize: 13, height: 1.5, color: c.text3)),
              ),
            ],
          ),
          const SizedBox(height: 14),
          CcPrimaryButton(
            icon: CupertinoIcons.checkmark_alt,
            label: l.relAcctSaveAnd(widget.action),
            busy: _busy,
            onPressed: ready && !_busy ? () => _save(form) : null,
          ),
        ],
      ],
    );
  }
}
