# 手机端（Flutter）· 给 AI 的开发须知

仓库根 `CLAUDE.md` 的规则照样适用（按章节读文档、界面文案走词条、亮暗对照交付、不合并 PR）。这里只写手机端特有的事，2026-12-05 M3b 时整理。

## 1. Flutter SDK：只用单独装的那个

- **本机 PATH 上的 `flutter`（`~/development/flutter`，3.38）别的项目在用，不升级、不 `flutter upgrade`、不改它的任何东西。**
- 本项目用 `.flutter-version` 里的版本（3.50.2），装在 `~/development/flutter-<版本>`。所有命令都走包装脚本：`tools/mobile/bin/flutter`、`tools/mobile/bin/dart`（在 `apps/mobile` 里就是 `../../tools/mobile/bin/flutter`）。直接敲 `flutter` 会用到旧版，生成和编译都会出错。
- 没装时：`git clone --depth 1 --branch 3.50.2 https://github.com/flutter/flutter.git ~/development/flutter-3.50.2`；装在别处用 `CC_FLUTTER_SDK` 指过去。没装的机器上 `pnpm verify` 会跳过手机端检查并写明。
- 升级版本：另 clone 一个新目录，改 `.flutter-version`，跑一遍生成和测试，旧目录留着。

## 2. 先生成，再编译

- 接口客户端 `lib/api/`、颜色尺寸 `lib/gen/tokens.dart`、词条 `lib/l10n/`、`*.g.dart`、`assets/` 都是生成物，**不进仓库、不手改**。新检出或改了 `openapi.json`、`tokens/theme.css`、`i18n/*.json` 后跑 `pnpm mobile:gen`（在仓库根，Node 24）。
- 接口缺字段或类型不对：改服务端路由的 TypeBox → `pnpm gen` → `pnpm mobile:gen`，不在 Dart 里补。新用到的接口先在 `apps/server/src/openapi.test.ts` 的清单里补返回类型。
- 加文案：在 `i18n/zh-CN.json`、`en-US.json`、`en-US.source.json`（带指纹）加同一个键，`pnpm i18n:check` 过了再 `pnpm mobile:gen`。键名转驼峰：`m.home.retry` → `L.of(context).mHomeRetry`。不要跑 `pnpm i18n:sync`（会调模型翻译）。
- 读代码时不读生成物（`lib/api/**`、`lib/l10n/app_localizations*.dart` 很大）；要看某个模型只 grep 那个文件。

## 3. 写代码的约定

- **界面库用 `package:cupertino_ui/cupertino_ui.dart`**，不 import `package:flutter/material.dart` 或 `cupertino.dart`（3.47 起弃用）。定稿图是 iOS 风格，不引 Material。
- 颜色、尺寸只用 token：`context.cc.xxx`（`lib/core/theme.dart`，亮暗自动切）、`CcSize`、`CcBlur`；不写 `Color(0x...)` 字面量（透明除外）。
- 现成组件在 `lib/ui/widgets.dart`（`CcGlass` 毛玻璃、`CcInput`、`CcSegmented`、`CcPrimaryButton`、`CcAvatar`、`CcCount`……）和 `lib/ui/tab_bar.dart`（浮动底栏）；新页面先用这些，不够再扩展。
- **状态管理用 Riverpod 3（手写 provider，不用代码生成）**，理由见 `docs/02`「手机端骨架」。页面只读 provider，不直接调接口：登录状态 `authProvider`（`lib/core/session.dart`），任务列表 `workProvider`、底栏角标 `workWaitingProvider`（`lib/core/work.dart`；分组和第二行由服务端算好，手机不自己算）。新数据照这个样子加 provider；按编号取的（工单详情、评论）用 `family` + `autoDispose`；数据从哪来（接口、以后的本地库和实时流）只写在 provider 里。页面用 `ConsumerWidget` / `ConsumerStatefulWidget`，不再加 `ChangeNotifier`、Bloc 之类的第二套。
- 调接口只在 provider 里：`ref.read(apiProvider).<分组>.<方法>`，令牌、续签、语言头都在拦截器里。失败统一是 `ApiFailure`，`message` 已经是服务端按用户语言渲染好的话，直接显示；`offline` 时显示本地的「连不上服务」。几个请求一起发（`(a, b).wait`）也一样：`on Object catch (e) { throw ApiFailure.from(e); }` 就能拿到第一个失败的原因，不要单独接 `ParallelWaitError`（引入了 Riverpod 的文件里 `AsyncError` 是 Riverpod 的，写了也接不住）。
- 业务规则从 PC 端移植时照抄来源并注明（例：`lib/core/tickets.dart` 对应 `packages/workbench-ui/src/ticket-map.ts`），两边不一致时以 PC 为准。
- 自己定义的类型别和生成的模型重名（`Tone` 撞过 `api/models/tone.dart`，改成了 `RowTone`）。
- 没做的页面点了弹「手机端还没做」（`ShellPage._soon`），不留空壳页面。

