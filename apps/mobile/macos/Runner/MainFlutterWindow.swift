import Cocoa
import FlutterMacOS

class MainFlutterWindow: NSWindow {
  override func awakeFromNib() {
    let flutterViewController = FlutterViewController()
    // The desktop build previews the phone app: open at an iPhone's size (points).
    self.contentViewController = flutterViewController
    self.setContentSize(NSSize(width: 393, height: 852))
    self.center()

    RegisterGeneratedPlugins(registry: flutterViewController)

    super.awakeFromNib()
  }
}
