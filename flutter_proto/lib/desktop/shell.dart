// 桌面版外壳（照旧版桌面端 src/components/DesktopChrome.tsx + App.tsx 的样子）：
// 标题栏（44px：字标、侧边栏开关、拖动区、深浅色、搜索；Windows/Linux 自带最小化/最大化/关闭，macOS 用系统红绿灯）
// + 侧边栏（236px 完整 / 72px 图标 / 隐藏）+ 主区域（右、下留 12px，圆角 13；叠加的页面在里面从右滑入）。
// 全局快捷键：/ 搜索 · 1/2/3 首页/搜索/我的 · Esc 关掉最上面的页面 · Ctrl/Cmd+B 侧边栏
import 'dart:async';
import 'dart:io';
import 'dart:math' as math;

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:screen_retriever/screen_retriever.dart';
import 'package:window_manager/window_manager.dart';

import '../brand.dart';
import '../api.dart';
import '../crash.dart';
import '../feed.dart';
import '../home.dart';
import '../profile.dart';
import '../search.dart';
import '../store.dart';
import '../ui.dart';
import 'crashlog.dart';
import 'mpv_backend.dart';
import 'state.dart';
import 'theme.dart';
import 'update.dart';

String get osName => Platform.isMacOS ? 'macOS' : (Platform.isWindows ? 'Windows' : 'Linux');

class DeskShell extends StatefulWidget {
  const DeskShell({super.key, required this.api});
  final Api api;
  @override
  State<DeskShell> createState() => _DeskShellState();
}

class _DeskShellState extends State<DeskShell> with WindowListener {
  final tabN = ValueNotifier<int>(0);
  int get tab => tabN.value;
  final home = HomeController();
  final searchFocus = FocusNode();
  final pages = GlobalKey<NavigatorState>();
  String version = '';

  @override
  void initState() {
    super.initState();
    pageNavKey = pages;
    deskGoTab = goTab;
    windowManager.addListener(this);
    addKeyHandler(_onKey);
    playInHome = (f) {
      pages.currentState?.popUntil((r) => r.isFirst);
      setState(() => tabN.value = 0);
      home.playNow(f);
    };
    widget.api.me().then((u) {
      Store.i.name = '${u['nickname'] ?? u['username'] ?? Store.i.name}';
      Store.i.isAdmin = u['is_admin'] == true;
      Store.i.changed();
    }, onError: (_) {});
    DeskUpdater.currentVersion().then((v) => mounted ? setState(() => version = v) : null);
    Timer(const Duration(seconds: 4), CrashReport.sendOnce);
    Timer(const Duration(seconds: 8), () {
      final ctx = navKey.currentContext;
      if (ctx != null && mounted) DeskUpdater.check(ctx);
    });
  }

  @override
  void dispose() {
    windowManager.removeListener(this);
    removeKeyHandler(_onKey);
    searchFocus.dispose();
    if (pageNavKey == pages) pageNavKey = null;
    playInHome = null;
    deskGoTab = null;
    super.dispose();
  }

  // 用系统的方式（macOS 绿灯、Esc 等）退出了全屏：界面跟上
  @override
  void onWindowLeaveFullScreen() => deskFull.value = false;
  @override
  void onWindowEnterFullScreen() => deskFull.value = true;

  void goTab(int t) {
    pages.currentState?.popUntil((r) => r.isFirst);
    setState(() => tabN.value = t);
    if (t == 1) WidgetsBinding.instance.addPostFrameCallback((_) => searchFocus.requestFocus());
  }

  void openSettings() {
    pages.currentState?.popUntil((r) => r.isFirst);
    pushPage(SettingsPage(api: widget.api, onSignOut: _signOut));
  }

  bool _onKey(KeyEvent e) {
    final k = e.logicalKey;
    if (ctrlOrCmd && k == LogicalKeyboardKey.keyB) {
      toggleRailHidden();
      return true;
    }
    if (k == LogicalKeyboardKey.escape) {
      if (typing) {
        FocusManager.instance.primaryFocus?.unfocus();
        return true;
      }
      if (deskFull.value) {
        setFullscreen(false);
        return true;
      }
      final nav = pages.currentState;
      if (nav != null && nav.canPop()) {
        nav.maybePop();
        return true;
      }
      return false;
    }
    if (typing || ctrlOrCmd) return false;
    if (k == LogicalKeyboardKey.slash) {
      goTab(1);
      return true;
    }
    for (final (key, t) in [(LogicalKeyboardKey.digit1, 0), (LogicalKeyboardKey.digit2, 1), (LogicalKeyboardKey.digit3, 2)]) {
      if (k == key) {
        goTab(t);
        return true;
      }
    }
    return false;
  }

