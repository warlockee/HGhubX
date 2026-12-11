// 桌面版播放器：FeedView 在桌面上的实现（参数、回调和安卓版一样，首页 / 播放页的逻辑共用）。
// 照旧版桌面端（Tauri，src/pages/Feed.tsx + PlayerControls.tsx）的样子：
// - 一次一部，画面居中留黑边；右侧一列：上一部 / 序号 / 下一部、收藏、待播、字幕、详情
// - 底部控制条：进度条（悬停变粗）、播放、上一部、下一部、时间；右边字幕、倍速、音量、锁定、影院、全屏
// - 鼠标 2.8 秒不动、正在播放时，控件淡出（光标也藏起来）；暂停时一直显示
// - 单击画面 = 播放 / 暂停；滚轮：横向每 80px 快进 / 快退 5 秒，纵向调音量（触控板同理）
// - 快捷键：空格 播放/暂停 · ←/→ 5 秒（Shift 15 秒）· ↑/↓ 音量 5%（Shift 1%）· PageUp/PageDown 上一部/下一部
//   F 全屏 · Esc 退出全屏 · T 影院 · M 静音 · S 收藏 · V 字幕（关→双语→中文→原文）
import 'dart:async';

import 'package:flutter/gestures.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:video_player/video_player.dart';

import '../api.dart';
import '../feed.dart';
import '../store.dart';
import '../subtitles.dart';
import '../ui.dart';
import 'smoke.dart';
import 'state.dart';
import 'theme.dart';

class DeskFeedState extends State<FeedView> with WidgetsBindingObserver {
  final slots = <int, Slot>{};
  late int index = widget.initialIndex.clamp(0, widget.films.isEmpty ? 0 : widget.films.length - 1);
  int _firstId = -1;
  Timer? _nextTimer;
  bool _appVisible = true;
  double speed = 1;
  bool locked = false;

  Film? get current => index < widget.films.length ? widget.films[index] : null;
  Slot? get slot => current == null ? null : slots[current!.id];
  bool get _live => widget.active && _appVisible;

  @override
  void initState() {
    super.initState();
    _firstId = current?.id ?? -1;
    WidgetsBinding.instance.addObserver(this);
    widget.controller?.attach(jump: _jumpTo, jumpIndex: _jumpToIndex);
    Store.i.addListener(_onStore);
    addKeyHandler(_onKey);
    WidgetsBinding.instance.addPostFrameCallback((_) => _sync());
    if (smoke) {
      _smokeTimer = Timer.periodic(const Duration(seconds: 1), (_) {
        final s = slot;
        if (s != null && s.ready && s.ctl?.value.isPlaying == true) smokePlaying(s.film.title, s.position);
      });
    }
  }

  Timer? _smokeTimer;

  @override
  void didUpdateWidget(FeedView old) {
    super.didUpdateWidget(old);
    widget.controller?.attach(jump: _jumpTo, jumpIndex: _jumpToIndex);
    // 列表变了：按 id 保住当前这部（和安卓版同样的规则）
    final cur = old.films.length > index ? old.films[index].id : null;
    if (cur != null && (index >= widget.films.length || widget.films[index].id != cur)) {
      final ni = widget.films.indexWhere((f) => f.id == cur);
      index = ni >= 0 ? ni : index.clamp(0, widget.films.isEmpty ? 0 : widget.films.length - 1);
    }
    if (old.active != widget.active || !identical(old.films, widget.films)) _sync();
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    Store.i.removeListener(_onStore);
    removeKeyHandler(_onKey);
    _nextTimer?.cancel();
    _smokeTimer?.cancel();
    for (final s in slots.values) {
      s.removeListener(_onSlot);
      s.dispose();
    }
    super.dispose();
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState s) {
    // 桌面上窗口失焦（inactive）还在看，只有最小化 / 隐藏（hidden、paused）才算离开
    final vis = s != AppLifecycleState.hidden && s != AppLifecycleState.paused;
    if (vis == _appVisible) return;
    _appVisible = vis;
    _sync();
  }

  void _onStore() {
    for (final s in slots.values) {
      s.syncVolume();
    }
  }

