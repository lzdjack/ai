// 组织 · 数据加密 (design e2e-m.html screen 3, M3r): read only. The phone keeps no workspace key, so checking
// executors, inviting holders and recovering are the computer's (管理后台 · 数据加密); this says how it stands.
import 'package:cupertino_ui/cupertino_ui.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../api/export.dart';
import '../core/e2e.dart';
import '../core/market.dart' show seenAt;
import '../core/session.dart';
import '../core/theme.dart';
import '../gen/tokens.dart';
import '../l10n/app_localizations.dart';
import '../ui/page_parts.dart';
import '../ui/widgets.dart';

String _holderLine(EncryptionHolder h, L l) => switch (h.state) {
  EncryptionHolderState.ready => l.mE2eHolderReady,
  EncryptionHolderState.lost => l.mE2eHolderLost,
  EncryptionHolderState.awaitingConfirm => l.mE2eHolderWaiting,
  _ => l.mE2eHolderInvited,
};

class EncryptionPage extends ConsumerWidget {
  const EncryptionPage({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final l = L.of(context);
    final c = context.cc;
    final r = ref.watch(encryptionProvider);
    final s = r.value;
    final meId = ref.watch(authProvider).me?.id;
    final on = s?.mode == EncryptionMode.e2e;
    final waiting = [
      for (final x in s?.runners ?? const <EncryptionRunner>[])
        if (x.state == EncryptionRunnerState.waiting) x,
    ];
    return CcPushedPage(
      child: Column(
        children: [
          CcNavBar(back: l.mOrgTitle, title: l.mE2eTitle),
          Expanded(
            child: s == null
                ? Center(
                    child: r.hasError
                        ? CupertinoButton(
                            onPressed: () => ref.invalidate(encryptionProvider),
                            child: Text(l.mHomeRetry),
                          )
                        : const CupertinoActivityIndicator(),
                  )
                : ListView(
                    padding: const EdgeInsets.fromLTRB(16, 4, 16, 40),
                    children: [
                      Container(
                        padding: const EdgeInsets.all(14),
                        decoration: BoxDecoration(
                          color: c.glass2,
                          borderRadius: BorderRadius.circular(CcSize.mGroupR),
                          border: Border.all(color: c.stroke),
                        ),
                        child: Column(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          children: [
                            Row(
                              children: [
                                Expanded(
                                  child: Text(
                                    l.mE2eMode,
                                    style: TextStyle(fontSize: 15, fontWeight: FontWeight.w700, color: c.text),
                                  ),
                                ),
                                CcTag(on ? l.mE2eOn : l.mE2eOff, tone: on ? CcTagTone.green : CcTagTone.neutral),
                              ],
                            ),
                            const SizedBox(height: 4),
                            Text(
                              on ? l.mE2eOnSub : l.mE2eOffSub,
                              style: TextStyle(fontSize: 12, color: c.text3, height: 1.55),
                            ),
                          ],
                        ),
                      ),
                      if (on && waiting.isNotEmpty) ...[
                        CcSection(l.mE2eWaitingRunners(waiting.length)),
                        CcCard(
                          children: [
                            for (final x in waiting)
                              _Row(
                                lead: _Icon(CupertinoIcons.device_desktop),
                                title: x.name,
                                sub: l.mE2eRegistered(seenAt(x.registeredAt, l)),
                                tag: CcTag(l.mE2eToCheck, tone: CcTagTone.orange),
                              ),
                          ],
                        ),
                      ],
                      if (s.pausedPlugins.isNotEmpty && on) ...[
                        CcSection(l.mE2ePausedPlugins(s.pausedPlugins.length)),
                        CcCard(
                          children: [
                            for (final p in s.pausedPlugins)
                              _Row(
                                lead: _Icon(CupertinoIcons.cube_box),
                                title: p.name,
                                sub: l.mE2ePausedLine,
                                tag: CcTag(l.mE2ePausedTag),
                              ),
                          ],
                        ),
                      ],
                      Container(
                        margin: const EdgeInsets.only(top: 12),
                        padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
                        decoration: BoxDecoration(color: c.fill, borderRadius: BorderRadius.circular(14)),
                        child: Row(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          children: [
                            Padding(
                              padding: const EdgeInsets.only(top: 2),
                              child: Icon(CupertinoIcons.desktopcomputer, size: 15, color: c.text3),
                            ),
                            const SizedBox(width: 8),
                            Expanded(
                              child: Text(
                                l.mE2eOnComputer,
                                style: TextStyle(fontSize: 12.5, color: c.text2, height: 1.55),
                              ),
                            ),
                          ],
                        ),
                      ),
                      if (s.holders.isNotEmpty) ...[
                        CcSection(l.mE2eHolders),
                        CcCard(
                          children: [
                            for (final h in s.holders)
                              _Row(
                                lead: CcAvatar(name: h.name, size: 36),
                                title: h.userId == meId ? l.mE2eMe(h.name) : h.name,
                                sub: _holderLine(h, l),
                              ),
                          ],
                        ),
                      ],
                    ],
                  ),
          ),
        ],
      ),
    );
  }
}

class _Icon extends StatelessWidget {
  const _Icon(this.icon);
  final IconData icon;

  @override
  Widget build(BuildContext context) {
    final c = context.cc;
    return Container(
      width: 36,
      height: 36,
      decoration: BoxDecoration(color: c.fill, borderRadius: BorderRadius.circular(10)),
      child: Icon(icon, size: 17, color: c.text2),
    );
  }
}

class _Row extends StatelessWidget {
  const _Row({required this.lead, required this.title, required this.sub, this.tag});
  final Widget lead;
  final String title;
  final String sub;
  final Widget? tag;

  @override
  Widget build(BuildContext context) {
    final c = context.cc;
    return ConstrainedBox(
      constraints: const BoxConstraints(minHeight: CcSize.mTouch + 12),
      child: Padding(
        padding: const EdgeInsets.symmetric(vertical: 8),
        child: Row(
          children: [
            lead,
            const SizedBox(width: 12),
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(
                    title,
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: TextStyle(fontSize: 14, fontWeight: FontWeight.w600, color: c.text),
                  ),
                  const SizedBox(height: 2),
                  Text(sub, style: TextStyle(fontSize: 12, color: c.text3)),
                ],
              ),
            ),
            if (tag != null) ...[const SizedBox(width: 8), tag!],
          ],
        ),
      ),
    );
  }
}
