// 桌面版的全局界面状态：全屏、影院模式、侧边栏、片库抽屉；以及键盘快捷键的分发。
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:window_manager/window_manager.dart';

/// 全屏：隐藏标题栏和侧边栏，窗口进系统全屏
final deskFull = ValueNotifier<bool>(false);

/// 影院模式：收起侧边栏和片库抽屉，画面尽量大
final deskTheater = ValueNotifier<bool>(false);

/// 切到某个标签（0 首页 / 1 搜索 / 2 我的）；桌面外壳设置
void Function(int tab)? deskGoTab;

/// 首页右侧的片库抽屉（桌面默认打开）
final deskDrawer = ValueNotifier<bool>(true);

/// 侧边栏：完整（236）/ 只有图标（72）/ 隐藏
enum Rail { full, compact, hidden }

final deskRail = ValueNotifier<Rail>(Rail.full);
Rail _railBeforeHide = Rail.full;

Future<void> loadRail() async {
  final p = await SharedPreferences.getInstance();
  deskRail.value = Rail.values.firstWhere((r) => r.name == p.getString('rail_mode'), orElse: () => Rail.full);
  deskDrawer.value = p.getBool('drawer_open') ?? true;
}

void setRail(Rail r) {
  if (r == Rail.hidden && deskRail.value != Rail.hidden) _railBeforeHide = deskRail.value;
  deskRail.value = r;
  SharedPreferences.getInstance().then((p) => p.setString('rail_mode', r.name));
}

/// 标题栏的按钮：完整 → 图标 → 隐藏 → 完整
void cycleRail() => setRail(Rail.values[(deskRail.value.index + 1) % Rail.values.length]);

/// Ctrl/Cmd+B：隐藏 ↔ 之前的样子
void toggleRailHidden() => setRail(deskRail.value == Rail.hidden ? _railBeforeHide : Rail.hidden);

void setDrawer(bool open) {
  deskDrawer.value = open;
  SharedPreferences.getInstance().then((p) => p.setBool('drawer_open', open));
}

Future<void> setFullscreen(bool on) async {
  if (deskFull.value == on) return;
  deskFull.value = on;
  try {
    await windowManager.setFullScreen(on);
  } catch (_) {}
}

/* ── 键盘：后注册的先处理（播放器在页面上面时优先），返回 true 表示用掉了 ── */
typedef KeyHandler = bool Function(KeyEvent e);
final _handlers = <KeyHandler>[];
bool _installed = false;

void addKeyHandler(KeyHandler h) {
  _handlers.add(h);
  if (!_installed) {
    _installed = true;
    HardwareKeyboard.instance.addHandler(_dispatch);
  }
}

void removeKeyHandler(KeyHandler h) => _handlers.remove(h);

/// 正在输入文字时（搜索框等）不抢按键
bool get typing {
  final ctx = FocusManager.instance.primaryFocus?.context;
  if (ctx == null) return false;
  return ctx.widget is EditableText || ctx.findAncestorWidgetOfExactType<EditableText>() != null;
}

bool _dispatch(KeyEvent e) {
  if (e is KeyUpEvent) return false;
  for (final h in _handlers.reversed.toList()) {
    if (h(e)) return true;
  }
  return false;
}

bool get ctrlOrCmd => HardwareKeyboard.instance.isControlPressed || HardwareKeyboard.instance.isMetaPressed;
bool get shift => HardwareKeyboard.instance.isShiftPressed;
