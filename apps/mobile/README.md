# 云匠手机端（Flutter）

iOS / Android 一套代码（`06` §1.3）。界面照 `reference/images/` 的「移动端-*」定稿图。

## 用哪个 Flutter

本项目固定 `.flutter-version` 里的版本（目前 3.50.2），装在 `~/development/flutter-<版本>`，**不动本机已有的 Flutter**（别的项目在用）。所有命令走仓库里的包装脚本：

```bash
git clone --depth 1 --branch "$(cat apps/mobile/.flutter-version)" https://github.com/flutter/flutter.git ~/development/flutter-"$(cat apps/mobile/.flutter-version)"
tools/mobile/bin/flutter --version
```

SDK 放在别处时设 `CC_FLUTTER_SDK=<目录>`。仓库根的 `.mcp.json` 用同一个 SDK 起 Dart 与 Flutter 的 MCP 服务（`dart mcp-server`），AI 工具能热重载、看组件树、读运行错误。

## 生成物

接口客户端、颜色尺寸常量、词条都是生成的，不进仓库。第一次和每次改了 `openapi.json`、`tokens/theme.css`、`i18n/*.json` 后：

```bash
pnpm mobile:gen
```

它做这几件事（`tools/mobile/gen.ts`）：

- `openapi.json` → `lib/api/`（swagger_parser + retrofit / dio，根客户端 `CcApi`）
- `tokens/theme.css` → `lib/gen/tokens.dart`（`CcColors.light / dark`、`CcSize`、`CcBlur`、壁纸光斑）
- `i18n/zh-CN.json`、`en-US.json` → `lib/l10n/`（词条键转成驼峰，`L.of(context).xxx`）
- `packages/ui-kit` 的图标 → `assets/`

桌面图标是例外，导出后要提交：`reference/src/v5/logo.svg` 改了才要重跑 `pnpm mobile:icons`（`tools/mobile/icons.ts`，用本机的 Google Chrome 画），不要手工改图标 PNG。覆盖安装后，iOS 锁屏通知可能还显示旧图标（系统缓存），重启手机或模拟器就好。

## 运行

```bash
cd apps/mobile && ../../tools/mobile/bin/flutter run -d macos
```

默认连 `http://127.0.0.1:4100`（本机 cc-app），换地址用 `--dart-define=CC_SERVER=<地址>`。Android 模拟器里本机是 `10.0.2.2`。Mac 桌面版只用来预览：窗口按 iPhone 大小打开，语言和亮暗跟系统（`--args -AppleLanguages "(zh-Hans)"` 可临时切中文）。

## 打安卓包、装到手机

先 `pnpm mobile:gen`，再带上手机要连的服务端地址打包；不带就连手机自己的 `127.0.0.1`，打不开：

```bash
cd apps/mobile && ../../tools/mobile/bin/flutter build apk --release --target-platform android-arm64 --dart-define=CC_SERVER=https://cloudcraft.taila1df34.ts.net
```

包在 `build/app/outputs/flutter-apk/app-release.apk`。手机打开 USB 调试后用 `adb install -r <包>` 装；小米手机还要在开发者选项里打开「USB 安装」，并在手机弹出的确认框里点安装。

- 新拉的代码或新开的工作目录先跑 `pnpm mobile:gen`，不然报 `The 'arb-dir' directory … does not exist`。
- 第一次要下载 Gradle 和安卓依赖。断线（`Remote host terminated the handshake`）时直接重跑，下好的有缓存；Gradle 不认 `HTTPS_PROXY`，要走代理就设 `GRADLE_OPTS="-Dhttps.proxyHost=127.0.0.1 -Dhttps.proxyPort=<端口>"`。
- 构建工具的版本（Gradle、安卓构建插件、Kotlin）跟 Flutter 自带的模板走，换 Flutter 版本时一起换，不然打不出包。
- 正式包现在用打包这台电脑的调试密钥签名，只给自己人试用；换一台电脑打的包要先卸载旧的才能装。

## 测试

```bash
cd apps/mobile && ../../tools/mobile/bin/flutter test
```

`test/app_test.dart` 用一个假服务端走完登录到首页：密码错误显示服务端的提示、登录后按「等谁」分组显示我的单、访问令牌过期时续签一次再重发请求。
