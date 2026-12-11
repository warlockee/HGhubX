// 旧版桌面数据迁移的测试：dart run tool/test_legacy.dart <leveldb 目录>...（目录由 scratch 里的 classic-level 脚本生成）
import 'dart:io';

import 'package:hghubx_flutter/desktop/legacy.dart';

Future<void> main(List<String> dirs) async {
  var fail = 0;
  for (final d in dirs) {
    final j = await scanLevelDbForTest(Directory(d));
    final favs = j?['favs'];
    final ok = favs is List && favs.last == 300 && (j!['history'] as List).length == 400;
    print('${ok ? 'ok  ' : 'FAIL'} $d  favs=$favs  volume=${j?['volume']} searchHist=${j?['searchHist']}');
    if (!ok) fail++;
  }
  exit(fail);
}
