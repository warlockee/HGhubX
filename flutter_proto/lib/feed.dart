// 竖滑信息流 + 原生播放器（安卓 ExoPlayer）。首页和「从搜索 / 历史 / 相关推荐点进来」的播放页共用。
//
// 播放器池：只给「当前」和「下一部」建播放器（下一部停稳 2.5 秒后才建：/play 会让服务端预热转码，快速划过的片不要去叫醒它），
// 其余一律释放。只有当前这一屏有进度条、手势和字幕。
import 'dart:async';
import 'dart:math' as math;

import 'package:flutter/gestures.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:video_player/video_player.dart';

import 'api.dart';
import 'native.dart';
import 'desktop/player.dart';
import 'desktop/smoke.dart';
import 'desktop/theme.dart';
import 'store.dart';
import 'subtitles.dart';
import 'ui.dart';

/// 全屏中：外壳据此隐藏底部标签栏
final fullscreenOn = ValueNotifier<bool>(false);

/// 返回键已经被播放页用掉了（退出全屏 / 锁定中）：同一次按键外壳就别再处理。
/// 同一页面上的几个 PopScope 都会收到同一次返回，顺序不定，所以用时间戳判断。
DateTime backConsumedAt = DateTime(0);
bool get backJustConsumed => DateTime.now().difference(backConsumedAt) < const Duration(milliseconds: 300);

/* ───────────── 一部片的播放器 ───────────── */

class Slot extends ChangeNotifier {
  Slot(this.api, this.film, {this.startTime, this.startPaused = false}) {
    _start();
  }
  final Api api;
  final Film film;
  final double? startTime;
  bool startPaused;
  final int ep = 1;

  VideoPlayerController? ctl;
  bool ready = false, ended = false;
  String? error;
  double durHint = 0;
  bool _active = false, _disposed = false;
  int _retries = 0;
  Timer? _retryTimer;
  DateTime _lastSave = DateTime(0);
  Duration _lastPos = Duration.zero;
  DateTime _stuckSince = DateTime.now();
  /// 最近一次拖动的目标（还没真正播起来）；断网重试时从这里接着放，而不是退回老位置
  double? _lastSeek;
  double? _resumeAt;

  double get duration {
    final d = ctl?.value.duration.inMilliseconds ?? 0;
    return math.max(d / 1000, durHint);
  }

  double get position => (ctl?.value.position.inMilliseconds ?? 0) / 1000;

  Future<void> _start() async {
    try {
      final info = await api.play(film.id, ep: ep);
      if (_disposed) return;
      durHint = info.duration;
      final c = VideoPlayerController.networkUrl(
        Uri.parse(info.url),
        formatHint: info.url.contains('.m3u8') ? VideoFormat.hls : null,
        videoPlayerOptions: VideoPlayerOptions(mixWithOthers: false),
      );
      ctl = c;
      await c.initialize();
      if (_disposed) {
        c.dispose();
        return;
      }
      await c.setVolume(Store.i.playVolume);
      // 续播：显式指定的起点优先，否则看观看历史（快看完的——剩不到 10%，至少 5 秒、至多 1 分钟——从头放）
      final h = Store.i.histOf(film.id);
      final t = _resumeAt ?? startTime ?? (h != null && h.ep == ep ? h.t : 0);
      final tail = duration > 0 ? math.max(5.0, math.min(duration * 0.1, 60.0)) : 0.0;
      final from = t > 1 && (duration <= 0 || t < duration - tail) ? t : 0.0;
      if (from > 0) await c.seekTo(Duration(milliseconds: (from * 1000).round()));
      c.addListener(_onTick);
      ready = true;
      error = null;
      _retries = 0;
      // 预加载的下一部还没真正看，不记历史；成为当前这部时再记
      if (_active) Store.i.addHistory(film.id, ep, from, duration);
      if (_active && !startPaused) c.play();
      notifyListeners();
    } catch (e) {
      if (_disposed) return;
      debugPrint('play ${film.id} failed: $e');
      smokeReport('play ${film.id} failed: $e');
      error = e is ApiError ? e.msg : '视频暂时无法加载';
      notifyListeners();
      _scheduleRetry();
    }
  }

  /// 失败后每 5 秒自动重试，最多 6 次；重试会重新拿播放地址
  void _scheduleRetry() {
    if (_retries >= 6 || _disposed) return;
    _retries++;
    _retryTimer?.cancel();
    _retryTimer = Timer(const Duration(seconds: 5), retry);
  }

  void retry() {
    if (_disposed) return;
    _retryTimer?.cancel();
    final old = ctl;
    if (ready) _resumeAt = _lastSeek ?? position;
    ctl = null;
    ready = false;
    error = null;
    notifyListeners();
    old?.removeListener(_onTick);
    old?.dispose();
    _start();
  }

  void _onTick() {
    final c = ctl;
    if (c == null) return;
    final v = c.value;
    // 桌面（mpv）：没有声音输出设备（蓝牙耳机断开等）只是没声音，画面照放，不算失败
    final fatal = v.hasError && !(v.errorDescription ?? '').contains('audio device');
    if (fatal && error == null) {
      debugPrint('player ${film.id} error: ${v.errorDescription}');
      smokeReport('player ${film.id} error: ${v.errorDescription}');
      _resumeAt = _lastSeek ?? (position > 0 ? position : _resumeAt);
      error = '视频暂时无法加载';
      ready = false;
      notifyListeners();
      _scheduleRetry();
      return;
    }
    final now = DateTime.now();
    if (v.isPlaying && !v.isBuffering && _lastSeek != null && (position - _lastSeek!).abs() < 3) _lastSeek = null;
    if (v.isPlaying && now.difference(_lastSave).inSeconds >= 5) {
      _lastSave = now;
      Store.i.addHistory(film.id, ep, position, duration);
    }
    // 播完：到结尾、或者在离结尾 2 秒内卡住超过 3 秒（有的片结尾时间戳不齐，播放器会停在那儿不报完成）
    final dur = duration;
    if (!ended && dur > 0 && !v.hasError && error == null) {
      final pos = position;
      // isCompleted 在播完后往回跳时还会保持 true，所以也要看位置
      final atEnd = (v.isCompleted && pos >= dur - 1) || (pos >= dur - 0.3 && !v.isPlaying && !v.isBuffering);
      if (v.position != _lastPos) {
        _lastPos = v.position;
        _stuckSince = now;
      }
      final stuck = pos >= dur - 2 && now.difference(_stuckSince).inSeconds >= 3 && _active;
      if (atEnd || stuck) {
        ended = true;
        c.pause();
        Store.i.addHistory(film.id, ep, dur, dur);
        notifyListeners();
      }
    } else if (ended && v.isPlaying) {
      ended = false;
      notifyListeners();
    }
  }

