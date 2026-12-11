// CI 冒烟测试用（.github/workflows/desktop.yml）：只有设置了下面的环境变量才生效，平时什么都不做。
//   HGHUBX_SMOKE_SERVER  测试服务器地址（scripts/android/test-server.mjs --quick）
//   HGHUBX_SMOKE_CODE    连接码；没登录时自动登录
//   HGHUBX_SMOKE_OUT     视频真的放起来（过了 3 秒）后往这个文件写一行，CI 据此判断 mpv 能放
import 'dart:io';

import '../api.dart';
import '../store.dart';

final _env = Platform.environment;
final bool smoke = (_env['HGHUBX_SMOKE_SERVER'] ?? '').isNotEmpty;

Future<void> smokeLogin() async {
  if (!smoke || Store.i.api != null) return;
  try {
    final a = Api(_env['HGHUBX_SMOKE_SERVER']!);
    await a.login(_env['HGHUBX_SMOKE_CODE'] ?? '');
    Store.i.signedIn(a, await a.me());
  } catch (e) {
    smokeReport('login failed: $e');
  }
}

bool _played = false;
void smokePlaying(String title, double pos) {
  if (!smoke || _played || pos < 3) return;
  _played = true;
  smokeReport('playing "$title" at ${pos.toStringAsFixed(1)}s');
}

void smokeReport(String line) {
  final out = _env['HGHUBX_SMOKE_OUT'];
  if (out == null || out.isEmpty) return;
  try {
    File(out).writeAsStringSync('$line\n', mode: FileMode.append, flush: true);
  } catch (_) {}
}