  void _jumpTo(int id, {bool animate = false}) => _jumpToIndex(widget.films.indexWhere((f) => f.id == id));

  void _jumpToIndex(int i, {bool animate = false}) {
    if (i < 0 || i >= widget.films.length) return;
    if (i == index) {
      slot?.play();
      return;
    }
    _go(i);
  }

  void _go(int i) {
    if (i < 0 || i >= widget.films.length || i == index) return;
    setState(() => index = i);
    widget.onIndex?.call(i, widget.films[i]);
    if (i >= widget.films.length - 3) widget.onNeedMore?.call();
    _sync();
  }

  void lock() => setState(() => locked = true);
  void unlock() => setState(() => locked = false);
  void prev() => _go(index - 1);
  void next() => _go(index + 1);

  /// 保留当前 + 下一部；下一部停稳 2.5 秒后再建
  void _sync() {
    if (!mounted) return;
    final cur = current;
    final keep = <int>{if (cur != null) cur.id};
    final nx = index + 1 < widget.films.length ? widget.films[index + 1] : null;
    if (nx != null && slots.containsKey(nx.id)) keep.add(nx.id);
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
    if (nx != null && !slots.containsKey(nx.id)) {
      _nextTimer = Timer(const Duration(milliseconds: 2500), () {
        if (!mounted || current?.id != cur?.id || slots.containsKey(nx.id)) return;
        slots[nx.id] = Slot(widget.api, nx)..addListener(_onSlot);
      });
    }
    setState(() {});
  }

  bool _endHandled = false;
  double _appliedSpeed = 1;
  void _onSlot() {
    final s = slot;
    if (s == null) return;
    // 倍速跨片保留：新的一部准备好就套上
    if (s.ready && s.ctl != null && s.ctl!.value.playbackSpeed != speed && _appliedSpeed != speed) {
      s.ctl!.setPlaybackSpeed(speed);
    }
    if (s.ended && !_endHandled) {
      _endHandled = true;
      if (widget.onEnded?.call(index) == true) return;
      if (widget.autoNext && index + 1 < widget.films.length) {
        next();
        return;
      }
      toast('播放完了 · 按空格重播');
    } else if (!s.ended) {
      _endHandled = false;
    }
  }

  void setSpeed(double v) {
    setState(() => speed = v);
    for (final s in slots.values) {
      s.ctl?.setPlaybackSpeed(v);
    }
    _appliedSpeed = v;
  }

  /* ── 键盘 ── */
  final flash = ValueNotifier<String?>(null);
  Timer? _flashTimer;
  void showFlash(String s) {
    flash.value = s;
    _flashTimer?.cancel();
    _flashTimer = Timer(const Duration(seconds: 1), () => flash.value = null);
  }

  void seekBy(double d) {
    final s = slot;
    if (s == null || !s.ready) return;
    s.seekTo(s.position + d);
    showFlash('${d < 0 ? '«' : '»'} ${fmtSec((s.position + d).clamp(0, s.duration))}');
  }

  void volumeBy(double d) {
    final v = ((Store.i.muted ? 0.0 : Store.i.volume) + d).clamp(0.0, 1.0);
    Store.i.setVolume(v);
    showFlash('音量 ${(v * 100).round()}%');
  }

  void togglePlay() {
    final s = slot;
    if (s == null || !s.ready) return;
    if (s.ended || s.ctl?.value.isPlaying != true) {
      s.play();
    } else {
      s.pause();
    }
  }

  void toggleFav() {
    final f = current;
    if (f == null) return;
    Store.i.toggleFav(f.id);
    toast(Store.i.isFav(f.id) ? '已收藏' : '已取消收藏');
  }

  void cycleSubs() {
    const order = [SubMode.off, SubMode.both, SubMode.zh, SubMode.orig];
    final m = order[(order.indexOf(Store.i.subMode) + 1) % order.length];
    Store.i.setSubMode(m);
    showFlash('字幕：${const {SubMode.off: '关闭', SubMode.both: '双语', SubMode.zh: '中文', SubMode.orig: '原文'}[m]}');
  }

