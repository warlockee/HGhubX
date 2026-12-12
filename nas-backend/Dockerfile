# HGhubX NAS 后端（仅播放服务：目录扫描、封面、直连 / HLS、读取同目录 .srt）。
# 字幕「生成」依赖 whisper / Python / 本地大模型，不在镜像里；已有的 .srt 照常读取。
FROM node:22-alpine
RUN apk add --no-cache ffmpeg tini
WORKDIR /app
# /data 归 node 用户（uid 1000）：命名卷首次创建时继承这里的属主，容器里不用 root 也能写
RUN mkdir -p /data && chown node:node /data
COPY server.mjs qr.mjs subtitles.mjs codes.mjs codes-lib.mjs translate-llm.mjs translate.py ./
# /media：影片（只读，由 compose 直接挂载 NAS 的 SMB 共享）；/data：缓存、设备连接码清单、会话签名密钥（只需要持久化这一个目录）
ENV MEDIA_DIR=/media DATA_DIR=/data PORT=8080 NODE_ENV=production
VOLUME /data
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=120s --retries=3 \
  CMD wget -q -O /dev/null http://127.0.0.1:8080/health || exit 1
USER node
ENTRYPOINT ["/sbin/tini", "--"]
CMD ["node", "server.mjs"]
