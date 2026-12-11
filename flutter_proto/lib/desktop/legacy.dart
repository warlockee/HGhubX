// 从旧版桌面端（Tauri，标识 com.hghubx.app）读登录和本地数据，第一次启动时迁移用。
// - 登录：应用数据目录里的 session.json / source.json（和安卓旧版同样的格式）
// - 收藏 / 历史 / 队列 / 设置：WebView 的 localStorage（键 app_data_v1:default:library，旧键 hghubx_app_v1）
//   Windows 是 WebView2（Chromium，LevelDB），macOS 是 WKWebView（SQLite）。不去完整解析这两种格式，
//   而是在文件里找那段 JSON：两边存的都是原样的字符串（Latin-1 或 UTF-16LE），找最新的一份能解析的。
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

/// 从一段文字里，找每个 `{"favs":` 开头、括号配平的 JSON 对象
Iterable<Map> _objects(String text) sync* {
  var from = 0;
  while (true) {
    final i = text.indexOf('{"favs":', from);
    if (i < 0) return;
    var depth = 0, inStr = false, esc = false, end = -1;
    for (var k = i; k < text.length && k < i + 4000000; k++) {
      final c = text.codeUnitAt(k);
      if (inStr) {
        if (esc) {
          esc = false;
        } else if (c == 0x5C) {
          esc = true;
        } else if (c == 0x22) {
          inStr = false;
        }
        continue;
      }
      if (c == 0x22) {
        inStr = true;
      } else if (c == 0x7B) {
        depth++;
      } else if (c == 0x7D) {
        depth--;
        if (depth == 0) {
          end = k;
          break;
        }
      }
    }
    from = i + 8;
    if (end < 0) continue;
    try {
      final j = jsonDecode(text.substring(i, end + 1));
      if (j is Map) yield j;
    } catch (_) {}
  }
}

String _utf16le(List<int> b) {
  final units = <int>[];
  for (var i = 0; i + 1 < b.length; i += 2) {
    units.add(b[i] | (b[i + 1] << 8));
  }
  return String.fromCharCodes(units);
}

/// 收藏等数据：按文件修改时间从旧到新扫，取最后找到的那份（LevelDB 日志里越靠后越新）
Future<Map?> _library() async {
  final files = <File>[];
  for (final d in _storageDirs()) {
    try {
      if (!await d.exists()) continue;
      await for (final e in d.list(recursive: true)) {
        if (e is File) files.add(e);
      }
    } catch (_) {}
  }
  files.sort((a, b) => a.statSync().modified.compareTo(b.statSync().modified));
  Map? best;
  for (final f in files) {
    try {
      if (await f.length() > 64 << 20) continue;
      final b = await f.readAsBytes();
      for (final t in [latin1.decode(b, allowInvalid: true), _utf16le(b), if (b.length > 1) _utf16le(b.sublist(1))]) {
        for (final j in _objects(t)) {
          best = j;
        }
      }
    } catch (_) {}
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
