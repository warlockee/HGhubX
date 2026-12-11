// 桌面版配色：沿用旧版桌面端（Tauri，src/index.css）的色板，深色默认，可切浅色。
import 'dart:io';

import 'package:flutter/material.dart';

final bool isDesktop = Platform.isWindows || Platform.isMacOS || Platform.isLinux;

class Tok {
  const Tok._(this.dark);
  final bool dark;
  static const d = Tok._(true), l = Tok._(false);
  static Tok of(BuildContext c) => Theme.of(c).brightness == Brightness.dark ? d : l;

  Color get canvas => dark ? const Color(0xFF1A1A1A) : const Color(0xFFF3F3F3);
  Color get bg => dark ? const Color(0xFF202020) : const Color(0xFFF9F9F9);
  Color get s1 => dark ? const Color(0xFF272727) : const Color(0xFFFFFFFF);
  Color get s2 => dark ? const Color(0xFF2C2C2C) : const Color(0xFFF3F3F3);
  Color get s3 => dark ? const Color(0xFF343434) : const Color(0xFFE8E8E8);
  Color get s4 => dark ? const Color(0xFF3E3E3E) : const Color(0xFFDCDCDC);
  Color get on => dark ? Colors.white : const Color(0xFF1A1A1A);
  Color get mut => dark ? const Color(0xFFC5C5C5) : const Color(0xFF5C5C5C);
  Color get dim => dark ? const Color(0xFF8B8B8B) : const Color(0xFF8A8A8A);
  Color get primary => dark ? const Color(0xFF60CDFF) : const Color(0xFF0067C0);
  Color get star => dark ? const Color(0xFFE8C250) : const Color(0xFF9A6B00);
  Color get line => dark ? const Color(0x14FFFFFF) : const Color(0x14000000);
  /// 播放区底色（不管深浅都是深的）
  static const video = Color(0xFF15181D);
  static const seek = Color(0xFF80BBDF);
}

ThemeData buildDeskTheme(bool dark) {
  final t = dark ? Tok.d : Tok.l;
  final cs = ColorScheme.fromSeed(seedColor: t.primary, brightness: dark ? Brightness.dark : Brightness.light).copyWith(
    primary: t.primary,
    onPrimary: dark ? const Color(0xFF00283A) : Colors.white,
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