  bool _onKey(KeyEvent e) {
    if (!widget.active || typing || ctrlOrCmd) return false;
    final k = e.logicalKey;
    final repeat = e is KeyRepeatEvent;
    if (k == LogicalKeyboardKey.escape) {
      if (deskFull.value) {
        setFullscreen(false);
        return true;
      }
      return false;
    }
    if (locked) {
      // 锁定时只认解锁以外的按键都不处理（吞掉，免得误触）
      return k == LogicalKeyboardKey.space || k == LogicalKeyboardKey.arrowLeft || k == LogicalKeyboardKey.arrowRight;
    }
    if (k == LogicalKeyboardKey.space && !repeat) {
      togglePlay();
    } else if (k == LogicalKeyboardKey.arrowLeft) {
      seekBy(shift ? -15 : -5);
    } else if (k == LogicalKeyboardKey.arrowRight) {
      seekBy(shift ? 15 : 5);
    } else if (k == LogicalKeyboardKey.arrowUp) {
      volumeBy(shift ? 0.01 : 0.05);
    } else if (k == LogicalKeyboardKey.arrowDown) {
      volumeBy(shift ? -0.01 : -0.05);
    } else if (k == LogicalKeyboardKey.pageUp && !repeat) {
      prev();
    } else if (k == LogicalKeyboardKey.pageDown && !repeat) {
      next();
    } else if (k == LogicalKeyboardKey.keyF && !repeat) {
      setFullscreen(!deskFull.value);
    } else if (k == LogicalKeyboardKey.keyT && !repeat) {
      deskTheater.value = !deskTheater.value;
    } else if (k == LogicalKeyboardKey.keyM && !repeat) {
      Store.i.setMuted(!Store.i.muted);
      showFlash(Store.i.muted ? '静音' : '音量 ${(Store.i.volume * 100).round()}%');
    } else if (k == LogicalKeyboardKey.keyS && !repeat) {
      toggleFav();
    } else if (k == LogicalKeyboardKey.keyV && !repeat) {
      cycleSubs();
    } else {
      return false;
    }
    return true;
  }

  @override
  Widget build(BuildContext context) {
    final f = current;
    if (f == null) return const ColoredBox(color: Tok.video);
    final s = slots[f.id];
    return ColoredBox(
      color: Colors.black,
      child: Stack(fit: StackFit.expand, children: [
        if (s != null) _Stage(key: ValueKey('stage${f.id}'), feed: this, film: f, slot: s) else const Center(child: CircularProgressIndicator()),
        if (widget.header != null && !locked) widget.header!(context, index),
      ]),
    );
  }
}

/// 一部片的舞台：画面 + 所有覆盖层（每部片一个，换片时整个重建）
class _Stage extends StatefulWidget {
  const _Stage({super.key, required this.feed, required this.film, required this.slot});
  final DeskFeedState feed;
  final Film film;
  final Slot slot;
  @override
  State<_Stage> createState() => _StageState();
}

class _StageState extends State<_Stage> {
  Subs? subs;
  bool shown = true;
  Timer? _hide;
  DeskFeedState get feed => widget.feed;
  Slot get s => widget.slot;

  @override
  void initState() {
    super.initState();
    subs = Subs(feed.widget.api, widget.film.id, s.ep, onToast: toast);
    _poke();
  }

  @override
  void dispose() {
    _hide?.cancel();
    subs?.dispose();
    super.dispose();
  }

  /// 鼠标动了：显示控件，2.8 秒后（还在播放的话）藏起来
  void _poke() {
    if (!shown) setState(() => shown = true);
    _hide?.cancel();
    _hide = Timer(const Duration(milliseconds: 2800), () {
      if (mounted && s.ctl?.value.isPlaying == true && !_overControls) setState(() => shown = false);
    });
  }

  bool _overControls = false;

  /* ── 滚轮 / 触控板：一次手势锁定一个方向；间隔 220ms 以上算新手势 ── */
  DateTime _lastWheel = DateTime(0);
  Axis? _axis;
  double _acc = 0;