  bool get active => _active;
  void setActive(bool on) {
    if (_active == on) return;
    _active = on;
    final c = ctl;
    if (c == null || !ready) return;
    if (on) {
      Store.i.addHistory(film.id, ep, position, duration);
      if (!startPaused && !ended) c.play();
    } else {
      c.pause();
      Store.i.addHistory(film.id, ep, position, duration);
    }
  }

  Future<void> play() async {
    final c = ctl;
    if (c == null || !ready) return;
    startPaused = false;
    if (ended) {
      ended = false;
      // 播完后又往回跳了：从跳到的位置接着放；还停在结尾才从头重播
      if (position >= duration - 1) await c.seekTo(Duration.zero);
    }
    await c.play();
    notifyListeners();
  }

  Future<void> pause() async {
    await ctl?.pause();
    notifyListeners();
  }

  Future<void> seekTo(double s) async {
    final c = ctl;
    if (c == null || !ready) return;
    final d = duration;
    final t = s.clamp(0.0, d > 0 ? d : s).toDouble();
    _lastSeek = t;
    final replay = ended && t < d - 1;
    if (replay) ended = false;
    await c.seekTo(Duration(milliseconds: (t * 1000).round()));
    // 播完后拖进度条：从拖到的地方接着放
    if (replay && _active) await c.play();
    notifyListeners();
  }

  void syncVolume() => ctl?.setVolume(Store.i.playVolume);

  @override
  void dispose() {
    _disposed = true;
    _retryTimer?.cancel();
    final c = ctl;
    if (c != null && ready && _active) Store.i.addHistory(film.id, ep, position, duration);
    c?.removeListener(_onTick);
    c?.dispose();
    super.dispose();
  }
}

/* ───────────── 信息流 ───────────── */

class FeedController {
  void Function(int id, {bool animate})? _jump;
  void Function(int index, {bool animate})? _jumpIndex;
  /// 跳到这部（在列表里时，取第一次出现的位置）
  void jumpTo(int id, {bool animate = false}) => _jump?.call(id, animate: animate);
  /// 跳到第 index 格
  void jumpToIndex(int index, {bool animate = false}) => _jumpIndex?.call(index, animate: animate);
  /// 桌面版播放器（desktop/player.dart）挂接用
  void attach({required void Function(int id, {bool animate}) jump, required void Function(int index, {bool animate}) jumpIndex}) {
    _jump = jump;
    _jumpIndex = jumpIndex;
  }
}

class FeedView extends StatefulWidget {
  const FeedView({
    super.key,
    required this.api,
    required this.films,
    this.initialIndex = 0,
    required this.active,
    this.controller,
    this.onIndex,
    this.onNeedMore,
    this.onEnded,
    this.startPaused = false,
    this.startTime,
    this.header,
    this.bottomInset = 0,
    this.autoNext = false,
    this.onSearch,
  });
  final Api api;
  final List<Film> films;
  final int initialIndex;
  /// 这个信息流是否在前台（标签页可见、上面没压着别的页面）
  final bool active;
  final FeedController? controller;
  final void Function(int index, Film film)? onIndex;
  final VoidCallback? onNeedMore;
  /// 播完时先问外面（首页：有待播队列就接着播）；返回 true 表示已处理
  final bool Function(int index)? onEnded;
  /// 第一部：停在续播位置的第一帧、不自动播
  final bool startPaused;
  final double? startTime;
  final Widget Function(BuildContext context, int index)? header;
  final double bottomInset;
  /// 播完自动下一部（从搜索 / 历史等点进来的播放页）
  final bool autoNext;
  final VoidCallback? onSearch;

  /// 桌面上换成桌面版播放器（同样的参数和回调，外面的首页 / 播放页逻辑不用变）
  @override
  State<FeedView> createState() => isDesktop ? DeskFeedState() : _FeedViewState();
}

class _FeedViewState extends State<FeedView> with WidgetsBindingObserver {
  late final PageController pages = PageController(initialPage: widget.initialIndex);
  late int index = widget.initialIndex;
  final slots = <int, Slot>{}; // 按片子 id
  Timer? _nextTimer;
  bool _appVisible = true;
  late int _firstId = widget.films.isNotEmpty ? widget.films[widget.initialIndex].id : -1;

  // 全屏 / 锁定 / 缩放
  bool fullscreen = false, _autoFull = false, locked = false;
  double zoom = 1;
  Offset pan = Offset.zero;
  bool _pinching = false;
  StreamSubscription<String>? _physSub;
  Timer? _smokeTimer;

