// 桌面版配色：榛子色板（lib/brand.dart），深色默认，可切浅色。
import 'dart:io';

import 'package:flutter/material.dart';

import '../brand.dart';

final bool isDesktop = Platform.isWindows || Platform.isMacOS || Platform.isLinux;

class Tok {
  const Tok._(this.dark);
  final bool dark;
  static const d = Tok._(true), l = Tok._(false);
  static Tok of(BuildContext c) => Theme.of(c).brightness == Brightness.dark ? d : l;

  Color get canvas => dark ? const Color(0xFF110D0A) : const Color(0xFFF3E9DC);
  Color get bg => dark ? Brand.night : Brand.paperHi;
  Color get s1 => dark ? Brand.wood : Colors.white;
  Color get s2 => dark ? Brand.wood2 : const Color(0xFFF7EFE4);
  Color get s3 => dark ? Brand.wood3 : const Color(0xFFEEE2D2);
  Color get s4 => dark ? const Color(0xFF413328) : const Color(0xFFE0D2BF);
  Color get on => dark ? Brand.paper : Brand.ink;
  Color get mut => dark ? Brand.mute : Brand.inkMute;
  Color get dim => dark ? const Color(0xFF8E7D6B) : const Color(0xFF8C7965);
  Color get primary => dark ? Brand.shell : Brand.shellDeep;
  Color get star => dark ? Brand.kernel : const Color(0xFF9A6B00);
  Color get line => dark ? const Color(0x1AF3E9DC) : const Color(0x1A2A1E14);
  /// 播放区底色（不管深浅都是深的）
  static const video = Color(0xFF0F0B08);
  static const seek = Brand.kernel;
}

ThemeData buildDeskTheme(bool dark) {
  final t = dark ? Tok.d : Tok.l;
  final cs = ColorScheme.fromSeed(seedColor: t.primary, brightness: dark ? Brightness.dark : Brightness.light).copyWith(
    primary: t.primary,
    onPrimary: dark ? const Color(0xFF1E1208) : Colors.white,
    surface: t.bg,
    onSurface: t.on,
    onSurfaceVariant: t.mut,
    surfaceContainerLowest: t.canvas,
    surfaceContainerLow: t.s1,
    surfaceContainer: t.s1,
    surfaceContainerHigh: t.s2,
    surfaceContainerHighest: t.s3,
    outline: t.s4,
    outlineVariant: t.line,
  );
  const fonts = ['Segoe UI Variable', 'Segoe UI', 'PingFang SC', 'Microsoft YaHei', 'Noto Sans SC'];
  return ThemeData(
    useMaterial3: true,
    brightness: dark ? Brightness.dark : Brightness.light,
    colorScheme: cs,
    scaffoldBackgroundColor: t.bg,
    canvasColor: t.bg,
    fontFamilyFallback: fonts,
    visualDensity: VisualDensity.compact,
    splashFactory: NoSplash.splashFactory,
    appBarTheme: AppBarTheme(backgroundColor: t.bg, surfaceTintColor: Colors.transparent, elevation: 0, scrolledUnderElevation: 0),
    dialogTheme: DialogThemeData(backgroundColor: t.s1, shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(16))),
    popupMenuTheme: PopupMenuThemeData(color: t.s2, shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(12))),
    tooltipTheme: const TooltipThemeData(waitDuration: Duration(milliseconds: 600)),
    pageTransitionsTheme: const PageTransitionsTheme(builders: {
      TargetPlatform.windows: _SlideIn(),
      TargetPlatform.macOS: _SlideIn(),
      TargetPlatform.linux: _SlideIn(),
    }),
  );
}

/// 叠加的页面从右边滑进来（旧版桌面端的样子）
class _SlideIn extends PageTransitionsBuilder {
  const _SlideIn();
  @override
  Widget buildTransitions<T>(PageRoute<T> route, BuildContext context, Animation<double> a, Animation<double> b, Widget child) =>
      SlideTransition(
        position: Tween(begin: const Offset(0.06, 0), end: Offset.zero).animate(CurvedAnimation(parent: a, curve: Curves.easeOutCubic)),
        child: FadeTransition(opacity: a, child: child),
      );
}