  void _wheel(Offset d) {
    if (feed.locked || ctrlOrCmd) return;
    final now = DateTime.now();
    if (now.difference(_lastWheel).inMilliseconds > 220) {
      _axis = null;
      _acc = 0;
    }
    _lastWheel = now;
    _axis ??= d.dx.abs() > d.dy.abs() ? Axis.horizontal : Axis.vertical;
    if (_axis == Axis.horizontal) {
      _acc += d.dx;
      while (_acc.abs() >= 80) {
        feed.seekBy(_acc > 0 ? 5 : -5);
        _acc -= _acc.sign * 80;
      }
    } else {
      feed.volumeBy(-d.dy * 0.0025);
    }
    _poke();
  }

  @override
  Widget build(BuildContext context) {
    final c = s.ctl;
    return ListenableBuilder(
      listenable: Listenable.merge([s, Store.i, if (subs != null) subs!]),
      builder: (context, _) {
        final playing = c?.value.isPlaying == true;
        final vis = (shown || !playing) && !feed.locked;
        return MouseRegion(
          cursor: vis || feed.locked ? MouseCursor.defer : SystemMouseCursors.none,
          onHover: (_) => _poke(),
          child: Listener(
            onPointerSignal: (e) {
              if (e is PointerScrollEvent) {
                GestureBinding.instance.pointerSignalResolver.register(e, (ev) => _wheel((ev as PointerScrollEvent).scrollDelta));
              }
            },
            // 触控板两指：手指往右 = 快进，往上 = 音量加
            onPointerPanZoomUpdate: (e) => _wheel(Offset(e.panDelta.dx * 2, -e.panDelta.dy * 2)),
            child: Stack(fit: StackFit.expand, children: [
              // 画面
              GestureDetector(
                behavior: HitTestBehavior.opaque,
                onTap: feed.locked ? null : feed.togglePlay,
                child: Padding(
                  padding: EdgeInsets.all(deskFull.value ? 0 : 0),
                  child: ClipRRect(
                    borderRadius: BorderRadius.circular(deskFull.value ? 0 : 12),
                    child: ColoredBox(
                      color: deskFull.value ? Colors.black : Tok.video,
                      child: Stack(fit: StackFit.expand, children: [
                        if (!s.ready) Cover(widget.film.cover, fit: BoxFit.contain, width: 960),
                        if (s.ready && c != null)
                          Center(child: AspectRatio(aspectRatio: c.value.aspectRatio > 0 ? c.value.aspectRatio : 16 / 9, child: VideoPlayer(c))),
                      ]),
                    ),
                  ),
                ),
              ),
              // 状态
              if (s.error != null)
                Center(child: _ErrorBox(msg: s.error!, onRetry: s.retry))
              else if (!s.ready || (c?.value.isBuffering ?? false))
                const IgnorePointer(child: Center(child: CircularProgressIndicator(color: Colors.white70)))
              else if (!playing)
                IgnorePointer(child: Center(child: Icon(s.ended ? Icons.replay_rounded : Icons.play_arrow_rounded, size: 76, color: Colors.white70))),
              // 字幕
              if (subs?.ready == true && c != null)
                Positioned(
                  left: 40,
                  right: 40,
                  bottom: vis ? 96 : 40,
                  child: ValueListenableBuilder<VideoPlayerValue>(
                    valueListenable: c,
                    builder: (_, v, __) => SubtitleText(
                      cue: subs!.at(v.position.inMilliseconds / 1000),
                      mode: Store.i.subMode,
                      translated: subs!.translated,
                      big: true,
                    ),
                  ),
                ),
              // 提示（快进、音量）
              ValueListenableBuilder<String?>(
                valueListenable: feed.flash,
                builder: (_, t, __) => t == null
                    ? const SizedBox.shrink()
                    : IgnorePointer(
                        child: Align(
                          alignment: const Alignment(0, -0.55),
                          child: _bubble(t),
                        ),
                      ),
              ),
              // 右侧一列
              _fade(vis, Align(alignment: Alignment.centerRight, child: _rail(context))),
              // 左下：标题
              _fade(vis, Positioned(left: 20, right: 120, bottom: 72, child: _info(context))),
              // 底部控制条
              _fade(
                vis,
                Positioned(
                  left: 0,
                  right: 0,
                  bottom: 0,
                  child: MouseRegion(
                    onEnter: (_) => _overControls = true,
                    onExit: (_) => _overControls = false,
                    child: _Controls(feed: feed, slot: s, subs: subs),
                  ),
                ),
              ),
              if (feed.locked)
                Positioned(
                  right: 16,
                  top: 0,
                  bottom: 0,
                  child: Center(
                    child: _roundBtn(Icons.lock_rounded, '解锁', () {
                      feed.unlock();
                      _poke();
                    }),
                  ),
                ),
            ]),
          ),
        );
      },
    );
  }

