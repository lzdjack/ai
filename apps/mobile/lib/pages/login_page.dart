// 登录 / 注册 (定稿图 `移动端-登录` screens 1–3): segments switch the two; a wrong password shows on the field.
// 忘记密码 opens 重置登录密码, and a copied invitation or reset link opens its page (pages/auth_extra_pages.dart).
// 用单点登录 opens pages/sso_page.dart; a password sign-in the company has closed turns the page to it
// (定稿图 `移动端-单点登录` 3).
// No sign-up without an invitation here (定稿图 `移动端-登录-仅邀请注册`): no segments, a note to ask an
// admin for an invitation link; read from the server, so allowing sign-up again brings them back.
import 'dart:async';

import 'package:cupertino_ui/cupertino_ui.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_svg/flutter_svg.dart';

import '../core/invite.dart';
import '../core/session.dart';
import '../core/theme.dart';
import '../gen/tokens.dart';
import '../l10n/app_localizations.dart';
import '../ui/widgets.dart';
import 'auth_extra_pages.dart';
import 'sso_page.dart';

enum _Mode { login, register }

class LoginPage extends ConsumerStatefulWidget {
  const LoginPage({super.key});

  @override
  ConsumerState<LoginPage> createState() => _LoginPageState();
}

class _LoginPageState extends ConsumerState<LoginPage> {
  var _mode = _Mode.login;
  final _email = TextEditingController();
  final _password = TextEditingController();
  final _code = TextEditingController();
  var _remember = true;
  var _busy = false;
  String? _error;

  /// the domain whose addresses sign in only with single sign-on (`auth.sso_required`)
  String? _required;

  /// seconds until a new code can be asked for
  var _wait = 0;
  Timer? _timer;
  late final AppLifecycleListener _life;

  @override
  void initState() {
    super.initState();
    // the code button needs an address first
    _email.addListener(() => setState(() {}));
    // a copied invitation or reset link: on start and each time the app comes back (定稿图 `移动端-剪贴板识别邀请`)
    _life = AppLifecycleListener(onResume: _look);
    WidgetsBinding.instance.addPostFrameCallback((_) => _look());
  }

  Future<void> _look() async {
    final found = await ref.read(signedOutFindProvider).look();
    if (found == null || !mounted || ModalRoute.of(context)?.isCurrent != true) return;
    final Widget page = switch (found) {
      FoundInvite(:final preview?) => InviteJoinPage(invitation: found.token, preview: preview, fromClipboard: true),
      FoundResetLink(:final preview?) => ResetLinkPage(token: found.token, preview: preview),
      _ => LinkDeadPage(label: found is FoundInvite ? invitationLabel(found.token) : null),
    };
    // a dead one is shown once
    if (page is LinkDeadPage) await ref.read(signedOutFindProvider).answered(found.token);
    if (mounted) await Navigator.of(context).push(CupertinoPageRoute<void>(builder: (_) => page));
  }

  @override
  void dispose() {
    _life.dispose();
    _timer?.cancel();
    _email.dispose();
    _password.dispose();
    _code.dispose();
    super.dispose();
  }

  /// The server's own words, already in the user's language (ApiError.message).
  String _message(L l, ApiFailure f) {
    if (f.offline) return l.mLoginServerDown;
    return f.message.isNotEmpty ? f.message : l.authLoginFailed;
  }

  /// signing in: chosen, or sign-up is closed here
  bool get _login => _mode == _Mode.login || registerClosed(ref.read(bootstrapProvider).value);

  bool get _ready =>
      _email.text.contains('@') && _password.text.isNotEmpty && (_login || _code.text.trim().length >= 6);

