// 无权查看 (定稿图 `移动端-运行态补充` screen 2, 07 M3g): a ticket this account may not see, opened from a push
// or a link after switching accounts or losing the project. Nothing of the ticket shows; 切换账号 signs out.
import 'package:cupertino_ui/cupertino_ui.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../core/session.dart';
import '../core/theme.dart';
import '../l10n/app_localizations.dart';
import '../ui/page_parts.dart';
import '../ui/widgets.dart';
import 'work_parts.dart' show backLabel;

class NoAccessView extends ConsumerWidget {
  const NoAccessView({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final l = L.of(context);
    final c = context.cc;
    final me = ref.watch(authProvider).me;
    return Column(
      children: [
        CcNavBar(back: backLabel(context), title: l.mNaTitle),
        Expanded(
          child: ListView(
            padding: const EdgeInsets.fromLTRB(16, 20, 16, 30),
            children: [
              Center(
                child: Container(
                  width: 64,
                  height: 64,
                  decoration: BoxDecoration(color: tint(c.orange, .16), shape: BoxShape.circle),
                  child: Icon(CupertinoIcons.lock, size: 30, color: c.inkOrange),
                ),
              ),
              const SizedBox(height: 14),
              Text(
                l.mNaHead,
                textAlign: TextAlign.center,
                style: TextStyle(fontSize: 20, fontWeight: FontWeight.w700, color: c.text),
              ),
              const SizedBox(height: 8),
              Text(
                l.mNaWhy,
                textAlign: TextAlign.center,
                style: TextStyle(fontSize: 14, color: c.text2, height: 1.55),
              ),
              const SizedBox(height: 18),
              if (me != null)
                CcCard(
                  children: [
                    Padding(
                      padding: const EdgeInsets.symmetric(vertical: 12),
                      child: Row(
                        children: [
                          CcAvatar(name: me.displayName, size: 36),
                          const SizedBox(width: 10),
                          Expanded(
                            child: Column(
                              crossAxisAlignment: CrossAxisAlignment.start,
                              children: [
                                Text(l.mNaCurrent, style: TextStyle(fontSize: 12, color: c.text3)),
                                Text(
                                  me.email,
                                  overflow: TextOverflow.ellipsis,
                                  style: TextStyle(fontSize: 15, fontWeight: FontWeight.w600, color: c.text),
                                ),
                              ],
                            ),
                          ),
                          GestureDetector(
                            behavior: HitTestBehavior.opaque,
                            onTap: () async {
                              Navigator.of(context).popUntil((r) => r.isFirst);
                              await ref.read(authProvider.notifier).logout();
                            },
                            child: Padding(
                              padding: const EdgeInsets.all(6),
                              child: Text(
                                l.mNaSwitch,
                                style: TextStyle(fontSize: 14, fontWeight: FontWeight.w600, color: c.inkBlue),
                              ),
                            ),
                          ),
                        ],
                      ),
                    ),
                  ],
                ),
              const SizedBox(height: 14),
              Text(
                l.mNaFoot,
                textAlign: TextAlign.center,
                style: TextStyle(fontSize: 13, color: c.text3, height: 1.55),
              ),
              const SizedBox(height: 22),
              CcPrimaryButton(label: l.mNaBack, onPressed: () => Navigator.of(context).pop()),
            ],
          ),
        ),
      ],
    );
  }
}