  Film? get current => index < widget.films.length ? widget.films[index] : null;
  Slot? get slot => current == null ? null : slots[current!.id];

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    widget.controller?._jump = _jumpTo;
    widget.controller?._jumpIndex = _jumpToIndex;
    Store.i.addListener(_onStore);
    _physSub = Native.physical.listen(_onPhysical);
    // 冒烟测试（iOS 模拟器靠环境变量开；安卓设不了环境变量，等于不开）
    if (smoke) {
      _smokeTimer = Timer.periodic(const Duration(seconds: 1), (_) {
        final s = slot;
        if (s != null && s.ready && s.ctl?.value.isPlaying == true) smokePlaying(s.film.title, s.position);
      });
    }
    WidgetsBinding.instance.addPostFrameCallback((_) => _sync());
  }

  @override
  void didUpdateWidget(FeedView old) {
    super.didUpdateWidget(old);
    widget.controller?._jump = _jumpTo;
    widget.controller?._jumpIndex = _jumpToIndex;
    // 列表变了（队列插队、片库更新）：按 id 保住当前这部的位置
    final cur = old.films.length > index ? old.films[index].id : null;
    if (cur != null && (index >= widget.films.length || widget.films[index].id != cur)) {
      final ni = widget.films.indexWhere((f) => f.id == cur);
      if (ni >= 0) {
        index = ni;
        final g = _navGen;
        WidgetsBinding.instance.addPostFrameCallback((_) {
          // 同一帧里已经有人要跳到别的片（片库「播放」），别再把它拉回来
          if (g != _navGen) return;
          if (pages.hasClients && pages.page?.round() != ni) pages.jumpToPage(ni);
        });
      } else {
        index = index.clamp(0, math.max(0, widget.films.length - 1));
      }
    }
    if (old.active != widget.active || !identical(old.films, widget.films)) _sync();
  }

  int _navGen = 0;
  void _jumpTo(int id, {bool animate = false}) => _jumpToIndex(widget.films.indexWhere((f) => f.id == id), animate: animate);

  void _jumpToIndex(int i, {bool animate = false}) {
    _navGen++;
    if (i < 0 || i >= widget.films.length || !pages.hasClients) return;
    final at = pages.page?.round();
    if (at == i) {
      // 屏幕已经停在这一格（列表刚变过时可能这样）：PageView 不会再报翻页，手动切过去
      if (i != index) {
        _onPage(i);
      } else {
        slot?.play();
      }
      return;
    }
    if (i == index) {
      // 列表变过，index 已经跟着改了，但画面还停在旧位置：把画面挪过去
      pages.jumpToPage(i);
      slot?.play();
      return;
    }
    // 只有相邻一格才做动画：跨很多格的动画会一路触发中间每一页
    animate && at != null && (i - at).abs() == 1 ? pages.animateToPage(i, duration: const Duration(milliseconds: 320), curve: Curves.easeOut) : pages.jumpToPage(i);
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState s) {
    final vis = s == AppLifecycleState.resumed;
    if (vis == _appVisible) return;
    _appVisible = vis;
    _sync();
  }

  void _onStore() {
    for (final s in slots.values) {
      s.syncVolume();
    }
  }

  bool get _live => widget.active && _appVisible;

  void _onPage(int i) {
    if (i == index) return;
    setState(() {
      index = i;
      zoom = 1;
      pan = Offset.zero;
    });
    _setSpeed(1, lock: false);
    widget.onIndex?.call(i, widget.films[i]);
    if (i >= widget.films.length - 3) widget.onNeedMore?.call();
    _sync();
  }

  /// 保留当前 + 下一部；当前这部马上建，下一部停稳 2.5 秒后再建
  void _sync() {
    if (!mounted) return;
    final cur = current;
    final keep = <int>{if (cur != null) cur.id};
    final next = index + 1 < widget.films.length ? widget.films[index + 1] : null;
    if (next != null && slots.containsKey(next.id)) keep.add(next.id);
    final gone = [for (final e in slots.entries) if (!keep.contains(e.key)) e.value];
    slots.removeWhere((k, _) => !keep.contains(k));
    if (cur != null && !slots.containsKey(cur.id)) {
      final first = cur.id == _firstId;
      slots[cur.id] = Slot(widget.api, cur, startPaused: first && widget.startPaused, startTime: first ? widget.startTime : null)
        ..addListener(_onSlot);
      _firstId = -1;
    }
    for (final s in gone) {
      s.removeListener(_onSlot);
      s.setActive(false);
    }
    // 等这一帧画完、界面不再引用它们了再释放
    if (gone.isNotEmpty) {
      WidgetsBinding.instance.addPostFrameCallback((_) {
        for (final s in gone) {
          s.dispose();
        }
      });
    }
    for (final e in slots.entries) {
      e.value.setActive(_live && e.key == cur?.id);
    }
    _nextTimer?.cancel();
    if (next != null && !slots.containsKey(next.id)) {
      _nextTimer = Timer(const Duration(milliseconds: 2500), () {
        if (!mounted || current?.id != cur?.id || slots.containsKey(next.id)) return;
        slots[next.id] = Slot(widget.api, next)..addListener(_onSlot);
      });
    }
    setState(() {});
  }

  bool _endHandled = false;
  void _onSlot() {
    final s = slot;
    if (s == null) return;
    if (s.ended && !_endHandled) {
      _endHandled = true;
      _handleEnd();
    } else if (!s.ended) {
      _endHandled = false;
    }
  }

  void _handleEnd() {
    if (widget.onEnded?.call(index) == true) return;
    if (widget.autoNext && index + 1 < widget.films.length) {
      pages.animateToPage(index + 1, duration: const Duration(milliseconds: 320), curve: Curves.easeOut);
      return;
    }
    toast('播放完了，点一下画面重播');
  }

  /* ── 倍速：长按 2 倍，上滑锁定 ── */
  double speed = 1;
  bool speedLocked = false;
  void _setSpeed(double s, {required bool lock}) {
    speed = s;
    speedLocked = lock;
    slot?.ctl?.setPlaybackSpeed(s);
    if (mounted) setState(() {});
  }

  /* ── 全屏：横过手机自动进入，竖回来退出；按钮进入的要按退出 ── */
  void _onPhysical(String o) {
    if (!_live || !mounted) return;
    if (o == 'landscape' && !fullscreen && slot?.ready == true) {
      _enterFull(auto: true);
    } else if (o == 'portrait' && fullscreen && _autoFull && !locked) {
      _exitFull();
    }
  }

  void _enterFull({bool auto = false}) {
    setState(() {
      fullscreen = true;
      _autoFull = auto;
      zoom = 1;
      pan = Offset.zero;
    });
    fullscreenOn.value = true;
    SystemChrome.setEnabledSystemUIMode(SystemUiMode.immersiveSticky);
    Native.orientation('landscape');
  }

  void _exitFull() {
    setState(() => fullscreen = false);
    fullscreenOn.value = false;
    SystemChrome.setEnabledSystemUIMode(SystemUiMode.edgeToEdge);
    Native.orientation('portrait');
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    Store.i.removeListener(_onStore);
    _physSub?.cancel();
    _smokeTimer?.cancel();
    _nextTimer?.cancel();
    if (fullscreen) {
      fullscreenOn.value = false;
      SystemChrome.setEnabledSystemUIMode(SystemUiMode.edgeToEdge);
      Native.orientation('portrait');
    }
    for (final s in slots.values) {
      s.removeListener(_onSlot);
      s.dispose();
    }
    pages.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final films = widget.films;
    final scrollLocked = locked || zoom > 1.01 || _pinching || fullscreen;
    return PopScope(
      // 不在屏幕上（切到别的标签或上面盖了页面）时不拦返回键
      canPop: !widget.active || (!fullscreen && !locked),
      onPopInvokedWithResult: (did, _) {
        if (did || !widget.active) return;
        // 锁定时返回键什么都不做（全屏里也一样），免得锁着退回竖屏还滑不动
        if (locked) {
          toast('操作已锁定 · 点右侧的锁解除');
          backConsumedAt = DateTime.now();
        } else if (fullscreen) {
          _exitFull();
          backConsumedAt = DateTime.now();
        }
      },
      child: ColoredBox(
        color: Colors.black,
        child: Stack(fit: StackFit.expand, children: [
          Offstage(
            offstage: fullscreen,
            child: PageView.builder(
              controller: pages,
              scrollDirection: Axis.vertical,
              physics: scrollLocked ? const NeverScrollableScrollPhysics() : const PageScrollPhysics(),
              itemCount: films.length,
              onPageChanged: _onPage,
              itemBuilder: (_, i) {
                final f = films[i];
                final on = i == index;
                return _Page(
                  key: ValueKey(f.id),
                  film: f,
                  slot: slots[f.id],
                  active: on,
                  zoom: on ? zoom : 1,
                  pan: on ? pan : Offset.zero,
                  overlay: on ? _overlay(f) : _Caption(film: f, bottom: widget.bottomInset),
                );
              },
            ),
          ),
          if (fullscreen && slot != null) _fullscreen(current!, slot!),
          if (!fullscreen && widget.header != null) widget.header!(context, index),
        ]),
      ),
    );
  }

  /* ── 当前这一屏上面的一层：手势、按钮、进度条、字幕 ── */
  Widget _overlay(Film f) {
    final s = slots[f.id];
    if (s == null) return _Caption(film: f, bottom: widget.bottomInset);
    return _Overlay(
      key: ValueKey('ov${f.id}'),
      api: widget.api,
      film: f,
      slot: s,
      state: this,
      fullscreen: false,
    );
  }

  Widget _fullscreen(Film f, Slot s) => Positioned.fill(
        child: Stack(fit: StackFit.expand, children: [
          _Video(slot: s, zoom: zoom, pan: pan, fit: BoxFit.contain),
          _Overlay(key: ValueKey('fs${f.id}'), api: widget.api, film: f, slot: s, state: this, fullscreen: true),
        ]),
      );

  void _setZoom(double z, Offset p) => setState(() {
        zoom = z;
        pan = p;
      });
}

