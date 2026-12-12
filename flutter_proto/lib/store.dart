// 本地状态：登录、收藏、观看历史、搜索历史、待播队列、设置。存在 SharedPreferences（一个 JSON），改动后合并写入。
// 第一次启动时从旧版（Tauri）迁移：session.json / source.json（登录）+ WebView localStorage（其余全部）。
import 'dart:async';
import 'dart:io';
import 'dart:convert';

import 'package:flutter/foundation.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'api.dart';
import 'invite.dart';
import 'native.dart';

class Hist {
  Hist(this.id, this.ep, this.t, this.dur, this.at);
  final int id, ep;
  final double t, dur;
  final int at;
  bool get finished => dur > 0 && t >= dur - 3;
  Map<String, dynamic> toJson() => {'id': id, 'ep': ep, 't': t, 'dur': dur, 'at': at};
  static Hist? fromJson(dynamic j) {
    if (j is! Map || j['id'] is! num) return null;
    return Hist((j['id'] as num).toInt(), (j['ep'] as num?)?.toInt() ?? 1, (j['t'] as num?)?.toDouble() ?? 0,
        (j['dur'] as num?)?.toDouble() ?? 0, (j['at'] as num?)?.toInt() ?? 0);
  }
}

/// 字幕显示：关 / 中文 / 原文 / 双语
enum SubMode { off, zh, orig, both }

class Store extends ChangeNotifier {
  Store._();
  static final Store i = Store._();

  late SharedPreferences _p;

  // 登录
  String server = defaultServer;
  String? token;
  String name = '';
  bool isAdmin = false;
  /// 会话失效后回到输码页时显示的提示
  String? gateNotice;
  /// 点邀请链接打开 App 时带进来的邀请，输码页拿去直接连（不存盘）
  Invite? pendingInvite;

  // 本地数据
  List<int> favs = [];
  List<Hist> history = [];
  List<String> searchHist = [];
  List<Film> queue = [];

  // 设置
  bool muted = true;
  /// 音量（桌面版有音量条；安卓一直是 1）
  double volume = 0.7;
  bool muteOnStartup = true;
  SubMode subMode = SubMode.zh;
  bool dark = true;

  Api? get api => token == null ? null : Api(server, token);

  /// 播放器实际音量
  double get playVolume => muted ? 0 : (Platform.isAndroid ? 1 : volume);

  Future<void> load() async {
    _p = await SharedPreferences.getInstance();
    final raw = _p.getString('state_v1');
    if (raw == null) {
      await _migrateLegacy();
    } else {
      try {
        _fromJson(jsonDecode(raw) as Map);
      } catch (_) {}
    }
    if (muteOnStartup) muted = true;
  }

  void _fromJson(Map j) {
    server = (j['server'] as String?) ?? defaultServer;
    token = j['token'] as String?;
    name = (j['name'] as String?) ?? '';
    isAdmin = j['isAdmin'] == true;
    _libFromJson(j);
    dark = j['dark'] != false;
  }

  /// 收藏 / 历史 / 队列 / 设置：新旧版字段名相同，旧版 localStorage 里的那份可以直接读
  void _libFromJson(Map j) {
    favs = [for (final f in (j['favs'] as List? ?? const [])) if (f is num) f.toInt()];
    history = [for (final h in (j['history'] as List? ?? const [])) ?Hist.fromJson(h)];
    searchHist = [for (final s in (j['searchHist'] as List? ?? const [])) if (s is String) s];
    queue = [
      for (final q in (j['queue'] as List? ?? const []))
        if (q is Map && q['id'] is num) _queueItem(q)
    ];
    muted = j['muted'] != false;
    volume = ((j['volume'] as num?)?.toDouble() ?? 0.7).clamp(0.0, 1.0);
    muteOnStartup = j['muteOnStartup'] != false;
    subMode = SubMode.values.firstWhere((m) => m.name == j['subMode'], orElse: () => SubMode.zh);
  }

  /// 队列条目：新版存完整 Film；旧版是 {id,title,cover,meta}，meta =「片长 · 标签 · 标签」
  static Film _queueItem(Map q) {
    if (q.containsKey('tags')) return Film.fromJson(q);
    final parts = '${q['meta'] ?? ''}'.split(' · ').where((s) => s.isNotEmpty).toList();
    final hasDur = parts.isNotEmpty && RegExp(r'^\d+:\d\d').hasMatch(parts.first);
    return Film(
      id: (q['id'] as num).toInt(),
      title: '${q['title'] ?? ''}',
      cover: '${q['cover'] ?? ''}',
      duration: hasDur ? parts.first : '',
      tags: hasDur ? parts.sublist(1) : parts,
    );
  }

  Map<String, dynamic> _toJson() => {
        'server': server,
        'token': token,
        'name': name,
        'isAdmin': isAdmin,
        'favs': favs,
        'history': [for (final h in history) h.toJson()],
        'searchHist': searchHist,
        'queue': [for (final q in queue) q.toJson()],
        'muted': muted,
        'volume': volume,
        'muteOnStartup': muteOnStartup,
        'subMode': subMode.name,
        'dark': dark,
      };

