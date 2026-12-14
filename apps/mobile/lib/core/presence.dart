// Checking it is the person on this phone (face or fingerprint) before a card that can't be undone is approved
// (06 §16.10; the computer's userPresence, host-platform.ts). Where it comes from is only written here.
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:local_auth/local_auth.dart';

/// What the phone checks with: the approve button says 用面容 ID / 用指纹; none when nothing is set up.
enum PresenceKind { face, fingerprint, other }

abstract interface class UserPresence {
  /// null: this phone can't check (no face or fingerprint set up)
  Future<PresenceKind?> kind();

  /// true: it is the person; false: the check failed or was cancelled
  Future<bool> verify(String reason);
}

final class _LocalPresence implements UserPresence {
  final _auth = LocalAuthentication();

  @override
  Future<PresenceKind?> kind() async {
    try {
      final got = await _auth.getAvailableBiometrics();
      if (got.contains(BiometricType.face)) return PresenceKind.face;
      if (got.contains(BiometricType.fingerprint)) return PresenceKind.fingerprint;
      return got.isEmpty ? null : PresenceKind.other;
    } on Object {
      return null;
    }
  }

  @override
  Future<bool> verify(String reason) async {
    try {
      return await _auth.authenticate(localizedReason: reason, biometricOnly: true);
    } on Object {
      return false;
    }
  }
}

final userPresenceProvider = Provider<UserPresence>((ref) => _LocalPresence());

/// The phone's way of checking, read once per screen.
final presenceKindProvider = FutureProvider<PresenceKind?>((ref) => ref.watch(userPresenceProvider).kind());
