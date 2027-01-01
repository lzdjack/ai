// Lock-screen pushes on this phone (06 §2.8 devices, §3.7 D10, §13.6 item 4; 07 M3e), as `pushProvider`.
// Signed in, the phone asks the system for notifications and signs itself up under an id of its own
// (`PUT /v1/me/devices/{id}`) with the session it is signed in with: the server pushes to it only while that
// session lives, so 退出登录 (core/session.dart) is what stops them. A push carries what it is about (a ticket, a
// conversation with the AI colleague …); tapping it opens that (pages/open_about.dart), signing in first when the session has run out.
// The system side is ios/Runner/AppDelegate.swift (channel `cc/push`); Android has no push channel yet and
// signs up without a token, so it shows in 「已登录的设备」 as 没开推送.
import 'dart:math';

import 'package:flutter/foundation.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';

import '../api/export.dart';
import 'notices.dart';
import 'session.dart';

const _channel = MethodChannel('cc/push');

/// A push the person opened: what it is about, in which workspace.
@immutable
class PushTap {
  const PushTap({required this.target, required this.workspaceId});
  final NoticeTarget target;
  final String workspaceId;

  static PushTap? from(Object? raw) {
    if (raw is! Map) return null;
    // FCM data has '' for what is not there
    String? at(String k) => switch (raw[k]) {
      final String s when s.isNotEmpty => s,
      _ => null,
    };
    final w = at('workspace_id');
    final type = at('ref_type');
    return w == null || type == null
        ? null
        : PushTap(
            workspaceId: w,
            target: NoticeTarget(refType: type, refId: at('ref_id'), kind: at('kind')),
          );
  }
}

@immutable
class PushState {
  const PushState({this.deviceId, this.allowed, this.tap, this.signedUp = 0});

  /// this phone's id in 「已登录的设备」
  final String? deviceId;

  /// the system lets the app notify: null until asked
  final bool? allowed;

  /// a push opened and not yet shown
  final PushTap? tap;

  /// counts sign-ups that reached the server; 已登录的设备 reloads on each
  final int signedUp;

  PushState copy({String? deviceId, bool? allowed, PushTap? tap, bool clearTap = false, int? signedUp}) => PushState(
    deviceId: deviceId ?? this.deviceId,
    allowed: allowed ?? this.allowed,
    signedUp: signedUp ?? this.signedUp,
    tap: clearTap ? null : (tap ?? this.tap),
  );
}

DevicePlatform get thisPlatform => switch (defaultTargetPlatform) {
  TargetPlatform.android => DevicePlatform.android,
  TargetPlatform.macOS => DevicePlatform.mac,
  TargetPlatform.windows => DevicePlatform.windows,
  _ => DevicePlatform.ios,
};

final pushProvider = NotifierProvider<PushNotifier, PushState>(PushNotifier.new);

class PushNotifier extends Notifier<PushState> {
  static const _idKey = 'cc.device_id';
  String? _signedUpWith;

  @override
  PushState build() {
    _channel.setMethodCallHandler((call) async {
      if (call.method == 'tapped') _opened(call.arguments);
    });
    ref.listen(authProvider.select((a) => a.status), (_, s) {
      if (s == AuthStatus.signedIn) _signUp();
      if (s == AuthStatus.signedOut) _signedUpWith = null;
    });
    Future.microtask(() async {
      try {
        _opened(await _channel.invokeMethod<Object?>('takeTap'));
      } on Object {
        // no system side (tests, desktop preview)
      }
    });
    return const PushState();
  }

  void _opened(Object? raw) {
    final t = PushTap.from(raw);
    if (t != null) state = state.copy(tap: t);
  }

  /// The opened push has been shown.
  void tapShown() => state = state.copy(clearTap: true);

