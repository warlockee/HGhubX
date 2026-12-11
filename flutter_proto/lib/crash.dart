// 崩溃上报：上次以来系统记录的异常退出（崩溃 / 原生崩溃 / 无响应 / 前台被杀）和 Java 层崩溃堆栈，
// 每次启动登录后 4 秒发一次到 <server>/k/<会话>/diag/report（格式与旧版相同，服务端不用改）。
// 发成功才标记已报；失败下次启动再发。只发到自己的服务器。
import 'dart:io';

import 'desktop/crashlog.dart';
import 'desktop/theme.dart';
import 'native.dart';
import 'store.dart';

class CrashReport {
  static bool _sent = false;

  static Future<void> sendOnce() async {
    if (_sent) return;
    if (isDesktop) return _sendDesktop();
    if (!Native.android) return;
    _sent = true;
    final api = Store.i.api;
    if (api == null) return;
    try {
      final info = await Native.exitInfo();
      if (info == null) return;
      final exits = info['exits'] as List? ?? const [];
      final java = info['javaCrash'];
      if (exits.isEmpty && java == null) return;
      final app = await Native.info();
      final ok = await api.diagReport({
        'app': app['versionName'],
        'os': 'android',
        'exits': exits,
        'renderGone': null,
        'javaCrash': java,
        'exitInfoError': info['exitInfoError'],
        'device': info['device'],
      });
      if (ok) await Native.ackExitInfo((info['newest'] as num?)?.toInt() ?? 0);
    } catch (_) {}
  }

  static Future<void> _sendDesktop() async {
    _sent = true;
    final api = Store.i.api;
    if (api == null) return;
    try {
      final errs = await readCrashes();
      if (errs.isEmpty) return;
      final app = await Native.info();
      final ok = await api.diagReport({
        'app': app['versionName'],
        'os': Platform.operatingSystem,
        'osVersion': Platform.operatingSystemVersion,
        'dartErrors': errs,
      });
      if (ok) await clearCrashes();
    } catch (_) {}
  }
}
