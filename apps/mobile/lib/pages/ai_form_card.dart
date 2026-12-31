// 「差一步，你来填」的卡（docs/10 §6.6），和电脑上的 packages/workbench-ui/src/ai-form.tsx 对应：账号在手机上就能填，
// 手机没有的表单写明到电脑上填。
import 'package:cupertino_ui/cupertino_ui.dart';

import '../api/export.dart';
import '../core/theme.dart';
import '../l10n/app_localizations.dart';
import '../ui/page_parts.dart' show CcTag, CcTagTone;
import '../ui/widgets.dart' show CcGlass, CcPrimaryButton;

const _here = {'settings.add_account', 'settings.account_password'};

class AicFormCard extends StatelessWidget {
  const AicFormCard(this.card, {required this.onOpen, super.key});
  final AiFormCard card;

  /// 打开表单
  final VoidCallback onOpen;

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    final small = TextStyle(fontSize: 12, color: c.text3);
    return CcGlass(
      padding: const EdgeInsets.all(14),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        spacing: 10,
        children: [
          Row(
            spacing: 8,
            children: [
              Icon(CupertinoIcons.lock, size: 16, color: c.text2),
              Expanded(
                child: Text(
                  card.text,
                  style: TextStyle(fontSize: 14, color: c.text, fontWeight: FontWeight.w700),
                ),
              ),
              CcTag(
                card.done ? l.aicFormDone : l.actionLevelPerson,
                tone: card.done ? CcTagTone.green : CcTagTone.orange,
              ),
            ],
          ),
          for (final f in card.fields)
            Row(
              crossAxisAlignment: CrossAxisAlignment.start,
              spacing: 12,
              children: [
                Text(f.label, style: TextStyle(fontSize: 13, color: c.text3)),
                Expanded(
                  child: Text(
                    f.value,
                    textAlign: TextAlign.end,
                    style: TextStyle(fontSize: 13, color: c.text),
                  ),
                ),
              ],
            ),
          if (!card.done) ...[
            Text(l.aicFormLeft(card.left), style: small),
            if (_here.contains(card.action))
              CcPrimaryButton(label: l.aicFormOpen, onPressed: onOpen)
            else
              Text(l.mAicFormPc, style: small),
          ],
        ],
      ),
    );
  }
}
