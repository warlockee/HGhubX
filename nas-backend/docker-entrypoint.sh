#!/bin/sh
# 以 root 启动时：把 /data 交给 PUID:PGID（默认 1000:1000），再降权运行。
# NAS 上把 /data 映射到一个普通文件夹时（群晖、飞牛、Unraid），这个文件夹多半是 root 的，不这样做服务写不进去。
# 已经用 --user 指定了身份就原样运行。
set -e
if [ "$(id -u)" = 0 ]; then
  PUID="${PUID:-1000}"; PGID="${PGID:-1000}"
  [ "$(stat -c %u:%g /data)" = "$PUID:$PGID" ] || chown -R "$PUID:$PGID" /data
  exec su-exec "$PUID:$PGID" "$@"
fi
exec "$@"
