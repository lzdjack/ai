// Copied invitations on the phone (定稿图 `移动端-剪贴板识别邀请`, 06 §10.1, 07 M3g), ported from
// packages/workbench-ui/src/invite-watch.ts and invite.tsx InviteFlow. When the app starts or comes back to
// the front it looks at the clipboard; only an invitation in this product's formats is kept and sent to the
// server, and one already answered (joined, ignored, or for a workspace the person is in) is remembered by
// its fingerprint only and never offered again.
//
// iOS asks before an app reads what another app copied, so the phone first asks the system (without reading,
// ios/Runner/AppDelegate.swift `cc/clipboard`) whether the clipboard changed and probably holds a link, and
// reads only then: a copied join link is found by itself; a short code is typed in 账号与空间.
import 'dart:convert';

import 'package:crypto/crypto.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';

import '../api/export.dart';
import 'session.dart';

// packages/core-protocol/src/host-platform.ts findInvitation
final _code = RegExp(r'#CC-([A-HJKMNP-Z2-9]{4})-([A-HJKMNP-Z2-9]{4})-([A-HJKMNP-Z2-9]{4})#');
final _joinUrl = RegExp(r'\bhttps?://[^\s/]+(?:/[^\s]*)?/join/([A-Za-z0-9_-]{32,})(?![A-Za-z0-9_-])');
final _token = RegExp(r'^[A-Za-z0-9_-]{32,}$');

/// The invitation in a piece of text: a join link's token, a short code `#CC-XXXX-XXXX-XXXX#`, or a bare token.
String? findInvitation(String text) {
  if (text.length > 4000) return null;
  final link = _joinUrl.firstMatch(text);
  if (link != null) return link[1];
  final code = _code.firstMatch(text);
  if (code != null) return '#CC-${code[1]}-${code[2]}-${code[3]}#';
  final t = text.trim();
  return _token.hasMatch(t) ? t : null;
}

/// what the invitation is called on the card: the short code, or the link cut short
String invitationLabel(String inv) => inv.startsWith('#CC-') ? inv : '/join/${inv.substring(0, 8)}…';

int hoursLeft(String iso, [DateTime? now]) {
  final h = (DateTime.parse(iso).difference(now ?? DateTime.now()).inMinutes / 60).round();
  return h < 1 ? 1 : h;
}

/// Where the fingerprints of answered invitations are kept (this phone only).
abstract class SeenInvitations {
  Future<List<String>> load();
  Future<void> save(List<String> fingerprints);
}

class KeychainSeenInvitations implements SeenInvitations {
  static const _key = 'cc.invite.seen';
  final _storage = const FlutterSecureStorage();

  @override
  Future<List<String>> load() async {
    try {
      final v = jsonDecode(await _storage.read(key: _key) ?? '[]');
      return v is List ? v.whereType<String>().toList() : [];
    } on Object {
      return [];
    }
  }

  @override
  Future<void> save(List<String> fingerprints) async {
    try {
      await _storage.write(key: _key, value: jsonEncode(fingerprints));
    } on Object {
      // no keychain: the card may come back next time, which is harmless
    }
  }
}

class MemorySeenInvitations implements SeenInvitations {
  var _list = <String>[];
  @override
  Future<List<String>> load() async => _list;
  @override
  Future<void> save(List<String> fingerprints) async => _list = fingerprints;
}

/// How the clipboard is looked at; tests give their own.
@immutable
class ClipboardAccess {
  const ClipboardAccess({required this.read, required this.seen});

  /// the clipboard's text when it may hold an invitation and changed since [lastCount]; null otherwise
  final Future<(String?, int?)> Function(int? lastCount) read;
  final SeenInvitations seen;
}

const _probe = MethodChannel('cc/clipboard');

Future<(String?, int?)> _systemRead(int? lastCount) async {
  try {
    if (defaultTargetPlatform == TargetPlatform.iOS) {
      final r = await _probe.invokeMapMethod<String, Object?>('probe');
      final count = r?['count'] as int?;
      if (count == null || count == lastCount || r?['link'] != true) return (null, count);
      return ((await Clipboard.getData(Clipboard.kTextPlain))?.text, count);
    }
    return ((await Clipboard.getData(Clipboard.kTextPlain))?.text, null);
  } on Object {
    return (null, lastCount);
  }
}

