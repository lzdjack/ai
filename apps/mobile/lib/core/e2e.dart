// 数据加密 on the phone (docs/06 §2.10 end-to-end tier, M3r; design e2e-m.html). While it is on, a secret
// typed here is sealed here before it is sent, the same envelope as packages/core-protocol/src/e2e.ts
// (X25519 ephemeral key + HKDF-SHA256 + AES-256-GCM, iv|tag|ciphertext in base64; keys as base64 SPKI DER)
// and the same ids as apps/desktop/src/renderer/sealing.ts. The phone never holds the workspace key:
// checking executors, inviting holders and recovering are done on a computer.
import 'dart:convert';

import 'package:crypto/crypto.dart' as hash;
import 'package:cryptography/cryptography.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../api/export.dart';
import 'session.dart';

/// beside a sealed value: what it is, as core-protocol's SEALED / SEALED_PICK
const sealedTag = 'cloudcraft/sealed';

/// 组织 · 数据加密 as any member may see it, and whether forms seal what is typed.
final encryptionProvider = FutureProvider.autoDispose<EncryptionStatus>((ref) async {
  final ws = ref.watch(authProvider.select((a) => a.workspaceId))!;
  try {
    return await ref.read(apiProvider).encryption.getWorkspacesEncryption(ws: ws);
  } on Object catch (e) {
    throw ApiFailure.from(e);
  }
});

/// true while 数据加密 is on: forms say a secret is sealed on this phone
final sealedProvider = Provider.autoDispose<bool>(
  (ref) => ref.watch(encryptionProvider).value?.mode == EncryptionMode.e2e,
);

/// `${ws}:${purpose}`, core-protocol's sealedId
String sealedId(String ws, String purpose) => '$ws:$purpose';

// an X25519 public key's SPKI DER is this prefix and the 32 raw bytes
const _spki = [0x30, 0x2a, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x6e, 0x03, 0x21, 0x00];

List<int> _raw(String spki) {
  final der = base64.decode(spki);
  if (der.length != 44) throw const FormatException('spki');
  for (var i = 0; i < _spki.length; i++) {
    if (der[i] != _spki[i]) throw const FormatException('spki');
  }
  return der.sublist(12);
}

String _spkiOf(List<int> raw) => base64.encode([..._spki, ...raw]);

final _aes = AesGcm.with256bits();

/// AES-256-GCM in the envelope's layout: iv (12) | tag (16) | ciphertext
Future<String> _aesSeal(List<int> key, List<int> plain) async {
  final box = await _aes.encrypt(plain, secretKey: SecretKey(key));
  return base64.encode([...box.nonce, ...box.mac.bytes, ...box.cipherText]);
}

/// Seals `payload` to a base64 SPKI public key; `secretId` binds it (the HKDF salt).
Future<CredentialEnvelope> sealTo(String spki, String secretId, Map<String, Object?> payload) async {
  final x = X25519();
  final eph = await x.newKeyPair();
  final shared = await x.sharedSecretKey(
    keyPair: eph,
    remotePublicKey: SimplePublicKey(_raw(spki), type: KeyPairType.x25519),
  );
  final kek = await Hkdf(
    hmac: Hmac.sha256(),
    outputLength: 32,
  ).deriveKey(secretKey: shared, nonce: utf8.encode(secretId), info: utf8.encode('cloudcraft-envelope-v1'));
  final dek = SecretKeyData.random(length: 32).bytes;
  return CredentialEnvelope(
    secretId: secretId,
    keyFingerprint: hash.sha256.convert(base64.decode(spki)).toString(),
    ephemeralPublicKey: _spkiOf((await eph.extractPublicKey()).bytes),
    wrappedKey: await _aesSeal(await kek.extractBytes(), dek),
    ciphertext: await _aesSeal(dek, utf8.encode(jsonEncode(payload))),
  );
}

/// What a client seals to right now: null while 数据加密 is off. Asked each time: an old key is refused.
Future<SealingKey?> sealingKey(CcApi api, String ws) async {
  try {
    return (await api.encryption.getWorkspacesEncryptionKey(ws: ws)).key;
  } on Object catch (e) {
    throw ApiFailure.from(e);
  }
}

/// A plugin's settings with each secret filled in sealed (`{ value }`), as the computer's sealedSettings.
Future<Map<String, Object?>> sealedSettings(
  SealingKey to,
  String ws,
  String moduleId,
  Map<String, Object?> values,
  Set<String> secrets,
) async => {
  for (final e in values.entries)
    e.key: secrets.contains(e.key) && e.value is String && (e.value as String).isNotEmpty
        ? {
            sealedTag: (await sealTo(to.publicKey, sealedId(ws, 'setting:$moduleId:${e.key}'), {
              'value': e.value,
            })).toJson(),
          }
        : e.value,
};

/// A plugin deployment's environment sealed for `sealed_deploy_env`, as the computer's sealedDeployEnv.
Future<CredentialEnvelope> sealedDeployEnv(SealingKey to, String ws, String moduleId, Map<String, String> env) =>
    sealTo(to.publicKey, sealedId(ws, 'deploy_env:$moduleId'), {'env': env});

/// The password or cookie Bot signs in to an environment with, for `sealed_secret`, as the computer's sealedSecret.
Future<CredentialEnvelope> sealedEnvSecret(SealingKey to, String ws, String secret) =>
    sealTo(to.publicKey, sealedId(ws, 'env_account'), {'secret': secret});
