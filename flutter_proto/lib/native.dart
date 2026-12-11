// 原生通道 "hghubx/native" 的 Dart 封装（实现见 android/app/src/main/kotlin/com/hghubx/app/MainActivity.kt）。
import 'dart:async';
import 'dart:io';

import 'package:flutter/services.dart';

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

  static Future<Map<String, dynamic>> info() async =>
      android ? Map<String, dynamic>.from(await _ch.invokeMethod('getInfo')) : <String, dynamic>{'versionCode': 0, 'versionName': 'dev'};

  static Future<void> install(String path) => _ch.invokeMethod('install', {'path': path});
  static Future<void> openInstallSettings() => _ch.invokeMethod('openInstallSettings');

  static Future<Map<String, dynamic>?> exitInfo() async =>
      android ? Map<String, dynamic>.from(await _ch.invokeMethod('exitInfo')) : null;
  static Future<void> ackExitInfo(int newest) => _ch.invokeMethod('ackExitInfo', {'newest': newest});

  /// 旧版（Tauri）的 session.json / source.json / localStorage 原文；没有就是 null
  static Future<Map<String, dynamic>> legacyState() async =>
      android ? Map<String, dynamic>.from(await _ch.invokeMethod('legacyState')) : <String, dynamic>{};
  static Future<void> legacyDone() async => android ? _ch.invokeMethod('legacyDone') : null;

  /// landscape / portrait / auto
  static Future<void> orientation(String mode) => _quiet('orientation', {'mode': mode});

  static Future<void> vibrate([int ms = 20]) => _quiet('vibrate', {'ms': ms});

  /// 锦上添花的调用（震动、转屏）：失败了也不影响使用，别抛出去
  static Future<void> _quiet(String method, Map args) async {
    if (!android) return;
    try {
      await _ch.invokeMethod(method, args);
    } catch (_) {}
  }
}