/// 一屏：封面垫底，播放器就绪后盖上视频
class _Page extends StatelessWidget {
  const _Page({super.key, required this.film, required this.slot, required this.active, required this.zoom, required this.pan, required this.overlay});
  final Film film;
  final Slot? slot;
  final bool active;
  final double zoom;
  final Offset pan;
  final Widget overlay;

  @override
  Widget build(BuildContext context) {
    final s = slot;
    return Stack(fit: StackFit.expand, children: [
      Center(child: AspectRatio(aspectRatio: 16 / 9, child: Cover(film.cover, width: 420, fit: BoxFit.contain))),
      if (s != null) _Video(slot: s, zoom: zoom, pan: pan, fit: BoxFit.contain),
      overlay,
    ]);
  }
}

class _Video extends StatelessWidget {
  const _Video({required this.slot, required this.zoom, required this.pan, required this.fit});
  final Slot slot;
  final double zoom;
  final Offset pan;
  final BoxFit fit;
  @override
  Widget build(BuildContext context) => ListenableBuilder(
        listenable: slot,
        builder: (_, __) {
          final c = slot.ctl;
          if (!slot.ready || c == null) return const SizedBox();
          Widget v = Center(child: AspectRatio(aspectRatio: c.value.aspectRatio, child: VideoPlayer(c)));
          if (zoom != 1 || pan != Offset.zero) {
            v = Transform(transform: Matrix4.identity()..translateByDouble(pan.dx, pan.dy, 0, 1)..scaleByDouble(zoom, zoom, 1, 1), alignment: Alignment.center, child: v);
          }
          return ColoredBox(color: Colors.black, child: ClipRect(child: v));
        },
      );
}

/// 非当前屏：只有标题
class _Caption extends StatelessWidget {
  const _Caption({required this.film, required this.bottom});
  final Film film;
  final double bottom;
  @override
  Widget build(BuildContext context) => Positioned(
        left: 16,
        right: 80,
        bottom: bottom + MediaQuery.paddingOf(context).bottom + 44,
        child: Text(film.title, maxLines: 2, overflow: TextOverflow.ellipsis, style: _titleStyle),
      );
}

const _titleStyle = TextStyle(color: Colors.white, fontSize: 17, fontWeight: FontWeight.w600, height: 1.3, shadows: [Shadow(blurRadius: 6)]);
const _shadowIcon = [Shadow(blurRadius: 8)];

class _Overlay extends StatefulWidget {
  const _Overlay({super.key, required this.api, required this.film, required this.slot, required this.state, required this.fullscreen});
  final Api api;
  final Film film;
  final Slot slot;
  final _FeedViewState state;
  final bool fullscreen;
  @override
  State<_Overlay> createState() => _OverlayState();
}

class _OverlayState extends State<_Overlay> {
  static const seekStep = 10.0;
  Subs? subs;
  String? flash;
  Timer? flashTimer;
  double? dragFrac;
  bool controlsShown = true; // 全屏时：单击显示 / 隐藏
  Timer? hideTimer;

  // 点击：自己判断单击 / 连击（双击后 650ms 内同侧再点继续 ±10 秒），单击不用等双击超时以外的时间
  DateTime _lastTap = DateTime(0);
  Timer? _pendingTap;
  bool _seekMode = false;

  // 横滑
  double _hdx = 0;
  // 长按
  bool _longPress = false, _lockArmed = false;
  double _lpStartY = 0;
  // 双指缩放
  final _pointers = <int, Offset>{};
  double _pinchStartDist = 0, _pinchStartZoom = 1;
  Offset _panStart = Offset.zero, _panFinger = Offset.zero;

  Slot get s => widget.slot;
  _FeedViewState get feed => widget.state;

  @override
  void initState() {
    super.initState();
    subs = Subs(widget.api, widget.film.id, s.ep, onToast: toast);
    if (widget.fullscreen) _autoHide();
  }

  @override
  void dispose() {
    flashTimer?.cancel();
    hideTimer?.cancel();
    _pendingTap?.cancel();
    subs?.dispose();
    super.dispose();
  }

  void show(String text) {
    flashTimer?.cancel();
    setState(() => flash = text);
    flashTimer = Timer(const Duration(milliseconds: 700), () => mounted ? setState(() => flash = null) : null);
  }

  void _autoHide() {
    hideTimer?.cancel();
    hideTimer = Timer(const Duration(seconds: 4), () {
      if (mounted && s.ctl?.value.isPlaying == true) setState(() => controlsShown = false);
    });
  }

  void seekBy(double d) {
    if (!s.ready) return;
    s.seekTo(s.position + d);
    show(d < 0 ? '« ${d.abs().toInt()}s' : '${d.toInt()}s »');
  }

  void _single() {
    if (!s.ready) return;
    if (widget.fullscreen) {
      if (s.ctl?.value.isPlaying != true) {
        s.play();
      } else {
        setState(() => controlsShown = !controlsShown);
      }
      if (controlsShown) _autoHide();
      return;
    }
    if (s.ended || s.ctl?.value.isPlaying != true) {
      s.play();
    } else {
      s.pause();
    }
  }

