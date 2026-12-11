// 原生通道 "hghubx/native" 的 Dart 封装（实现见 android/app/src/main/kotlin/com/hghubx/app/MainActivity.kt；
// iOS 只实现了 physical，见 ios/Runner/AppDelegate.swift，转屏和震动用 Flutter 自带的）。
import 'dart:async';
import 'dart:io';

import 'package:flutter/services.dart';
import 'package:package_info_plus/package_info_plus.dart';

import 'desktop/legacy.dart';

const _ch = MethodChannel('hghubx/native');

class Native {
  static bool get android => Platform.isAndroid;

  static final _physical = StreamController<String>.broadcast();
  /// 手机实际朝向（landscape / portrait）变化；界面锁着方向，靠它决定要不要自动进出全屏
  static Stream<String> get physical {
    _listen();
    return _physical.stream;
  }

  static bool _listening = false;
  static void _listen() {
    if (_listening) return;
    _listening = true;
    _ch.setMethodCallHandler((call) async {
      if (call.method == 'physical') _physical.add('${call.arguments}');
    });
  }

  static Future<Map<String, dynamic>> info() async {
    if (android) return Map<String, dynamic>.from(await _ch.invokeMethod('getInfo'));
    final p = await PackageInfo.fromPlatform();
    return {
      'versionCode': int.tryParse(p.buildNumber) ?? 0,
      'versionName': p.version,
      'model': Platform.operatingSystemVersion,
      'sdk': 0,
      'abi': Platform.version.split('"').last.trim(),
    };
  }

  static Future<void> install(String path) => _ch.invokeMethod('install', {'path': path});
  static Future<void> openInstallSettings() => _ch.invokeMethod('openInstallSettings');

  static Future<Map<String, dynamic>?> exitInfo() async =>
      android ? Map<String, dynamic>.from(await _ch.invokeMethod('exitInfo')) : null;
  static Future<void> ackExitInfo(int newest) => _ch.invokeMethod('ackExitInfo', {'newest': newest});

  /// 旧版（Tauri）的 session.json / source.json / localStorage 原文；没有就是 null
  static Future<Map<String, dynamic>> legacyState() async => android
      ? Map<String, dynamic>.from(await _ch.invokeMethod('legacyState'))
      : (Platform.isWindows || Platform.isMacOS)
          ? await desktopLegacyState()
          : <String, dynamic>{};
  /// 桌面版不删旧版的文件：旧版可能还装着，用户自己卸载
  static Future<void> legacyDone() async => android ? _ch.invokeMethod('legacyDone') : null;

  /// landscape / portrait / auto
  static Future<void> orientation(String mode) async {
    if (Platform.isIOS) {
      // 引擎会自己调 requestGeometryUpdate 转过去
      return SystemChrome.setPreferredOrientations(switch (mode) {
        'landscape' => [DeviceOrientation.landscapeLeft, DeviceOrientation.landscapeRight],
        'portrait' => [DeviceOrientation.portraitUp],
        _ => DeviceOrientation.values,
      });
    }
    return _quiet('orientation', {'mode': mode});
  }

  static Future<void> vibrate([int ms = 20]) async {
    if (Platform.isIOS) return HapticFeedback.lightImpact();
    return _quiet('vibrate', {'ms': ms});
  }

  /// 锦上添花的调用（震动、转屏）：失败了也不影响使用，别抛出去
  static Future<void> _quiet(String method, Map args) async {
    if (!android) return;
    try {
      await _ch.invokeMethod(method, args);
    } catch (_) {}
  }
}
