import Flutter
import UIKit

@main
@objc class AppDelegate: FlutterAppDelegate, FlutterImplicitEngineDelegate {
  override func application(
    _ application: UIApplication,
    didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]?
  ) -> Bool {
    return super.application(application, didFinishLaunchingWithOptions: launchOptions)
  }

  func didInitializeImplicitFlutterEngine(_ engineBridge: FlutterImplicitEngineBridge) {
    GeneratedPluginRegistrant.register(with: engineBridge.pluginRegistry)
    if let r = engineBridge.pluginRegistry.registrar(forPlugin: "HGNative") {
      HGNative.shared.attach(r.messenger())
    }
  }
}

/// 原生通道 "hghubx/native" 的 iOS 部分：只报手机实际朝向（界面锁着竖屏时，横过来自动进全屏）。
/// 别的方法（转屏、震动）在 Dart 里用 Flutter 自带的；安卓专用的（装 APK、旧版数据）Dart 那边不会在 iOS 上调。
final class HGNative {
  static let shared = HGNative()
  private var channel: FlutterMethodChannel?
  private var last = ""

  func attach(_ messenger: FlutterBinaryMessenger) {
    let ch = FlutterMethodChannel(name: "hghubx/native", binaryMessenger: messenger)
    ch.setMethodCallHandler { _, result in result(FlutterMethodNotImplemented) }
    channel = ch
    UIDevice.current.beginGeneratingDeviceOrientationNotifications()
    NotificationCenter.default.addObserver(
      forName: UIDevice.orientationDidChangeNotification, object: nil, queue: .main
    ) { [weak self] _ in self?.report() }
  }

  private func report() {
    let o: String
    switch UIDevice.current.orientation {
    case .landscapeLeft, .landscapeRight: o = "landscape"
    case .portrait: o = "portrait"
    default: return  // 平放、倒过来：不算
    }
    if o == last { return }
    last = o
    channel?.invokeMethod("physical", arguments: o)
  }
}
