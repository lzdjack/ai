// 个性化（SE8，定稿图 `移动端-AI同事-教它一次` screen 6）：希望 AI 怎么跟我说话，只对我自己有效；「我的账号」里进来。
import 'dart:async';

import 'package:cupertino_ui/cupertino_ui.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../core/lessons.dart' show aiInstructionsMax;
import '../core/session.dart';
import '../core/theme.dart';
import '../gen/tokens.dart';
import '../l10n/app_localizations.dart';
import '../ui/page_parts.dart';
import '../ui/widgets.dart';

class PersonaPage extends ConsumerStatefulWidget {
  const PersonaPage({super.key});

  @override
  ConsumerState<PersonaPage> createState() => _PersonaPageState();
}

class _PersonaPageState extends ConsumerState<PersonaPage> {
  late final _text = TextEditingController(text: ref.read(authProvider).me?.aiInstructions ?? '');
  var _busy = false;
  var _saved = false;
  String? _error;

  @override
  void initState() {
    super.initState();
    _text.addListener(
      () => setState(() {
        _saved = false;
        _error = null;
      }),
    );
  }

  @override
  void dispose() {
    _text.dispose();
    super.dispose();
  }

  Future<void> _save() async {
    final l = L.of(context);
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      await ref.read(authProvider.notifier).setAiInstructions(_text.text.trim());
      if (mounted) setState(() => _saved = true);
    } on Object catch (e) {
      final f = ApiFailure.from(e);
      if (mounted) {
        setState(
          () => _error = f.offline
              ? l.mLoginServerDown
              : f.message.isEmpty
              ? l.teachFailed
              : f.message,
        );
      }
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    final now = ref.watch(authProvider.select((a) => a.me?.aiInstructions)) ?? '';
    final typed = _text.text.trim();
    final n = typed.runes.length;
    final over = n > aiInstructionsMax;
    final can = !_busy && !over && typed != now;
    return CcPushedPage(
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          CcNavBar(
            back: l.mAccShort,
            title: l.acPersona,
            trailing: CupertinoButton(
              padding: const EdgeInsets.symmetric(horizontal: 6),
              minimumSize: const Size(CcSize.mTouch, CcSize.mTouch),
              onPressed: can ? () => unawaited(_save()) : null,
              child: _busy
                  ? const CupertinoActivityIndicator()
                  : Text(
                      l.acPersonaSave,
                      style: TextStyle(fontSize: 15, fontWeight: FontWeight.w600, color: can ? c.inkBlue : c.text3),
                    ),
            ),
          ),
          Expanded(
            child: ListView(
              keyboardDismissBehavior: ScrollViewKeyboardDismissBehavior.onDrag,
              padding: EdgeInsets.fromLTRB(18, 4, 18, 40 + MediaQuery.viewInsetsOf(context).bottom),
              children: [
                Padding(
                  padding: const EdgeInsets.symmetric(horizontal: 4),
                  child: Text(l.mAccPersonaAsk, style: TextStyle(fontSize: 14, color: c.text2, height: 1.6)),
                ),
                const SizedBox(height: 10),
                CcInput(controller: _text, lines: 8, placeholder: l.acPersonaPh, error: over || _error != null),
                const SizedBox(height: 6),
                Text(
                  '$n / $aiInstructionsMax',
                  textAlign: TextAlign.right,
                  style: TextStyle(fontSize: 12, color: over ? c.inkRed : c.text3),
                ),
                if (_error case final e?)
                  CcErrorText(e)
                else if (_saved)
                  Text(l.acPersonaSaved, style: TextStyle(fontSize: 13, color: c.inkGreen)),
                const SizedBox(height: 12),
                Container(
                  padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 12),
                  decoration: BoxDecoration(color: c.fill, borderRadius: BorderRadius.circular(14)),
                  child: Row(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Padding(
                        padding: const EdgeInsets.only(top: 3),
                        child: Icon(CupertinoIcons.lock, size: 15, color: c.text2),
                      ),
                      const SizedBox(width: 8),
                      Expanded(
                        child: Text(l.mAccPersonaHint, style: TextStyle(fontSize: 13, color: c.text2, height: 1.55)),
                      ),
                    ],
                  ),
                ),
              ],
            ),
          ),
        ],
      ),
    );
  }
}
