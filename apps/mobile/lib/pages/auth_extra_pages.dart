// Signed out, beyond 登录 / 注册 (定稿图 `移动端-重设密码与邀请` and `移动端-剪贴板识别邀请` screen 2, 07 M3g):
// 重置登录密码 with a mailed code, 设密并加入 for a copied invitation, a new password from an admin's one-time
// reset link, and 链接已使用或已过期. PC: packages/workbench-ui/src/auth.tsx ResetCard, InviteJoinCard,
// InviteRegisterCard, ResetLinkScreen.
import 'dart:async';

import 'package:cupertino_ui/cupertino_ui.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../api/export.dart';
import '../core/invite.dart';
import '../core/market.dart';
import '../core/session.dart';
import '../core/theme.dart';
import '../l10n/app_localizations.dart';
import '../ui/page_parts.dart';
import '../ui/widgets.dart';

/// packages/core-protocol/src/api-accounts.ts isStrongPassword
bool strongPassword(String p) => p.length >= 8 && RegExp('[A-Za-z]').hasMatch(p) && RegExp('[0-9]').hasMatch(p);

String _message(L l, Object e) {
  final f = e is ApiFailure ? e : ApiFailure.from(e);
  if (f.offline) return l.mLoginServerDown;
  return f.message.isNotEmpty ? f.message : l.authLoginFailed;
}

/// The frame of these pages: the way back to 登录 at the top, a tag, the title and what it is for.
class _AuthFrame extends StatelessWidget {
  const _AuthFrame({
    required this.back,
    required this.tag,
    required this.title,
    required this.sub,
    required this.fields,
    required this.bottom,
    this.head,
  });
  final String back;
  final String tag;
  final String title;
  final String sub;
  final Widget? head;
  final List<Widget> fields;
  final List<Widget> bottom;

  @override
  Widget build(BuildContext context) {
    final c = context.cc;
    return CupertinoPageScaffold(
      backgroundColor: const Color(0x00000000),
      child: CcWallpaper(
        child: SafeArea(
          child: CcPhoneWidth(
            child: Padding(
              padding: const EdgeInsets.symmetric(horizontal: 24),
              child: Column(
                children: [
                  Row(
                    children: [
                      GestureDetector(
                        behavior: HitTestBehavior.opaque,
                        onTap: () => Navigator.of(context).pop(),
                        child: Padding(
                          padding: const EdgeInsets.symmetric(vertical: 10),
                          child: Row(
                            children: [
                              Icon(CupertinoIcons.chevron_left, size: 20, color: c.inkBlue),
                              Text(back, style: TextStyle(fontSize: 16, color: c.inkBlue)),
                            ],
                          ),
                        ),
                      ),
                      const Spacer(),
                      CcTag(tag, tone: CcTagTone.blue),
                    ],
                  ),
                  Expanded(
                    child: SingleChildScrollView(
                      physics: const BouncingScrollPhysics(),
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.stretch,
                        children: [
                          const SizedBox(height: 18),
                          Text(
                            title,
                            style: TextStyle(fontSize: 26, fontWeight: FontWeight.w800, color: c.text),
                          ),
                          const SizedBox(height: 6),
                          Text(sub, style: TextStyle(fontSize: 14, color: c.text2, height: 1.5)),
                          if (head != null) ...[const SizedBox(height: 16), head!],
                          const SizedBox(height: 8),
                          ...fields,
                        ],
                      ),
                    ),
                  ),
                  const SizedBox(height: 12),
                  ...bottom,
                  const SizedBox(height: 16),
                ],
              ),
            ),
          ),
        ),
      ),
    );
  }
}

class _Label extends StatelessWidget {
  const _Label(this.text, {this.trailing});
  final String text;
  final Widget? trailing;

  @override
  Widget build(BuildContext context) => Padding(
    padding: const EdgeInsets.only(top: 14, bottom: 8),
    child: Row(
      children: [
        Text(
          text,
          style: TextStyle(fontSize: 14, fontWeight: FontWeight.w600, color: context.cc.text2),
        ),
        if (trailing != null) ...[const SizedBox(width: 8), trailing!],
      ],
    ),
  );
}

