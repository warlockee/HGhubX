# 榛子 Hazel 服务器（仅播放服务：目录扫描、封面、直连 / HLS、读取同目录 .srt）。
# 字幕「生成」依赖 whisper / Python / 本地大模型，不在镜像里；已有的 .srt 照常读取。
FROM node:22-alpine
LABEL org.opencontainers.image.source=https://github.com/warlockee/Hazel \
      org.opencontainers.image.title="Hazel server" \
      org.opencontainers.image.description="榛子 Hazel 服务器：自带服务器的私人媒体库"
RUN apk add --no-cache ffmpeg tini su-exec
WORKDIR /app
# /data 归 node 用户（uid 1000）：命名卷首次创建时继承这里的属主，容器里不用 root 也能写
RUN mkdir -p /data && chown node:node /data
COPY server.mjs qr.mjs subtitles.mjs codes.mjs codes-lib.mjs translate-llm.mjs translate.py docker-entrypoint.sh ./
# /media：影片（只读，由 compose 直接挂载 NAS 的 SMB 共享）；/data：缓存、设备连接码清单、会话签名密钥（只需要持久化这一个目录）
ENV MEDIA_DIR=/media DATA_DIR=/data PORT=8080 NODE_ENV=production
VOLUME /data
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=120s --retries=3 \
  CMD wget -q -O /dev/null http://127.0.0.1:8080/health || exit 1
# 不写 USER：入口脚本先把 /data 的属主改对，再降到 PUID:PGID（默认 1000，即 node 用户）
ENTRYPOINT ["/sbin/tini", "--", "/app/docker-entrypoint.sh"]
CMD ["node", "server.mjs"]
