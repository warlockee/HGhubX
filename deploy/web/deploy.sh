#!/bin/bash
# 把下载站部署到 alien-hub 的 /data/hghubx-web（幂等）。releases/ 目录由 scripts/android/release.mjs 维护，这里不碰。
# 用法：deploy/web/deploy.sh [ssh 主机别名，默认 alien-hub]
set -euo pipefail
HOST="${1:-alien-hub}"
DIR=/data/hghubx-web
cd "$(dirname "$0")"
ssh "$HOST" "mkdir -p $DIR/site/ios $DIR/releases"
scp -q compose.yml nginx.conf hg-security.inc "$HOST:$DIR/"
# index.html 里的 app.js 带上内容哈希：浏览器（尤其 iOS Safari）会拿缓存里的旧脚本配新页面
V=$(cat site/app.js site/qr.js | sha256sum | cut -c1-10)
J=$(cat site/join.js site/qr.js | sha256sum | cut -c1-10)
T=$(mktemp -d); trap 'rm -rf "$T"' EXIT
sed "s|src=\"app.js\"|src=\"app.js?v=$V\"|" site/index.html > "$T/index.html"
grep -q "app.js?v=$V" "$T/index.html" || { echo "index.html 里没找到 app.js 的引用"; exit 1; }
sed "s|src=\"join.js\"|src=\"join.js?v=$J\"|" site/join.html > "$T/join.html"
grep -q "join.js?v=$J" "$T/join.html" || { echo "join.html 里没找到 join.js 的引用"; exit 1; }
scp -q "$T/index.html" "$T/join.html" site/app.js site/qr.js site/join.js site/ios-registered.html "$HOST:$DIR/site/"
scp -q site/ios/enroll.mobileconfig "$HOST:$DIR/site/ios/"
ssh "$HOST" "cd $DIR && docker compose up -d --force-recreate 2>&1 | tail -3 && docker compose ps --format '{{.Name}} {{.Status}} {{.Ports}}'"