  Widget _fade(bool on, Widget child) {
    // 淡出后仍能点（旧版是透明度 0 的控件照样可点进度条）；Positioned 要在最外层
    if (child is Positioned) {
      return Positioned(
        left: child.left,
        right: child.right,
        top: child.top,
        bottom: child.bottom,
        child: AnimatedOpacity(opacity: on ? 1 : 0, duration: const Duration(milliseconds: 280), child: IgnorePointer(ignoring: feed.locked, child: child.child)),
      );
    }
    return AnimatedOpacity(opacity: on ? 1 : 0, duration: const Duration(milliseconds: 280), child: IgnorePointer(ignoring: !on, child: child));
  }

  Widget _rail(BuildContext context) {
    final f = widget.film;
    final fav = Store.i.isFav(f.id), queued = Store.i.inQueue(f.id);
    final subOn = Store.i.subMode != SubMode.off && subs?.ready == true;
    final n = feed.widget.films.length;
    return Padding(
      padding: const EdgeInsets.only(right: 14),
      child: Column(mainAxisSize: MainAxisSize.min, children: [
        _roundBtn(Icons.keyboard_arrow_up_rounded, '上一部（PageUp）', feed.index > 0 ? feed.prev : null),
        Padding(
          padding: const EdgeInsets.symmetric(vertical: 6),
          child: Text('${(feed.index + 1).toString().padLeft(2, '0')} / ${n.toString().padLeft(2, '0')}',
              style: const TextStyle(color: Colors.white70, fontSize: 12, fontFeatures: [FontFeature.tabularFigures()])),
        ),
        _roundBtn(Icons.keyboard_arrow_down_rounded, '下一部（PageDown）', feed.index + 1 < n ? feed.next : null),
        const SizedBox(height: 18),
        _railItem(fav ? Icons.star_rounded : Icons.star_border_rounded, fav ? '已收藏' : '收藏', feed.toggleFav, color: fav ? const Color(0xFFE8C250) : null),
        _railItem(queued ? Icons.playlist_add_check_rounded : Icons.playlist_add_rounded, queued ? '已在待播' : '待播', () {
          if (queued) {
            Store.i.dequeue(f.id);
            toast('已移出待播');
          } else {
            Store.i.enqueue(f);
            toast('已加入待播 · 第 ${Store.i.queue.length} 部');
          }
        }, color: queued ? const Color(0xFF60CDFF) : null),
        if (subs?.caps != null)
          _railItem(Icons.subtitles_rounded, '字幕', () => showSubtitleMenu(context, subs!), color: subOn ? const Color(0xFFFFC53D) : null),
        _railItem(Icons.info_outline_rounded, '详情', () => showDetails(context, feed.widget.api, f)),
      ]),
    );
  }

  Widget _railItem(IconData icon, String label, VoidCallback onTap, {Color? color}) => Padding(
        padding: const EdgeInsets.only(bottom: 12),
        child: InkWell(
          onTap: onTap,
          borderRadius: BorderRadius.circular(12),
          child: SizedBox(
            width: 56,
            child: Column(children: [
              Container(
                width: 44,
                height: 44,
                decoration: BoxDecoration(color: Colors.black.withValues(alpha: 0.35), shape: BoxShape.circle),
                child: Icon(icon, color: color ?? Colors.white, size: 24),
              ),
              const SizedBox(height: 4),
              Text(label, style: const TextStyle(color: Colors.white, fontSize: 11, shadows: _shadow)),
            ]),
          ),
        ),
      );