/// 8 位以上字母与数字，两次一致: the rule, then whether it is met once both are typed.
class _PasswordRule extends StatelessWidget {
  const _PasswordRule({required this.password, required this.confirm, required this.tried});
  final String password;
  final String confirm;
  final bool tried;

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    final bad = !strongPassword(password)
        ? l.authResetWeak
        : password != confirm
        ? l.authResetDiffers
        : null;
    final show = tried || (password.isNotEmpty && confirm.isNotEmpty);
    final text = !show ? l.authResetRule : bad ?? l.authResetOk;
    final color = !show
        ? c.text3
        : bad == null
        ? c.inkGreen
        : c.inkRed;
    return Padding(
      padding: const EdgeInsets.only(top: 8),
      child: Text(text, style: TextStyle(fontSize: 13, color: color)),
    );
  }
}

/// 「获取验证码」 / 「58s」 inside the code field (as on 注册).
class _Code extends StatefulWidget {
  const _Code({required this.controller, required this.email, required this.send});
  final TextEditingController controller;
  final TextEditingController email;
  final Future<void> Function() send;

  @override
  State<_Code> createState() => _CodeState();
}

class _CodeState extends State<_Code> {
  var _wait = 0;
  Timer? _timer;

  @override
  void dispose() {
    _timer?.cancel();
    super.dispose();
  }

  Future<void> _send() async {
    await widget.send();
    setState(() => _wait = 60);
    _timer = Timer.periodic(const Duration(seconds: 1), (t) {
      if (!mounted || _wait <= 1) t.cancel();
      if (mounted) setState(() => _wait = _wait > 0 ? _wait - 1 : 0);
    });
  }

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    final can = _wait == 0 && widget.email.text.contains('@');
    return CcInput(
      controller: widget.controller,
      icon: CupertinoIcons.checkmark_shield,
      placeholder: l.mLoginCodePlaceholder,
      keyboardType: TextInputType.number,
      mono: true,
      trailing: GestureDetector(
        onTap: can ? _send : null,
        child: Container(
          height: 30,
          padding: const EdgeInsets.symmetric(horizontal: 10),
          alignment: Alignment.center,
          decoration: BoxDecoration(
            color: c.glass2,
            borderRadius: BorderRadius.circular(8),
            border: Border.all(color: c.borderCtl),
          ),
          child: Text(
            _wait > 0 ? l.authCodeResendIn(_wait) : l.authCodeSend,
            style: TextStyle(fontSize: 13, fontWeight: FontWeight.w600, color: can ? c.inkBlue : c.text3),
          ),
        ),
      ),
    );
  }
}

/// 重置登录密码: the mailed code, a new password twice; signed in after (other sessions end).
class ResetPasswordPage extends ConsumerStatefulWidget {
  const ResetPasswordPage({super.key, this.email = ''});
  final String email;

  @override
  ConsumerState<ResetPasswordPage> createState() => _ResetPasswordPageState();
}

class _ResetPasswordPageState extends ConsumerState<ResetPasswordPage> {
  late final _email = TextEditingController(text: widget.email);
  final _code = TextEditingController();
  final _password = TextEditingController();
  final _confirm = TextEditingController();
  var _busy = false;
  var _tried = false;
  String? _error;

  @override
  void dispose() {
    for (final x in [_email, _code, _password, _confirm]) {
      x.dispose();
    }
    super.dispose();
  }

  Future<void> _send() async {
    setState(() => _error = null);
    try {
      await ref.read(authProvider.notifier).sendResetCode(_email.text);
    } on Object catch (e) {
      if (mounted) setState(() => _error = _message(L.of(context), e));
      rethrow;
    }
  }