  @override
  Widget build(BuildContext context) {
    final t = Tok.of(context);
    return Scaffold(
      backgroundColor: t.canvas,
      body: AnimatedBuilder(
        animation: Listenable.merge([deskFull, deskRail, deskTheater]),
        builder: (context, _) {
          final full = deskFull.value;
          final rail = full ? Rail.hidden : (deskTheater.value && deskRail.value == Rail.full ? Rail.compact : deskRail.value);
          return Column(children: [
            if (!full) DeskTitleBar(onSearch: () => goTab(1)),
            Expanded(
              child: Row(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
                if (rail != Rail.hidden)
                  _Sidebar(
                    compact: rail == Rail.compact,
                    tab: tab,
                    version: version,
                    onTab: goTab,
                    onSettings: openSettings,
                  ),
                Expanded(
                  child: Padding(
                    padding: full ? EdgeInsets.zero : EdgeInsets.fromLTRB(rail == Rail.hidden ? 12 : 0, 0, 12, 12),
                    child: ClipRRect(
                      borderRadius: BorderRadius.circular(full ? 0 : 13),
                      child: ColoredBox(
                        color: t.bg,
                        child: Navigator(
                          key: pages,
                          onGenerateRoute: (_) => PageRouteBuilder(
                            pageBuilder: (_, __, ___) => AnimatedBuilder(
                              animation: Listenable.merge([tabN, pageDepth]),
                              builder: (_, __) => IndexedStack(index: tabN.value, children: [
                                HomePage(api: widget.api, active: tabN.value == 0 && pageDepth.value == 0, bottomInset: 0, onSearch: () => goTab(1), controller: home),
                                SearchPage(api: widget.api, focus: searchFocus),
                                ProfilePage(api: widget.api, onSignOut: _signOut),
                              ]),
                            ),
                          ),
                        ),
                      ),
                    ),
                  ),
                ),
              ]),
            ),
          ]);
        },
      ),
    );
  }

  Future<void> _signOut() async {
    pages.currentState?.popUntil((r) => r.isFirst);
    await widget.api.logout();
    Store.i.signOut();
  }
}

/* ───────────── 标题栏 ───────────── */

class DeskTitleBar extends StatelessWidget {
  const DeskTitleBar({super.key, this.onSearch});
  final VoidCallback? onSearch;
  @override
  Widget build(BuildContext context) {
    final t = Tok.of(context);
    final mac = Platform.isMacOS;
    return SizedBox(
      height: 44,
      child: Row(children: [
        SizedBox(width: mac ? 84 : 14),
        // 字标：HG + hub（细）+ X（主色）
        _drag(Text.rich(TextSpan(style: TextStyle(fontSize: 15, color: t.on, letterSpacing: 0.2), children: [
          const TextSpan(text: 'HG', style: TextStyle(fontWeight: FontWeight.w700)),
          const TextSpan(text: 'hub', style: TextStyle(fontWeight: FontWeight.w300)),
          TextSpan(text: 'X', style: TextStyle(fontWeight: FontWeight.w700, color: t.primary)),
        ]))),
        const SizedBox(width: 10),
        if (onSearch != null) _barBtn(context, Icons.view_sidebar_outlined, '侧边栏（Ctrl/⌘+B）', cycleRail),
        Expanded(child: _drag(const SizedBox.expand())),
        _barBtn(context, t.dark ? Icons.light_mode_outlined : Icons.dark_mode_outlined, t.dark ? '浅色' : '深色', () => Store.i.setDark(!t.dark)),
        if (onSearch != null) _barBtn(context, Icons.search_rounded, '搜索（/）', onSearch!),
        if (!mac) ...[
          const SizedBox(width: 6),
          _winBtn(context, Icons.remove_rounded, () => windowManager.minimize()),
          _winBtn(context, Icons.crop_square_rounded, () async {
            if (await windowManager.isMaximized()) {
              windowManager.unmaximize();
            } else {
              windowManager.maximize();
            }
          }, size: 15),
          _winBtn(context, Icons.close_rounded, () => windowManager.close(), close: true),
        ] else
          const SizedBox(width: 10),
      ]),
    );
  }