  void _onTapUp(TapUpDetails d) {
    final now = DateTime.now();
    final w = context.size?.width ?? 400;
    final dir = d.localPosition.dx > w / 2 ? seekStep : -seekStep;
    final since = now.difference(_lastTap).inMilliseconds;
    _lastTap = now;
    if (_seekMode && since < 650) {
      seekBy(dir);
      return;
    }
    if (_pendingTap != null && since < 300) {
      _pendingTap!.cancel();
      _pendingTap = null;
      _seekMode = true;
      seekBy(dir);
      return;
    }
    _seekMode = false;
    _pendingTap = Timer(const Duration(milliseconds: 300), () {
      _pendingTap = null;
      _single();
    });
  }

  void _onLongStart(LongPressStartDetails d) {
    if (!s.ready || s.ctl?.value.isPlaying != true) return;
    _longPress = true;
    _lockArmed = false;
    _lpStartY = d.globalPosition.dy;
    Native.vibrate(15);
    feed._setSpeed(2, lock: false);
  }

  void _onLongMove(LongPressMoveUpdateDetails d) {
    if (!_longPress) return;
    final armed = _lpStartY - d.globalPosition.dy > 64;
    if (armed != _lockArmed) {
      setState(() => _lockArmed = armed);
      if (armed) Native.vibrate(10);
    }
  }

  void _onLongEnd() {
    if (!_longPress) return;
    _longPress = false;
    if (_lockArmed) {
      feed._setSpeed(2, lock: true);
      toast('已锁定 2.0x 倍速 · 点顶部标签解除');
    } else {
      feed._setSpeed(1, lock: false);
    }
    setState(() => _lockArmed = false);
  }

  /* ── 双指缩放（不进手势竞技场：用原始触点自己算，免得抢走上下划） ── */
  void _down(PointerDownEvent e) {
    _pointers[e.pointer] = e.localPosition;
    if (_pointers.length == 2) {
      final p = _pointers.values.toList();
      _pinchStartDist = (p[0] - p[1]).distance;
      _pinchStartZoom = feed.zoom;
      _panStart = feed.pan;
      _panFinger = (p[0] + p[1]) / 2;
      feed.setState(() => feed._pinching = true);
    } else if (_pointers.length == 1 && feed.zoom > 1.01) {
      _panStart = feed.pan;
      _panFinger = e.localPosition;
    }
  }

  void _move(PointerMoveEvent e) {
    if (!_pointers.containsKey(e.pointer)) return;
    _pointers[e.pointer] = e.localPosition;
    if (_pointers.length >= 2 && _pinchStartDist > 0) {
      final p = _pointers.values.toList();
      final z = (_pinchStartZoom * (p[0] - p[1]).distance / _pinchStartDist).clamp(1.0, 4.0);
      final mid = (p[0] + p[1]) / 2;
      feed._setZoom(z, _panStart + (mid - _panFinger));
    } else if (_pointers.length == 1 && feed.zoom > 1.01 && !_longPress) {
      feed._setZoom(feed.zoom, _panStart + (e.localPosition - _panFinger));
    }
  }

  void _up(PointerEvent e) {
    _pointers.remove(e.pointer);
    if (_pointers.length < 2 && feed._pinching) {
      feed.setState(() => feed._pinching = false);
      if (feed.zoom < 1.05) feed._setZoom(1, Offset.zero);
      if (_pointers.length == 1) {
        _panStart = feed.pan;
        _panFinger = _pointers.values.first;
      }
    }
  }

  Map<Type, GestureRecognizerFactory> get _gestures => {
        TapGestureRecognizer: GestureRecognizerFactoryWithHandlers<TapGestureRecognizer>(
          TapGestureRecognizer.new,
          (r) => r.onTapUp = _onTapUp,
        ),
        LongPressGestureRecognizer: GestureRecognizerFactoryWithHandlers<LongPressGestureRecognizer>(
          () => LongPressGestureRecognizer(duration: const Duration(milliseconds: 380)),
          (r) => r
            ..onLongPressStart = _onLongStart
            ..onLongPressMoveUpdate = _onLongMove
            ..onLongPressEnd = ((_) => _onLongEnd())
            ..onLongPressCancel = _onLongEnd,
        ),
        HorizontalDragGestureRecognizer: GestureRecognizerFactoryWithHandlers<HorizontalDragGestureRecognizer>(
          HorizontalDragGestureRecognizer.new,
          (r) => r
            ..onStart = ((_) {
              _hdx = 0;
            })
            ..onUpdate = ((d) {
              _hdx += d.delta.dx;
            })
            ..onEnd = (_) {
              // 往右滑快进、往左滑快退；放大时单指是拖动画面，不快进
              if (feed.zoom <= 1.01 && !feed._pinching && _hdx.abs() > 48) seekBy(_hdx > 0 ? seekStep : -seekStep);
            },
        ),
      };

  @override
  Widget build(BuildContext context) {
    final fs = widget.fullscreen;
    final pad = MediaQuery.paddingOf(context);
    final bottom = fs ? pad.bottom + 8 : feed.widget.bottomInset + pad.bottom + 8;
    return ListenableBuilder(
      listenable: Listenable.merge([s, Store.i, if (subs != null) subs!]),
      builder: (context, _) {
        final playing = s.ctl?.value.isPlaying == true;
        final show = !fs || controlsShown || !playing;
        return Stack(fit: StackFit.expand, children: [
          // 手势层
          Listener(
            onPointerDown: _down,
            onPointerMove: _move,
            onPointerUp: _up,
            onPointerCancel: _up,
            behavior: HitTestBehavior.translucent,
            child: RawGestureDetector(behavior: HitTestBehavior.opaque, gestures: _gestures),
          ),
          // 状态：加载中 / 出错 / 暂停
          if (s.error != null)
            Center(child: _ErrorCard(msg: s.error!, onRetry: s.retry))
          else if (!s.ready)
            const Center(child: CircularProgressIndicator())
          else if (!playing && !_longPress && flash == null)
            IgnorePointer(child: Center(child: Icon(s.ended ? Icons.replay_rounded : Icons.play_arrow_rounded, size: 72, color: Colors.white.withValues(alpha: 0.75), shadows: _shadowIcon))),
          // 字幕
          if (subs?.ready == true)
            Positioned(
              left: 0,
              right: 0,
              bottom: fs ? math.max(MediaQuery.sizeOf(context).height * 0.12, show ? 96.0 : 24.0) : bottom + 150,
              child: _SubtitleLine(slot: s, subs: subs!, big: fs),
            ),
          if (flash != null) IgnorePointer(child: Center(child: _bubble(flash!, 20))),
          if (_longPress) IgnorePointer(child: Align(alignment: const Alignment(0, -0.6), child: _bubble(_lockArmed ? '松手锁定 2.0x 倍速' : '2.0x 倍速中 · 上滑锁定', 15))),
          if (feed.speed != 1 && !_longPress)
            Positioned(
              top: pad.top + (fs ? 64 : 58),
              left: 0,
              right: 0,
              child: Center(
                child: GestureDetector(
                  onTap: () => feed._setSpeed(1, lock: false),
                  child: _bubble(feed.speedLocked ? '已锁定 ${feed.speed}x · 点此解除' : '${feed.speed}x 倍速', 13),
                ),
              ),
            ),
          if (!fs) ..._portraitChrome(bottom, pad),
          if (fs && show) ..._fullscreenChrome(pad),
          if (feed.locked) _lockShield(),
        ]);
      },
    );
  }

