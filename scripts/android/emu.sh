#!/bin/bash
# 模拟器管理：  emu.sh create <名字> | start <名字> [端口，默认 5554] | wait [端口] | stop [端口] | list
# 模拟器序列号 = emulator-<端口>。无窗口运行，靠 adb 截图 / 操作（适合自动化与测试员）。
set -euo pipefail
source "$(dirname "$0")/env.sh"
IMG="system-images;android-34;google_apis;arm64-v8a"
cmd="${1:-}"; name="${2:-hazel-pixel}"; port="${3:-5554}"
case "$cmd" in
  create)
    echo no | avdmanager create avd -n "$name" -k "$IMG" -d pixel_6 --force >/dev/null
    # 小一点的屏幕（720x1560 @320dpi）：截图更小，测试员看图更省事
    ini="$HOME/.android/avd/$name.avd/config.ini"
    for kv in "hw.lcd.width=720" "hw.lcd.height=1560" "hw.lcd.density=320" "hw.keyboard=yes" "hw.ramSize=2048" "disk.dataPartition.size=6G"; do
      k="${kv%%=*}"; grep -q "^$k=" "$ini" && sed -i '' "s|^$k=.*|$kv|" "$ini" || echo "$kv" >> "$ini"
    done
    echo "AVD $name 已创建" ;;
  start)
    nohup emulator -avd "$name" -port "$port" -no-window -no-audio -no-snapshot -no-boot-anim -gpu swiftshader_indirect >"/tmp/emu-$port.log" 2>&1 &
    echo "模拟器 ${name} 启动中（emulator-${port}），日志 /tmp/emu-${port}.log" ;;
  wait)
    port="${2:-5554}"; s="emulator-$port"
    adb -s "$s" wait-for-device
    for i in $(seq 1 120); do [ "$(adb -s "$s" shell getprop sys.boot_completed 2>/dev/null | tr -d '\r')" = 1 ] && { echo "$s 已启动"; exit 0; }; sleep 2; done
    echo "$s 启动超时" >&2; exit 1 ;;
  stop) adb -s "emulator-${2:-5554}" emu kill >/dev/null 2>&1 || true; echo stopped ;;
  list) adb devices ;;
  *) echo "用法: emu.sh create <名字> | start <名字> [端口] | wait [端口] | stop [端口] | list"; exit 2 ;;
esac
