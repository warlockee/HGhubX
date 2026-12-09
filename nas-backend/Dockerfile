# HGhubX NAS 后端（仅播放服务：目录扫描、封面、直连 / HLS、读取同目录 .srt）。
# 字幕「生成」依赖 whisper / Python / 本地大模型，不在镜像里；已有的 .srt 照常读取。
FROM node:22-alpine
RUN apk add --no-cache ffmpeg tini
WORKDIR /app
COPY server.mjs subtitles.mjs codes.mjs codes-lib.mjs translate-llm.mjs translate.py ./
ENV MEDIA_DIR=/media CACHE_DIR=/cache PORT=8080 NODE_ENV=production
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=120s --retries=3 \
  CMD wget -q -O /dev/null http://127.0.0.1:8080/health || exit 1
ENTRYPOINT ["/sbin/tini", "--"]
CMD ["node", "server.mjs"]