  Widget _bubble(String text, double size) => DecoratedBox(
        decoration: BoxDecoration(color: Colors.black54, borderRadius: BorderRadius.circular(14)),
        child: Padding(padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 8), child: Text(text, style: TextStyle(color: Colors.white, fontSize: size))),
      );

  Widget _railBtn(IconData icon, String label, VoidCallback onTap, {Color? color}) => GestureDetector(
        onTap: onTap,
        behavior: HitTestBehavior.opaque,
        child: Padding(
          padding: const EdgeInsets.symmetric(vertical: 9, horizontal: 6),
          child: Column(children: [
            Icon(icon, size: 30, color: color ?? Colors.white, shadows: _shadowIcon),
            const SizedBox(height: 2),
            Text(label, style: const TextStyle(color: Colors.white, fontSize: 11, shadows: _shadowIcon)),
          ]),
        ),
      );

  List<Widget> _portraitChrome(double bottom, EdgeInsets pad) {
    final st = Store.i;
    final f = widget.film;
    final fav = st.isFav(f.id);
    final subOn = subs?.ready == true && st.subMode != SubMode.off;
    final c = s.ctl;
    final wide = c != null && s.ready && c.value.aspectRatio > 1.2;
    return [
      // 右上：静音、锁定、搜索
      Positioned(
        top: pad.top + 6,
        right: 6,
        child: Row(children: [
          IconButton(
            onPressed: () => st.setMuted(!st.muted),
            icon: Icon(st.muted ? Icons.volume_off_rounded : Icons.volume_up_rounded, color: Colors.white, shadows: _shadowIcon),
            tooltip: st.muted ? '打开声音' : '静音',
          ),
          IconButton(
            onPressed: () => feed.setState(() => feed.locked = true),
            icon: const Icon(Icons.lock_outline_rounded, color: Colors.white, shadows: _shadowIcon),
            tooltip: '锁定操作',
          ),
          if (feed.widget.onSearch != null)
            IconButton(onPressed: feed.widget.onSearch, icon: const Icon(Icons.search_rounded, color: Colors.white, shadows: _shadowIcon), tooltip: '搜索'),
        ]),
      ),
      // 右侧竖排按钮
      Positioned(
        right: 8,
        bottom: bottom + 70,
        child: Column(children: [
          _railBtn(fav ? Icons.star_rounded : Icons.star_border_rounded, fav ? '已收藏' : '收藏', () {
            st.toggleFav(f.id);
            toast(st.isFav(f.id) ? '已收藏' : '已取消收藏');
          }, color: fav ? const Color(0xFFFFC53D) : null),
          _railBtn(Icons.playlist_add_rounded, st.inQueue(f.id) ? '已在队列' : '待播', () {
            if (st.inQueue(f.id)) {
              st.dequeue(f.id);
              toast('已移出待播队列');
            } else {
              st.enqueue(f);
              toast('已加入待播队列');
            }
          }),
          if (subs?.caps != null)
            _railBtn(Icons.subtitles_rounded, '字幕', () => showSubtitleMenu(context, subs!), color: subOn ? const Color(0xFFFFC53D) : null),
          _railBtn(Icons.fullscreen_rounded, '全屏', () => feed._enterFull()),
        ]),
      ),
      // 横向视频：画面上方给个「横屏观看」（下方留给字幕）
      if (wide && feed.zoom <= 1.01)
        Align(
          alignment: Alignment(0, -(1 / c.value.aspectRatio * MediaQuery.sizeOf(context).width / MediaQuery.sizeOf(context).height + 0.12)),
          child: GestureDetector(
            onTap: () => feed._enterFull(),
            child: _bubble('⤢ 横屏观看', 13),
          ),
        ),
      if (feed.zoom > 1.01)
        Positioned(
          top: pad.top + 56,
          left: 0,
          right: 0,
          child: Center(child: GestureDetector(onTap: () => feed._setZoom(1, Offset.zero), child: _bubble('还原 ${feed.zoom.toStringAsFixed(1)}×', 13))),
        ),
      // 底部：标题、详情、进度条
      Positioned(
        left: 0,
        right: 0,
        bottom: bottom,
        child: Padding(
          padding: const EdgeInsets.fromLTRB(16, 0, 16, 0),
          child: Column(crossAxisAlignment: CrossAxisAlignment.start, mainAxisSize: MainAxisSize.min, children: [
            Padding(padding: const EdgeInsets.only(right: 64), child: Text(f.title, maxLines: 2, overflow: TextOverflow.ellipsis, style: _titleStyle)),
            GestureDetector(
              onTap: () => showDetails(context, widget.api, f),
              child: Padding(
                padding: const EdgeInsets.symmetric(vertical: 4),
                child: Text('${f.category.isEmpty ? '' : '${f.category} · '}详情 ›', style: const TextStyle(color: Colors.white70, fontSize: 13, shadows: _shadowIcon)),
              ),
            ),
            _bar(),
          ]),
        ),
      ),
    ];
  }

  List<Widget> _fullscreenChrome(EdgeInsets pad) {
    final playing = s.ctl?.value.isPlaying == true;
    final subOn = subs?.ready == true && Store.i.subMode != SubMode.off;
    const speeds = [1.0, 1.25, 1.5, 2.0];
    return [
      Positioned(
        top: 0,
        left: 0,
        right: 0,
        child: DecoratedBox(
          decoration: const BoxDecoration(gradient: LinearGradient(begin: Alignment.topCenter, end: Alignment.bottomCenter, colors: [Colors.black54, Colors.transparent])),
          child: Padding(
            padding: EdgeInsets.fromLTRB(pad.left + 16, pad.top + 8, pad.right + 8, 24),
            child: Row(children: [
              Expanded(child: Text(widget.film.title, maxLines: 1, overflow: TextOverflow.ellipsis, style: _titleStyle)),
              IconButton(onPressed: feed._exitFull, icon: const Icon(Icons.fullscreen_exit_rounded, color: Colors.white), tooltip: '退出全屏'),
            ]),
          ),
        ),
      ),
      Positioned(
        left: 0,
        right: 0,
        bottom: 0,
        child: DecoratedBox(
          decoration: const BoxDecoration(gradient: LinearGradient(begin: Alignment.bottomCenter, end: Alignment.topCenter, colors: [Colors.black54, Colors.transparent])),
          child: Padding(
            padding: EdgeInsets.fromLTRB(pad.left + 8, 24, pad.right + 8, pad.bottom + 6),
            child: Row(children: [
              IconButton(
                onPressed: () {
                  playing ? s.pause() : s.play();
                  _autoHide();
                },
                icon: Icon(playing ? Icons.pause_rounded : Icons.play_arrow_rounded, color: Colors.white),
              ),
              Expanded(child: _bar()),
              TextButton(
                onPressed: () {
                  final i = speeds.indexOf(feed.speed);
                  feed._setSpeed(speeds[(i + 1) % speeds.length], lock: false);
                  _autoHide();
                },
                child: Text('${feed.speed}x', style: const TextStyle(color: Colors.white)),
              ),
              if (subs?.caps != null)
                IconButton(
                  onPressed: () => showSubtitleMenu(context, subs!),
                  icon: Icon(Icons.subtitles_rounded, color: subOn ? const Color(0xFFFFC53D) : Colors.white),
                ),
              IconButton(
                onPressed: () => feed.setState(() => feed.locked = true),
                icon: const Icon(Icons.lock_outline_rounded, color: Colors.white),
              ),
            ]),
          ),
        ),
      ),
    ];
  }

  Widget _lockShield() => Positioned.fill(
        child: GestureDetector(
          behavior: HitTestBehavior.opaque,
          onTap: () => toast('操作已锁定 · 点右侧的锁解除'),
          child: Align(
            alignment: Alignment.centerRight,
            child: Padding(
              padding: const EdgeInsets.only(right: 12),
              child: IconButton.filledTonal(
                onPressed: () => feed.setState(() => feed.locked = false),
                icon: const Icon(Icons.lock_open_rounded),
                tooltip: '解除锁定',
              ),
            ),
          ),
        ),
      );

  Widget _bar() {
    final c = s.ctl;
    if (!s.ready || c == null) return const SizedBox(height: 28);
    return ValueListenableBuilder<VideoPlayerValue>(
      valueListenable: c,
      builder: (_, v, __) {
        final total = s.duration;
        final pos = v.position.inMilliseconds / 1000;
        final frac = dragFrac ?? (total > 0 ? pos / total : 0.0);
        final buffered = total > 0 && v.buffered.isNotEmpty ? v.buffered.last.end.inMilliseconds / 1000 / total : 0.0;
        return Row(children: [
          Text(fmtSec(frac * total), style: const TextStyle(color: Colors.white, fontSize: 12, shadows: _shadowIcon)),
          Expanded(
            child: SliderTheme(
              data: SliderTheme.of(context).copyWith(
                trackHeight: 3,
                thumbShape: const RoundSliderThumbShape(enabledThumbRadius: 6),
                overlayShape: const RoundSliderOverlayShape(overlayRadius: 14),
                activeTrackColor: Colors.white,
                thumbColor: Colors.white,
                inactiveTrackColor: Colors.white24,
                secondaryActiveTrackColor: Colors.white54,
              ),
              child: Slider(
                value: frac.clamp(0.0, 1.0),
                secondaryTrackValue: buffered.clamp(0.0, 1.0),
                onChanged: (x) {
                  setState(() => dragFrac = x);
                  hideTimer?.cancel();
                },
                onChangeEnd: (x) async {
                  await s.seekTo(x * total);
                  if (mounted) setState(() => dragFrac = null);
                  if (widget.fullscreen) _autoHide();
                },
              ),
            ),
          ),
          Text(fmtSec(total), style: const TextStyle(color: Colors.white, fontSize: 12, shadows: _shadowIcon)),
          // 位置始终留着，缓冲转圈出现/消失时进度条不跟着伸缩
          Padding(
            padding: const EdgeInsets.only(left: 6),
            child: SizedBox(width: 12, height: 12, child: v.isBuffering ? const CircularProgressIndicator(strokeWidth: 2, color: Colors.white) : null),
          ),
        ]);
      },
    );
  }
}

