#!/bin/bash
# 在 Mac 上构建 iOS 安装包（.ipa）。
#   scripts/ios/build-ipa.sh <版本号> [输出目录] [Ad Hoc 描述文件]
# 给了描述文件：用签名钥匙串里的 Apple Distribution 证书签名 → HGhubX-<版本>-ios.ipa，登记过的 iPhone 点链接就能装。
# 没给：未签名的 HGhubX-<版本>-ios-unsigned.ipa，要用 Sideloadly / AltStore 用自己的 Apple ID 重签后装。
set -euo pipefail
V="${1:?用法：build-ipa.sh <版本号> [输出目录]}"
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
OUT="$(mkdir -p "${2:-$ROOT/flutter_proto/dist}" && cd "${2:-$ROOT/flutter_proto/dist}" && pwd)"
PROFILE="${3:-}"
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
trap 'rm -rf "$T"' EXIT
mkdir "$T/Payload" && ditto "$APP" "$T/Payload/Runner.app"
NAME="HGhubX-$V-ios-unsigned.ipa"
if [ -n "$PROFILE" ]; then
  KC="$HOME/Library/Keychains/hghubx-signing.keychain-db"
  security unlock-keychain -p "$(cat "$HOME/.appstoreconnect/hghubx-keychain.pass")" "$KC"
  security cms -D -i "$PROFILE" > "$T/profile.plist"
  /usr/libexec/PlistBuddy -x -c "Print :Entitlements" "$T/profile.plist" > "$T/ent.plist"
  APPID=$(/usr/libexec/PlistBuddy -c "Print :Entitlements:application-identifier" "$T/profile.plist")
  BID=$(/usr/libexec/PlistBuddy -c "Print :CFBundleIdentifier" "$APP/Info.plist")
  [ "${APPID#*.}" = "$BID" ] || { echo "描述文件是给 ${APPID#*.} 的，应用是 $BID"; exit 1; }
  ID=$(security find-identity -v -p codesigning "$KC" | grep "Apple Distribution" | head -1 | awk '{print $2}')
  [ -n "$ID" ] || { echo "签名钥匙串里没有 Apple Distribution 证书"; exit 1; }
  cp "$PROFILE" "$T/Payload/Runner.app/embedded.mobileprovision"
  find "$T/Payload/Runner.app/Frameworks" -maxdepth 1 \( -name "*.framework" -o -name "*.dylib" \) -print0 |
    xargs -0 -I{} codesign --force --sign "$ID" --keychain "$KC" --timestamp=none {}
  codesign --force --sign "$ID" --keychain "$KC" --timestamp=none --entitlements "$T/ent.plist" "$T/Payload/Runner.app"
  codesign --verify --deep --strict "$T/Payload/Runner.app"
  echo "已签名：$(/usr/libexec/PlistBuddy -c 'Print :Name' "$T/profile.plist")，$(/usr/libexec/PlistBuddy -c 'Print :ProvisionedDevices' "$T/profile.plist" | grep -c '^ ') 台设备"
  NAME="HGhubX-$V-ios.ipa"
fi
rm -f "$OUT/$NAME"
(cd "$T" && zip -qry "$OUT/$NAME" Payload)
ls -la "$OUT/$NAME"
