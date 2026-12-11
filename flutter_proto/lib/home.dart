// 首页：全屏竖滑信息流。
// - 第一页打乱顺序；上次没看完的那部放最前面，停在续播位置的第一帧（不自动播）
// - 播放顺序 =「已经看过的（含当前）」+ 待播队列 + 首页其余；队列变了当前这部不动
// - 每 60 秒（以及回到前台时）看一次片库版本：有新片 / 删片就提示并合进列表，不打断播放
import 'dart:async';
import 'dart:math' as math;

import 'package:flutter/material.dart';

import 'api.dart';
import 'feed.dart';
import 'library.dart';
import 'store.dart';
import 'ui.dart';

class HomePage extends StatefulWidget {
  const HomePage({super.key, required this.api, required this.active, required this.bottomInset, required this.onSearch, required this.controller});
  final Api api;
  final bool active;
  final double bottomInset;
  final VoidCallback onSearch;
  final HomeController controller;
  @override
  State<HomePage> createState() => _HomePageState();
}

/// 外壳用：把某部插到队列最前面并切过去播
class HomeController {
  void Function(Film f)? _play;
  void playNow(Film f) => _play?.call(f);
}

class _HomePageState extends State<HomePage> with WidgetsBindingObserver {
  final feed = FeedController();
  /// 已经播到过的（含当前），按顺序
  final seq = <Film>[];
  /// 首页剩下的
  final rest = <Film>[];
  List<Film> shown = const [];
  int page = 1, pages = 1;
  bool loading = false, started = false;
  String? err;
  double? startTime;
  bool startPaused = false;
  int? _libVersion;
  Timer? _libTimer, _retryTimer;
  int _retries = 0;
  bool _libOff = false;

  @override
  void initState() {
    super.initState();
    widget.controller._play = playNow;
    WidgetsBinding.instance.addObserver(this);
    Store.i.addListener(_recompose);
    _first();
    _libTimer = Timer.periodic(const Duration(seconds: 60), (_) => _checkLibrary());
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    Store.i.removeListener(_recompose);
    _libTimer?.cancel();
    _retryTimer?.cancel();
    super.dispose();
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState s) {
    if (s == AppLifecycleState.resumed) _checkLibrary();
  }

  Future<void> _first() async {
    try {
      final p = await widget.api.videos(1);
      final items = [...p.items]..shuffle(math.Random());
      // 上次没看完的那部放最前，停在续播位置
      final h = Store.i.history.firstOrNull;
      if (h != null && h.t > 3 && !h.finished) {
        var f = items.where((x) => x.id == h.id).firstOrNull;
        try {
          f ??= await widget.api.detail(h.id);
        } catch (_) {}
        if (f != null) {
          items.removeWhere((x) => x.id == h.id);
          items.insert(0, f);
          startPaused = true;
          startTime = h.t;
        }
      }
      pages = p.pages;
      page = 1;
      // 队列里的片要是排在第一个：先播它（从队列里拿掉）
      final q = Store.i.queue;
      if (!startPaused && q.isNotEmpty) {
        items.removeWhere((x) => x.id == q.first.id);
        items.insert(0, q.first);
      }
      if (items.isEmpty) {
        setState(() => err = '片库里还没有视频');
        return;
      }
      seq
        ..clear()
        ..add(items.first);
      Store.i.dequeue(items.first.id);
      rest
        ..clear()
        ..addAll(items.skip(1));
      started = true;
      err = null;
      _recompose();
      _checkLibrary();
    } on ApiError catch (e) {
      if (e.auth) return;
      _retryFirst(e.msg);
    } catch (e) {
      _retryFirst('$e');
    }
  }

  void _retryFirst(String msg) {
    setState(() => err = msg);
    if (_retries++ < 12) _retryTimer = Timer(const Duration(seconds: 5), _first);
  }

  Future<void> _more() async {
    if (loading || page >= pages) return;
    loading = true;
    try {
      final p = await widget.api.videos(page + 1);
      page++;
      pages = p.pages;
      final have = {for (final f in [...seq, ...rest]) f.id};
      rest.addAll(p.items.where((f) => !have.contains(f.id)));
      _recompose();
    } catch (_) {
    } finally {
      loading = false;
    }
  }

  /// 播放顺序 = seq + 队列 + rest（去重）
  void _recompose() {
    if (!started || !mounted) return;
    final seen = <int>{};
    final out = <Film>[];
    for (final f in [...seq, ...Store.i.queue, ...rest]) {
      if (seen.add(f.id)) out.add(f);
    }
    if (out.length == shown.length && [for (var i = 0; i < out.length; i++) out[i].id == shown[i].id].every((x) => x)) return;
    setState(() => shown = out);
  }