  Future<void> _submit() async {
    setState(() => _tried = true);
    if (!strongPassword(_password.text) || _password.text != _confirm.text) return;
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      await ref.read(authProvider.notifier).resetPassword(_email.text, _code.text, _password.text);
      if (mounted) Navigator.of(context).popUntil((r) => r.isFirst);
    } on Object catch (e) {
      if (mounted) setState(() => _error = _message(L.of(context), e));
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    final mailOff = ref.watch(bootstrapProvider).value?.smtpEnabled == false;
    return ListenableBuilder(
      listenable: Listenable.merge([_email, _code, _password, _confirm]),
      builder: (context, _) => _AuthFrame(
        back: l.authLogin,
        tag: l.authResetTag,
        title: l.authResetTitle,
        sub: l.authResetSub,
        fields: mailOff
            ? [CcErrorText(l.mAuthMailOff)]
            : [
                _Label(l.authResetEmail),
                CcInput(
                  controller: _email,
                  icon: CupertinoIcons.mail,
                  placeholder: l.authEmailPlaceholder,
                  keyboardType: TextInputType.emailAddress,
                  autofillHints: const [AutofillHints.email],
                ),
                _Label(l.authCode),
                _Code(controller: _code, email: _email, send: _send),
                _Label(l.authResetPassword),
                CcInput(
                  controller: _password,
                  icon: CupertinoIcons.lock,
                  obscure: true,
                  autofillHints: const [AutofillHints.newPassword],
                ),
                _Label(l.authResetConfirm),
                CcInput(controller: _confirm, icon: CupertinoIcons.lock, obscure: true),
                _PasswordRule(password: _password.text, confirm: _confirm.text, tried: _tried),
                if (_error != null) ...[const SizedBox(height: 6), CcErrorText(_error!)],
              ],
        bottom: [
          if (!mailOff)
            CcPrimaryButton(
              label: l.authResetSubmit,
              busy: _busy,
              onPressed: _email.text.contains('@') && _code.text.trim().length >= 6 && _password.text.isNotEmpty
                  ? _submit
                  : null,
            ),
          const SizedBox(height: 10),
          Text(
            mailOff ? l.authLinkDeadB : l.mAuthResetAdmin,
            textAlign: TextAlign.center,
            style: TextStyle(fontSize: 13, color: c.text3),
          ),
        ],
      ),
    );
  }
}

/// 设密并加入: signed out, with a copied invitation. The invited address is filled in and locked; with mail
/// on the server, a code proves the address first (InviteRegisterCard), without it the link is the proof.
class InviteJoinPage extends ConsumerStatefulWidget {
  const InviteJoinPage({super.key, required this.invitation, required this.preview, required this.fromClipboard});
  final String invitation;
  final InvitationPreview preview;
  final bool fromClipboard;

  @override
  ConsumerState<InviteJoinPage> createState() => _InviteJoinPageState();
}

class _InviteJoinPageState extends ConsumerState<InviteJoinPage> {
  late final _email = TextEditingController(text: widget.preview.invitedEmail ?? '');
  final _code = TextEditingController();
  final _password = TextEditingController();
  final _confirm = TextEditingController();
  var _busy = false;
  var _tried = false;
  String? _error;

  @override
  void dispose() {
    for (final x in [_email, _code, _password, _confirm]) {
      x.dispose();
    }
    super.dispose();
  }