final clipboardAccessProvider = Provider<ClipboardAccess>(
  (ref) => ClipboardAccess(read: _systemRead, seen: KeychainSeenInvitations()),
);

/// SHA-256 of the invitation as sent to the server: the code or link token itself is never stored.
String invitationFingerprint(String invitation) => sha256.convert(utf8.encode(invitation)).toString();

enum InviteStep { card, dead, mismatch }

/// The invitation on screen, from preview to joined (invite.tsx InviteFlow).
@immutable
class InviteOffer {
  const InviteOffer({
    required this.invitation,
    required this.fromClipboard,
    required this.step,
    this.preview,
    this.busy = false,
    this.error,
  });
  final String invitation;
  final bool fromClipboard;
  final InviteStep step;
  final InvitationPreview? preview;
  final bool busy;
  final String? error;

  InviteOffer copy({InviteStep? step, bool? busy, String? error}) => InviteOffer(
    invitation: invitation,
    fromClipboard: fromClipboard,
    step: step ?? this.step,
    preview: preview,
    busy: busy ?? this.busy,
    error: error,
  );
}

final inviteProvider = NotifierProvider<InviteNotifier, InviteOffer?>(InviteNotifier.new);

/// 「已加入 X」: the workspace just joined, shown over whatever page is open until it is put away.
final joinedProvider = NotifierProvider<JoinedNotifier, String?>(JoinedNotifier.new);

class JoinedNotifier extends Notifier<String?> {
  @override
  String? build() => null;

  void set(String workspace) => state = workspace;
  void clear() => state = null;
}

class InviteNotifier extends Notifier<InviteOffer?> {
  static const _keep = 50;
  int? _lastCount;
  var _checking = false;

  @override
  InviteOffer? build() {
    // signed out or switched account: the card goes away unanswered and may come back
    ref.listen(authProvider.select((a) => a.me?.id), (_, _) => state = null);
    return null;
  }

  ClipboardAccess get _access => ref.read(clipboardAccessProvider);

  /// Looks at the clipboard once (on start and each time the app comes back to the front).
  Future<void> check() async {
    if (_checking || ref.read(authProvider).status != AuthStatus.signedIn) return;
    _checking = true;
    try {
      final (text, count) = await _access.read(_lastCount);
      _lastCount = count ?? _lastCount;
      final found = text == null ? null : findInvitation(text);
      if (found == null || found == state?.invitation) return;
      if ((await _access.seen.load()).contains(invitationFingerprint(found))) return;
      await _offer(found, fromClipboard: true);
    } finally {
      _checking = false;
    }
  }

  /// 输入邀请口令: false when the text holds no invitation.
  Future<bool> typed(String text) async {
    final found = findInvitation(text.trim());
    if (found == null) return false;
    await _offer(found, fromClipboard: false);
    return true;
  }

  Future<void> _offer(String invitation, {required bool fromClipboard}) async {
    final me = ref.read(authProvider).me;
    if (me == null) return;
    try {
      final p = await ref.read(apiProvider).invitations.getInvitationsPreview(invitation: invitation);
      if (me.workspaces.any((w) => w.id == p.workspaceId)) {
        await _answered(invitation);
        if (!fromClipboard) await ref.read(authProvider.notifier).reload(workspaceId: p.workspaceId);
        return;
      }
      final mismatch = p.invitedEmail != null && p.invitedEmail!.toLowerCase() != me.email.toLowerCase();
      state = InviteOffer(
        invitation: invitation,
        fromClipboard: fromClipboard,
        step: mismatch ? InviteStep.mismatch : InviteStep.card,
        preview: p,
      );
    } on Object catch (e) {
      if (ApiFailure.from(e).code == 'invitation.not_found') {
        state = InviteOffer(invitation: invitation, fromClipboard: fromClipboard, step: InviteStep.dead);
      }
      // the server could not be asked: offered again next time
    }
  }

  /// 确认加入: into the workspace, then it opens.
  Future<void> join() async {
    final o = state;
    if (o == null || o.preview == null) return;
    state = o.copy(busy: true);
    try {
      final r = await ref
          .read(apiProvider)
          .invitations
          .postInvitationsAccept(body: AcceptInvitationRequest(invitation: o.invitation));
      await _answered(o.invitation);
      await ref.read(authProvider.notifier).reload(workspaceId: r.workspaceId);
      ref.read(joinedProvider.notifier).set(o.preview!.workspaceName);
    } on Object catch (e) {
      final f = ApiFailure.from(e);
      switch (f.code) {
        case 'invitation.not_found':
          state = o.copy(step: InviteStep.dead);
        case 'invitation.email_mismatch':
          state = o.copy(step: InviteStep.mismatch);
        case 'invitation.already_member':
          await _answered(o.invitation);
          await ref.read(authProvider.notifier).reload(workspaceId: o.preview!.workspaceId);
        default:
          state = o.copy(error: f.offline ? '' : f.message);
      }
    }
  }

