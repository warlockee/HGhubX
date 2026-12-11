#!/bin/bash
# 在自己的 Mac 上构建 macOS 版并做冒烟测试（和 .github/workflows/desktop.yml 的 macos 任务同样的步骤）。
# 发版脚本 `release.mjs --mac-host <ssh 别名>` 通过 ssh 调这个脚本；也可以在 Mac 上直接跑：
#
#   scripts/desktop/build-mac.sh <版本号> [输出目录]
#
# 产物：<输出目录>/HGhubX-<版本>-macos.zip（应用内更新用）、HGhubX-<版本>.dmg（第一次安装用）、smoke/（测试记录）。
# 冒烟测试用改了 bundle id 的副本（com.hghubx.smoke），数据目录和设置都和真装的 HGhubX 分开，每次先清空：
# 所以每次都会走一遍硬件渲染（CI 的虚拟机没有显卡，测不到这条路），崩了或退回软件渲染都算失败。
# 测试时屏幕上会弹出一个 HGhubX 窗口，大约半分钟后自动关掉。
set -euo pipefail
V="${1:?用法：build-mac.sh <版本号> [输出目录]}"
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
OUT="$(mkdir -p "${2:-$ROOT/flutter_proto/dist}" && cd "${2:-$ROOT/flutter_proto/dist}" && pwd)"
export PATH="$HOME/.local/opt/flutter/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"
PORT=18093
cd "$ROOT/flutter_proto"

P=$(sed -n 's/^version: *\([0-9.]*\)+.*/\1/p' pubspec.yaml)
[ "$P" = "$V" ] || { echo "pubspec 版本 $P 和要构建的 $V 不一致"; exit 1; }
WANT_FLUTTER=$(sed -n 's/^ *FLUTTER_VERSION: *"\{0,1\}\([0-9.]*\)"\{0,1\}/\1/p' "$ROOT/.github/workflows/desktop.yml" | head -1)
HAVE_FLUTTER=$(flutter --version 2>/dev/null | sed -n 's/^Flutter \([0-9.]*\).*/\1/p')
[ -z "$WANT_FLUTTER" ] || [ "$WANT_FLUTTER" = "$HAVE_FLUTTER" ] || echo "注意：这台 Mac 的 Flutter 是 $HAVE_FLUTTER，CI 用的是 $WANT_FLUTTER"

echo "== 构建 $V"
flutter pub get >/dev/null
flutter build macos --release
APP=build/macos/Build/Products/Release/HGhubX.app
lipo -info "$APP/Contents/MacOS/HGhubX"
/usr/libexec/PlistBuddy -c "Print :CFBundleIdentifier" -c "Print :CFBundleShortVersionString" "$APP/Contents/Info.plist"
codesign --force --deep --sign - "$APP"
codesign --verify --deep --strict "$APP"
rm -f "$OUT/HGhubX-$V-macos.zip" "$OUT/HGhubX-$V.dmg"
ditto -c -k --sequesterRsrc --keepParent "$APP" "$OUT/HGhubX-$V-macos.zip"
DMGROOT=$(mktemp -d)
ditto "$APP" "$DMGROOT/HGhubX.app" && ln -s /Applications "$DMGROOT/Applications"
hdiutil create -quiet -volname "HGhubX $V" -srcfolder "$DMGROOT" -ov -format UDZO "$OUT/HGhubX-$V.dmg"
rm -rf "$DMGROOT"

echo "== 冒烟测试（从 zip 解出来的副本，bundle id 改成 com.hghubx.smoke）"
SM="$OUT/smoke"; rm -rf "$SM"; mkdir -p "$SM"
X=$(mktemp -d)
ditto -x -k "$OUT/HGhubX-$V-macos.zip" "$X"
SAPP="$X/HGhubX.app"
/usr/libexec/PlistBuddy -c "Set :CFBundleIdentifier com.hghubx.smoke" "$SAPP/Contents/Info.plist"
codesign --force --deep --sign - "$SAPP" 2>/dev/null
DATA="$HOME/Library/Application Support/com.hghubx.smoke"
rm -rf "$DATA"; defaults delete com.hghubx.smoke >/dev/null 2>&1 || true

SERVER_PID=; APP_PID=
cleanup() {
  [ -n "$APP_PID" ] && kill "$APP_PID" 2>/dev/null || true
  [ -n "$SERVER_PID" ] && kill "$SERVER_PID" 2>/dev/null || true
  cp "$DATA/crash.log" "$SM/" 2>/dev/null || true
  ls -t ~/Library/Logs/DiagnosticReports/HGhubX* 2>/dev/null | head -1 | xargs -I{} cp {} "$SM/" 2>/dev/null || true
  rm -rf "$X"
}
trap cleanup EXIT

node "$ROOT/scripts/android/test-server.mjs" --port $PORT --quick --info "$SM/server.json" > "$SM/server.log" 2>&1 &
SERVER_PID=$!; disown
for i in $(seq 180); do [ -f "$SM/server.json" ] && break; sleep 1; done
[ -f "$SM/server.json" ] || { tail "$SM/server.log"; echo "测试服务器没起来"; exit 1; }
CODE=$(python3 -c 'import json,sys;print(json.load(open(sys.argv[1]))["userCode"])' "$SM/server.json")

HGHUBX_SMOKE_SERVER=http://127.0.0.1:$PORT HGHUBX_SMOKE_CODE="$CODE" HGHUBX_SMOKE_OUT="$SM/play.txt" \
  "$SAPP/Contents/MacOS/HGhubX" > "$SM/app.log" 2>&1 &
APP_PID=$!; disown
for i in $(seq 90); do
  grep -q '^playing' "$SM/play.txt" 2>/dev/null && break
  kill -0 $APP_PID 2>/dev/null || break
  sleep 1
done
# 放起来以后应用等 3 秒确认硬件渲染没问题，写 hwaccel_ok
for i in $(seq 10); do [ -f "$DATA/hwaccel_ok" ] && break; kill -0 $APP_PID 2>/dev/null || break; sleep 1; done
ALIVE=no; kill -0 $APP_PID 2>/dev/null && ALIVE=yes
cat "$SM/play.txt" 2>/dev/null || true
grep -q '^playing' "$SM/play.txt" 2>/dev/null || { echo "失败：没放起来（应用还在运行：$ALIVE）"; tail -20 "$SM/app.log"; exit 1; }
[ "$ALIVE" = yes ] || { echo "失败：放起来以后应用退出了"; exit 1; }
[ -f "$DATA/hwaccel_ok" ] || { echo "失败：硬件渲染没确认（hwaccel_ok 没写）"; exit 1; }
[ ! -f "$DATA/hwaccel_off" ] || { echo "失败：退回了软件渲染"; exit 1; }
echo "冒烟测试通过：放起来了，硬件渲染正常"
ls -la "$OUT"