  Future<void> _submit(bool mail) async {
    setState(() => _tried = true);
    if (!strongPassword(_password.text) || _password.text != _confirm.text) return;
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      await ref
          .read(authProvider.notifier)
          .registerInto(_email.text, mail ? _code.text : '', _password.text, widget.invitation);
      await ref.read(signedOutFindProvider).answered(widget.invitation);
      ref.read(joinedProvider.notifier).set(widget.preview.workspaceName);
      if (mounted) Navigator.of(context).popUntil((r) => r.isFirst);
    } on Object catch (e) {
      if (mounted) setState(() => _error = _message(L.of(context), e));
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    final p = widget.preview;
    final mail = ref.watch(bootstrapProvider).value?.smtpEnabled ?? true;
    final bound = p.invitedEmail != null;
    // read inside the builder: the fields change without a setState
    bool ready() => _email.text.contains('@') && _password.text.isNotEmpty && (!mail || _code.text.trim().length >= 6);
    return ListenableBuilder(
      listenable: Listenable.merge([_email, _code, _password, _confirm]),
      builder: (context, _) => _AuthFrame(
        back: l.mAuthToLogin,
        tag: widget.fromClipboard ? l.mInvTag : l.authJoinTag(hoursLeft(p.expiresAt)),
        title: l.authJoinTitle,
        sub: widget.fromClipboard ? l.mAuthFromClip : invitationLabel(widget.invitation),
        head: CcGlass(
          raised: true,
          padding: const EdgeInsets.all(14),
          child: Row(
            children: [
              CcAvatar(name: p.inviterName, size: 44),
              const SizedBox(width: 12),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      l.mAuthInvited(p.inviterName, p.workspaceName),
                      style: TextStyle(fontSize: 15, fontWeight: FontWeight.w700, color: c.text),
                    ),
                    const SizedBox(height: 3),
                    Text(
                      [?p.orgUnitName, roleLabel(p.roleKey, p.roleName, l)].join(' · '),
                      style: TextStyle(fontSize: 13, color: c.text2),
                    ),
                  ],
                ),
              ),
            ],
          ),
        ),
        fields: [
          _Label(l.authJoinEmail, trailing: bound ? CcTag(l.authJoinAssigned, tone: CcTagTone.green) : null),
          CcInput(
            controller: _email,
            icon: CupertinoIcons.mail,
            placeholder: l.authEmailPlaceholder,
            keyboardType: TextInputType.emailAddress,
            enabled: !bound,
          ),
          if (mail) ...[
            _Label(l.authCode),
            _Code(
              controller: _code,
              email: _email,
              send: () async {
                setState(() => _error = null);
                try {
                  await ref.read(authProvider.notifier).sendRegisterCode(_email.text);
                } on Object catch (e) {
                  if (mounted) setState(() => _error = _message(l, e));
                  rethrow;
                }
              },
            ),
          ],
          _Label(l.authJoinPassword),
          CcInput(
            controller: _password,
            icon: CupertinoIcons.lock,
            obscure: true,
            autofillHints: const [AutofillHints.newPassword],
          ),
          _Label(l.mAuthConfirm),
          CcInput(controller: _confirm, icon: CupertinoIcons.lock, obscure: true),
          _PasswordRule(password: _password.text, confirm: _confirm.text, tried: _tried),
          if (_error != null) ...[const SizedBox(height: 6), CcErrorText(_error!)],
        ],
        bottom: [
          CcPrimaryButton(
            label: l.mAuthJoinGo(p.orgUnitName ?? p.workspaceName),
            busy: _busy,
            onPressed: ready() ? () => _submit(mail) : null,
          ),
          const SizedBox(height: 10),
          GestureDetector(
            behavior: HitTestBehavior.opaque,
            onTap: () => Navigator.of(context).pop(),
            child: Text.rich(
              TextSpan(
                children: [
                  TextSpan(
                    text: l.mAuthHaveAccount,
                    style: TextStyle(color: c.text3),
                  ),
                  TextSpan(
                    text: l.mAuthLoginThen,
                    style: TextStyle(color: c.inkBlue, fontWeight: FontWeight.w600),
                  ),
                ],
              ),
              textAlign: TextAlign.center,
              style: const TextStyle(fontSize: 13),
            ),
          ),
        ],
      ),
    );
  }
}

/// A new password from an admin's one-time reset link (ResetLinkScreen).
class ResetLinkPage extends ConsumerStatefulWidget {
  const ResetLinkPage({super.key, required this.token, required this.preview});
  final String token;
  final ResetLinkPreview preview;

  @override
  ConsumerState<ResetLinkPage> createState() => _ResetLinkPageState();
}

class _ResetLinkPageState extends ConsumerState<ResetLinkPage> {
  final _password = TextEditingController();
  final _confirm = TextEditingController();
  var _busy = false;
  var _tried = false;
  String? _error;

  @override
  void dispose() {
    _password.dispose();
    _confirm.dispose();
    super.dispose();
  }

