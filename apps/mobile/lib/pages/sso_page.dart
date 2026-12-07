// 用单点登录 (定稿图 `移动端-单点登录` screens 1, 2, 4; M3p): the work address, then the company's sign-in in
// the system browser's sheet, then into the app, or why it did not finish. The flow is in core/sso.dart.
import 'package:cupertino_ui/cupertino_ui.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_svg/flutter_svg.dart';

import '../core/session.dart';
import '../core/sso.dart';
import '../core/theme.dart';
import '../l10n/app_localizations.dart';
import '../ui/widgets.dart';

/// What the server's `sso.*` code means, in the user's language (the browser hands back only the code).
String ssoReason(L l, String code, String? email) => switch (code) {
  'sso.denied' => l.errorSsoDenied,
  'sso.provider_error' => l.errorSsoProviderError,
  'sso.provider_unreachable' => l.errorSsoProviderUnreachable,
  'sso.answer_invalid' => l.errorSsoAnswerInvalid,
  'sso.no_email' => l.errorSsoNoEmail,
  'sso.email_unverified' => l.errorSsoEmailUnverified,
  'sso.wrong_domain' => l.errorSsoWrongDomain(email ?? ''),
  'sso.account_disabled' => l.errorSsoAccountDisabled,
  'sso.not_member' => l.errorSsoNotMember,
  'sso.attempt_expired' => l.errorSsoAttemptExpired,
  'sso.not_enabled' => l.errorSsoNotEnabled,
  _ => l.errorSsoCodeInvalid,
};

class SsoPage extends ConsumerStatefulWidget {
  const SsoPage({super.key, this.email = ''});
  final String email;

  @override
  ConsumerState<SsoPage> createState() => _SsoPageState();
}

class _SsoPageState extends ConsumerState<SsoPage> {
  late final _email = TextEditingController(text: widget.email);
  SsoAttempt? _attempt;
  SsoFailed? _failed;

  /// the company has no single sign-on for this address's domain
  String? _off;
  String? _error;
  var _busy = false;

  @override
  void initState() {
    super.initState();
    _email.addListener(() {
      if (_off != null || _error != null) {
        setState(() {
          _off = null;
          _error = null;
        });
      } else {
        setState(() {});
      }
    });
  }

  @override
  void dispose() {
    _email.dispose();
    super.dispose();
  }

  Future<void> _go() async {
    final l = L.of(context);
    setState(() {
      _busy = true;
      _error = null;
      _off = null;
      _failed = null;
    });
    try {
      final a = await ref.read(ssoProvider).start(_email.text);
      if (!mounted) return;
      setState(() => _attempt = a);
      await _open(a);
    } on ApiFailure catch (f) {
      if (!mounted) return;
      setState(() {
        if (f.code == 'sso.not_enabled') {
          _off = _email.text.trim().split('@').last;
        } else {
          _error = f.offline ? l.mLoginServerDown : f.message;
        }
      });
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _open(SsoAttempt a) async {
    final r = await ref.read(ssoProvider).open(a);
    if (!mounted) return;
    switch (r) {
      case SsoDone():
        // signed in: the app below goes on to the workspace
        Navigator.of(context).popUntil((r) => r.isFirst);
      case SsoClosed():
        break; // 重新打开 or 取消 stay on screen
      case SsoFailed():
        setState(() {
          _attempt = null;
          _failed = r;
        });
    }
  }

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final failed = _failed;
    final attempt = _attempt;
    return CupertinoPageScaffold(
      backgroundColor: const Color(0x00000000),
      child: CcWallpaper(
        child: SafeArea(
          child: CcPhoneWidth(
            child: Padding(
              padding: const EdgeInsets.symmetric(horizontal: 22),
              child: failed != null
                  ? _failedView(l, failed)
                  : attempt != null
                  ? _waitView(l, attempt)
                  : _emailView(l),
            ),
          ),
        ),
      ),
    );
  }

  Widget _emailView(L l) {
    final c = context.cc;
    final off = _off;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Expanded(
          child: SingleChildScrollView(
            physics: const BouncingScrollPhysics(),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                const SizedBox(height: 46),
                _Head(title: l.authSsoEntry, sub: l.authSsoSub),
                const SizedBox(height: 30),
                Text(
                  l.authSsoEmail,
                  style: TextStyle(fontSize: 14, fontWeight: FontWeight.w600, color: c.text2),
                ),
                const SizedBox(height: 8),
                CcInput(
                  controller: _email,
                  icon: CupertinoIcons.mail,
                  placeholder: l.authEmailPlaceholder,
                  keyboardType: TextInputType.emailAddress,
                  autofillHints: const [AutofillHints.email],
                  error: off != null,
                  onSubmitted: (_) => _email.text.contains('@') ? _go() : null,
                ),
                if (off != null || _error != null) ...[
                  const SizedBox(height: 8),
                  Row(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Padding(
                        padding: const EdgeInsets.only(top: 2),
                        child: Icon(CupertinoIcons.exclamationmark_triangle, size: 15, color: c.inkRed),
                      ),
                      const SizedBox(width: 6),
                      Expanded(
                        child: off != null
                            ? _withValue(
                                l.authSsoOff('\u0001'),
                                off,
                                TextStyle(fontSize: 14, fontWeight: FontWeight.w600, color: c.inkRed, height: 1.5),
                              )
                            : Text(
                                _error!,
                                style: TextStyle(fontSize: 14, fontWeight: FontWeight.w600, color: c.inkRed),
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
        if (off != null) ...[
          CcPrimaryButton(label: l.authSsoUsePassword, onPressed: () => Navigator.of(context).pop()),
          _TextButton(label: l.authSsoOtherEmail, onTap: _email.clear),
        ] else ...[
          CcPrimaryButton(label: l.authSsoGoMobile, busy: _busy, onPressed: _email.text.contains('@') ? _go : null),
          _TextButton(label: l.authSsoBack, link: true, onTap: () => Navigator.of(context).pop()),
        ],
        const SizedBox(height: 16),
      ],
    );
  }

  Widget _waitView(L l, SsoAttempt a) {
    final c = context.cc;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        const SizedBox(height: 100),
        _Tile(tone: c.blue, ink: c.inkBlue, icon: CupertinoIcons.globe, title: l.mSsoWaitTitle, sub: l.mSsoWaitSub),
        const SizedBox(height: 26),
        Row(
          mainAxisAlignment: MainAxisAlignment.center,
          children: [
            const CupertinoActivityIndicator(radius: 8),
            const SizedBox(width: 8),
            Text(l.mSsoWaitSpin, style: TextStyle(fontSize: 14, color: c.text2)),
          ],
        ),
        const Spacer(),
        CcPrimaryButton(label: l.mSsoReopen, secondary: true, onPressed: () => _open(a)),
        _TextButton(label: l.authSsoCancel, onTap: () => setState(() => _attempt = null)),
        const SizedBox(height: 16),
      ],
    );
  }

  Widget _failedView(L l, SsoFailed f) {
    final c = context.cc;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        const SizedBox(height: 100),
        _Tile(
          tone: c.red,
          ink: c.inkRed,
          icon: CupertinoIcons.exclamationmark_triangle,
          title: l.authSsoFailed,
          sub: ssoReason(l, f.error, f.email),
        ),
        const SizedBox(height: 24),
        Container(
          padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 12),
          decoration: BoxDecoration(color: c.fill, borderRadius: BorderRadius.circular(14)),
          child: Row(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Padding(
                padding: const EdgeInsets.only(top: 2),
                child: Icon(CupertinoIcons.question_circle, size: 15, color: c.text3),
              ),
              const SizedBox(width: 8),
              Expanded(
                child: _withValue(
                  l.authSsoFailedCode('\u0001'),
                  f.error,
                  TextStyle(fontSize: 13, color: c.text2, height: 1.55),
                ),
              ),
            ],
          ),
        ),
        const Spacer(),
        CcPrimaryButton(label: l.authSsoRetry, busy: _busy, onPressed: _go),
        _TextButton(label: l.authBackLogin, onTap: () => Navigator.of(context).pop()),
        const SizedBox(height: 16),
      ],
    );
  }
}

