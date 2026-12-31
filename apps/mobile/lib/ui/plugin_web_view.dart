// A plugin's own interface on the phone (06 §12.2 「两种渲染」, M3s): a WebView on the host page the server
// serves (`/app-host/mobile.html`, packages/workbench-ui/src/app-host-mobile — the same host as the computer's
// frame), which puts the interface in the plugin's sandbox page. Over the JS channel the page asks for tool
// calls and links and says when the interface is up; the App answers the calls through the server
// (core/plugins.dart) and tells the page of a new look or language. The page keeps clear of nothing: this
// widget is placed where nothing covers it, so the safe area it hands on is empty.
import 'dart:convert';

import 'package:cupertino_ui/cupertino_ui.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:url_launcher/url_launcher.dart';
import 'package:webview_flutter/webview_flutter.dart';

import '../core/plugins.dart';
import '../core/session.dart';
import '../core/theme.dart';
import '../l10n/app_localizations.dart';
import '../pages/account_page.dart';

/// The link an interface opens its 「插件设置」 with, and the workbench pages it may send the viewer to
/// (`APP_SETTINGS_LINK`, `APP_PLACE_LINKS` in packages/slot-contract).
bool _isAppLink(String url) => url.startsWith('cloudcraft://');

/// 设置 → 我的账号, which the phone has too; the other places are on the computer only
const _accountsLink = 'cloudcraft://settings/accounts';

class PluginWebView extends ConsumerStatefulWidget {
  const PluginWebView({
    super.key,
    required this.page,
    required this.opening,
    required this.onUnbuilt,
    this.focus,
    this.ticketId,
  });
  final PluginPage page;
  final PluginOpening opening;

  /// what the page opens on (a rollback from the release page); null: its own start
  final String? focus;

  /// the ticket whose tab it is
  final String? ticketId;

  /// a page of the workbench the phone does not have yet (「插件设置」, 我的账号, 执行器)
  final VoidCallback onUnbuilt;

  @override
  ConsumerState<PluginWebView> createState() => _PluginWebViewState();
}

class _PluginWebViewState extends ConsumerState<PluginWebView> {
  late final WebViewController _web;
  late final String _host;
  var _opened = false;
  var _ready = false;
  String? _error;
  ({bool dark, String locale})? _look;

  @override
  void initState() {
    super.initState();
    _host = '${ref.read(sessionConfigProvider).baseUrl}/app-host/mobile.html';
    _web = WebViewController()
      ..setJavaScriptMode(JavaScriptMode.unrestricted)
      ..setBackgroundColor(const Color(0x00000000))
      ..addJavaScriptChannel('CloudcraftHost', onMessageReceived: (m) => _onMessage(m.message))
      ..setNavigationDelegate(
        NavigationDelegate(
          // the host page stays where it is; the sandbox and the interface load in its frames
          onNavigationRequest: (r) =>
              !r.isMainFrame || r.url == _host ? NavigationDecision.navigate : NavigationDecision.prevent,
          onPageFinished: (url) {
            if (url == _host) _open();
          },
          onWebResourceError: (e) {
            if (e.isForMainFrame ?? true) setState(() => _error = e.description);
          },
        ),
      )
      ..loadRequest(Uri.parse(_host));
  }

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    final look = (dark: context.ccDark, locale: ref.read(authProvider.notifier).locale);
    if (_look != null && look != _look && _opened) {
      _js('ccAppHost.set(${jsonEncode({'dark': look.dark, 'locale': look.locale})})');
    }
    _look = look;
  }

  void _reload() {
    setState(() {
      _error = null;
      _ready = false;
      _opened = false;
    });
    _web.loadRequest(Uri.parse(_host));
  }

  Future<void> _js(String code) => _web.runJavaScript(code).catchError((Object _) {});

  void _open() {
    if (_opened) return;
    _opened = true;
    final look = _look!;
    _js(
      'ccAppHost.open(${jsonEncode({
        'app_url': widget.page.sandboxUrl,
        'html': widget.opening.html,
        'context': {...widget.opening.context, 'focus': widget.focus},
        'dark': look.dark,
        'skin': null,
        'locale': look.locale,
        'focus': widget.focus,
        'safe_area': {'top': 0, 'right': 0, 'bottom': 0, 'left': 0},
        'texts': {'no_project': L.of(context).plAppNoProject, 'timeout': L.of(context).plAppTimeout},
      })})',
    );
  }

  Future<void> _onMessage(String raw) async {
    final m = jsonDecode(raw) as Map<String, dynamic>;
    switch (m['type']) {
      case 'state':
        final s = m['state'];
        if (!mounted) return;
        setState(() {
          if (s == 'ready') {
            _ready = true;
            // it answered after the time limit: show it
            _error = null;
          } else {
            _error = (s as Map)['error'] as String?;
          }
        });
      case 'call':
        final id = m['id'] as int;
        Map<String, Object?> reply;
        try {
          reply = {
            'result': await ref
                .read(pluginCallsProvider)
                .call(
                  widget.page.view.moduleId,
                  m['name'] as String,
                  (m['arguments'] as Map?)?.cast<String, dynamic>(),
                  m['project_id'] as String,
                  ticketId: widget.ticketId,
                ),
          };
        } on PluginRefusal catch (e) {
          reply = {
            'error': {'text': e.text, 'code': e.code},
          };
        }
        if (mounted) await _js('ccAppHost.reply($id, ${jsonEncode(reply)})');
      case 'link':
        final url = m['url'] as String;
        if (url == _accountsLink) {
          if (mounted) {
            await Navigator.of(context).push(CupertinoPageRoute<void>(builder: (_) => const AccountPage()));
          }
        } else if (_isAppLink(url)) {
          widget.onUnbuilt();
        } else if (RegExp(r'^https?://', caseSensitive: false).hasMatch(url)) {
          await launchUrl(Uri.parse(url), mode: LaunchMode.externalApplication);
        }
      case 'log':
        debugPrint('[${widget.page.view.moduleId}] ${jsonEncode(m['data'])}');
    }
  }

  @override
  Widget build(BuildContext context) {
    if (_error != null) return PluginFailed(text: _error!, onRetry: _reload);
    return Stack(
      children: [
        Positioned.fill(child: WebViewWidget(controller: _web)),
        if (!_ready) const Center(child: CupertinoActivityIndicator()),
      ],
    );
  }
}

/// 插件页面没打开: what went wrong, and 重试.
class PluginFailed extends StatelessWidget {
  const PluginFailed({super.key, required this.text, required this.onRetry});
  final String text;
  final VoidCallback onRetry;

  @override
  Widget build(BuildContext context) {
    final c = context.cc;
    final l = L.of(context);
    return Center(
      child: Padding(
        padding: const EdgeInsets.all(32),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            Text(
              l.mPluginLoadFailed,
              style: TextStyle(fontSize: 16, fontWeight: FontWeight.w700, color: c.text),
            ),
            const SizedBox(height: 6),
            Text(
              text,
              textAlign: TextAlign.center,
              style: TextStyle(fontSize: 13, color: c.text2),
            ),
            const SizedBox(height: 12),
            CupertinoButton(onPressed: onRetry, child: Text(l.plRetry)),
          ],
        ),
      ),
    );
  }
}