  void _onIndex(int i, Film f) {
    // 正在放的不再算「待播」（不管是划到的、点的还是自动接上的）
    if (Store.i.inQueue(f.id)) Store.i.dequeue(f.id);
    if (i >= seq.length) {
      // 往前走：把走过的都并进 seq，队列里的出队
      for (final x in shown.sublist(seq.length, i + 1)) {
        seq.add(x);
        rest.removeWhere((r) => r.id == x.id);
        if (Store.i.inQueue(x.id)) Store.i.dequeue(x.id);
      }
      _recompose();
    }
  }

  bool _onEnded(int i) {
    final cur = i < shown.length ? shown[i].id : null;
    if (cur != null && Store.i.inQueue(cur)) Store.i.dequeue(cur);
    final q = Store.i.queue;
    if (q.isEmpty) return false;
    final next = q.first;
    toast('接着播放待播：${next.title}');
    playNow(next, animate: true);
    return true;
  }

  /// 马上放这部：挪到当前这部后面一格再跳过去（播过的也一样，不会跳回老位置）
  void playNow(Film f, {bool animate = false}) {
    if (!started) return;
    final idx = seq.indexWhere((x) => x.id == f.id);
    if (idx >= 0) {
      // 已经播过：从 seq 里挪到最后（即当前之后），再跳过去
      seq.removeAt(idx);
    }
    Store.i.enqueue(f, next: true);
    _recompose();
    WidgetsBinding.instance.addPostFrameCallback((_) => feed.jumpTo(f.id, animate: animate));
  }

  Future<void> _checkLibrary() async {
    if (_libOff || !started) return;
    try {
      final s = await widget.api.libraryStatus();
      final v = (s['version'] as num?)?.toInt();
      if (v == null) return;
      if (_libVersion == null) {
        _libVersion = v;
        return;
      }
      if (v == _libVersion) return;
      _libVersion = v;
      final ids = (await widget.api.libraryIds()).toSet();
      final before = seq.length + rest.length;
      final cur = seq.isNotEmpty ? seq.last.id : null;
      rest.removeWhere((f) => !ids.contains(f.id));
      seq.removeWhere((f) => f.id != cur && !ids.contains(f.id));
      final p = await widget.api.videos(1);
      final have = {for (final f in [...seq, ...rest]) f.id};
      final fresh = p.items.where((f) => !have.contains(f.id)).toList();
      rest.addAll(fresh);
      final total = (s['count'] as num?)?.toInt() ?? ids.length;
      final d = seq.length + rest.length - before;
      toast('片库已更新 · 共 $total 个视频${d > 0 ? '（+$d）' : ''}');
      _recompose();
    } on ApiError catch (e) {
      if (e.msg == 'not_found') _libOff = true;
    } catch (_) {}
  }

  @override
  Widget build(BuildContext context) {
    if (!started) {
      return ColoredBox(
        color: Colors.black,
        child: Center(
          child: err == null
              ? const CircularProgressIndicator()
              : Padding(
                  padding: const EdgeInsets.all(24),
                  child: Column(mainAxisSize: MainAxisSize.min, children: [
                    Text(err!, textAlign: TextAlign.center, style: const TextStyle(color: Colors.white70)),
                    TextButton(
                      onPressed: () {
                        _retries = 0;
                        setState(() => err = null);
                        _first();
                      },
                      child: const Text('重试'),
                    ),
                  ]),
                ),
        ),
      );
    }
    final pad = MediaQuery.paddingOf(context);
    return FeedView(
      api: widget.api,
      films: shown,
      active: widget.active,
      controller: feed,
      startPaused: startPaused,
      startTime: startTime,
      bottomInset: widget.bottomInset,
      onIndex: _onIndex,
      onNeedMore: _more,
      onEnded: _onEnded,
      onSearch: widget.onSearch,
      header: (ctx, i) => Positioned(
        top: pad.top + 10,
        left: 12,
        child: GestureDetector(
          onTap: () => pushPage(LibraryPage(api: widget.api, currentId: i < shown.length ? shown[i].id : null, onPlay: playNow)),
          child: DecoratedBox(
            decoration: BoxDecoration(color: Colors.black38, borderRadius: BorderRadius.circular(18), border: Border.all(color: Colors.white24)),
            child: Padding(
              padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 7),
              child: ListenableBuilder(
                listenable: Store.i,
                builder: (_, __) => Row(mainAxisSize: MainAxisSize.min, children: [
                  const Icon(Icons.video_library_outlined, size: 16, color: Colors.white),
                  const SizedBox(width: 6),
                  Text(Store.i.queue.isEmpty ? '片库' : '片库 · 待播 ${Store.i.queue.length}', style: const TextStyle(color: Colors.white, fontSize: 13)),
                ]),
              ),
            ),
          ),
        ),
      ),
    );
  }
}