  Widget _info(BuildContext context) {
    final f = widget.film;
    return Column(crossAxisAlignment: CrossAxisAlignment.start, mainAxisSize: MainAxisSize.min, children: [
      Text(f.title, maxLines: 2, overflow: TextOverflow.ellipsis, style: const TextStyle(color: Colors.white, fontSize: 18, fontWeight: FontWeight.w600, shadows: _shadow)),
      const SizedBox(height: 4),
      InkWell(
        onTap: () => showDetails(context, feed.widget.api, f),
        child: Text([if (f.category.isNotEmpty) f.category, '详情 ›'].join(' · '), style: const TextStyle(color: Colors.white70, fontSize: 13, shadows: _shadow)),
      ),
    ]);
  }
}

const _shadow = [Shadow(blurRadius: 6, color: Colors.black54)];

Widget _bubble(String t) => DecoratedBox(
      decoration: BoxDecoration(color: Colors.black.withValues(alpha: 0.6), borderRadius: BorderRadius.circular(10)),
      child: Padding(padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 8), child: Text(t, style: const TextStyle(color: Colors.white, fontSize: 15))),
    );

Widget _roundBtn(IconData icon, String tip, VoidCallback? onTap) => Tooltip(
      message: tip,
      child: Material(
        color: Colors.black.withValues(alpha: 0.35),
        shape: const CircleBorder(),
        child: InkWell(
          customBorder: const CircleBorder(),
          onTap: onTap,
          child: SizedBox(width: 40, height: 40, child: Icon(icon, color: onTap == null ? Colors.white30 : Colors.white)),
        ),
      ),
    );

class _ErrorBox extends StatelessWidget {
  const _ErrorBox({required this.msg, required this.onRetry});
  final String msg;
  final VoidCallback onRetry;
  @override
  Widget build(BuildContext context) => DecoratedBox(
        decoration: BoxDecoration(color: const Color(0xE61C1C1E), borderRadius: BorderRadius.circular(14)),
        child: Padding(
          padding: const EdgeInsets.fromLTRB(22, 16, 22, 8),
          child: Column(mainAxisSize: MainAxisSize.min, children: [
            const Text('视频暂时无法加载', style: TextStyle(color: Colors.white, fontSize: 15)),
            if (msg != '视频暂时无法加载') Padding(padding: const EdgeInsets.only(top: 4), child: Text(msg, style: const TextStyle(color: Colors.white60, fontSize: 12))),
            TextButton(onPressed: onRetry, child: const Text('重试')),
          ]),
        ),
      );
}

/* ───────────── 底部控制条 ───────────── */

class _Controls extends StatelessWidget {
  const _Controls({required this.feed, required this.slot, required this.subs});
  final DeskFeedState feed;
  final Slot slot;
  final Subs? subs;

  @override
  Widget build(BuildContext context) => LayoutBuilder(builder: (context, box) => _build(context, box.maxWidth < 600));