  Future<String> _deviceId() async {
    if (state.deviceId != null) return state.deviceId!;
    const store = FlutterSecureStorage();
    String? id;
    try {
      id = await store.read(key: _idKey);
    } on Object {
      // no keychain: a new id each launch, the old one ends with its session
    }
    if (id == null) {
      id = newUuid();
      try {
        await store.write(key: _idKey, value: id);
      } on Object {
        // as above
      }
    }
    state = state.copy(deviceId: id);
    return id;
  }

  /// Signs this phone up with the current session (again after asking the system, or a new sign-in).
  Future<void> _signUp() async {
    final refresh = ref.read(authProvider.notifier).refreshToken;
    if (refresh == null || refresh == _signedUpWith) return;
    _signedUpWith = refresh;
    final id = await _deviceId();
    String? token;
    try {
      token = await _channel.invokeMethod<String>('register');
      state = state.copy(allowed: token != null);
    } on Object {
      token = null;
    }
    try {
      await ref
          .read(apiProvider)
          .me
          .putMeDevicesById(
            id: id,
            body: RegisterDeviceRequest(
              platform: thisPlatform,
              refreshToken: refresh,
              pushChannel: token == null ? null : (thisPlatform == DevicePlatform.ios ? PushChannel.apns : null),
              pushToken: token,
            ),
          );
      // a reload the list depends on: an invalidate while its first load is in flight was lost
      state = state.copy(signedUp: state.signedUp + 1);
    } on Object {
      _signedUpWith = null; // tried again at the next sign-in or when 通知 opens
    }
  }

  /// 通知 opened: signs up again if the last try did not get through or the system answer changed.
  Future<void> refresh() async {
    _signedUpWith = null;
    await _signUp();
  }
}

/// A random (version 4) UUID.
String newUuid() {
  final r = Random.secure();
  final b = List<int>.generate(16, (_) => r.nextInt(256));
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  final h = b.map((x) => x.toRadixString(16).padLeft(2, '0')).join();
  return '${h.substring(0, 8)}-${h.substring(8, 12)}-${h.substring(12, 16)}-${h.substring(16, 20)}-${h.substring(20)}';
}

/// 已登录的设备: the caller's devices, this one first.
final devicesProvider = FutureProvider.autoDispose<List<DeviceRow>>((ref) async {
  final me = ref.watch(pushProvider.select((p) => p.deviceId));
  ref.watch(pushProvider.select((p) => p.signedUp));
  try {
    final r = await ref.read(apiProvider).me.getMeDevices();
    return [...r.items]..sort((a, b) => (a.id == me ? 0 : 1) - (b.id == me ? 0 : 1));
  } on Object catch (e) {
    throw ApiFailure.from(e);
  }
});

/// The person's notification settings in the current workspace (「设置 → 通知」).
final notifySettingsProvider = AsyncNotifierProvider.autoDispose<NotifySettingsNotifier, NotifySettingsView>(
  NotifySettingsNotifier.new,
);

class NotifySettingsNotifier extends AsyncNotifier<NotifySettingsView> {
  String get _ws => ref.read(authProvider).workspaceId!;

  @override
  Future<NotifySettingsView> build() async {
    ref.watch(authProvider.select((a) => a.workspaceId));
    try {
      return await ref.read(apiProvider).notifySettings.getWorkspacesNotifySettings(ws: _ws);
    } on Object catch (e) {
      throw ApiFailure.from(e);
    }
  }

  Future<void> save(UpdateNotifySettings body) async {
    try {
      state = AsyncData(await ref.read(apiProvider).notifySettings.putWorkspacesNotifySettings(ws: _ws, body: body));
    } on Object catch (e) {
      throw ApiFailure.from(e);
    }
  }

  Future<void> setPhone(NotifyKindSetting k, bool on) => save(
    UpdateNotifySettings(
      kinds: [Kinds2(key: k.key, mobile: on)],
    ),
  );

  /// 试一条: a test notice to every device the person is signed in on.
  Future<void> test() async {
    try {
      await ref.read(apiProvider).notifications.postWorkspacesNotificationsTest(ws: _ws);
    } on Object catch (e) {
      throw ApiFailure.from(e);
    }
  }
}
