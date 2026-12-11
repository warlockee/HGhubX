// 从旧版桌面端（Tauri，标识 com.hghubx.app）读登录和本地数据，第一次启动时迁移用。
// - 登录：应用数据目录里的 session.json / source.json（和安卓旧版同样的格式）
// - 收藏 / 历史 / 队列 / 设置：WebView 的 localStorage（键 app_data_v1:default:library，旧键 hghubx_app_v1），
//   内容是 {"likes":…,"favs":…,"history":[{id,ep,t,dur,at}],…}
//   · Windows（WebView2）是 LevelDB：拼好日志记录、解压表里的块（Snappy）后找这个对象
//   · macOS（WKWebView）是 SQLite：用系统自带的 /usr/bin/sqlite3 读 ItemTable
//   同一份数据可能有好几个旧版本，按观看记录里最新的时间（at）挑。
// 测试：dart run tool/test_legacy.dart <LevelDB 目录>
import 'dart:convert';
import 'dart:io';

String? _home() => Platform.environment['HOME'] ?? Platform.environment['USERPROFILE'];

/// 旧版应用数据目录（session.json 所在）
List<Directory> _dataDirs() {
  if (Platform.isWindows) {
    final roaming = Platform.environment['APPDATA'], local = Platform.environment['LOCALAPPDATA'];
    return [if (roaming != null) Directory('$roaming\\com.hghubx.app'), if (local != null) Directory('$local\\com.hghubx.app')];
  }
  if (Platform.isMacOS) return [Directory('${_home()}/Library/Application Support/com.hghubx.app')];
  return [Directory('${_home()}/.local/share/com.hghubx.app')];
}

/// 旧版 WebView 存 localStorage 的目录
List<Directory> _storageDirs() {
  if (Platform.isWindows) {
    final local = Platform.environment['LOCALAPPDATA'];
    if (local == null) return const [];
    return [Directory('$local\\com.hghubx.app\\EBWebView\\Default\\Local Storage\\leveldb')];
  }
  if (Platform.isMacOS) {
    final h = _home();
    return [
      Directory('$h/Library/WebKit/com.hghubx.app/WebsiteData/LocalStorage'),
      Directory('$h/Library/WebKit/com.hghubx.app/WebsiteData/Default'),
    ];
  }
  return [Directory('${_home()}/.local/share/com.hghubx.app')];
}

Future<String?> _read(Directory d, String name) async {
  final f = File('${d.path}${Platform.pathSeparator}$name');
  try {
    return await f.exists() ? await f.readAsString() : null;
  } catch (_) {
    return null;
  }
}

/* ───────── 在一段文字里找旧版存的那个对象：{"likes":[…],"favs":[…],"history":[…],…} ───────── */

Iterable<Map> _objects(String text) sync* {
  for (final start in const ['{"likes":', '{"favs":']) {
    var from = 0;
    while (true) {
      final i = text.indexOf(start, from);
      if (i < 0) break;
      from = i + start.length;
      final end = _balanced(text, i);
      if (end < 0) continue;
      try {
        final j = jsonDecode(text.substring(i, end + 1));
        if (j is Map && j['favs'] is List && j['history'] is List) yield j;
      } catch (_) {}
    }
  }
}

/// 从 i 处的 { 开始，找配平的 }；找不到返回 -1
int _balanced(String text, int i) {
  var depth = 0;
  var inStr = false, esc = false;
  for (var k = i; k < text.length && k < i + 8000000; k++) {
    final c = text.codeUnitAt(k);
    if (inStr) {
      if (esc) {
        esc = false;
      } else if (c == 0x5C) {
        esc = true;
      } else if (c == 0x22) {
        inStr = false;
      }
    } else if (c == 0x22) {
      inStr = true;
    } else if (c == 0x7B) {
      depth++;
    } else if (c == 0x7D && --depth == 0) {
      return k;
    }
  }
  return -1;
}

String _utf16le(List<int> b, int from) {
  final units = <int>[];
  for (var i = from; i + 1 < b.length; i += 2) {
    units.add(b[i] | (b[i + 1] << 8));
  }
  return String.fromCharCodes(units);
}