  /// narrow：播放区很窄时只留最常用的按钮，免得一行放不下
  Widget _build(BuildContext context, bool narrow) {
    final c = slot.ctl;
    return DecoratedBox(
      decoration: const BoxDecoration(
        gradient: LinearGradient(begin: Alignment.bottomCenter, end: Alignment.topCenter, colors: [Color(0xB3000000), Color(0x00000000)]),
      ),
      child: Padding(
        padding: const EdgeInsets.fromLTRB(14, 28, 14, 8),
        child: Column(mainAxisSize: MainAxisSize.min, children: [
          _SeekBar(slot: slot),
          const SizedBox(height: 4),
          Row(children: [
            _btn(c?.value.isPlaying == true ? Icons.pause_rounded : Icons.play_arrow_rounded, c?.value.isPlaying == true ? '暂停（空格）' : '播放（空格）', feed.togglePlay, size: 28),
            _btn(Icons.skip_previous_rounded, '上一部（PageUp）', feed.index > 0 ? feed.prev : null),
            _btn(Icons.skip_next_rounded, '下一部（PageDown）', feed.index + 1 < feed.widget.films.length ? feed.next : null),
            const SizedBox(width: 8),
            if (c != null)
              ValueListenableBuilder<VideoPlayerValue>(
                valueListenable: c,
                builder: (_, v, __) => Text('${fmtDur(v.position)} / ${fmtSec(slot.duration)}',
                    style: const TextStyle(color: Colors.white, fontSize: 13, fontFeatures: [FontFeature.tabularFigures()])),
              ),
            const Spacer(),
            if (subs?.caps != null)
              _btn(Icons.subtitles_rounded, '字幕（V）', () => showSubtitleMenu(context, subs!),
                  color: Store.i.subMode != SubMode.off && subs?.ready == true ? const Color(0xFFFFC53D) : null),
            if (!narrow) _SpeedMenu(feed: feed),
            const _Volume(),
            if (!narrow) _btn(Icons.lock_outline_rounded, '锁定（防误触）', feed.lock),
            if (!deskFull.value && !narrow)
              ValueListenableBuilder<bool>(
                valueListenable: deskTheater,
                builder: (_, t, __) => _btn(t ? Icons.fit_screen_rounded : Icons.crop_7_5_rounded, t ? '退出影院模式（T）' : '影院模式（T）', () => deskTheater.value = !t),
              ),
            _btn(deskFull.value ? Icons.fullscreen_exit_rounded : Icons.fullscreen_rounded, deskFull.value ? '退出全屏（F / Esc）' : '全屏（F）',
                () => setFullscreen(!deskFull.value)),
          ]),
        ]),
      ),
    );
  }
}

Widget _btn(IconData icon, String tip, VoidCallback? onTap, {double size = 24, Color? color}) => Tooltip(
      message: tip,
      child: InkWell(
        onTap: onTap,
        borderRadius: BorderRadius.circular(8),
        child: Padding(
          padding: const EdgeInsets.all(6),
          child: Icon(icon, size: size, color: onTap == null ? Colors.white30 : (color ?? Colors.white)),
        ),
      ),
    );

class _SpeedMenu extends StatelessWidget {
  const _SpeedMenu({required this.feed});
  final DeskFeedState feed;
  @override
  Widget build(BuildContext context) => PopupMenuButton<double>(
        tooltip: '倍速',
        initialValue: feed.speed,
        onSelected: feed.setSpeed,
        position: PopupMenuPosition.over,
        itemBuilder: (_) => [
          for (final v in const [0.5, 0.75, 1.0, 1.25, 1.5, 2.0]) PopupMenuItem(value: v, height: 36, child: Text(v == 1 ? '正常' : '${v}x')),
        ],
        child: Padding(
          padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 6),
          child: Text(feed.speed == 1 ? '倍速' : '${feed.speed}x', style: const TextStyle(color: Colors.white, fontSize: 13, fontWeight: FontWeight.w600)),
        ),
      );
}

/// 静音按钮；鼠标移上去时右边滑出音量条
class _Volume extends StatefulWidget {
  const _Volume();
  @override
  State<_Volume> createState() => _VolumeState();
}

class _VolumeState extends State<_Volume> {
  bool open = false;
  @override
  Widget build(BuildContext context) {
    final st = Store.i;
    final v = st.muted ? 0.0 : st.volume;
    return MouseRegion(
      onEnter: (_) => setState(() => open = true),
      onExit: (_) => setState(() => open = false),
      child: Row(mainAxisSize: MainAxisSize.min, children: [
        _btn(v == 0 ? Icons.volume_off_rounded : (v < 0.5 ? Icons.volume_down_rounded : Icons.volume_up_rounded), st.muted ? '取消静音（M）' : '静音（M）',
            () => st.setMuted(!st.muted)),
        AnimatedContainer(
          duration: const Duration(milliseconds: 180),
          width: open ? 84 : 0,
          child: open
              ? SliderTheme(
                  data: SliderTheme.of(context).copyWith(
                    trackHeight: 3,
                    thumbShape: const RoundSliderThumbShape(enabledThumbRadius: 6),
                    overlayShape: SliderComponentShape.noOverlay,
                    activeTrackColor: Colors.white,
                    inactiveTrackColor: Colors.white30,
                    thumbColor: Colors.white,
                  ),
                  child: Slider(value: v, onChanged: st.setVolume),
                )
              : null,
        ),
      ]),
    );
  }
}

