// 服务端接口（nas-backend/server.mjs）。
// /api/* 都装进信封 POST 到 /api/edge/request，带 Bearer 会话；其余（/sub、/library、/admin、/diag、媒体）
// 把会话放在路径里：<server>/k/<会话>/…
import 'dart:async';
import 'dart:convert';

import 'package:http/http.dart' as http;

/// 产品名：Hazel（中文名 榛子）。窗口标题、播放器标题用它；中英文环境都能用
const appName = 'Hazel';

const defaultServer = String.fromEnvironment('HAZEL_SERVER', defaultValue: 'https://media.infer.ing');

class ApiError implements Exception {
  ApiError(this.msg, {this.auth = false});
  final String msg;
  final bool auth;
  @override
  String toString() => msg;
}

class Film {
  Film({required this.id, required this.title, this.cover = '', this.duration = '', this.tags = const [], this.description = '', this.score});
  final int id;
  final String title, cover, duration, description;
  final List<String> tags;
  final num? score;

  /// 分类 = 顶层文件夹，服务端放在 author.name；没有就用第一个标签
  String get category => tags.isNotEmpty ? tags.first : '';

  /// 队列 / 片库里那一行的副标题：「片长 · 标签 · 标签」
  String get meta => [if (duration.isNotEmpty) duration, ...tags.take(2)].join(' · ');

  factory Film.fromJson(Map j) {
    final tags = [for (final t in (j['tags'] as List? ?? const [])) '$t'];
    final cat = (j['author'] as Map?)?['name'];
    if (cat is String && cat.isNotEmpty && !tags.contains(cat)) tags.insert(0, cat);
    return Film(
      id: (j['id'] as num).toInt(),
      title: '${j['title'] ?? ''}',
      cover: '${j['cover'] ?? ''}',
      duration: _dur(j['duration']),
      tags: tags,
      description: '${j['description'] ?? ''}',
      score: j['score'] as num?,
    );
  }

  /// 列表里是「m:ss」字符串，详情里是秒数
  static String _dur(dynamic d) {
    if (d is num) {
      final t = d.round(), h = t ~/ 3600, m = (t % 3600) ~/ 60, s = t % 60;
      String two(int n) => n.toString().padLeft(2, '0');
      return d <= 0 ? '' : (h > 0 ? '$h:${two(m)}:${two(s)}' : '$m:${two(s)}');
    }
    return '${d ?? ''}';
  }

  Map<String, dynamic> toJson() => {'id': id, 'title': title, 'cover': cover, 'duration': duration, 'tags': tags, 'description': description};
}

class Paged {
  Paged(this.items, this.pages);
  final List<Film> items;
  final int pages;
}

class PlayInfo {
  PlayInfo(this.url, this.duration);
  final String url;
  final double duration; // 秒；HLS 按需转码时播放列表会越长越长，以它为准
}

class Api {
  Api(this.server, [this.token]);
  final String server;
  String? token;

  /// 会话失效（服务端回「未授权」）时调用：回到输码页
  static void Function()? onAuthLost;

  String get keyed => '$server/k/$token';

  Future<dynamic> edge(String method, String path, {Object? body, Duration timeout = const Duration(seconds: 20)}) async {
    final env = {
      'method': method,
      'path': path,
      'body': body == null ? '' : base64.encode(utf8.encode(jsonEncode(body))),
      'content_type': body == null ? '' : 'application/json',
    };
    final http.Response res;
    try {
      res = await http
          .post(Uri.parse('$server/api/edge/request'),
              headers: {'Content-Type': 'application/json', if (token != null) 'Authorization': 'Bearer $token'},
              body: jsonEncode(env))
          .timeout(timeout);
    } on TimeoutException {
      throw ApiError('连接服务器超时');
    } catch (_) {
      throw ApiError('连不上服务器，请检查网络');
    }
    final isLogin = path.startsWith('/api/account/loginByPassword');
    if (res.statusCode == 401 && !isLogin) {
      onAuthLost?.call();
      throw ApiError('这台设备的连接码已失效，请重新输入', auth: true);
    }
    if (res.statusCode == 429) throw ApiError('输错太多次了，请稍后再试');
    dynamic j;
    try {
      j = jsonDecode(utf8.decode(res.bodyBytes));
    } catch (_) {
      throw ApiError('服务器返回异常（HTTP ${res.statusCode}）');
    }
    if (j is! Map || j['status'] != 1) {
      final msg = j is Map ? '${j['msg'] ?? '服务器返回异常'}' : '服务器返回异常';
      if (msg == '未授权' && !isLogin) {
        onAuthLost?.call();
        throw ApiError('这台设备的连接码已失效，请重新输入', auth: true);
      }
      throw ApiError(msg);
    }
    return j['data'];
  }