/// Chromium 存 localStorage 的值：前缀 0x01 + Latin-1，或 0x00 + UTF-16LE；两种都试（UTF-16 的奇偶位置不确定，也都试）
Iterable<Map> _scanBytes(List<int> b) sync* {
  yield* _objects(latin1.decode(b, allowInvalid: true));
  yield* _objects(_utf16le(b, 0));
  yield* _objects(_utf16le(b, 1));
}

/// 同一份数据会有多个版本（日志里每次保存一份），按观看记录里最新的时间挑
int _stamp(Map j) {
  var best = 0;
  for (final h in j['history'] as List) {
    final at = h is Map ? h['at'] : null;
    if (at is num && at > best) best = at.toInt();
  }
  return best;
}

/* ───────── Windows：WebView2 的 LevelDB（.log 日志 + .ldb 表，表里的块多半用 Snappy 压缩） ───────── */

int _u32(List<int> b, int i) => b[i] | b[i + 1] << 8 | b[i + 2] << 16 | b[i + 3] << 24;

/// 日志文件：32KB 一块，每条记录可能被拆成 FIRST / MIDDLE / LAST 几段，拼回来
List<List<int>> _logRecords(List<int> b) {
  final out = <List<int>>[];
  var cur = <int>[];
  var block = 0;
  while (block < b.length) {
    var i = block;
    final end = block + 32768 < b.length ? block + 32768 : b.length;
    while (i + 7 <= end) {
      final len = b[i + 4] | b[i + 5] << 8, type = b[i + 6];
      if (type == 0 && len == 0) break; // 块尾的填充
      final s = i + 7, e = s + len;
      if (e > end) break;
      final data = b.sublist(s, e);
      if (type == 1) {
        out.add(data);
      } else if (type == 2) {
        cur = [...data];
      } else if (type == 3) {
        cur.addAll(data);
      } else if (type == 4) {
        cur.addAll(data);
        out.add(cur);
        cur = <int>[];
      }
      i = e;
    }
    block += 32768;
  }
  return out;
}

(int, int) _varint(List<int> b, int i) {
  var r = 0, shift = 0;
  while (i < b.length) {
    final c = b[i++];
    r |= (c & 0x7F) << shift;
    if (c < 0x80) break;
    shift += 7;
  }
  return (r, i);
}

List<int> _snappy(List<int> b) {
  var (n, i) = _varint(b, 0);
  final out = List<int>.filled(n, 0);
  var o = 0;
  while (i < b.length && o < n) {
    final tag = b[i++];
    switch (tag & 3) {
      case 0:
        var len = tag >> 2;
        if (len >= 60) {
          final extra = len - 59;
          len = 0;
          for (var k = 0; k < extra; k++) {
            len |= b[i + k] << (8 * k);
          }
          i += extra;
        }
        len += 1;
        out.setRange(o, o + len, b, i);
        o += len;
        i += len;
      default:
        int len, off;
        if ((tag & 3) == 1) {
          len = ((tag >> 2) & 7) + 4;
          off = ((tag >> 5) << 8) | b[i++];
        } else if ((tag & 3) == 2) {
          len = (tag >> 2) + 1;
          off = b[i] | b[i + 1] << 8;
          i += 2;
        } else {
          len = (tag >> 2) + 1;
          off = _u32(b, i);
          i += 4;
        }
        for (var k = 0; k < len; k++) {
          out[o + k] = out[o - off + k];
        }
        o += len;
    }
  }
  return out;
}

/// 读一个块（块后面跟 1 字节压缩类型 + 4 字节校验）
List<int> _block(List<int> b, int off, int size) {
  final raw = b.sublist(off, off + size);
  return b[off + size] == 1 ? _snappy(raw) : raw;
}

