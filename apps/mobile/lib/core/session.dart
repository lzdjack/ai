// Who is signed in, and the API client that carries their token (06 §1.3「接口与实时」), as `authProvider`.
// The access token rides on every request; a 401 refreshes it once with the refresh token and replays the
// request. The refresh token is kept in the system keychain only when 「记住我」 is on.
// Pages read state only through providers (02「手机端状态管理」); where the data comes from stays behind them.
// Without network a remembered sign-in still opens, with who they are from the phone's copy (core/local_store.dart);
// the token is refreshed once the server answers again (07 M3h).
import 'dart:async';
import 'dart:convert';
import 'dart:ui' show Locale;
// Riverpod has an AsyncError of its own, which hides this one
import 'dart:async' as async show AsyncError;

import 'package:dio/dio.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';

import '../api/export.dart';
import '../l10n/app_localizations.dart';
import 'clash.dart';
import 'domain_join.dart';
import 'local_store.dart';
import 'push.dart' show newUuid;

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
  ApiFailure(this.code, this.message, [this.data]);
  final String code;
  final String message;

  /// `ApiError.data`: what the server adds (a plugin's own refusal, see core/plugins.dart)
  final Object? data;

  /// No answer from the server at all.
  bool get offline => code == 'net.unreachable';

  /// Of requests made together, `(a, b).wait`, it is the first refused one that is told.
  static ApiFailure from(Object e) {
    if (e is ApiFailure) return e;
    if (e is ParallelWaitError<Object?, Object?>) {
      final first = _each(e.errors).whereType<async.AsyncError>().firstOrNull;
      if (first != null) return from(first.error);
    }
    if (e is DioException) {
      final data = e.response?.data;
      if (data is Map && data['code'] is String) {
        return ApiFailure(data['code'] as String, (data['message'] as String?) ?? '', data['data']);
      }
      if (e.response == null) return ApiFailure('net.unreachable', '');
      return ApiFailure('http.${e.response!.statusCode}', '');
    }
    return ApiFailure('app.error', e.toString());
  }

  /// [ParallelWaitError.errors]: a list when a list was waited for, otherwise a record of 2 to 9, which cannot be
  /// walked through
  static List<Object?> _each(Object? errors) => switch (errors) {
    final List<Object?> all => all,
    (final a, final b) => [a, b],
    (final a, final b, final c) => [a, b, c],
    (final a, final b, final c, final d) => [a, b, c, d],
    (final a, final b, final c, final d, final e) => [a, b, c, d, e],
    (final a, final b, final c, final d, final e, final f) => [a, b, c, d, e, f],
    (final a, final b, final c, final d, final e, final f, final g) => [a, b, c, d, e, f, g],
    (final a, final b, final c, final d, final e, final f, final g, final h) => [a, b, c, d, e, f, g, h],
    (final a, final b, final c, final d, final e, final f, final g, final h, final i) => [a, b, c, d, e, f, g, h, i],
    _ => const [],
  };
}

/// The change stream's socket (core/live.dart): what it says, what the phone says on it (the AI colleague's
/// `ai.watch`, core/ai_colleague.dart), and how to hang it up.
typedef LiveSocket = ({Stream<Object?> messages, void Function(Object? m) send, void Function() close});

/// Which server, and (in tests) a stand-in keychain, connection and change stream.
@immutable
class SessionConfig {
  const SessionConfig({required this.baseUrl, this.keychain, this.adapter, this.live});
  final String baseUrl;
  final TokenStore? keychain;
  final HttpClientAdapter? adapter;

  /// opens the change stream at a `ws://` address; by default a WebSocket
  final Future<LiveSocket> Function(Uri url)? live;
}

/// Whether the server answered the last time the phone asked (07 M3h): false shows 没联网 and keeps what is
/// written for later (core/outbox.dart).
final onlineProvider = NotifierProvider<OnlineNotifier, bool>(OnlineNotifier.new);

class OnlineNotifier extends Notifier<bool> {
  @override
  bool build() => true;

  void set(bool online) {
    if (state != online) state = online;
  }
}

