// 剪贴板识别邀请 (定稿图 `移动端-剪贴板识别邀请` screen 1, 07 M3g): the sheet over the home page when a copied
// invitation is found, or one is typed in 账号与空间. A dead invitation and one for another address show
// as the PC does (packages/workbench-ui/src/invite.tsx InviteDeadCard, InviteMismatchCard).
import 'dart:async';

import 'package:cupertino_ui/cupertino_ui.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../core/invite.dart';
import '../core/market.dart';
import '../core/session.dart';
import '../core/theme.dart';
import '../gen/tokens.dart';
import '../l10n/app_localizations.dart';
import '../ui/page_parts.dart';
import '../ui/widgets.dart';

/// Shows the invitation on screen until it is answered.
Future<void> showInvite(BuildContext context) =>
    showCupertinoModalPopup<void>(context: context, builder: (_) => const InviteSheet());

class InviteSheet extends ConsumerWidget {
  const InviteSheet({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    // answered (joined, ignored) or gone (signed out): the sheet closes
    ref.listen(inviteProvider, (_, o) {
      if (o == null && Navigator.of(context).canPop()) Navigator.of(context).pop();
    });
    final o = ref.watch(inviteProvider);
    if (o == null) return const SizedBox.shrink();
    final dismiss = ref.read(inviteProvider.notifier).dismiss;
    return CcSheet(
      children: switch (o.step) {
        InviteStep.card => _card(context, ref, o),
        InviteStep.dead => _dead(context, o, dismiss),
        InviteStep.mismatch => _mismatch(context, ref, o, dismiss),
      },
    );
  }

  List<Widget> _card(BuildContext context, WidgetRef ref, InviteOffer o) {
    final l = L.of(context);
    final c = context.cc;
    final p = o.preview!;
    final org = p.workspaceKind != 'personal';
    final n = ref.read(inviteProvider.notifier);
    final inherit = p.projectNames.join(l.obListSep);
    return [
      Row(
        children: [
          CcTag(o.fromClipboard ? l.mInvTag : l.mInvTypedTag, tone: CcTagTone.blue),
          const SizedBox(width: 8),
          Text(l.mInvHours(hoursLeft(p.expiresAt)), style: TextStyle(fontSize: 13, color: c.text3)),
          const Spacer(),
          GestureDetector(
            behavior: HitTestBehavior.opaque,
            onTap: n.dismiss,
            child: Padding(
              padding: const EdgeInsets.all(4),
              child: Text(l.mInvIgnore, style: TextStyle(fontSize: 15, color: c.text2)),
            ),
          ),
        ],
      ),
      const SizedBox(height: 12),
      Text(
        l.invCardTitle(p.workspaceName),
        style: TextStyle(fontSize: 21, fontWeight: FontWeight.w800, color: c.text, height: 1.3),
      ),
      const SizedBox(height: 6),
      Text(l.mInvBy(p.inviterName), style: TextStyle(fontSize: 14, color: c.text2, height: 1.5)),
      const SizedBox(height: 12),
      Container(
        padding: const EdgeInsets.all(12),
        decoration: BoxDecoration(color: c.fill, borderRadius: BorderRadius.circular(CcSize.rMd)),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text(
              o.fromClipboard ? l.invCardFromClipboard : l.mInvTypedFrom,
              style: TextStyle(fontSize: 12, color: c.text3),
            ),
            const SizedBox(height: 4),
            Text(
              invitationLabel(o.invitation),
              style: TextStyle(fontSize: 15, fontWeight: FontWeight.w700, color: c.inkBlue, fontFamily: 'Menlo'),
            ),
          ],
        ),
      ),
      const SizedBox(height: 10),
      CcCard(
        children: [
          Padding(
            padding: const EdgeInsets.symmetric(vertical: 12),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Row(
                  children: [
                    CcAvatar(name: p.workspaceName, size: 34),
                    const SizedBox(width: 10),
                    Expanded(
                      child: Text(
                        p.workspaceName,
                        style: TextStyle(fontSize: 16, fontWeight: FontWeight.w700, color: c.text),
                      ),
                    ),
                    CcTag(org ? l.invKindOrg : l.invKindPersonal, tone: org ? CcTagTone.blue : CcTagTone.neutral),
                  ],
                ),
                const SizedBox(height: 8),
                Text(
                  [
                    if (p.orgUnitName != null) '${l.invCardDept}：${p.orgUnitName}',
                    '${l.invCardRole}：${roleLabel(p.roleKey, p.roleName, l)}',
                  ].join(' · '),
                  style: TextStyle(fontSize: 13, color: c.text2),
                ),
                if (inherit.isNotEmpty) ...[
                  const SizedBox(height: 4),
                  Text('${l.invCardInherit}：$inherit', style: TextStyle(fontSize: 13, color: c.text2)),
                ],
              ],
            ),
          ),
        ],
      ),
      if (o.error != null) ...[
        const SizedBox(height: 8),
        CcErrorText(o.error!.isEmpty ? l.mLoginServerDown : o.error!),
      ],
      const SizedBox(height: 14),
      CcPrimaryButton(label: l.mInvJoin, busy: o.busy, onPressed: o.busy ? null : n.join),
      const SizedBox(height: 10),
      Center(
        child: GestureDetector(
          behavior: HitTestBehavior.opaque,
          onTap: n.dismiss,
          child: Padding(
            padding: const EdgeInsets.all(6),
            child: Text(l.invCardIgnore, style: TextStyle(fontSize: 14, color: c.inkBlue)),
          ),
        ),
      ),
      Center(
        child: Text(l.mInvKeep, style: TextStyle(fontSize: 12, color: c.text3)),
      ),
    ];
  }

  List<Widget> _dead(BuildContext context, InviteOffer o, Future<void> Function() dismiss) {
    final l = L.of(context);
    final c = context.cc;
    return [
      const SizedBox(height: 6),
      Center(child: Icon(CupertinoIcons.link, size: 34, color: c.inkOrange)),
      const SizedBox(height: 10),
      Center(
        child: Text(
          l.invDeadTitle,
          style: TextStyle(fontSize: 19, fontWeight: FontWeight.w700, color: c.text),
        ),
      ),
      const SizedBox(height: 8),
      Text(
        '${l.invDeadBodyA}${invitationLabel(o.invitation)}${l.invDeadBodyB}${l.invDeadBodyC}',
        textAlign: TextAlign.center,
        style: TextStyle(fontSize: 14, color: c.text2, height: 1.55),
      ),
      const SizedBox(height: 16),
      CcPrimaryButton(label: l.invDeadBack, onPressed: dismiss),
      const SizedBox(height: 8),
      Center(
        child: Text(l.invDeadAsk, style: TextStyle(fontSize: 12, color: c.text3)),
      ),
    ];
  }

  List<Widget> _mismatch(BuildContext context, WidgetRef ref, InviteOffer o, Future<void> Function() dismiss) {
    final l = L.of(context);
    final c = context.cc;
    final me = ref.read(authProvider).me?.email ?? '';
    final invited = o.preview?.invitedEmail ?? '';
    Widget line(String k, String v, {bool bad = false}) => Padding(
      padding: const EdgeInsets.symmetric(vertical: 10),
      child: Row(
        children: [
          Text(k, style: TextStyle(fontSize: 14, color: c.text2)),
          const SizedBox(width: 10),
          Expanded(
            child: Text(
              v,
              textAlign: TextAlign.end,
              overflow: TextOverflow.ellipsis,
              style: TextStyle(fontSize: 14, fontWeight: FontWeight.w600, color: c.text),
            ),
          ),
          if (bad) ...[const SizedBox(width: 6), CcTag(l.invMisNoMatch, tone: CcTagTone.orange)],
        ],
      ),
    );
    return [
      const SizedBox(height: 6),
      Text(
        l.invMisTitle,
        style: TextStyle(fontSize: 19, fontWeight: FontWeight.w700, color: c.text),
      ),
      const SizedBox(height: 10),
      CcCard(children: [line(l.invMisCurrent, me, bad: true), line(l.invMisInvited, invited)]),
      const SizedBox(height: 16),
      CcPrimaryButton(
        label: l.invMisSwitch(invited),
        onPressed: () async {
          // the invitation is answered here; it is opened again from the link after signing in
          await dismiss();
          await ref.read(authProvider.notifier).logout();
        },
      ),
      const SizedBox(height: 8),
      Center(
        child: GestureDetector(
          behavior: HitTestBehavior.opaque,
          onTap: dismiss,
          child: Padding(
            padding: const EdgeInsets.all(6),
            child: Text(l.invMisStay, style: TextStyle(fontSize: 14, color: c.inkBlue)),
          ),
        ),
      ),
    ];
  }
}

