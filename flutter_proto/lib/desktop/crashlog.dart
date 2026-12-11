// 桌面版崩溃记录：没接住的 Dart 异常写进应用数据目录的 crash.log（一行一条 JSON，最多留 64KB），
// 下次启动登录后由 crash.dart 发到自己的服务器，发成功就删掉。
import 'dart:convert';
import 'dart:io';
import 'dart:ui';

import 'package:flutter/foundation.dart';
import 'package:path_provider/path_provider.dart';

File? _file;

Future<File> crashFile() async => _file ??= File('${(await getApplicationSupportDirectory()).path}${Platform.pathSeparator}crash.log');

void _write(Object error, StackTrace? stack) {
  crashFile().then((f) async {
    try {
      if (await f.exists() && await f.length() > 64 * 1024) return;
      final line = jsonEncode({'t': DateTime.now().toIso8601String(), 'error': _cut('$error'), 'stack': '$stack'.split('\n').take(40).join('\n')});
      await f.writeAsString('$line\n', mode: FileMode.append, flush: true);
    } catch (_) {}
  });
}

String _cut(String s) => s.length > 2000 ? s.substring(0, 2000) : s;

void installDeskCrashLog() {
  final prev = FlutterError.onError;
  FlutterError.onError = (d) {
    prev?.call(d);
    if (!d.silent) _write(d.exception, d.stack);
  };
  PlatformDispatcher.instance.onError = (e, s) {
    _write(e, s);
    return true;
  };
}

/// 读出并在发送成功后删除
Future<List<Map>> readCrashes() async {
  final f = await crashFile();
  if (!await f.exists()) return const [];
  final out = <Map>[];
  for (final l in await f.readAsLines()) {
    try {
      out.add(jsonDecode(l) as Map);
    } catch (_) {}
  }
  return out;
}

Future<void> clearCrashes() async {
  try {
    await (await crashFile()).delete();
  } catch (_) {}
}
