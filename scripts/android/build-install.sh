#!/bin/bash
# 构建调试版 APK（连测试服务器）并装到模拟器。用法：build-install.sh [序列号...]（默认 emulator-5554）
set -euo pipefail
cd "$(dirname "$0")/../.."
source scripts/android/env.sh
# pnpm 垫片：tauri.conf.json 的 beforeBuildCommand 用到 pnpm，这台机器只有 npm
SHIM=$(mktemp -d); printf '#!/bin/sh\nexec npm run -s "$@"\n' > "$SHIM/pnpm"; chmod +x "$SHIM/pnpm"
export PATH="$SHIM:$PATH"
export VITE_HGHUBX_SERVER="${VITE_HGHUBX_SERVER:-http://10.0.2.2:18080}"
npx tauri android build --debug --apk --target aarch64 2>&1 | grep -E "error|Error|Finished|warning: unused" | grep -v "^npm" | tail -8
APK=src-tauri/gen/android/app/build/outputs/apk/universal/debug/app-universal-debug.apk
[ -f "$APK" ] || { echo "没有生成 APK" >&2; exit 1; }
for s in "${@:-emulator-5554}"; do adb -s "$s" install -r "$APK" | tail -1; done