/// 「已加入 X」 (定稿图 `移动端-加入提示与账号补充` screen 1): over the page at the top for a few seconds, or until tapped.
class JoinedToast extends ConsumerStatefulWidget {
  const JoinedToast({super.key});

  @override
  ConsumerState<JoinedToast> createState() => _JoinedToastState();
}

class _JoinedToastState extends ConsumerState<JoinedToast> {
  Timer? _away;

  @override
  void dispose() {
    _away?.cancel();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    ref.listen(joinedProvider, (_, name) {
      _away?.cancel();
      if (name != null) _away = Timer(const Duration(seconds: 4), ref.read(joinedProvider.notifier).clear);
    });
    final name = ref.watch(joinedProvider);
    if (name == null) return const SizedBox.shrink();
    return SafeArea(
      child: Align(
        alignment: Alignment.topCenter,
        child: CcPhoneWidth(
          child: Padding(
            padding: const EdgeInsets.fromLTRB(14, 6, 14, 0),
            child: GestureDetector(
              onTap: ref.read(joinedProvider.notifier).clear,
              // above the navigator there is no page to give the text its style
              child: DefaultTextStyle(
                style: CupertinoTheme.of(context).textTheme.textStyle,
                child: Semantics(
                  liveRegion: true,
                  child: CcToast(
                    icon: CupertinoIcons.checkmark_circle_fill,
                    iconColor: context.cc.inkGreen,
                    text: L.of(context).mInvJoined(name),
                  ),
                ),
              ),
            ),
          ),
        ),
      ),
    );
  }
}