  Timer? _saveTimer;
  void changed({bool now = false}) {
    notifyListeners();
    _saveTimer?.cancel();
    if (now) {
      _p.setString('state_v1', jsonEncode(_toJson()));
    } else {
      _saveTimer = Timer(const Duration(milliseconds: 400), () => _p.setString('state_v1', jsonEncode(_toJson())));
    }
  }

  /// 旧版数据：登录在 dataDir/session.json（origin 要和 source.json 的 base 一致才有效），其余在 WebView localStorage
  Future<void> _migrateLegacy() async {
    try {
      final l = await Native.legacyState();
      final ses = l['session'] is String ? jsonDecode(l['session'] as String) : null;
      final src = l['source'] is String ? jsonDecode(l['source'] as String) : null;
      if (ses is Map && src is Map) {
        final origin = '${ses['origin'] ?? ''}', base = '${src['base'] ?? ''}', tok = '${ses['token'] ?? ''}';
        if (tok.isNotEmpty && origin.isNotEmpty && origin == base) {
          server = origin.replaceAll(RegExp(r'/+$'), '');
          token = tok;
          final u = ses['user'];
          if (u is Map) {
            name = '${u['nickname'] ?? u['username'] ?? ''}';
            isAdmin = u['is_admin'] == true;
          }
        }
      }
      final ls = l['localStorage'] is String ? jsonDecode(l['localStorage'] as String) : null;
      if (ls is Map) {
        final lib = ls['app_data_v1:default:library'] ?? ls['hghubx_app_v1'];
        if (lib is String) {
          final j = jsonDecode(lib);
          if (j is Map) _libFromJson(j);
        }
        dark = ls['hghubx_theme'] != 'light';
      }
      changed(now: true);
      if (l['session'] != null || l['localStorage'] != null) await Native.legacyDone();
    } catch (e) {
      debugPrint('legacy migrate failed: $e');
    }
  }

  /* ── 登录 ── */
  void signedIn(Api a, Map user) {
    server = a.server;
    token = a.token;
    name = '${user['nickname'] ?? user['username'] ?? ''}';
    isAdmin = user['is_admin'] == true;
    gateNotice = null;
    changed(now: true);
  }

  /// 收到邀请（深度链接）：没登录就交给输码页；已经登录的由调用方先确认、退出再交
  void offerInvite(Invite inv) {
    pendingInvite = inv;
    notifyListeners();
  }

  void signOut({String? notice}) {
    if (token == null) return;
    token = null;
    isAdmin = false;
    gateNotice = notice;
    changed(now: true);
  }

  /* ── 收藏 ── */
  bool isFav(int id) => favs.contains(id);
  void toggleFav(int id) {
    isFav(id) ? favs.remove(id) : favs.insert(0, id);
    changed();
  }

  /* ── 观看历史：最多 80 条，最近的在前；换集时进度清零 ── */
  Hist? histOf(int id) => history.where((h) => h.id == id).firstOrNull;
  void addHistory(int id, int ep, double t, double dur) {
    final old = histOf(id);
    history.removeWhere((h) => h.id == id);
    final keepT = old != null && old.ep != ep && t == 0 ? 0.0 : t;
    history.insert(0, Hist(id, ep, keepT, dur > 0 ? dur : (old?.dur ?? 0), DateTime.now().millisecondsSinceEpoch));
    if (history.length > 80) history = history.sublist(0, 80);
    changed();
  }

  void clearHistory() {
    history = [];
    changed();
  }

  /* ── 搜索历史 ── */
  void addSearch(String q) {
    searchHist.remove(q);
    searchHist.insert(0, q);
    if (searchHist.length > 12) searchHist = searchHist.sublist(0, 12);
    changed();
  }

  void clearSearch() {
    searchHist = [];
    changed();
  }

  /* ── 待播队列 ── */
  bool inQueue(int id) => queue.any((f) => f.id == id);
  void enqueue(Film f, {bool next = false}) {
    queue.removeWhere((q) => q.id == f.id);
    next ? queue.insert(0, f) : queue.add(f);
    changed();
  }

  void dequeue(int id) {
    queue.removeWhere((q) => q.id == id);
    changed();
  }

  /// 拖动排序：把 from 位置的挪到 to（to 是挪走之前的下标，ReorderableListView 的约定）
  void moveQueue(int from, int to) {
    if (from < 0 || from >= queue.length) return;
    if (to > from) to--;
    final f = queue.removeAt(from);
    queue.insert(to.clamp(0, queue.length), f);
    changed();
  }

  void clearQueue() {
    queue = [];
    changed();
  }

  /* ── 设置 ── */
  void setMuted(bool v) {
    muted = v;
    changed();
  }

  void setVolume(double v) {
    volume = v.clamp(0.0, 1.0);
    muted = volume <= 0.001;
    changed();
  }

  void setMuteOnStartup(bool v) {
    muteOnStartup = v;
    changed();
  }

  void setSubMode(SubMode m) {
    subMode = m;
    changed();
  }

  void setDark(bool v) {
    dark = v;
    changed();
  }
}
