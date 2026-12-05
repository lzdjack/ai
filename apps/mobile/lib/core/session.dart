// Who is signed in, and the API client that carries their token (06 §1.3「接口与实时」).
// The access token rides on every request; a 401 refreshes it once with the refresh token and replays the
// request. The refresh token is kept in the system keychain only when 「记住我」 is on.
import 'dart:async';

import 'package:dio/dio.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';

import '../api/export.dart';

/// Where the refresh token lives between launches.
abstract interface class TokenStore {
  Future<String?> read();
  Future<void> write(String? refreshToken);
}

/// The system keychain / keystore.
class KeychainTokenStore implements TokenStore {
  static const _key = 'cc.refresh_token';
  final _storage = const FlutterSecureStorage();

  @override
  Future<String?> read() async {
    try {
      return await _storage.read(key: _key);
    } on Exception {
      return null; // no keychain access (an unsigned desktop build): sign in again
    }
  }

  @override
  Future<void> write(String? refreshToken) async {
    try {
      if (refreshToken == null) {
        await _storage.delete(key: _key);
      } else {
        await _storage.write(key: _key, value: refreshToken);
      }
    } on Exception {
      // same as above: this launch stays signed in, the next one asks again
    }
  }
}

/// 「记住我」 off: the session ends with the app.
class MemoryTokenStore implements TokenStore {
  String? _token;
  @override
  Future<String?> read() async => _token;
  @override
  Future<void> write(String? refreshToken) async => _token = refreshToken;
}

/// A request the server turned down, with its message already in the user's language (`ApiError`).
class ApiFailure implements Exception {
  ApiFailure(this.code, this.message);
  final String code;
  final String message;

  /// No answer from the server at all.
  bool get offline => code == 'net.unreachable';

  static ApiFailure from(Object e) {
    if (e is ApiFailure) return e;
    if (e is DioException) {
      final data = e.response?.data;
      if (data is Map && data['code'] is String) {
        return ApiFailure(data['code'] as String, (data['message'] as String?) ?? '');
      }
      if (e.response == null) return ApiFailure('net.unreachable', '');
      return ApiFailure('http.${e.response!.statusCode}', '');
    }
    return ApiFailure('app.error', e.toString());
  }
}

enum SessionState { starting, signedOut, signedIn }

class Session extends ChangeNotifier {
  Session({required String baseUrl, required this.locale, TokenStore? keychain, HttpClientAdapter? adapter})
    : _keychain = keychain ?? KeychainTokenStore() {
    _dio = Dio(
      BaseOptions(
        baseUrl: baseUrl,
        connectTimeout: const Duration(seconds: 10),
        receiveTimeout: const Duration(seconds: 30),
      ),
    );
    if (adapter != null) _dio.httpClientAdapter = adapter;
    _dio.interceptors.add(QueuedInterceptorsWrapper(onRequest: _onRequest, onError: _onError));
    api = CcApi(_dio);
  }

  /// `zh-CN` / `en-US`: the server renders its error messages in it (06 §9.3).
  String locale;
  late final Dio _dio;
  late final CcApi api;
  final TokenStore _keychain;
  final _memory = MemoryTokenStore();
  TokenStore? _store;

  String? _access;
  String? _refresh;
  SessionState state = SessionState.starting;
  Me? me;
  String? workspaceId;

  WorkspaceSummary? get workspace => me?.workspaces.where((w) => w.id == workspaceId).firstOrNull;

  /// Picks up a remembered sign-in; with none, shows the sign-in page.
  Future<void> restore() async {
    final saved = await _keychain.read();
    if (saved != null) {
      _store = _keychain;
      _refresh = saved;
      try {
        await _refreshTokens();
        await _loadMe();
        return;
      } on Object {
        await _keychain.write(null);
      }
    }
    _signedOut();
  }

  Future<void> login(String email, String password, {required bool remember}) async {
    final t = await _call(
      () => api.auth.postAuthLogin(
        body: LoginRequest(email: email.trim(), password: password),
      ),
    );
    await _signedIn(t, remember: remember);
  }

  Future<void> sendRegisterCode(String email) => _call(
    () => api.auth.postAuthOtp(
      body: OtpRequest(email: email.trim(), purpose: OtpRequestPurpose.register),
    ),
  );

  /// The phone's sign-up asks for no nickname (定稿图 `移动端-登录`): the part before @ stands in until
  /// it is changed in 「我的账号」.
  Future<void> register(String email, String code, String password) async {
    final e = email.trim();
    final r = await _call(
      () => api.auth.postAuthRegister(
        body: RegisterRequest(email: e, code: code.trim(), password: password, displayName: e.split('@').first),
      ),
    );
    await _signedIn(r.tokens, remember: true);
  }

  Future<void> _signedIn(TokenPair t, {required bool remember}) async {
    _store = remember ? _keychain : _memory;
    _access = t.accessToken;
    _refresh = t.refreshToken;
    await _store!.write(_refresh);
    await _loadMe();
  }

  Future<void> _loadMe() async {
    me = await _call(() => api.me.getMe());
    final ws = me!.workspaces;
    if (workspaceId == null || !ws.any((w) => w.id == workspaceId)) {
      workspaceId = ws.isEmpty ? null : ws.first.id;
    }
    state = SessionState.signedIn;
    notifyListeners();
  }

  void _signedOut() {
    _access = null;
    _refresh = null;
    me = null;
    state = SessionState.signedOut;
    notifyListeners();
  }

  Future<T> _call<T>(Future<T> Function() f) async {
    try {
      return await f();
    } on Object catch (e) {
      throw ApiFailure.from(e);
    }
  }

  Future<void> _refreshTokens() async {
    // its own client, outside the queued interceptor that is waiting on it, over the same connection
    final plain = Dio(_dio.options)..httpClientAdapter = _dio.httpClientAdapter;
    final res = await plain.post<Map<String, dynamic>>(
      '/v1/auth/refresh',
      data: RefreshRequest(refreshToken: _refresh!).toJson(),
    );
    final t = TokenPair.fromJson(res.data!);
    _access = t.accessToken;
    _refresh = t.refreshToken;
    await _store?.write(_refresh);
  }

  void _onRequest(RequestOptions o, RequestInterceptorHandler h) {
    o.headers['Accept-Language'] = locale;
    if (_access != null) o.headers['Authorization'] = 'Bearer $_access';
    h.next(o);
  }

  Future<void> _onError(DioException e, ErrorInterceptorHandler h) async {
    final o = e.requestOptions;
    final retried = o.extra['cc.retried'] == true;
    if (e.response?.statusCode != 401 || _refresh == null || retried || o.path.startsWith('/v1/auth/')) {
      return h.next(e);
    }
    try {
      await _refreshTokens();
    } on Object {
      await _store?.write(null);
      _signedOut();
      return h.next(e);
    }
    o.extra['cc.retried'] = true;
    o.headers['Authorization'] = 'Bearer $_access';
    try {
      h.resolve(await _dio.fetch<dynamic>(o));
    } on DioException catch (again) {
      h.next(again);
    }
  }
}
