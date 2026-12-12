#!/bin/bash
# 像用户一样操作模拟器里的应用（给测试员 / 自动化用）。序列号用环境变量 SERIAL（默认 emulator-5554）。
#   ui.sh shot [文件]            截图（默认 /tmp/hazel-<序列号>.png），打印路径；屏幕 720x1560
#   ui.sh tap X Y                点坐标
#   ui.sh tap-text "文字"        点界面上含这段文字的元素（按 text / content-desc 模糊匹配）
#   ui.sh swipe X1 Y1 X2 Y2 [毫秒]   滑动（拖动、翻页）
#   ui.sh text "abc"             往当前输入框打字（仅 ASCII；空格会自动转义）
#   ui.sh key BACK|HOME|ENTER|DEL|APP_SWITCH   物理 / 系统按键
#   ui.sh dump                   列出屏幕上所有可见元素：文字、描述、是否可点、坐标
#   ui.sh start | stop | reset   启动 / 强停 / 清空数据（相当于全新安装后首次打开）
#   ui.sh logs [N]               最近 N 行与应用相关的系统日志（默认 60）
#   ui.sh rotate land|port       横竖屏
#   ui.sh net off|on             断网 / 联网（关掉 wifi 和移动数据，测断网时的表现）
set -euo pipefail
source "$(dirname "$0")/env.sh"
S="${SERIAL:-emulator-5554}"; PKG="${HAZEL_PKG:-com.aimesh.player}"
A() { adb -s "$S" "$@"; }
cmd="${1:-}"; shift || true
case "$cmd" in
  shot) out="${1:-/tmp/hazel-$S.png}"; A exec-out screencap -p > "$out"; echo "$out" ;;
  tap) A shell input tap "$1" "$2" ;;
  swipe) A shell input swipe "$1" "$2" "$3" "$4" "${5:-300}" ;;
  text) A shell input text "$(printf '%s' "$1" | sed 's/ /%s/g')" ;;
  key) A shell input keyevent "KEYCODE_$1" ;;
  dump)
    A shell uiautomator dump /sdcard/ui.xml >/dev/null 2>&1
    A exec-out cat /sdcard/ui.xml | python3 -c '
import sys,re,xml.etree.ElementTree as ET
root=ET.fromstring(sys.stdin.read())
for n in root.iter("node"):
    t=(n.get("text") or "").strip(); d=(n.get("content-desc") or "").strip()
    if not (t or d): continue
    b=re.findall(r"\d+",n.get("bounds","")); 
    if len(b)<4: continue
    x1,y1,x2,y2=map(int,b)
    print(("[可点] " if n.get("clickable")=="true" else "       ")+(repr(t) if t else "")+((" 描述="+repr(d)) if d else "")+f"  ({(x1+x2)//2},{(y1+y2)//2}) {x2-x1}x{y2-y1}")'
    ;;
  tap-text)
    A shell uiautomator dump /sdcard/ui.xml >/dev/null 2>&1
    xy=$(A exec-out cat /sdcard/ui.xml | python3 -c '
import sys,re,xml.etree.ElementTree as ET
q=sys.argv[1]; root=ET.fromstring(sys.stdin.read()); best=None
for n in root.iter("node"):
    t=(n.get("text") or "")+" "+(n.get("content-desc") or "")
    if q in t:
        b=re.findall(r"\d+",n.get("bounds",""))
        if len(b)<4: continue
        x1,y1,x2,y2=map(int,b); area=(x2-x1)*(y2-y1)
        if best is None or area<best[0]: best=(area,(x1+x2)//2,(y1+y2)//2)
print("" if best is None else f"{best[1]} {best[2]}")' "$1")
    [ -n "$xy" ] || { echo "界面上没有找到含「$1」的元素" >&2; exit 1; }
    A shell input tap $xy; echo "点击 ($xy)" ;;
  start) A shell monkey -p "$PKG" -c android.intent.category.LAUNCHER 1 >/dev/null 2>&1; echo started ;;
  stop) A shell am force-stop "$PKG"; echo stopped ;;
  reset) A shell pm clear "$PKG" >/dev/null; echo "已清空应用数据" ;;
  logs) A logcat -d -t "${1:-60}" 2>/dev/null | grep -iE "aimesh|flutter|ExoPlayer|chromium|RustStdoutStderr|AndroidRuntime|FATAL" | tail -"${1:-60}" ;;
  rotate)
    A shell settings put system accelerometer_rotation 0
    [ "${1:-port}" = land ] && A shell settings put system user_rotation 1 || A shell settings put system user_rotation 0 ;;
  net)
    if [ "${1:-on}" = off ]; then A shell svc wifi disable; A shell svc data disable; echo "已断网"; else A shell svc wifi enable; A shell svc data enable; echo "已联网"; fi ;;
  *) sed -n '2,17p' "$0"; exit 2 ;;
esac
