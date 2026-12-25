// 账号与空间 (定稿图 `移动端-剪贴板识别邀请` screen 3, 07 M3g): who is signed in, the workspaces to switch
// between, 输入邀请口令 (a short code or link typed or pasted: its card opens, pages/invite_sheet.dart),
// 界面语言 (定稿图 `移动端-界面语言`) and 退出登录. PC: packages/workbench-ui/src/invite.tsx AccountMenu.
import 'package:cupertino_ui/cupertino_ui.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../api/export.dart';
import '../core/invite.dart';
import '../core/session.dart';
import '../core/theme.dart';
import '../gen/tokens.dart';
import '../l10n/app_localizations.dart';
import '../ui/page_parts.dart';
import '../ui/widgets.dart';
import 'invite_sheet.dart';
import 'persona_page.dart';

class AccountPage extends ConsumerWidget {
  const AccountPage({super.key});

  Future<void> _type(BuildContext context, WidgetRef ref) async {
    final l = L.of(context);
    final text = TextEditingController();
    var bad = false;
    final typed = await showCupertinoDialog<String>(
      context: context,
      barrierDismissible: true,
      builder: (ctx) => StatefulBuilder(
        builder: (ctx, set) => CupertinoAlertDialog(
          title: Text(l.invMenuType),
          content: Padding(
            padding: const EdgeInsets.only(top: 10),
            child: Column(
              children: [
                CupertinoTextField(
                  controller: text,
                  autofocus: true,
                  placeholder: l.invMenuTypePh,
                  style: const TextStyle(fontSize: 14),
                ),
                if (bad) ...[
                  const SizedBox(height: 6),
                  Text(l.invMenuTypeBad, style: TextStyle(fontSize: 12, color: ctx.cc.inkRed)),
                ],
              ],
            ),
          ),
          actions: [
            CupertinoDialogAction(onPressed: () => Navigator.of(ctx).pop(), child: Text(l.plActionCancel)),
            CupertinoDialogAction(
              isDefaultAction: true,
              onPressed: () {
                if (findInvitation(text.text.trim()) == null) return set(() => bad = true);
                Navigator.of(ctx).pop(text.text);
              },
              child: Text(l.invMenuTypeGo),
            ),
          ],
        ),
      ),
    );
    text.dispose();
    if (typed == null) return;
    await ref.read(inviteProvider.notifier).typed(typed);
    if (context.mounted && ref.read(inviteProvider) != null) await showInvite(context);
  }

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final l = L.of(context);
    final c = context.cc;
    final auth = ref.watch(authProvider);
    final me = auth.me;
    if (me == null) return const CcPushedPage(child: SizedBox.shrink());
    return CcPushedPage(
      child: Column(
        children: [
          CcNavBar(back: l.setTitle, title: l.invMenuAria),
          Expanded(
            child: ListView(
              padding: const EdgeInsets.fromLTRB(16, 4, 16, 40),
              children: [
                CcGlass(
                  raised: true,
                  padding: const EdgeInsets.all(14),
                  child: Row(
                    children: [
                      CcAvatar(name: me.displayName, size: 52),
                      const SizedBox(width: 12),
                      Expanded(
                        child: Column(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          children: [
                            Text(
                              me.displayName,
                              style: TextStyle(fontSize: 18, fontWeight: FontWeight.w700, color: c.text),
                            ),
                            const SizedBox(height: 2),
                            Text(
                              me.email,
                              overflow: TextOverflow.ellipsis,
                              style: TextStyle(fontSize: 13, color: c.text3),
                            ),
                          ],
                        ),
                      ),
                      CcTag(l.invMenuAccount),
                    ],
                  ),
                ),
                CcSection(l.invMenuWorkspaces, note: l.mAccSwitchNote(me.workspaces.length)),
                CcGroup(
                  rows: [for (final w in me.workspaces) _WorkspaceRow(w: w, on: w.id == auth.workspaceId)],
                ),
                const SizedBox(height: 14),
                CcGroup(
                  rows: [
                    CcIconRow(
                      icon: CupertinoIcons.qrcode,
                      color: c.purple,
                      label: l.invMenuType,
                      onTap: () => _type(context, ref),
                    ),
                    CcIconRow(
                      icon: CupertinoIcons.globe,
                      color: c.blue,
                      label: l.mAccLang,
                      value: _languageName(l, UpdatePreferencesRequestLocale.fromJson(me.locale)),
                      onTap: () =>
                          showCupertinoModalPopup<void>(context: context, builder: (_) => const _LanguageSheet()),
                    ),
                    CcIconRow(
                      icon: CupertinoIcons.sparkles,
                      color: c.indigo,
                      label: l.acPersona,
                      onTap: () =>
                          Navigator.of(context).push(CupertinoPageRoute<void>(builder: (_) => const PersonaPage())),
                    ),
                  ],
                ),
                const SizedBox(height: 14),
                CcGroup(
                  rows: [
                    GestureDetector(
                      behavior: HitTestBehavior.opaque,
                      onTap: () async {
                        Navigator.of(context).popUntil((r) => r.isFirst);
                        await ref.read(authProvider.notifier).logout();
                      },
                      child: Padding(
                        padding: const EdgeInsets.symmetric(vertical: 16),
                        child: Center(
                          child: Text(
                            l.invMenuLogout,
                            style: TextStyle(fontSize: 16, fontWeight: FontWeight.w600, color: c.inkRed),
                          ),
                        ),
                      ),
                    ),
                  ],
                ),
              ],
            ),
          ),
        ],
      ),
    );
  }
}