/// `--dart-define=CC_SERVER=<地址>`; by default the local cc-app.
final sessionConfigProvider = Provider<SessionConfig>(
  (ref) => const SessionConfig(baseUrl: String.fromEnvironment('CC_SERVER', defaultValue: 'http://127.0.0.1:4100')),
);

enum AuthStatus { starting, signedOut, signedIn }

@immutable
class Auth {
  const Auth(this.status, {this.me, this.workspaceId});
  final AuthStatus status;
  final Me? me;
  final String? workspaceId;

  WorkspaceSummary? get workspace => me?.workspaces.where((w) => w.id == workspaceId).firstOrNull;
}

final authProvider = NotifierProvider<AuthNotifier, Auth>(AuthNotifier.new);

/// The API client of the signed-in user.
final apiProvider = Provider<CcApi>((ref) => ref.watch(authProvider.notifier).api);

class AuthNotifier extends Notifier<Auth> {
  /// `zh-CN` / `en-US`: the server renders its error messages in it (06 §9.3).
  String locale = 'zh-CN';
  late Dio _dio;
  late CcApi api;

  /// the client's Dio with its token and language, for files the generated client hands back as bytes
  Dio get dio => _dio;
  late TokenStore _keychain;
  final _memory = MemoryTokenStore();
  TokenStore? _store;

  String? _access;
  String? _refresh;

  @override
  Auth build() {
    final cfg = ref.read(sessionConfigProvider);
    _keychain = cfg.keychain ?? KeychainTokenStore();
    _dio = Dio(
      BaseOptions(
        baseUrl: cfg.baseUrl,
        connectTimeout: const Duration(seconds: 10),
        receiveTimeout: const Duration(seconds: 30),
      ),
    );
    if (cfg.adapter != null) _dio.httpClientAdapter = cfg.adapter!;
    _dio.interceptors.add(QueuedInterceptorsWrapper(onRequest: _onRequest, onError: _onError));
    // any answer means the server is there; none at all means no network (or no server)
    _dio.interceptors.add(
      InterceptorsWrapper(
        onRequest: _number,
        onResponse: (r, h) {
          ref.read(onlineProvider.notifier).set(true);
          _unanswered.remove(r.requestOptions.extra['cc.same']);
          h.next(r);
        },
        onError: (e, h) {
          ref.read(onlineProvider.notifier).set(e.response != null);
          if ((e.response?.statusCode ?? 500) < 500) _unanswered.remove(e.requestOptions.extra['cc.same']);
          unawaited(_bothSides(e, h));
        },
      ),
    );
    // a remembered sign-in is what the phone opens with next time, network or not
    listenSelf((_, next) {
      if (next.status != AuthStatus.signedIn || _store != _keychain || next.me == null) return;
      final kept = ref.read(localStoreProvider);
      unawaited(kept.write('', 'me', next.me));
      unawaited(kept.write('', 'ws', next.workspaceId));
    });
    api = CcApi(_dio);
    Future.microtask(_restore);
    return const Auth(AuthStatus.starting);
  }

  /// Picks up a remembered sign-in; with none, shows the sign-in page.
  Future<void> _restore() async {
    final saved = await _keychain.read();
    if (saved != null) {
      _store = _keychain;
      _refresh = saved;
      try {
        await _refreshTokens();
        await _loadMe();
        return;
      } on Object catch (e) {
        // no network: the last sign-in, from the phone's copy; the server is asked again once it answers
        if (ApiFailure.from(e).offline && await _openKept()) return;
        await _keychain.write(null);
      }
    }
    _signedOut();
  }

  Future<bool> _openKept() async {
    final kept = ref.read(localStoreProvider);
    final me = await kept.read('', 'me');
    if (me == null) return false;
    final ws = (await kept.read('', 'ws'))?.body as String?;
    ref.read(onlineProvider.notifier).set(false);
    state = Auth(AuthStatus.signedIn, me: Me.fromJson(me.body! as Map<String, Object?>), workspaceId: ws);
    return true;
  }

  Future<void> login(String email, String password, {required bool remember}) async {
    final t = await _call(
      () => api.auth.postAuthLogin(
        body: LoginRequest(email: email.trim(), password: password),
      ),
    );
    await _signedIn(t, remember: remember);
  }