## 4. 让 AI 能看见、能操作 app

- **Dart / Flutter MCP 服务**：仓库根 `.mcp.json` 用单独装的 SDK 起 `dart mcp-server`，新会话里批准后可用。常用工具：`launch_app` / `stop_app`、`hot_reload` / `hot_restart`、`get_widget_tree`、`get_runtime_errors`、`get_app_logs`、`flutter_driver`（点按钮、输入文字）、`run_tests`、`analyze_files`、`dart_format`、`pub_dev_search`。改完界面先 `hot_reload` + `get_runtime_errors`，比重新编译快得多。官方 `dart-flutter` 插件不要装：它用 PATH 上的旧 SDK。
- **Claude 桌面版的内置 iOS 模拟器面板**（`mcp__Claude_Code_iOS_Simulator__control`）：先 `attach` 打开面板，再编译 `../../tools/mobile/bin/flutter build ios --simulator --debug`，然后 `launch` `build/ios/iphonesimulator/Runner.app`；`screenshot`、`tap`、`text` 都能在后台做。模拟器里连本机服务直接用 `127.0.0.1:4100`。本机要先装 iOS 运行时（`xcodebuild -downloadPlatform iOS`，约 8 GB）。
  - 没有模拟器设备时先建一个：`xcrun simctl create "iPhone 17 Pro" "iPhone 17 Pro" <运行时 id>`（`xcrun simctl list runtimes` 查 id）；界面语言用 `xcrun simctl spawn <设备> defaults write -g AppleLanguages -array zh-Hans`，改完重启 app。
  - `text` 只往当前有焦点的输入框里打字：先 `tap` 输入框，截图确认有光标再打，不然字会丢。
  - `set_appearance` 后第一张截图可能还是旧主题，再截一次。
  - iOS 运行时和编译产物很占地方（运行时约 10 GB），磁盘剩不到几 GB 时编译会报 `No space left on device`；`build/` 可以随时删。
- **Mac 桌面预览**：`../../tools/mobile/bin/flutter build macos --debug`，再 `open -n build/macos/Build/Products/Debug/cloudcraft.app --args -AppleLanguages "(zh-Hans)"`（不加参数就跟系统语言）。窗口按 iPhone 大小打开，已经加了联网权限；钥匙串在没签名的桌面版里用不了，「记住我」会失效，属正常。
- **组件预览（Widget Previewer，3.47 起正式版）**：给返回组件的顶层函数加 `@Preview()`（`package:flutter/widget_previews.dart`），`../../tools/mobile/bin/flutter widget-preview start` 在浏览器里实时看，改代码自动刷新，适合单独调一个卡片的亮暗。
- **插件页（M3s）走查**：核心的预置市场 `CC_PLUGIN_MARKET` 要指向在跑的集成服务（它的 `CI_SIGNING_KEY` 取 `pnpm plugins:keys`），并在插件市场装上，才有 Token 费用等官方插件页；4100 被别的会话占着时另起一套（`CC_APP_PORT=4101 CC_APP_SANDBOX_PORT=4141`），编译时 `--dart-define=CC_SERVER=http://127.0.0.1:4101`。界面在 WebView 里，Flutter 的组件树看不到它，验证靠截图；首次打开 Token 费用要算 10 秒左右，截早了是「正在算费用…」。
- **离线走查（M3h）**：起一个本机 TCP 中转（如 127.0.0.1:4199 → 4100），编译时 `--dart-define=CC_SERVER=http://127.0.0.1:4199`；按 PID 停掉中转就是断网，再起就是联网（重连按 1 秒起翻倍、最多 30 秒）。断网时在本单 AI 排了队的话，联网前先撤回，不然联网就发出去、可能跑真模型。测试里用 `sqflite_common_ffi` 的内存库（见 `test/offline_test.dart`）。
- Android 模拟器里本机地址是 `10.0.2.2`：`--dart-define=CC_SERVER=http://10.0.2.2:4100`。