/// 进度条：平时 2px，鼠标移上去 4px；显示已缓冲；悬停显示时间；点 / 拖都能跳
class _SeekBar extends StatefulWidget {
  const _SeekBar({required this.slot});
  final Slot slot;
  @override
  State<_SeekBar> createState() => _SeekBarState();
}

class _SeekBarState extends State<_SeekBar> {
  bool hover = false;
  double? hoverX, dragFrac;

  @override
  Widget build(BuildContext context) {
    final c = widget.slot.ctl;
    return LayoutBuilder(builder: (context, box) {
      final w = box.maxWidth;
      double frac(double x) => (x / w).clamp(0.0, 1.0);
      final dur = widget.slot.duration;
      return MouseRegion(
        cursor: SystemMouseCursors.click,
        onEnter: (_) => setState(() => hover = true),
        onExit: (_) => setState(() {
          hover = false;
          hoverX = null;
        }),
        onHover: (e) => setState(() => hoverX = e.localPosition.dx),
        child: GestureDetector(
          behavior: HitTestBehavior.opaque,
          onTapUp: (d) => widget.slot.seekTo(frac(d.localPosition.dx) * dur),
          onHorizontalDragStart: (d) => setState(() => dragFrac = frac(d.localPosition.dx)),
          onHorizontalDragUpdate: (d) => setState(() => dragFrac = frac(d.localPosition.dx)),
          onHorizontalDragEnd: (_) {
            final f = dragFrac;
            setState(() => dragFrac = null);
            if (f != null) widget.slot.seekTo(f * dur);
          },
          child: SizedBox(
            height: 18,
            child: c == null
                ? null
                : ValueListenableBuilder<VideoPlayerValue>(
                    valueListenable: c,
                    builder: (_, v, __) {
                      final played = dragFrac ?? (dur > 0 ? (v.position.inMilliseconds / 1000 / dur).clamp(0.0, 1.0) : 0.0);
                      var buf = 0.0;
                      for (final r in v.buffered) {
                        if (dur > 0) buf = (r.end.inMilliseconds / 1000 / dur).clamp(buf, 1.0);
                      }
                      final h = hover || dragFrac != null ? 4.0 : 2.0;
                      return Stack(clipBehavior: Clip.none, alignment: Alignment.centerLeft, children: [
                        Container(height: h, decoration: BoxDecoration(color: Colors.white24, borderRadius: BorderRadius.circular(2))),
                        Container(width: w * buf, height: h, decoration: BoxDecoration(color: Colors.white38, borderRadius: BorderRadius.circular(2))),
                        Container(width: w * played, height: h, decoration: BoxDecoration(color: Tok.seek, borderRadius: BorderRadius.circular(2))),
                        if (hover || dragFrac != null)
                          Positioned(left: w * played - 6, child: Container(width: 12, height: 12, decoration: const BoxDecoration(color: Tok.seek, shape: BoxShape.circle))),
                        if ((hoverX != null || dragFrac != null) && dur > 0)
                          Positioned(
                            left: ((dragFrac != null ? dragFrac! * w : hoverX!) - 28).clamp(0.0, w - 56),
                            bottom: 14,
                            child: IgnorePointer(child: _bubbleSmall(fmtSec((dragFrac ?? frac(hoverX!)) * dur))),
                          ),
                      ]);
                    },
                  ),
          ),
        ),
      );
    });
  }
}

Widget _bubbleSmall(String t) => Container(
      width: 56,
      alignment: Alignment.center,
      padding: const EdgeInsets.symmetric(vertical: 3),
      decoration: BoxDecoration(color: Colors.black87, borderRadius: BorderRadius.circular(6)),
      child: Text(t, style: const TextStyle(color: Colors.white, fontSize: 11)),
    );