  /// 拖动窗口；双击最大化 / 还原
  Widget _drag(Widget child) => GestureDetector(
        behavior: HitTestBehavior.translucent,
        onPanStart: (_) => windowManager.startDragging(),
        onDoubleTap: () async {
          if (await windowManager.isMaximized()) {
            windowManager.unmaximize();
          } else {
            windowManager.maximize();
          }
        },
        child: child,
      );

  Widget _barBtn(BuildContext context, IconData icon, String tip, VoidCallback onTap) => Tooltip(
        message: tip,
        child: InkWell(
          onTap: onTap,
          borderRadius: BorderRadius.circular(8),
          child: Padding(padding: const EdgeInsets.all(7), child: Icon(icon, size: 18, color: Tok.of(context).mut)),
        ),
      );

  Widget _winBtn(BuildContext context, IconData icon, VoidCallback onTap, {double size = 18, bool close = false}) => _HoverBox(
        hoverColor: close ? const Color(0xFFC42B1C) : Tok.of(context).s3,
        onTap: onTap,
        builder: (h) => SizedBox(width: 46, height: 44, child: Icon(icon, size: size, color: h && close ? Colors.white : Tok.of(context).mut)),
      );
}

class _HoverBox extends StatefulWidget {
  const _HoverBox({required this.hoverColor, required this.onTap, required this.builder});
  final Color hoverColor;
  final VoidCallback onTap;
  final Widget Function(bool hover) builder;
  @override
  State<_HoverBox> createState() => _HoverBoxState();
}

class _HoverBoxState extends State<_HoverBox> {
  bool h = false;
  @override
  Widget build(BuildContext context) => MouseRegion(
        onEnter: (_) => setState(() => h = true),
        onExit: (_) => setState(() => h = false),
        child: GestureDetector(onTap: widget.onTap, child: ColoredBox(color: h ? widget.hoverColor : Colors.transparent, child: widget.builder(h))),
      );
}

/* ───────────── 侧边栏 ───────────── */

class _Sidebar extends StatelessWidget {
  const _Sidebar({required this.compact, required this.tab, required this.version, required this.onTab, required this.onSettings});
  final bool compact;
  final int tab;
  final String version;
  final void Function(int) onTab;
  final VoidCallback onSettings;