## 5. 测试

- `../../tools/mobile/bin/flutter test`。按功能写场景测试（参考 `test/app_test.dart`）：`ProviderScope(overrides: [sessionConfigProvider.overrideWithValue(SessionConfig(adapter: 假 HttpClientAdapter, keychain: MemoryTokenStore()))])` 当服务端，不起真服务、不用 mockito；断言状态用 `ProviderScope.containerOf(...).read(authProvider)`。
- 文案断言用 `lookupL(const Locale('zh'))` 取词条，不在测试里写死中文（服务端返回的报错除外）；设 `tester.platformDispatcher.localesTestValue` 切语言，`tester.view.physicalSize` 设成手机尺寸，不然长列表下半截不渲染。
- 有转圈动画时 `pumpAndSettle` 会卡死，用几次 `pump(Duration(milliseconds: 50))`。
- 格式化只格式化改过的文件，并且带 `-l 120`（`../../tools/mobile/bin/dart format -l 120 <文件>`）：不带就按 80 列把整个文件重排。
- 先 `flutter analyze`（零警告）再提交；`pnpm verify` 在改到手机端或它的生成来源时会重新生成并跑 analyze 和 test（`docs/07` §3.3）。

## 6. 交付

- 界面照 `reference/images/pages/移动端-*.png` 和 `reference/images/移动端-亮色/暗色.png`；交付时附实际页面和定稿图的亮暗并排截图（模拟器里切亮暗：`set_appearance`）。
- 截图和证据放 `~/.cloudcraft-dev/evidence/<任务号>/`，不进仓库。

## 7. 踩过的坑

- macOS 自带的 sed 不认 `\b`，批量改名用 `perl -pi -e`。
- `flutter_svg` 不认 SVG 里的 `<filter>`（会打印 `unhandled element <filter/>`），带滤镜的图标阴影要用 Flutter 画。
- 刷新令牌的请求要用不带拦截器的 Dio，但要沿用同一个 `httpClientAdapter`，不然测试里的假服务端收不到（M3b 测试抓到过）。
- iOS 默认不让 WebView 连明文 http：`ios/Runner/Info.plist` 的 ATS 只给 `localhost`、`127.0.0.1` 开了例外（含 `*.apps.localhost` 中转页），别改成全局放开。
- WebView 上面的浮层（如切换插件页）用 `CcGlass(overlay: true)`：毛玻璃模糊不到 WebView，半透明会透出界面文字。
- 测试里直接 `await` 走 Dio 的调用会卡住（假时钟），包在 `tester.runAsync` 里。
- macOS 构建要 `com.apple.security.network.client` 权限才能连服务（Debug 和 Release 两个 entitlements 都要有）。
- iOS 键盘收起时如果掉帧，引擎可能报来很大的负键盘高度（见过 -3674），直接拿 `viewInsets` 做边距会抛错，换页时整屏变红。`lib/app.dart` 已在根部收回合法范围，页面照常用 `MediaQuery`，不要绕过它直接读 `View.of(context).viewInsets`。红屏之后日志里的 `Looking up a deactivated widget's ancestor` 多半是后果，要找第一条报错。