class _SubtitleLine extends StatelessWidget {
  const _SubtitleLine({required this.slot, required this.subs, required this.big});
  final Slot slot;
  final Subs subs;
  final bool big;
  @override
  Widget build(BuildContext context) {
    final c = slot.ctl;
    if (c == null) return const SizedBox.shrink();
    return ValueListenableBuilder<VideoPlayerValue>(
      valueListenable: c,
      builder: (_, v, __) => SubtitleText(
        cue: subs.at(v.position.inMilliseconds / 1000),
        mode: Store.i.subMode,
        translated: subs.translated,
        big: big,
      ),
    );
  }
}

class _ErrorCard extends StatelessWidget {
  const _ErrorCard({required this.msg, required this.onRetry});
  final String msg;
  final VoidCallback onRetry;
  @override
  Widget build(BuildContext context) => DecoratedBox(
        decoration: BoxDecoration(color: Colors.black.withValues(alpha: 0.7), borderRadius: BorderRadius.circular(14)),
        child: Padding(
          padding: const EdgeInsets.fromLTRB(20, 16, 20, 8),
          child: Column(mainAxisSize: MainAxisSize.min, children: [
            const Text('视频暂时无法加载', style: TextStyle(color: Colors.white, fontSize: 16)),
            if (msg != '视频暂时无法加载') Padding(padding: const EdgeInsets.only(top: 4), child: Text(msg, style: const TextStyle(color: Colors.white60, fontSize: 12))),
            TextButton(onPressed: onRetry, child: const Text('重试')),
          ]),
        ),
      );
}

/* ───────────── 详情（底部弹出） ───────────── */

Future<void> showDetails(BuildContext context, Api api, Film f) => showModalBottomSheet(
      context: context,
      constraints: isDesktop ? const BoxConstraints(maxWidth: 640) : null,
      isScrollControlled: true,
      backgroundColor: const Color(0xFF1C1C1E),
      builder: (_) => DraggableScrollableSheet(
        expand: false,
        initialChildSize: 0.6,
        maxChildSize: 0.92,
        builder: (ctx, sc) => Theme(data: darkTheme, child: _Details(api: api, film: f, scroll: sc)),
      ),
    );