  Future<void> _submit() async {
    setState(() => _tried = true);
    if (!strongPassword(_password.text) || _password.text != _confirm.text) return;
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      await ref.read(authProvider.notifier).setPasswordByLink(widget.token, _password.text);
      await ref.read(signedOutFindProvider).answered(widget.token);
      if (mounted) Navigator.of(context).popUntil((r) => r.isFirst);
    } on Object catch (e) {
      final f = ApiFailure.from(e);
      if (!mounted) return;
      if (f.code == 'auth.reset_link_invalid') {
        await ref.read(signedOutFindProvider).answered(widget.token);
        if (mounted) {
          await Navigator.of(context).pushReplacement(CupertinoPageRoute<void>(builder: (_) => const LinkDeadPage()));
        }
        return;
      }
      setState(() => _error = _message(L.of(context), f));
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final min = DateTime.parse(widget.preview.expiresAt).difference(DateTime.now()).inMinutes.clamp(1, 1 << 20);
    return ListenableBuilder(
      listenable: Listenable.merge([_password, _confirm]),
      builder: (context, _) => _AuthFrame(
        back: l.authLogin,
        tag: l.authResetTag,
        title: l.authLinkTitle,
        sub: '${l.authLinkAccount}${widget.preview.email}${l.authLinkLeft(min)}',
        fields: [
          _Label(l.authResetPassword),
          CcInput(
            controller: _password,
            icon: CupertinoIcons.lock,
            obscure: true,
            autofillHints: const [AutofillHints.newPassword],
          ),
          _Label(l.authResetConfirm),
          CcInput(controller: _confirm, icon: CupertinoIcons.lock, obscure: true),
          _PasswordRule(password: _password.text, confirm: _confirm.text, tried: _tried),
          if (_error != null) ...[const SizedBox(height: 6), CcErrorText(_error!)],
        ],
        bottom: [
          CcPrimaryButton(label: l.authLinkSubmit, busy: _busy, onPressed: _password.text.isNotEmpty ? _submit : null),
        ],
      ),
    );
  }
}

/// 链接已使用或已过期: what to do next.
class LinkDeadPage extends StatefulWidget {
  const LinkDeadPage({super.key, this.label});

  /// the link or code as it was copied
  final String? label;

  @override
  State<LinkDeadPage> createState() => _LinkDeadPageState();
}

class _LinkDeadPageState extends State<LinkDeadPage> {
  /// 联系工作空间管理员: signed out, a dead link does not say who the admin is, so the message to send is copied
  var _copied = false;

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    final label = widget.label;
    return _AuthFrame(
      back: l.authLogin,
      tag: l.mAuthDeadTag,
      title: l.mAuthDeadTitle,
      sub: l.mAuthDeadSub,
      fields: [
        if (label != null) ...[
          const SizedBox(height: 12),
          Container(
            padding: const EdgeInsets.all(12),
            decoration: BoxDecoration(color: c.fill, borderRadius: BorderRadius.circular(10)),
            child: Text(
              label,
              style: TextStyle(fontSize: 14, color: c.text3, decoration: TextDecoration.lineThrough),
            ),
          ),
        ],
        const SizedBox(height: 16),
        CcCard(
          children: [
            Padding(
              padding: const EdgeInsets.symmetric(vertical: 12),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(
                    l.mAuthDeadNext,
                    style: TextStyle(fontSize: 14, fontWeight: FontWeight.w700, color: c.text),
                  ),
                  const SizedBox(height: 6),
                  for (final t in [l.mAuthDead1, l.mAuthDead2])
                    Padding(
                      padding: const EdgeInsets.only(top: 4),
                      child: Text(t, style: TextStyle(fontSize: 13, color: c.text2, height: 1.55)),
                    ),
                ],
              ),
            ),
          ],
        ),
      ],
      bottom: [
        CcPrimaryButton(label: l.mAuthDeadBack, onPressed: () => Navigator.of(context).pop()),
        const SizedBox(height: 10),
        CcPrimaryButton(
          secondary: true,
          icon: _copied ? CupertinoIcons.checkmark_alt : null,
          label: _copied ? l.mAuthDeadCopied : l.mAuthDeadAsk,
          onPressed: () async {
            await Clipboard.setData(ClipboardData(text: l.mAuthDeadMsg));
            if (mounted) setState(() => _copied = true);
          },
        ),
      ],
    );
  }
}