  @override
  Widget build(BuildContext context) {
    final t = Tok.of(context);
    return SizedBox(
      width: compact ? 72 : 236,
      child: Padding(
        padding: EdgeInsets.fromLTRB(compact ? 10 : 12, 4, compact ? 10 : 12, 12),
        child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
          // 搜索入口
          InkWell(
            onTap: () => onTab(1),
            borderRadius: BorderRadius.circular(999),
            child: Container(
              height: 38,
              padding: EdgeInsets.symmetric(horizontal: compact ? 0 : 12),
              decoration: BoxDecoration(color: t.s2, borderRadius: BorderRadius.circular(999), border: Border.all(color: t.line)),
              child: compact
                  ? Icon(Icons.search_rounded, size: 18, color: t.dim)
                  : Row(children: [
                      Icon(Icons.search_rounded, size: 18, color: t.dim),
                      const SizedBox(width: 8),
                      Expanded(child: Text('搜索你感兴趣的', style: TextStyle(color: t.dim, fontSize: 13))),
                      Container(
                        padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 1),
                        decoration: BoxDecoration(border: Border.all(color: t.s4), borderRadius: BorderRadius.circular(4)),
                        child: Text('/', style: TextStyle(color: t.dim, fontSize: 11)),
                      ),
                    ]),
            ),
          ),
          const SizedBox(height: 12),
          _item(context, Icons.home_outlined, Icons.home_rounded, '首页', tab == 0, () => onTab(0)),
          _item(context, Icons.person_outline_rounded, Icons.person_rounded, '我的', tab == 2, () => onTab(2)),
          _item(context, Icons.settings_outlined, Icons.settings_rounded, '设置', false, onSettings),
          const Spacer(),
          ListenableBuilder(
            listenable: Store.i,
            builder: (_, __) => _account(context),
          ),
          if (!compact)
            Padding(
              padding: const EdgeInsets.only(top: 8, left: 6),
              child: Text('Hazel 榛子 · $osName ${version.isEmpty ? '' : version}', style: TextStyle(color: t.dim, fontSize: 11)),
            ),
        ]),
      ),
    );
  }

  Widget _item(BuildContext context, IconData icon, IconData on, String label, bool sel, VoidCallback tap) {
    final t = Tok.of(context);
    return Padding(
      padding: const EdgeInsets.only(bottom: 2),
      child: Material(
        color: sel ? t.s2 : Colors.transparent,
        borderRadius: BorderRadius.circular(8),
        child: InkWell(
          onTap: tap,
          borderRadius: BorderRadius.circular(8),
          hoverColor: t.s2,
          child: SizedBox(
            height: 40,
            child: Row(children: [
              Container(width: 3, height: 16, decoration: BoxDecoration(color: sel ? t.primary : Colors.transparent, borderRadius: BorderRadius.circular(2))),
              SizedBox(width: compact ? 0 : 9),
              Expanded(
                child: compact
                    ? Tooltip(message: label, child: Icon(sel ? on : icon, size: 20, color: sel ? t.on : t.mut))
                    : Row(children: [
                        Icon(sel ? on : icon, size: 20, color: sel ? t.on : t.mut),
                        const SizedBox(width: 12),
                        Text(label, style: TextStyle(color: sel ? t.on : t.mut, fontSize: 14, fontWeight: sel ? FontWeight.w600 : FontWeight.normal)),
                      ]),
              ),
            ]),
          ),
        ),
      ),
    );
  }

  Widget _account(BuildContext context) {
    final t = Tok.of(context);
    final st = Store.i;
    final name = st.name.isEmpty ? '已连接' : st.name;
    final avatar = CircleAvatar(
      radius: 15,
      backgroundColor: t.primary.withValues(alpha: 0.25),
      child: Text(name.characters.first, style: TextStyle(color: t.on, fontSize: 13)),
    );
    return InkWell(
      onTap: () => onTab(2),
      borderRadius: BorderRadius.circular(10),
      child: Padding(
        padding: const EdgeInsets.all(6),
        child: compact
            ? Center(child: avatar)
            : Row(children: [
                avatar,
                const SizedBox(width: 10),
                Expanded(
                  child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                    Text(name, maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(color: t.on, fontSize: 13)),
                    Text(st.isAdmin ? '管理员' : '这台设备已连接', style: TextStyle(color: t.dim, fontSize: 11)),
                  ]),
                ),
              ]),
      ),
    );
  }
}

/// 启动时：窗口 1200×780（最小 900×620），隐藏系统标题栏（macOS 保留红绿灯），视频后端换成 mpv
Future<void> deskInit() async {
  installDeskCrashLog();
  MediaKitVideoPlayer.registerWith();
  await windowManager.ensureInitialized();
  await loadRail();
  // 默认 1200×780；屏幕（去掉任务栏 / Dock）放不下时缩到能放下，免得标题栏跑到屏幕外面
  var size = const Size(1200, 780), min = const Size(900, 620);
  try {
    final d = await screenRetriever.getPrimaryDisplay();
    final v = d.visibleSize ?? d.size;
    size = Size(math.min(size.width, v.width * 0.94), math.min(size.height, v.height * 0.94));
    min = Size(math.min(min.width, size.width), math.min(min.height, size.height));
  } catch (_) {}
  final opts = WindowOptions(
    size: size,
    minimumSize: min,
    center: true,
    title: appName,
    backgroundColor: Brand.night,
    titleBarStyle: TitleBarStyle.hidden,
    windowButtonVisibility: true,
  );
  // 不能 await：Linux 上窗口要等第一帧才显示，而第一帧要等 runApp
  unawaited(windowManager.waitUntilReadyToShow(opts, () async {
    await windowManager.show();
    await windowManager.focus();
  }));
}
