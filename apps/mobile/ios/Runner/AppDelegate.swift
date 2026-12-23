import Flutter
import UIKit
import UserNotifications

@main
@objc class AppDelegate: FlutterAppDelegate, FlutterImplicitEngineDelegate {
  override func application(
    _ application: UIApplication,
    didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]?
  ) -> Bool {
    // FlutterAppDelegate hands notification events on to plugins (PushBridge below)
    UNUserNotificationCenter.current().delegate = self
    return super.application(application, didFinishLaunchingWithOptions: launchOptions)
  }

  func didInitializeImplicitFlutterEngine(_ engineBridge: FlutterImplicitEngineBridge) {
    GeneratedPluginRegistrant.register(with: engineBridge.pluginRegistry)
    if let r = engineBridge.pluginRegistry.registrar(forPlugin: "PushBridge") {
      PushBridge.register(with: r)
    }
    if let r = engineBridge.pluginRegistry.registrar(forPlugin: "ClipboardProbe") {
      ClipboardProbe.register(with: r)
    }
  }
}

/// Lock-screen pushes (07 M3e), channel `cc/push`; the Dart side is lib/core/push.dart.
///   register → asks to notify, then the APNs token (hex) or nil when not allowed or no token came
///   takeTap  → the push that opened the app, once ({ref_type, ref_id, workspace_id} from its `cc` part)
///   tapped   → sent to Dart when a push is opened while the app runs
final class PushBridge: NSObject, FlutterPlugin {
  private let channel: FlutterMethodChannel
  private var pendingToken: FlutterResult?
  private var launchTap: [String: Any]?
  private var dartReady = false

  init(channel: FlutterMethodChannel) {
    self.channel = channel
  }

  static func register(with registrar: FlutterPluginRegistrar) {
    let channel = FlutterMethodChannel(name: "cc/push", binaryMessenger: registrar.messenger())
    let bridge = PushBridge(channel: channel)
    registrar.addMethodCallDelegate(bridge, channel: channel)
    registrar.addApplicationDelegate(bridge)
  }

  func handle(_ call: FlutterMethodCall, result: @escaping FlutterResult) {
    switch call.method {
    case "register":
      UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .badge, .sound]) { granted, _ in
        DispatchQueue.main.async {
          guard granted else { return result(nil) }
          self.pendingToken?(nil)
          self.pendingToken = result
          UIApplication.shared.registerForRemoteNotifications()
        }
      }
    case "takeTap":
      dartReady = true
      result(launchTap)
      launchTap = nil
    default:
      result(FlutterMethodNotImplemented)
    }
  }

  func application(_ application: UIApplication, didRegisterForRemoteNotificationsWithDeviceToken deviceToken: Data) {
    pendingToken?(deviceToken.map { String(format: "%02x", $0) }.joined())
    pendingToken = nil
  }

  func application(_ application: UIApplication, didFailToRegisterForRemoteNotificationsWithError error: Error) {
    pendingToken?(nil)
    pendingToken = nil
  }

  // a push while the app is open still shows as a banner
  func userNotificationCenter(
    _ center: UNUserNotificationCenter,
    willPresent notification: UNNotification,
    withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void
  ) {
    completionHandler([.banner, .list, .sound])
  }

  func userNotificationCenter(
    _ center: UNUserNotificationCenter,
    didReceive response: UNNotificationResponse,
    withCompletionHandler completionHandler: @escaping () -> Void
  ) {
    let cc = response.notification.request.content.userInfo["cc"] as? [String: Any] ?? [:]
    if dartReady {
      channel.invokeMethod("tapped", arguments: cc)
    } else {
      launchTap = cc
    }
    completionHandler()
  }
}

/// Copied invitations (07 M3g), channel `cc/clipboard`; the Dart side is lib/core/invite.dart.
///   probe → {count, link}: the pasteboard's change count, and whether it probably holds a web link.
/// Neither reads the text, so iOS shows no paste prompt; Dart reads only a new link (find_invitation).
final class ClipboardProbe: NSObject, FlutterPlugin {
  static func register(with registrar: FlutterPluginRegistrar) {
    let channel = FlutterMethodChannel(name: "cc/clipboard", binaryMessenger: registrar.messenger())
    registrar.addMethodCallDelegate(ClipboardProbe(), channel: channel)
  }

  func handle(_ call: FlutterMethodCall, result: @escaping FlutterResult) {
    guard call.method == "probe" else { return result(FlutterMethodNotImplemented) }
    let board = UIPasteboard.general
    let count = board.changeCount
    guard board.hasStrings || board.hasURLs else { return result(["count": count, "link": false]) }
    board.detectPatterns(for: [.probableWebURL]) { found in
      let link = (try? found.get())?.contains(.probableWebURL) ?? false
      DispatchQueue.main.async { result(["count": count, "link": link]) }
    }
  }
}