  /// 路径里带会话的 GET（/sub、/library、/admin），返回 JSON；admin 的错误也是 HTTP 200 + {status:0,msg}
  Future<dynamic> keyedGet(String path, {Duration timeout = const Duration(seconds: 20)}) async {
    final sep = path.contains('?') ? '&' : '?';
    final http.Response res;
    try {
      res = await http.get(Uri.parse('$keyed$path${sep}_=${DateTime.now().millisecondsSinceEpoch}')).timeout(timeout);
    } catch (_) {
      throw ApiError('连不上服务器，请检查网络');
    }
    if (res.statusCode == 403) throw ApiError('需要管理员权限');
    if (res.statusCode == 401) {
      onAuthLost?.call();
      throw ApiError('这台设备的连接码已失效，请重新输入', auth: true);
    }
    if (res.statusCode == 404) throw ApiError('not_found');
    if (res.statusCode != 200) throw ApiError('服务器返回异常（HTTP ${res.statusCode}）');
    final j = jsonDecode(utf8.decode(res.bodyBytes));
    if (j is Map && j.containsKey('status')) {
      if (j['status'] != 1) throw ApiError('${j['msg'] ?? '操作失败'}');
      return j['data'];
    }
    return j;
  }

  Future<String> login(String code) async {
    final d = await edge('POST', '/api/account/loginByPassword', body: {'username': '设备', 'password': code.trim()});
    return token = d['token'] as String;
  }

  Future<void> logout() async {
    try {
      await edge('POST', '/api/account/logout', timeout: const Duration(seconds: 5));
    } catch (_) {}
  }

  Future<Map> me() async => await edge('GET', '/api/account/me') as Map;

  Paged _paged(dynamic d) => Paged(
        [for (final it in (d['items'] as List? ?? const [])) Film.fromJson(it as Map)],
        ((d['pagination'] as Map?)?['pages'] as num?)?.toInt() ?? 0,
      );

  Future<Paged> videos(int page, {int size = 30}) async => _paged(await edge('GET', '/api/videos?page=$page&size=$size'));

  Future<Paged> category(String name, int page, {int size = 30}) async =>
      _paged(await edge('GET', '/api/videos/category/${Uri.encodeComponent(name)}?page=$page&size=$size'));

  Future<Paged> search(String q, int page, {int size = 20}) async =>
      _paged(await edge('GET', '/api/search?q=${Uri.encodeQueryComponent(q)}&type=video&page=$page&size=$size'));

  Future<Film> detail(int id) async => Film.fromJson((await edge('GET', '/api/videos/$id'))['video'] as Map);

  Future<List<Film>> related(int id) async {
    final d = await edge('GET', '/api/videos/$id/related');
    return [for (final it in (d['items'] as List? ?? const [])) Film.fromJson(it as Map)];
  }

  /// 分类（顶层文件夹）及条目数
  Future<List<({String name, int count})>> categories() async {
    final d = await edge('GET', '/api/tags');
    final groups = d['categories'] as List? ?? const [];
    if (groups.isEmpty) return [];
    return [
      for (final t in ((groups.first as Map)['tags'] as List? ?? const []))
        (name: '${(t as Map)['name']}', count: (t['hot_score'] as num?)?.toInt() ?? 0)
    ];
  }

  /// 拿播放地址。**会让服务端预热转码**：只对要播 / 马上要播的片调，别批量调。
  Future<PlayInfo> play(int id, {int ep = 1}) async {
    final d = await edge('GET', '/api/videos/$id/play?ep=$ep&page_texts=0', timeout: const Duration(seconds: 60));
    final url = '${(d['streams'] as Map?)?['main'] ?? d['video_url'] ?? ''}';
    if (url.isEmpty) throw ApiError('没有拿到播放地址');
    return PlayInfo(url, (d['duration'] as num?)?.toDouble() ?? 0);
  }

  /* ── 片库版本（有新片 / 删片时提示） ── */
  Future<Map> libraryStatus() async => await keyedGet('/library/status', timeout: const Duration(seconds: 10)) as Map;
  Future<List<int>> libraryIds() async => [for (final i in ((await keyedGet('/library/ids')) as Map)['ids'] as List) (i as num).toInt()];

  /* ── 设备管理（管理员） ── */
  Future<Map> devices() async => await keyedGet('/admin/devices') as Map;
  Future<Map> createDevice(String name, bool admin) async =>
      await keyedGet('/admin/devices/create?name=${Uri.encodeQueryComponent(name)}${admin ? '&admin=1' : ''}') as Map;
  Future<Map> deviceCode(String id) async => await keyedGet('/admin/devices/code?id=$id') as Map;
  Future<void> revokeDevice(String id) async => keyedGet('/admin/devices/revoke?id=$id');

  /* ── 崩溃报告 ── */
  Future<bool> diagReport(Map body) async {
    try {
      final r = await http
          .post(Uri.parse('$keyed/diag/report'), headers: {'Content-Type': 'application/json'}, body: jsonEncode(body))
          .timeout(const Duration(seconds: 20));
      return r.statusCode == 200;
    } catch (_) {
      return false;
    }
  }
}