/// 表文件：从文件尾的索引找到每个数据块，解压出来
List<List<int>> _tableBlocks(List<int> b) {
  if (b.length < 48) return const [];
  final f = b.length - 48;
  var (_, i) = _varint(b, f); // metaindex offset
  (_, i) = _varint(b, i); // metaindex size
  final (io, i2) = _varint(b, i);
  final (isz, _) = _varint(b, i2);
  final index = _block(b, io, isz);
  final nRestarts = _u32(index, index.length - 4);
  final limit = index.length - 4 - 4 * nRestarts;
  final out = <List<int>>[];
  var p = 0;
  while (p < limit) {
    final (_, a) = _varint(index, p);
    final (nonShared, a2) = _varint(index, a);
    final (vlen, a3) = _varint(index, a2);
    final v = a3 + nonShared;
    final (bo, v2) = _varint(index, v);
    final (bs, _) = _varint(index, v2);
    try {
      out.add(_block(b, bo, bs));
    } catch (_) {}
    p = v + vlen;
  }
  return out;
}

Future<Map?> _fromLevelDb(Directory d) async {
  if (!await d.exists()) return null;
  Map? best;
  var bestAt = -1;
  await for (final e in d.list()) {
    if (e is! File) continue;
    final name = e.uri.pathSegments.last;
    if (!name.endsWith('.log') && !name.endsWith('.ldb')) continue;
    try {
      final b = await e.readAsBytes();
      final chunks = name.endsWith('.log') ? _logRecords(b) : _tableBlocks(b);
      for (final c in chunks) {
        for (final j in _scanBytes(c)) {
          final at = _stamp(j);
          if (at >= bestAt) {
            best = j;
            bestAt = at;
          }
        }
      }
    } catch (_) {}
  }
  return best;
}

/* ───────── macOS：WKWebView 的 localStorage 是 SQLite（ItemTable，值是 UTF-16），用系统自带的 sqlite3 读 ───────── */

Future<Map?> _fromWebKit(List<Directory> roots) async {
  Map? best;
  var bestAt = -1;
  for (final r in roots) {
    if (!await r.exists()) continue;
    await for (final e in r.list(recursive: true)) {
      if (e is! File) continue;
      final name = e.uri.pathSegments.last;
      if (!name.endsWith('.localstorage') && name != 'localstorage.sqlite3') continue;
      try {
        final q = await Process.run('/usr/bin/sqlite3', [
          '-readonly',
          e.path,
          "select hex(value) from ItemTable where key in ('app_data_v1:default:library','hghubx_app_v1') order by key='hghubx_app_v1';",
        ]);
        for (final line in '${q.stdout}'.split('\n')) {
          final h = line.trim();
          if (h.isEmpty) continue;
          final bytes = [for (var i = 0; i + 1 < h.length; i += 2) int.parse(h.substring(i, i + 2), radix: 16)];
          for (final j in [..._objects(_utf16le(bytes, 0)), ..._objects(utf8.decode(bytes, allowMalformed: true))]) {
            final at = _stamp(j);
            if (at > bestAt) {
              best = j;
              bestAt = at;
            }
          }
        }
      } catch (_) {}
    }
  }
  return best;
}

Future<Map?> _library() async {
  if (Platform.isMacOS) return _fromWebKit(_storageDirs());
  Map? best;
  for (final d in _storageDirs()) {
    best ??= await _fromLevelDb(d);
  }
  return best;
}

/// 和安卓原生层 legacyState 一样的形状：{session, source, localStorage}（都是 JSON 文本，没有就不给）
Future<Map<String, dynamic>> desktopLegacyState() async {
  final out = <String, dynamic>{};
  for (final d in _dataDirs()) {
    final ses = await _read(d, 'session.json'), src = await _read(d, 'source.json');
    if (ses != null && src != null) {
      out['session'] = ses;
      out['source'] = src;
      break;
    }
  }
  final lib = await _library();
  if (lib != null) out['localStorage'] = jsonEncode({'app_data_v1:default:library': jsonEncode(lib)});
  return out;
}

/// 测试用（tool/test_legacy.dart）
Future<Map?> scanLevelDbForTest(Directory d) => _fromLevelDb(d);