/// A sentence with one value set off in the code font: `\u0001` in [text] is where it goes.
Widget _withValue(String text, String value, TextStyle style) {
  final parts = text.split('\u0001');
  return Text.rich(
    TextSpan(
      style: style,
      children: [
        TextSpan(text: parts.first),
        TextSpan(
          text: value,
          style: const TextStyle(fontFamily: 'Menlo'),
        ),
        if (parts.length > 1) TextSpan(text: parts[1]),
      ],
    ),
  );
}

/// `移动端-单点登录 1`: the logo over the title
class _Head extends StatelessWidget {
  const _Head({required this.title, required this.sub});
  final String title;
  final String sub;

  @override
  Widget build(BuildContext context) {
    final c = context.cc;
    return Column(
      children: [
        SvgPicture.asset('assets/app-logo.svg', width: 88, height: 88),
        const SizedBox(height: 4),
        Text(
          title,
          style: TextStyle(fontSize: 21, fontWeight: FontWeight.w800, color: c.text),
        ),
        const SizedBox(height: 6),
        Padding(
          padding: const EdgeInsets.symmetric(horizontal: 8),
          child: Text(
            sub,
            textAlign: TextAlign.center,
            style: TextStyle(fontSize: 14, color: c.text2, height: 1.55),
          ),
        ),
      ],
    );
  }
}

/// `移动端-单点登录 2, 4`: the round colour tile over the title
class _Tile extends StatelessWidget {
  const _Tile({required this.tone, required this.ink, required this.icon, required this.title, required this.sub});
  final Color tone;
  final Color ink;
  final IconData icon;
  final String title;
  final String sub;

  @override
  Widget build(BuildContext context) {
    final c = context.cc;
    return Column(
      children: [
        Container(
          width: 64,
          height: 64,
          decoration: BoxDecoration(color: tint(tone, .14), shape: BoxShape.circle),
          child: Icon(icon, size: 30, color: ink),
        ),
        const SizedBox(height: 16),
        Text(
          title,
          style: TextStyle(fontSize: 21, fontWeight: FontWeight.w800, color: c.text),
        ),
        const SizedBox(height: 8),
        Padding(
          padding: const EdgeInsets.symmetric(horizontal: 12),
          child: Text(
            sub,
            textAlign: TextAlign.center,
            style: TextStyle(fontSize: 14, color: c.text2, height: 1.6),
          ),
        ),
      ],
    );
  }
}

/// 取消 / 返回登录 under the big button, a 44pt hit area
class _TextButton extends StatelessWidget {
  const _TextButton({required this.label, required this.onTap, this.link = false});
  final String label;
  final VoidCallback onTap;
  final bool link;

  @override
  Widget build(BuildContext context) {
    final c = context.cc;
    return GestureDetector(
      behavior: HitTestBehavior.opaque,
      onTap: onTap,
      child: Container(
        height: 44,
        margin: const EdgeInsets.only(top: 4),
        alignment: Alignment.center,
        child: Text(
          label,
          style: TextStyle(
            fontSize: 13,
            fontWeight: link ? FontWeight.w600 : FontWeight.w400,
            color: link ? c.inkBlue : c.text2,
          ),
        ),
      ),
    );
  }
}