class _Details extends StatefulWidget {
  const _Details({required this.api, required this.film, required this.scroll});
  final Api api;
  final Film film;
  final ScrollController scroll;
  @override
  State<_Details> createState() => _DetailsState();
}

class _DetailsState extends State<_Details> {
  Film? full;
  List<Film>? related;

  @override
  void initState() {
    super.initState();
    widget.api.detail(widget.film.id).then((d) => mounted ? setState(() => full = d) : null, onError: (_) {});
    widget.api.related(widget.film.id).then((r) => mounted ? setState(() => related = r) : null, onError: (_) => mounted ? setState(() => related = []) : null);
  }

  @override
  Widget build(BuildContext context) {
    final f = full ?? widget.film;
    final st = Store.i;
    return ListenableBuilder(
      listenable: st,
      builder: (context, _) => ListView(controller: widget.scroll, padding: const EdgeInsets.fromLTRB(16, 12, 16, 24), children: [
        Center(child: Container(width: 36, height: 4, decoration: BoxDecoration(color: Colors.white24, borderRadius: BorderRadius.circular(2)))),
        const SizedBox(height: 12),
        Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
          ClipRRect(borderRadius: BorderRadius.circular(8), child: SizedBox(width: 120, height: 75, child: Cover(f.cover, width: 120))),
          const SizedBox(width: 12),
          Expanded(
            child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              Text(f.title, style: const TextStyle(color: Colors.white, fontSize: 16, fontWeight: FontWeight.w600)),
              const SizedBox(height: 4),
              Text([if (f.duration.isNotEmpty) f.duration, if (f.score != null && f.score != 0) '评分 ${f.score}'].join(' · '),
                  style: const TextStyle(color: Colors.white60, fontSize: 12)),
            ]),
          ),
        ]),
        const SizedBox(height: 10),
        Wrap(spacing: 6, runSpacing: 6, children: [for (final t in f.tags) Chip(label: Text(t), visualDensity: VisualDensity.compact)]),
        const SizedBox(height: 8),
        Row(children: [
          OutlinedButton.icon(
            onPressed: () => st.toggleFav(f.id),
            icon: Icon(st.isFav(f.id) ? Icons.star_rounded : Icons.star_border_rounded),
            label: Text(st.isFav(f.id) ? '已收藏' : '收藏'),
          ),
          const SizedBox(width: 8),
          OutlinedButton.icon(
            onPressed: () => st.inQueue(f.id) ? st.dequeue(f.id) : st.enqueue(f),
            icon: const Icon(Icons.playlist_add_rounded),
            label: Text(st.inQueue(f.id) ? '已在待播' : '加入待播'),
          ),
        ]),
        if (f.description.isNotEmpty) ...[
          const SizedBox(height: 12),
          Text(f.description, style: const TextStyle(color: Colors.white70, height: 1.5)),
        ],
        const SizedBox(height: 16),
        const Text('相关推荐', style: TextStyle(color: Colors.white, fontSize: 15, fontWeight: FontWeight.w600)),
        const SizedBox(height: 8),
        if (related == null)
          const Padding(padding: EdgeInsets.all(16), child: Center(child: CircularProgressIndicator()))
        else if (related!.isEmpty)
          const Text('没有同类的片子', style: TextStyle(color: Colors.white54))
        else
          SizedBox(
            height: 150,
            child: ListView.separated(
              scrollDirection: Axis.horizontal,
              itemCount: related!.length,
              separatorBuilder: (_, __) => const SizedBox(width: 10),
              itemBuilder: (_, i) => SizedBox(
                width: 150,
                child: FilmTile(
                  film: related![i],
                  onTap: () {
                    Navigator.pop(context);
                    pushPage(PlayerPage(api: widget.api, films: related!, index: i, title: '相关推荐'));
                  },
                ),
              ),
            ),
          ),
      ]),
    );
  }
}

/* ───────────── 从别处点进来的播放页（搜索结果 / 历史 / 收藏 / 相关推荐） ───────────── */

class PlayerPage extends StatefulWidget {
  const PlayerPage({super.key, required this.api, required this.films, required this.index, required this.title, this.startTime, this.loadMore});
  final Api api;
  final List<Film> films;
  final int index;
  final String title;
  final double? startTime;
  /// 结果还有下一页时：翻到接近末尾自动加载
  final Future<List<Film>> Function()? loadMore;
  @override
  State<PlayerPage> createState() => _PlayerPageState();
}

class _PlayerPageState extends State<PlayerPage> {
  late List<Film> films = [...widget.films];
  late int index = widget.index;
  bool loading = false;
  int depthAtOpen = 0;

  @override
  void initState() {
    super.initState();
    depthAtOpen = pageDepth.value;
  }

  Future<void> more() async {
    final lm = widget.loadMore;
    if (lm == null || loading) return;
    loading = true;
    try {
      final got = await lm();
      if (mounted && got.isNotEmpty) setState(() => films = [...films, ...got.where((g) => !films.any((f) => f.id == g.id))]);
    } catch (_) {}
    loading = false;
  }

  @override
  Widget build(BuildContext context) {
    final pad = MediaQuery.paddingOf(context);
    return AnnotatedRegion<SystemUiOverlayStyle>(
      value: SystemUiOverlayStyle.light,
      child: Scaffold(
        backgroundColor: Colors.black,
        body: ValueListenableBuilder<int>(
          valueListenable: pageDepth,
          builder: (_, depth, __) => FeedView(
            api: widget.api,
            films: films,
            initialIndex: widget.index,
            startTime: widget.startTime,
            active: depth <= depthAtOpen,
            autoNext: true,
            onIndex: (i, _) => setState(() => index = i),
            onNeedMore: more,
            onEnded: (i) {
              // 待播队列里有片：回首页接着播队列
              final q = Store.i.queue;
              if (q.isEmpty) return false;
              toast('接着播放队列里的：${q.first.title}');
              playInHome?.call(q.first);
              return true;
            },
            header: (ctx, i) => Positioned(
              top: pad.top + 4,
              left: 4,
              right: 140,
              child: Row(children: [
                IconButton(onPressed: () => Navigator.maybePop(ctx), icon: const Icon(Icons.arrow_back_rounded, color: Colors.white, shadows: _shadowIcon)),
                Flexible(
                  child: Text('${widget.title}  ${i + 1} / ${films.length}', maxLines: 1, overflow: TextOverflow.ellipsis,
                      style: const TextStyle(color: Colors.white, fontSize: 14, shadows: _shadowIcon)),
                ),
              ]),
            ),
          ),
        ),
      ),
    );
  }
}

/// 外壳注册：清空页面栈、切到首页、把这部插到最前面播（「立即播放」「接着播队列」都用它）
void Function(Film film)? playInHome;