  /// 用单点登录 (M3p): the company's sign-in page for the address; [challenge] is of the verifier kept by
  /// the caller (core/sso.dart).
  Future<SsoStart> ssoStart(String email, String challenge) => _call(
    () => api.auth.postAuthSsoStart(
      body: SsoStartRequest(email: email.trim(), client: SsoClient.mobile, codeChallenge: challenge),
    ),
  );

  /// The code back from the browser and its verifier: signed in, into the workspace of that sign-in.
  Future<void> ssoExchange(String code, String verifier) async {
    final r = await _call(
      () => api.auth.postAuthSsoExchange(
        body: SsoExchangeRequest(code: code, codeVerifier: verifier),
      ),
    );
    state = Auth(state.status, me: state.me, workspaceId: r.workspaceId);
    await _signedIn(r.tokens, remember: true);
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
    // 同域同事自动加入: shown before the workspace opens
    ref.read(domainJoinProvider.notifier).show(r.domainJoin);
    await _signedIn(r.tokens, remember: true);
  }

  Future<void> sendResetCode(String email) => _call(
    () => api.auth.postAuthOtp(
      body: OtpRequest(email: email.trim(), purpose: OtpRequestPurpose.passwordReset),
    ),
  );

  /// 重置登录密码 (定稿图 `移动端-重设密码与邀请` screen 1): the other sessions end, this one starts.
  Future<void> resetPassword(String email, String code, String password) async {
    final t = await _call(
      () => api.auth.postAuthPasswordReset(
        body: ResetPasswordRequest(email: email.trim(), code: code.trim(), password: password),
      ),
    );
    await _signedIn(t, remember: true);
  }

  /// An admin's one-time link (screen 2): who it is for, or a failure when it is used or too old (screen 3).
  Future<ResetLinkPreview> previewLink(String token) => _call(() => api.auth.getAuthResetLink(token: token));

  /// Sets the first password over an admin's one-time link and signs in.
  Future<void> setPasswordByLink(String token, String password) async {
    final t = await _call(
      () => api.auth.postAuthResetLink(
        body: ResetLinkRequest(token: token, password: password),
      ),
    );
    await _signedIn(t, remember: true);
  }

  /// Signs up into an invitation (定稿图 `移动端-剪贴板识别邀请` screen 2): the address the invitation names.
  Future<void> registerInto(String email, String code, String password, String invitation) async {
    final e = email.trim();
    final r = await _call(
      () => api.auth.postAuthRegister(
        body: RegisterRequest(
          email: e,
          code: code.trim(),
          password: password,
          displayName: e.split('@').first,
          invitation: invitation,
        ),
      ),
    );
    state = Auth(state.status, workspaceId: r.workspaceId);
    await _signedIn(r.tokens, remember: true);
  }

  /// The refresh token of this session: a phone signs up for pushes with it (core/push.dart).
  String? get refreshToken => _refresh;

  /// Another workspace of the caller's (账号与空间).
  void switchWorkspace(String id) {
    if (state.me?.workspaces.any((w) => w.id == id) != true) return;
    state = Auth(AuthStatus.signedIn, me: state.me, workspaceId: id);
  }

  /// Reads who the caller is again (a workspace joined, unread counts) and goes to [workspaceId] if given.
  Future<void> reload({String? workspaceId}) async {
    if (workspaceId != null) state = Auth(state.status, me: state.me, workspaceId: workspaceId);
    await _loadMe();
  }

  /// 界面语言, saved on the account: the phone and the computer both change.
  Future<void> setLanguage(UpdatePreferencesRequestLocale language) async {
    final me = await _call(() => api.me.patchMePreferences(body: UpdatePreferencesRequest(locale: language)));
    state = Auth(state.status, me: me, workspaceId: state.workspaceId);
  }

  /// 个性化: how the AI talks to this person, kept on the account; an empty one takes it away.
  Future<void> setAiInstructions(String text) async {
    final me = await _call(() => api.me.patchMePreferences(body: UpdatePreferencesRequest(aiInstructions: text)));
    state = Auth(state.status, me: me, workspaceId: state.workspaceId);
  }

