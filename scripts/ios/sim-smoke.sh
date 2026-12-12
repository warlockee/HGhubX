#!/bin/bash
# 在 Mac 上用 iOS 模拟器做冒烟测试：起测试服务器 → 把地址和连接码编进 debug 包 → 装到模拟器 → 等视频放起来 → 截图。
#   scripts/ios/sim-smoke.sh [输出目录]      （在 Mac 上跑，需要 Xcode、Flutter、node、ffmpeg）
# iOS 上读不到环境变量，所以测试服务器的地址和连接码用 --dart-define 编进去（见 lib/desktop/smoke.dart）。
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
OUT="$(mkdir -p "${1:-/tmp/hghubx-ios-smoke}" && cd "${1:-/tmp/hghubx-ios-smoke}" && pwd)"
export PATH="$HOME/.local/opt/flutter/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"
PORT=18094
rm -f "$OUT"/*
node "$ROOT/scripts/android/test-server.mjs" --port $PORT --quick --info "$OUT/server.json" > "$OUT/server.log" 2>&1 &
SP=$!; disown
trap 'kill $SP 2>/dev/null || true' EXIT
for i in $(seq 180); do [ -f "$OUT/server.json" ] && break; sleep 1; done
[ -f "$OUT/server.json" ] || { tail "$OUT/server.log"; echo "测试服务器没起来"; exit 1; }
CODE=$(python3 -c 'import json,sys;print(json.load(open(sys.argv[1]))["userCode"])' "$OUT/server.json")

cd "$ROOT/flutter_proto"
flutter build ios --simulator --debug --dart-define=HAZEL_SMOKE_SERVER=http://127.0.0.1:$PORT --dart-define=HAZEL_SMOKE_CODE="$CODE" 2>&1 | grep -E "error:|✓"
DEV=$(xcrun simctl list devices booted | grep -m1 iPhone | sed -E 's/.*\(([0-9A-F-]{36})\).*/\1/' || true)
if [ -z "$DEV" ]; then
  DEV=$(xcrun simctl list devices available | grep -m1 iPhone | sed -E 's/.*\(([0-9A-F-]{36})\).*/\1/')
  xcrun simctl boot "$DEV"
fi
xcrun simctl bootstatus "$DEV" -b >/dev/null
xcrun simctl uninstall "$DEV" com.aimesh.player 2>/dev/null || true   # 每次从没登录开始
xcrun simctl install "$DEV" build/ios/iphonesimulator/Runner.app
xcrun simctl launch "$DEV" com.aimesh.player >/dev/null
REPORT="$(xcrun simctl get_app_container "$DEV" com.aimesh.player data)/tmp/hazel-smoke.txt"
for i in $(seq 90); do grep -q '^playing' "$REPORT" 2>/dev/null && break; sleep 1; done
sleep 2
xcrun simctl io "$DEV" screenshot "$OUT/ios.png" >/dev/null 2>&1 || true
cp "$REPORT" "$OUT/play.txt" 2>/dev/null || true
cat "$OUT/play.txt" 2>/dev/null || echo "(没有报告：应用没登录上或没跑起来)"
grep -q '^playing' "$OUT/play.txt" 2>/dev/null || { echo "失败：没放起来"; exit 1; }
echo "冒烟测试通过（截图 $OUT/ios.png）"
