#!/bin/bash
# 在 Mac 上构建 iOS 安装包（.ipa）。没有开发者证书时出「未签名」的包：手机不能直接装，
# 要用 Sideloadly / AltStore 用自己的 Apple ID 重签后装（付费账号签一次能用一年，免费 Apple ID 7 天）。
#   scripts/ios/build-ipa.sh <版本号> [输出目录]
set -euo pipefail
V="${1:?用法：build-ipa.sh <版本号> [输出目录]}"
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
OUT="$(mkdir -p "${2:-$ROOT/flutter_proto/dist}" && cd "${2:-$ROOT/flutter_proto/dist}" && pwd)"
export PATH="$HOME/.local/opt/flutter/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"
cd "$ROOT/flutter_proto"
P=$(sed -n 's/^version: *\([0-9.]*\)+.*/\1/p' pubspec.yaml)
[ "$P" = "$V" ] || { echo "pubspec 版本 $P 和要构建的 $V 不一致"; exit 1; }
flutter pub get >/dev/null
flutter build ios --release --no-codesign 2>&1 | grep -E "error:|✓|Warning: Building for device with codesigning disabled" || true
APP=build/ios/iphoneos/Runner.app
[ -x "$APP/Runner" ] || { echo "没构建出 Runner.app"; exit 1; }
/usr/libexec/PlistBuddy -c "Print :CFBundleIdentifier" -c "Print :CFBundleShortVersionString" "$APP/Info.plist"
lipo -info "$APP/Runner"
T=$(mktemp -d)
mkdir "$T/Payload" && ditto "$APP" "$T/Payload/Runner.app"
rm -f "$OUT/HGhubX-$V-ios-unsigned.ipa"
(cd "$T" && zip -qry "$OUT/HGhubX-$V-ios-unsigned.ipa" Payload)
rm -rf "$T"
ls -la "$OUT/HGhubX-$V-ios-unsigned.ipa"
