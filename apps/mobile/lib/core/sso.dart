// 用单点登录 (docs/06 §10.1, M3p; 定稿图 `移动端-单点登录`): the company's sign-in opens in the system
// browser's sign-in sheet and ends at `cloudcraft://sso?code=…` (or `?error=…`); the code is traded with
// the PKCE verifier kept here, so a code seen by anything else is no use to it.
import 'dart:convert';
import 'dart:math';

import 'package:crypto/crypto.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_web_auth_2/flutter_web_auth_2.dart';

import '../api/export.dart';
import 'session.dart';

/// Opens [url] in the system browser's sign-in sheet: the address it ended at, or null when it was closed.
typedef SsoBrowser = Future<String?> Function(String url);

final ssoBrowserProvider = Provider<SsoBrowser>(
  (ref) => (url) async {
    try {
      return await FlutterWebAuth2.authenticate(url: url, callbackUrlScheme: 'cloudcraft');
    } on PlatformException catch (e) {
      if (e.code == 'CANCELED') return null;
      rethrow;
    }
  },
);

/// One sign-in under way: the page to open and the verifier that trades its code.
class SsoAttempt {
  SsoAttempt._(this.start, this._verifier);
  final SsoStart start;
  final String _verifier;
}

/// How opening the sign-in page ended.
sealed class SsoResult {
  const SsoResult();
}

/// Signed in: the session changed, the app goes on by itself.
class SsoDone extends SsoResult {
  const SsoDone();
}

/// The sheet was closed before the sign-in finished.
class SsoClosed extends SsoResult {
  const SsoClosed();
}

/// The company's sign-in did not finish: an `sso.*` code, and the address the identity provider answered
/// with where the reason names it.
class SsoFailed extends SsoResult {
  const SsoFailed(this.error, [this.email]);
  final String error;
  final String? email;
}

final ssoProvider = Provider<SsoFlow>(SsoFlow.new);

class SsoFlow {
  SsoFlow(this.ref);
  final Ref ref;

  static String _b64(List<int> b) => base64Url.encode(b).replaceAll('=', '');

  /// Finds the company's sign-in for [email]; throws [ApiFailure] (`sso.not_enabled` when there is none).
  Future<SsoAttempt> start(String email) async {
    final r = Random.secure();
    final verifier = _b64(List<int>.generate(32, (_) => r.nextInt(256)));
    final challenge = _b64(sha256.convert(utf8.encode(verifier)).bytes);
    final s = await ref.read(authProvider.notifier).ssoStart(email, challenge);
    return SsoAttempt._(s, verifier);
  }

  /// Opens the sign-in page; the code that comes back is traded here.
  Future<SsoResult> open(SsoAttempt a) async {
    final back = await ref.read(ssoBrowserProvider)(a.start.url);
    if (back == null) return const SsoClosed();
    final q = Uri.tryParse(back)?.queryParameters ?? const {};
    final code = q['code'];
    if (code == null) {
      final e = q['error'];
      if (e == null || !RegExp(r'^[a-z_.]{1,80}$').hasMatch(e)) return const SsoFailed('sso.code_invalid');
      return SsoFailed(e, q['email']);
    }
    try {
      await ref.read(authProvider.notifier).ssoExchange(code, a._verifier);
      return const SsoDone();
    } on ApiFailure catch (f) {
      return SsoFailed(f.code.startsWith('sso.') ? f.code : 'sso.code_invalid');
    }
  }
}