  /// 退出登录: the session ends on the server too, so its phone gets no more pushes.
  Future<void> logout() async {
    final r = _refresh;
    if (r != null) {
      try {
        await api.auth.postAuthLogout(body: RefreshRequest(refreshToken: r));
      } on Object {
        // offline: the session ends here; the server lets it run out
      }
    }
    await _store?.write(null);
    await _keychain.write(null);
    _signedOut();
  }

  Future<void> _signedIn(TokenPair t, {required bool remember}) async {
    _store = remember ? _keychain : _memory;
    _access = t.accessToken;
    _refresh = t.refreshToken;
    await _store!.write(_refresh);
    await _loadMe();
  }

  Future<void> _loadMe() async {
    final me = await _call(() => api.me.getMe());
    final ws = me.workspaces;
    final keep = state.workspaceId;
    state = Auth(
      AuthStatus.signedIn,
      me: me,
      workspaceId: keep != null && ws.any((w) => w.id == keep) ? keep : ws.firstOrNull?.id,
    );
  }

  void _signedOut() {
    _access = null;
    _refresh = null;
    // what this person was shown stays with them, not with the phone
    unawaited(ref.read(localStoreProvider).clear());
    state = const Auth(AuthStatus.signedOut);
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
    // some rules hold on the phone only, such as approving an L2 change (`CLIENT_HEADER` in core-protocol)
    o.headers['x-cc-client'] = 'mobile';
    if (_access != null) o.headers['Authorization'] = 'Bearer $_access';
    h.next(o);
  }

  /// 改东西的都带一个编号（docs/10 §13.2）：没收到回答、服务出错的，再点还是同一个，服务器认得出来，不会做两遍；有了明确的
  /// 回答就换新的
  final _unanswered = <String, String>{};

  static const _numberHeader = 'idempotency-key';

  void _number(RequestOptions o, RequestInterceptorHandler h) {
    if (o.method == 'GET' || o.headers.keys.any((k) => k.toLowerCase() == _numberHeader)) return h.next(o);
    try {
      final same = jsonEncode([o.method, '${o.uri}', o.data]);
      o.extra['cc.same'] = same;
      o.headers[_numberHeader] = _unanswered[same] ??= newUuid();
    } on JsonUnsupportedObjectError {
      // a file: every send is one of its own
      o.headers[_numberHeader] = newUuid();
    }
    h.next(o);
  }

  /// 别人刚改过同一处：看两边再选，选了改成自己写的就照那一版再存一次
  Future<void> _bothSides(DioException e, ErrorInterceptorHandler h) async {
    final clash = Clash.of(e.response?.data);
    if (clash == null) return h.next(e);
    final o = e.requestOptions;
    if (!await ref.read(clashProvider.notifier).ask(clash)) {
      e.response!.data = {'code': 'common.rev_conflict', 'message': lookupL(Locale(locale.split('-').first)).clashKept};
      return h.next(e);
    }
    o.headers.removeWhere((k, _) => k.toLowerCase() == _numberHeader);
    // `OVER_REV_HEADER` in core-protocol
    o.headers['x-cc-over-rev'] = '${clash.rev}';
    try {
      h.resolve(await _dio.fetch<dynamic>(o));
    } on DioException catch (again) {
      h.next(again);
    }
  }

  Future<void> _onError(DioException e, ErrorInterceptorHandler h) async {
    final o = e.requestOptions;
    final retried = o.extra['cc.retried'] == true;
    if (e.response?.statusCode != 401 || _refresh == null || retried || o.path.startsWith('/v1/auth/')) {
      return h.next(e);
    }
    try {
      await _refreshTokens();
    } on Object catch (x) {
      // turned down: the session is over; no answer: try again when the network is back
      if (!ApiFailure.from(x).offline) {
        await _store?.write(null);
        _signedOut();
      }
      return h.next(e);
    }
    o.extra['cc.retried'] = true;
    // a body read from a file goes over the wire once: read it again
    if (o.extra['cc.body'] case final Stream<List<int>> Function() again) o.data = again();
    o.headers['Authorization'] = 'Bearer $_access';
    try {
      h.resolve(await _dio.fetch<dynamic>(o));
    } on DioException catch (again) {
      h.next(again);
    }
  }
}
