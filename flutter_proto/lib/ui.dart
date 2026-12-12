// 公共界面小件：轻提示、封面、片子网格、页面跳转。
import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/scheduler.dart';

import 'api.dart';
import 'brand.dart';

final navKey = GlobalKey<NavigatorState>();
/// 桌面版：叠加的页面放在主区域里的子导航（标题栏和侧边栏不被盖住）
GlobalKey<NavigatorState>? pageNavKey;

ThemeData buildTheme(bool dark) {
  final cs = brandScheme(dark);
  return ThemeData(
    brightness: dark ? Brightness.dark : Brightness.light,
    colorScheme: cs,
    scaffoldBackgroundColor: cs.surface,
    useMaterial3: true,
  );
}

/// 播放页上的弹层（详情、字幕菜单）不管全局深浅，一律深色
final darkTheme = buildTheme(true);

/// 正在显示的整页（非弹层）数量：>0 时首页信息流要暂停
final pageDepth = ValueNotifier<int>(0);

Future<T?> pushPage<T>(Widget page) async {
  pageDepth.value++;
  try {
    return await (pageNavKey ?? navKey).currentState!.push<T>(MaterialPageRoute(builder: (_) => page));
  } finally {
    pageDepth.value--;
  }
}

/* ── 轻提示：屏幕中上方，1.8 秒自动消失；新的顶掉旧的 ── */
OverlayEntry? _toast;
Timer? _toastTimer;
void toast(String msg, {Duration d = const Duration(milliseconds: 1800)}) {
  final ov = navKey.currentState?.overlay;
  if (ov == null) return;
  if (_toast?.mounted == true) _toast!.remove();
  _toastTimer?.cancel();
  final e = OverlayEntry(
    builder: (ctx) => Positioned(
      left: 24,
      right: 24,
      top: MediaQuery.paddingOf(ctx).top + 72,
      child: IgnorePointer(
        child: Center(
          child: Material(
            color: Colors.transparent,
            child: DecoratedBox(
              decoration: BoxDecoration(color: const Color(0xE6221A14), borderRadius: BorderRadius.circular(20)),
              child: Padding(
                padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 9),
                child: Text(msg, textAlign: TextAlign.center, style: const TextStyle(color: Colors.white, fontSize: 14)),
              ),
            ),
          ),
        ),
      ),
    ),
  );
  _toast = e;
  // 先定好消失的时间，再插入：就算插入出错，也不会留下一条永远不消失的提示
  _toastTimer = Timer(d, () {
    if (_toast == e) {
      if (e.mounted) e.remove();
      _toast = null;
    }
  });
  // 在构建/布局过程中被调用时（比如播放器回调里）推迟到这一帧之后再插
  if (SchedulerBinding.instance.schedulerPhase == SchedulerPhase.persistentCallbacks) {
    SchedulerBinding.instance.addPostFrameCallback((_) {
      if (_toast == e && !e.mounted) ov.insert(e);
    });
  } else {
    ov.insert(e);
  }
}

/// 封面：解码到显示宽度（省内存）；失败显示深色底
class Cover extends StatelessWidget {
  const Cover(this.url, {super.key, this.width, this.fit = BoxFit.cover});
  final String url;
  final int? width;
  final BoxFit fit;
  @override
  Widget build(BuildContext context) {
    if (url.isEmpty) return const ColoredBox(color: Brand.coverBlank);
    final dpr = MediaQuery.devicePixelRatioOf(context);
    return Image.network(
      url,
      fit: fit,
      cacheWidth: width == null ? null : (width! * dpr).round(),
      gaplessPlayback: true,
      errorBuilder: (_, __, ___) => const ColoredBox(color: Brand.coverBlank),
      frameBuilder: (_, child, frame, sync) => sync || frame != null ? child : const ColoredBox(color: Brand.coverBlank),
    );
  }
}

/// 网格里的一格：封面 + 片长 + 标题（+ 可选角标）
class FilmTile extends StatelessWidget {
  const FilmTile({super.key, required this.film, required this.onTap, this.badge, this.titleLines = 2});
  final Film film;
  final VoidCallback onTap;
  final String? badge;
  final int titleLines;
  @override
  Widget build(BuildContext context) {
    final cs = Theme.of(context).colorScheme;
    return InkWell(
      onTap: onTap,
      borderRadius: BorderRadius.circular(10),
      child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
        AspectRatio(
          aspectRatio: 16 / 10,
          child: ClipRRect(
            borderRadius: BorderRadius.circular(10),
            child: Stack(fit: StackFit.expand, children: [
              Cover(film.cover, width: 220),
              if (film.duration.isNotEmpty)
                Positioned(right: 6, bottom: 6, child: _pill(film.duration)),
              if (badge != null) Positioned(left: 6, top: 6, child: _pill(badge!)),
            ]),
          ),
        ),
        const SizedBox(height: 6),
        Text(film.title, maxLines: titleLines, overflow: TextOverflow.ellipsis, style: TextStyle(fontSize: 13, color: cs.onSurface, height: 1.3)),
      ]),
    );
  }

  static Widget _pill(String s) => DecoratedBox(
        decoration: BoxDecoration(color: Colors.black.withValues(alpha: 0.65), borderRadius: BorderRadius.circular(6)),
        child: Padding(padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 2), child: Text(s, style: const TextStyle(color: Colors.white, fontSize: 11))),
      );
}

String fmtDur(Duration d) {
  final s = d.inSeconds;
  final h = s ~/ 3600, m = (s % 3600) ~/ 60, sec = s % 60;
  String two(int n) => n.toString().padLeft(2, '0');
  return h > 0 ? '$h:${two(m)}:${two(sec)}' : '${two(m)}:${two(sec)}';
}

String fmtSec(double s) => fmtDur(Duration(milliseconds: (s * 1000).round()));

/// 带「确认」二次点击的按钮状态：第一次点变成「再点一次…」，超时恢复
class ConfirmTap {
  ConfirmTap(this.window, this.onChange);
  final Duration window;
  final VoidCallback onChange;
  Object? armed;
  Timer? _t;
  bool tap(Object key) {
    if (armed == key) {
      _t?.cancel();
      armed = null;
      onChange();
      return true;
    }
    armed = key;
    _t?.cancel();
    _t = Timer(window, () {
      armed = null;
      onChange();
    });
    onChange();
    return false;
  }

  void dispose() => _t?.cancel();
}
