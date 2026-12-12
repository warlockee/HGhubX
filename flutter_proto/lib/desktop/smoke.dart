// 冒烟测试用（桌面：.github/workflows/desktop.yml、scripts/desktop/build-mac.sh；iOS 模拟器：scripts/ios/）：只有设置了下面的环境变量才生效，平时什么都不做。
//   HAZEL_SMOKE_SERVER  测试服务器地址（scripts/android/test-server.mjs --quick）
//   HAZEL_SMOKE_CODE    连接码；没登录时自动登录
//   HAZEL_SMOKE_OUT     视频真的放起来（过了 3 秒）后往这个文件写一行，CI 据此判断能放
// iOS 上 Platform.environment 是空的，所以也认编译时的 --dart-define（同名，只有 SERVER 和 CODE）；
// 这时报告写到应用自己的 tmp/hazel-smoke.txt（scripts/ios/sim-smoke.sh 从模拟器的应用目录里读）。
import 'dart:io';

import '../api.dart';
import '../store.dart';

final _env = Platform.environment;
String _get(String k, String fallback) => (_env[k] ?? '').isNotEmpty ? _env[k]! : fallback;
final _server = _get('HAZEL_SMOKE_SERVER', const String.fromEnvironment('HAZEL_SMOKE_SERVER'));
final bool smoke = _server.isNotEmpty;
final _out = _get('HAZEL_SMOKE_OUT', smoke ? '${Directory.systemTemp.path}/hazel-smoke.txt' : '');

Future<void> smokeLogin() async {
  // 已经连着测试服务器就不用再登录；连着别的服务器要换成测试服务器
  if (!smoke || (Store.i.api != null && Store.i.server == _server)) return;
  try {
    final a = Api(_server);
    await a.login(_get('HAZEL_SMOKE_CODE', const String.fromEnvironment('HAZEL_SMOKE_CODE')));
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
  if (_out.isEmpty) return;
  try {
    File(_out).writeAsStringSync('$line\n', mode: FileMode.append, flush: true);
  } catch (_) {}
}