  Future<void> _submit() async {
    final l = L.of(context);
    setState(() {
      _busy = true;
      _error = null;
      _required = null;
    });
    try {
      if (_login) {
        await ref.read(authProvider.notifier).login(_email.text, _password.text, remember: _remember);
      } else {
        await ref.read(authProvider.notifier).register(_email.text, _code.text, _password.text);
      }
    } on ApiFailure catch (f) {
      final d = f.data;
      final domain = f.code == 'auth.sso_required' && d is Map ? d['domain'] : null;
      if (mounted) {
        setState(() {
          if (domain is String) {
            _required = domain;
          } else {
            _error = _message(l, f);
          }
        });
      }
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  void _sso() => Navigator.of(context).push(CupertinoPageRoute<void>(builder: (_) => SsoPage(email: _email.text)));

  Future<void> _sendCode() async {
    final l = L.of(context);
    setState(() => _error = null);
    try {
      await ref.read(authProvider.notifier).sendRegisterCode(_email.text);
      setState(() => _wait = 60);
      _timer = Timer.periodic(const Duration(seconds: 1), (t) {
        if (!mounted || _wait <= 1) t.cancel();
        if (mounted) setState(() => _wait = _wait > 0 ? _wait - 1 : 0);
      });
    } on ApiFailure catch (f) {
      if (mounted) setState(() => _error = _message(l, f));
    }
  }

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    final closed = registerClosed(ref.watch(bootstrapProvider).value);
    final login = _mode == _Mode.login || closed;
    final label = TextStyle(fontSize: 14, fontWeight: FontWeight.w600, color: c.text2);

    return CupertinoPageScaffold(
      backgroundColor: const Color(0x00000000),
      child: CcWallpaper(
        child: SafeArea(
          child: CcPhoneWidth(
            child: Padding(
              padding: const EdgeInsets.symmetric(horizontal: 28),
              child: Column(
                children: [
                  Expanded(
                    child: SingleChildScrollView(
                      physics: const BouncingScrollPhysics(),
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.stretch,
                        children: [
                          const SizedBox(height: 44),
                          Center(child: SvgPicture.asset('assets/app-logo.svg', width: 112, height: 112)),
                          const SizedBox(height: 10),
                          Center(
                            child: Text(
                              l.appName,
                              style: TextStyle(
                                fontSize: 30,
                                fontWeight: FontWeight.w700,
                                color: c.text,
                                letterSpacing: 4,
                              ),
                            ),
                          ),
                          const SizedBox(height: 6),
                          Center(
                            child: CcBrandText(
                              l.appNameLatin.toUpperCase(),
                              style: const TextStyle(fontSize: 13, fontWeight: FontWeight.w500, letterSpacing: 4.5),
                            ),
                          ),
                          const SizedBox(height: 30),
                          if (!closed) ...[
                            CcSegmented<_Mode>(
                              value: _mode,
                              onChanged: (m) => setState(() {
                                _mode = m;
                                _error = null;
                                _required = null;
                              }),
                              items: [
                                (
                                  _Mode.login,
                                  Row(
                                    mainAxisSize: MainAxisSize.min,
                                    children: [
                                      CcIconChip(icon: CupertinoIcons.arrow_right_square, colors: [c.blue, c.btnPriBg]),
                                      const SizedBox(width: 6),
                                      Text(l.authLogin),
                                    ],
                                  ),
                                ),
                                (
                                  _Mode.register,
                                  Row(
                                    mainAxisSize: MainAxisSize.min,
                                    children: [
                                      CcIconChip(icon: CupertinoIcons.sparkles, colors: [c.purple, c.indigo]),
                                      const SizedBox(width: 6),
                                      Text(l.authRegister),
                                    ],
                                  ),
                                ),
                              ],
                            ),
                            const SizedBox(height: 22),
                          ] else
                            const SizedBox(height: 4),
                          Text(l.authEmail, style: label),
                          const SizedBox(height: 8),
                          CcInput(
                            controller: _email,
                            icon: CupertinoIcons.mail,
                            placeholder: l.authEmailPlaceholder,
                            keyboardType: TextInputType.emailAddress,
                            autofillHints: const [AutofillHints.email],
                          ),
                          if (!login) ...[
                            const SizedBox(height: 18),
                            Text(l.authCode, style: label),
                            const SizedBox(height: 8),
                            CcInput(
                              key: const ValueKey('code'),
                              controller: _code,
                              icon: CupertinoIcons.checkmark_shield,
                              placeholder: l.mLoginCodePlaceholder,
                              keyboardType: TextInputType.number,
                              mono: true,
                              trailing: _CodeButton(
                                label: _wait > 0 ? l.authCodeResendIn(_wait) : l.authCodeSend,
                                onPressed: _wait > 0 || !_email.text.contains('@') ? null : _sendCode,
                              ),
                            ),
                          ],
                          const SizedBox(height: 18),
                          Text(login ? l.authPassword : l.authSetPassword, style: label),
                          const SizedBox(height: 8),
                          // keyed: switching 登录 | 注册 keeps focus and the eye with their own field
                          CcInput(
                            key: const ValueKey('password'),
                            controller: _password,
                            icon: CupertinoIcons.lock,
                            placeholder: login ? null : l.authSetPasswordPlaceholder,
                            obscure: true,
                            error: _error != null && login,
                            autofillHints: [login ? AutofillHints.password : AutofillHints.newPassword],
                            onSubmitted: (_) => _ready ? _submit() : null,
                          ),
                          if (_required != null && login) ...[
                            const SizedBox(height: 14),
                            Container(
                              padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 12),
                              decoration: BoxDecoration(
                                color: Color.alphaBlend(tint(c.orange, .09), c.glass2),
                                borderRadius: BorderRadius.circular(14),
                                border: Border.all(color: tint(c.orange, .28)),
                              ),
                              child: Row(
                                crossAxisAlignment: CrossAxisAlignment.start,
                                children: [
                                  Padding(
                                    padding: const EdgeInsets.only(top: 2),
                                    child: CcKeyIcon(size: 15, color: c.inkOrange),
                                  ),
                                  const SizedBox(width: 8),
                                  Expanded(child: _requiredText(l, c, _required!)),
                                ],
                              ),
                            ),
                          ],
                          if (_error != null) ...[
                            const SizedBox(height: 8),
                            Row(
                              children: [
                                Icon(CupertinoIcons.exclamationmark_triangle, size: 15, color: c.inkRed),
                                const SizedBox(width: 6),
                                Expanded(
                                  child: Text(
                                    _error!,
                                    style: TextStyle(fontSize: 14, fontWeight: FontWeight.w600, color: c.inkRed),
                                  ),
                                ),
                              ],
                            ),
                          ],
                          if (login) ...[
                            const SizedBox(height: 6),
                            Row(
                              children: [
                                CcCheckbox(
                                  value: _remember,
                                  onChanged: (v) => setState(() => _remember = v),
                                  label: l.authRemember,
                                ),
                                const Spacer(),
                                GestureDetector(
                                  behavior: HitTestBehavior.opaque,
                                  onTap: () => Navigator.of(context).push(
                                    CupertinoPageRoute<void>(builder: (_) => ResetPasswordPage(email: _email.text)),
                                  ),
                                  child: Padding(
                                    padding: const EdgeInsets.symmetric(vertical: 8),
                                    child: Text(l.authForgot, style: TextStyle(fontSize: 14, color: c.inkBlue)),
                                  ),
                                ),
                              ],
                            ),
                          ],
                        ],
                      ),
                    ),
                  ),
                  const SizedBox(height: 12),
                  if (closed && _required == null) ...[
                    Container(
                      padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 12),
                      decoration: BoxDecoration(color: c.fill, borderRadius: BorderRadius.circular(14)),
                      child: Row(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Padding(
                            padding: const EdgeInsets.only(top: 2),
                            child: Icon(CupertinoIcons.mail, size: 15, color: c.text3),
                          ),
                          const SizedBox(width: 8),
                          Expanded(
                            child: Text(
                              l.authLoginInviteOnly,
                              style: TextStyle(fontSize: 13, color: c.text2, height: 1.55),
                            ),
                          ),
                        ],
                      ),
                    ),
                    const SizedBox(height: 14),
                  ],
                  if (_required != null && login)
                    CcPrimaryButton(label: l.authSsoEntry, leading: const CcKeyIcon(), onPressed: _sso)
                  else ...[
                    ListenableBuilder(
                      listenable: Listenable.merge([_email, _password, _code]),
                      builder: (context, _) => CcPrimaryButton(
                        label: login ? l.authLogin : l.mLoginRegisterSubmit,
                        busy: _busy,
                        onPressed: _ready ? _submit : null,
                      ),
                    ),
                    if (login) ...[
                      const SizedBox(height: 10),
                      CcPrimaryButton(
                        label: l.authSsoEntry,
                        secondary: true,
                        leading: const CcKeyIcon(),
                        onPressed: _sso,
                      ),
                    ],
                  ],
                  if (!closed || _required != null) ...[
                    const SizedBox(height: 12),
                    Text(
                      _required != null && login
                          ? l.authSsoRequiredNote
                          : login
                          ? l.mLoginFooter
                          : l.mLoginRegisterFooter,
                      textAlign: TextAlign.center,
                      style: TextStyle(fontSize: 13, color: c.text3),
                    ),
                  ],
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

/// 「@company.com 的邮箱要用公司账号单点登录…」 with the domain in bold code font
Widget _requiredText(L l, CcColors c, String domain) {
  final parts = l.authSsoRequired('\u0001').split('\u0001');
  return Text.rich(
    TextSpan(
      style: TextStyle(fontSize: 13, color: c.text2, height: 1.55),
      children: [
        TextSpan(text: parts.first),
        TextSpan(
          text: '@$domain',
          style: TextStyle(fontFamily: 'Menlo', fontWeight: FontWeight.w700, color: c.text),
        ),
        if (parts.length > 1) TextSpan(text: parts[1]),
      ],
    ),
  );
}

/// 「获取验证码」 / 「58s 后重发」 inside the code field.
class _CodeButton extends StatelessWidget {
  const _CodeButton({required this.label, this.onPressed});
  final String label;
  final VoidCallback? onPressed;

  @override
  Widget build(BuildContext context) {
    final c = context.cc;
    return GestureDetector(
      onTap: onPressed,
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
          label,
          style: TextStyle(fontSize: 13, fontWeight: FontWeight.w600, color: onPressed == null ? c.text3 : c.inkBlue),
        ),
      ),
    );
  }
}