  /// 忽略本次 / closed / the dead or mismatched card put away: not offered again.
  Future<void> dismiss() async {
    final o = state;
    if (o != null) await _answered(o.invitation);
  }

  Future<void> _answered(String invitation) async {
    if (state?.invitation == invitation) state = null;
    final fp = invitationFingerprint(invitation);
    final list = (await _access.seen.load()).where((x) => x != fp).toList();
    final next = [...list, fp];
    await _access.seen.save(next.length > _keep ? next.sublist(next.length - _keep) : next);
  }
}

// an admin's one-time reset link (apps/server/src/service/account-service.ts `/reset/<token>`)
final _resetUrl = RegExp(r'\bhttps?://[^\s/]+(?:/[^\s]*)?/reset/([A-Za-z0-9_-]{20,200})(?![A-Za-z0-9_-])');

String? findResetLink(String text) => text.length > 4000 ? null : _resetUrl.firstMatch(text)?[1];

/// What the sign-in page found on the clipboard: an invitation to sign up into, or a reset link.
@immutable
sealed class SignedOutFind {
  const SignedOutFind(this.token);
  final String token;
}

class FoundInvite extends SignedOutFind {
  const FoundInvite(super.token, this.preview);

  /// null: the invitation is used up, withdrawn or out of date
  final InvitationPreview? preview;
}

class FoundResetLink extends SignedOutFind {
  const FoundResetLink(super.token, this.preview);

  /// null: the link is used up or out of date
  final ResetLinkPreview? preview;
}

/// Whether this server mails codes (self-hosted without mail: none anywhere, 06 §10.1).
final bootstrapProvider = FutureProvider<Bootstrap>((ref) async {
  try {
    return await ref.read(apiProvider).bootstrap.getBootstrap();
  } on Object catch (e) {
    throw ApiFailure.from(e);
  }
});

/// No sign-up here without an invitation: invitation only, or no mail for the code (06 §10.1).
/// Unknown yet (null): the tabs stay, the server still refuses.
bool registerClosed(Bootstrap? b) =>
    b != null && (b.registerMode == BootstrapRegisterMode.inviteOnly || !b.smtpEnabled);

final signedOutFindProvider = Provider<SignedOutLook>(SignedOutLook.new);

/// Signed out (登录页): a copied invitation (设密并直接加入团队) or reset link, looked for as when signed in.
class SignedOutLook {
  SignedOutLook(this.ref);
  final Ref ref;
  int? _lastCount;
  var _busy = false;

  Future<SignedOutFind?> look() async {
    if (_busy) return null;
    _busy = true;
    try {
      final access = ref.read(clipboardAccessProvider);
      final (text, count) = await access.read(_lastCount);
      _lastCount = count ?? _lastCount;
      if (text == null) return null;
      final api = ref.read(apiProvider);
      final reset = findResetLink(text);
      final inv = reset == null ? findInvitation(text) : null;
      final token = reset ?? inv;
      if (token == null || (await access.seen.load()).contains(invitationFingerprint(token))) return null;
      try {
        return reset != null
            ? FoundResetLink(reset, await api.auth.getAuthResetLink(token: reset))
            : FoundInvite(inv!, await api.invitations.getInvitationsPreview(invitation: inv));
      } on Object catch (e) {
        final code = ApiFailure.from(e).code;
        if (code == 'invitation.not_found' || code == 'auth.reset_link_invalid') {
          return reset != null ? FoundResetLink(reset, null) : FoundInvite(inv!, null);
        }
        return null;
      }
    } finally {
      _busy = false;
    }
  }

  /// joined, used, put away or dead: not offered again
  Future<void> answered(String token) async {
    final access = ref.read(clipboardAccessProvider);
    final fp = invitationFingerprint(token);
    final list = (await access.seen.load()).where((x) => x != fp).toList();
    await access.seen.save([...list, fp].take(50).toList());
  }
}