String _languageName(L l, UpdatePreferencesRequestLocale v) => switch (v) {
  UpdatePreferencesRequestLocale.zhCn => l.acLangZhCN,
  UpdatePreferencesRequestLocale.enUs => l.acLangEnUS,
  _ => l.acLangSystem,
};

/// 界面语言: a tap changes it and closes the sheet; when the server does not take it, why, and the sheet stays.
class _LanguageSheet extends ConsumerStatefulWidget {
  const _LanguageSheet();

  @override
  ConsumerState<_LanguageSheet> createState() => _LanguageSheetState();
}

class _LanguageSheetState extends ConsumerState<_LanguageSheet> {
  var _busy = false;
  String? _error;

  Future<void> _pick(UpdatePreferencesRequestLocale v) async {
    if (_busy) return;
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      await ref.read(authProvider.notifier).setLanguage(v);
      if (mounted) Navigator.of(context).pop();
    } on ApiFailure catch (e) {
      if (!mounted) return;
      setState(() {
        _busy = false;
        _error = e.offline ? L.of(context).mLoginServerDown : e.message;
      });
    }
  }

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    final now = UpdatePreferencesRequestLocale.fromJson(
      ref.watch(authProvider.select((a) => a.me?.locale)) ?? 'system',
    );
    return CcSheet(
      children: [
        Text(
          l.mAccLang,
          style: TextStyle(fontSize: 18, fontWeight: FontWeight.w700, color: c.text),
        ),
        const SizedBox(height: 3),
        Text(l.mAccLangNote, style: TextStyle(fontSize: 13, color: c.text3)),
        const SizedBox(height: 10),
        for (final v in UpdatePreferencesRequestLocale.$valuesDefined)
          Semantics(
            button: true,
            selected: v == now,
            child: GestureDetector(
              behavior: HitTestBehavior.opaque,
              onTap: () => _pick(v),
              child: Container(
                constraints: const BoxConstraints(minHeight: 52),
                decoration: BoxDecoration(
                  border: Border(top: BorderSide(color: c.hair)),
                ),
                child: Row(
                  children: [
                    Expanded(
                      child: Text(
                        _languageName(l, v),
                        style: TextStyle(
                          fontSize: 16,
                          fontWeight: v == now ? FontWeight.w600 : FontWeight.w400,
                          color: c.text,
                        ),
                      ),
                    ),
                    if (v == now) Icon(CupertinoIcons.checkmark_alt, size: 20, color: c.inkBlue),
                  ],
                ),
              ),
            ),
          ),
        if (_error != null) ...[
          const SizedBox(height: 8),
          Text(_error!, style: TextStyle(fontSize: 13, color: c.inkRed, height: 1.5)),
        ],
      ],
    );
  }
}

class _WorkspaceRow extends ConsumerWidget {
  const _WorkspaceRow({required this.w, required this.on});
  final WorkspaceSummary w;
  final bool on;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final l = L.of(context);
    final c = context.cc;
    final personal = w.kind == WorkspaceSummaryKind.personal;
    return GestureDetector(
      behavior: HitTestBehavior.opaque,
      onTap: on
          ? null
          : () {
              Navigator.of(context).popUntil((r) => r.isFirst);
              ref.read(authProvider.notifier).switchWorkspace(w.id);
            },
      child: Padding(
        padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 11),
        child: Row(
          children: [
            Container(
              width: 34,
              height: 34,
              alignment: Alignment.center,
              decoration: BoxDecoration(
                color: personal ? c.fill : c.blue,
                borderRadius: BorderRadius.circular(CcSize.rSm),
              ),
              child: personal
                  ? Icon(CupertinoIcons.person, size: 17, color: c.text2)
                  : Text(
                      w.name.characters.first,
                      style: const TextStyle(fontSize: 15, fontWeight: FontWeight.w700, color: Color(0xFFFFFFFF)),
                    ),
            ),
            const SizedBox(width: 11),
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(
                    w.name,
                    overflow: TextOverflow.ellipsis,
                    style: TextStyle(fontSize: 15, fontWeight: FontWeight.w600, color: c.text),
                  ),
                  Text(
                    [
                      personal ? l.invWsPersonal : l.invWsOrg,
                      if (w.unreadNotifications > 0) l.invWsUnread(w.unreadNotifications),
                    ].join(' · '),
                    style: TextStyle(fontSize: 12, color: c.text3),
                  ),
                ],
              ),
            ),
            if (on) Icon(CupertinoIcons.checkmark_alt, size: 20, color: c.inkBlue),
          ],
        ),
      ),
    );
  }
}
