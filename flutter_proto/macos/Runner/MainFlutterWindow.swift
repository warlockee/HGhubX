import Cocoa
import FlutterMacOS
import window_manager

class MainFlutterWindow: NSWindow {
  /// 应用自己画的标题栏高度（lib/desktop/shell.dart 的 DeskTitleBar），红绿灯在这个高度里垂直居中
  private let titleBarHeight: CGFloat = 44
  /// 红绿灯第一个按钮的左边距（和旧版桌面端一样）
  private let trafficLightX: CGFloat = 14

  override func awakeFromNib() {
    let flutterViewController = FlutterViewController()
    let windowFrame = self.frame
    self.contentViewController = flutterViewController
    self.setFrame(windowFrame, display: true)

    RegisterGeneratedPlugins(registry: flutterViewController)

    // 系统每次重新布局标题栏（改大小、退出全屏、切换主窗口）都会把红绿灯放回默认位置，跟着再摆一次
    for name in [NSWindow.didResizeNotification, NSWindow.didExitFullScreenNotification, NSWindow.didBecomeKeyNotification, NSWindow.didResignKeyNotification] {
      NotificationCenter.default.addObserver(self, selector: #selector(layoutTrafficLights), name: name, object: self)
    }

    super.awakeFromNib()
  }

  // window_manager：窗口先不显示，等 Dart 那边设好大小和样式再显示（不闪）
  override public func order(_ place: NSWindow.OrderingMode, relativeTo otherWin: Int) {
    super.order(place, relativeTo: otherWin)
    hiddenWindowAtLaunch()
    DispatchQueue.main.async { self.layoutTrafficLights() }
  }

  @objc func layoutTrafficLights() {
    if styleMask.contains(.fullScreen) { return }
    guard let close = standardWindowButton(.closeButton), let container = close.superview?.superview else { return }
    var bar = container.frame
    if bar.height != titleBarHeight {
      bar.size.height = titleBarHeight
      bar.origin.y = frame.height - titleBarHeight
      container.frame = bar
    }
    let buttons: [NSWindow.ButtonType] = [.closeButton, .miniaturizeButton, .zoomButton]
    for (i, kind) in buttons.enumerated() {
      guard let b = standardWindowButton(kind) else { continue }
      let spacing = b.frame.width + 6
      b.setFrameOrigin(NSPoint(x: trafficLightX + CGFloat(i) * spacing, y: (titleBarHeight - b.frame.height) / 2))
    }
  }
}
