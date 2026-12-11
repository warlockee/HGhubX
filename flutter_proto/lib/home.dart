// 首页：全屏竖滑信息流。
// - 第一页打乱顺序；上次没看完的那部放最前面，停在续播位置的第一帧（不自动播）
// - 播放顺序 =「已经划到过的（含当前，只增不改）」+ 待播队列 + 首页其余没放过的。
//   当前这部和它前面的位置永远不动（PageView 的位置就不会乱）；队列变了只重排后面。
//   插队播放 = 放进队列最前 → 它就在当前后一格 → 翻一格过去；成为当前播放的一律出队。
// - 播完：有下一部（队列优先）就自动接着放
// - 每 60 秒（以及回到前台时）看一次片库版本：有新片 / 删片就提示并合进列表，不打断播放
import 'dart:async';
import 'dart:math' as math;
import 'dart:ui' show ImageFilter;

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import 'api.dart';
import 'desktop/state.dart';
import 'desktop/theme.dart';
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
  /// 首页里还没放过的，按顺序
  final rest = <Film>[];
  /// 当前这部在 shown 里的位置；shown[0..cur] 只增不改
  int cur = 0;
  String _qSig = '';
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
    Store.i.addListener(_onStore);
    _first();
    _libTimer = Timer.periodic(const Duration(seconds: 60), (_) => _checkLibrary());
    if (isDesktop) addKeyHandler(_deskKey);
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    Store.i.removeListener(_onStore);
    _libTimer?.cancel();
    _retryTimer?.cancel();
    removeKeyHandler(_deskKey);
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
      Store.i.dequeue(items.first.id);
      rest
        ..clear()
        ..addAll(items.skip(1));
      shown = [items.first];
      cur = 0;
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
      final have = {for (final f in [...shown, ...rest]) f.id};
      rest.addAll(p.items.where((f) => !have.contains(f.id)));
      _recompose();
    } catch (_) {
    } finally {
      loading = false;
    }
  }

  /// 只有队列真变了才重排（Store 每 5 秒存一次历史，别跟着重排）
  void _onStore() {
    final sig = Store.i.queue.map((f) => f.id).join(',');
    if (sig == _qSig) return;
    _qSig = sig;
    _recompose();
  }

  /// shown = shown[0..cur]（不动）+ 队列 + rest（去掉当前这部，去重）
  void _recompose() {
    if (!started || !mounted) return;
    final head = shown.sublist(0, math.min(cur + 1, shown.length));
    final seen = <int>{if (head.isNotEmpty) head.last.id};
    final out = [...head];
    for (final f in [...Store.i.queue, ...rest]) {
      if (seen.add(f.id)) out.add(f);
    }
    if (out.length == shown.length && [for (var i = 0; i < out.length; i++) out[i].id == shown[i].id].every((x) => x)) return;
    setState(() => shown = out);
  }

  void _onIndex(int i, Film f) {
    cur = i;
    rest.removeWhere((r) => r.id == f.id);
    // 正在放的不再算「待播」（不管是划到的、点的还是自动接上的）；出队会触发 _onStore 重排后面
    if (Store.i.inQueue(f.id)) Store.i.dequeue(f.id);
  }

  /// 等这一帧把新列表交给 FeedView 之后再翻页
  void _after(VoidCallback f) {
    WidgetsBinding.instance.addPostFrameCallback((_) => f());
    WidgetsBinding.instance.scheduleFrame();
  }

  bool _onEnded(int i) {
    if (i != cur) return false;
    final id = shown[i].id;
    if (Store.i.inQueue(id)) Store.i.dequeue(id);
    _recompose();
    if (i + 1 >= shown.length) return false;
    final next = shown[i + 1];
    if (Store.i.inQueue(next.id)) toast('接着播放待播：${next.title}');
    _after(() => feed.jumpToIndex(i + 1, animate: true));
    return true;
  }

  /// 马上放这部：放进队列最前（于是排在当前后一格），翻一格过去
  void playNow(Film f) {
    if (!started) return;
    if (cur < shown.length && shown[cur].id == f.id) {
      Store.i.dequeue(f.id);
      _after(() => feed.jumpToIndex(cur));
      return;
    }
    Store.i.enqueue(f, next: true);
    _recompose();
    final target = cur + 1;
    _after(() => feed.jumpToIndex(target));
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
      rest.removeWhere((f) => !ids.contains(f.id));
      final p = await widget.api.videos(1);
      final have = {for (final f in [...shown, ...rest]) f.id};
      final fresh = p.items.where((f) => !have.contains(f.id)).toList();
      rest.addAll(fresh);
      final total = (s['count'] as num?)?.toInt() ?? ids.length;
      final d = fresh.length;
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
    if (isDesktop) return _desk(context);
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

  /* ── 桌面：右侧片库抽屉（380px，默认打开；够宽时把画面挤到左边，不够宽就盖在上面）── */
  bool _deskKey(KeyEvent e) {
    if (!widget.active || typing || ctrlOrCmd || e.logicalKey != LogicalKeyboardKey.keyQ || e is KeyRepeatEvent) return false;
    setDrawer(!deskDrawer.value);
    return true;
  }

  Widget _desk(BuildContext context) => AnimatedBuilder(
        animation: Listenable.merge([deskDrawer, deskTheater, deskFull]),
        builder: (context, _) => LayoutBuilder(builder: (context, box) {
          final open = deskDrawer.value && !deskTheater.value && !deskFull.value;
          // 抽屉打开后画面还能留 560 以上才把画面挤到左边，否则盖在画面上面
          final push = box.maxWidth - 380 >= 560;
          final curId = cur < shown.length ? shown[cur].id : null;
          final feedView = FeedView(
            api: widget.api,
            films: shown,
            active: widget.active,
            controller: feed,
            startPaused: startPaused,
            startTime: startTime,
            onIndex: _onIndex,
            onNeedMore: _more,
            onEnded: _onEnded,
            onSearch: widget.onSearch,
            header: (ctx, i) => open
                ? const SizedBox.shrink()
                : Positioned(
                    top: 12,
                    right: 14,
                    child: Material(
                      color: Colors.black45,
                      shape: const StadiumBorder(side: BorderSide(color: Colors.white24)),
                      child: InkWell(
                        customBorder: const StadiumBorder(),
                        onTap: () => setDrawer(true),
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
          final drawer = ClipRect(
            child: BackdropFilter(
              filter: ImageFilter.blur(sigmaX: 24, sigmaY: 24),
              child: ColoredBox(
                color: Theme.of(context).colorScheme.surface.withValues(alpha: push ? 1 : 0.86),
                child: LibraryPage(api: widget.api, currentId: curId, onPlay: playNow, onClose: () => setDrawer(false)),
              ),
            ),
          );
          return Stack(children: [
            AnimatedPositioned(
              duration: const Duration(milliseconds: 220),
              curve: Curves.easeOutCubic,
              left: 0,
              top: 0,
              bottom: 0,
              right: open && push ? 380 : 0,
              child: feedView,
            ),
            AnimatedPositioned(
              duration: const Duration(milliseconds: 220),
              curve: Curves.easeOutCubic,
              top: 0,
              bottom: 0,
              width: 380,
              right: open ? 0 : -380,
              child: drawer,
            ),
          ]);
        }),
      );
}
