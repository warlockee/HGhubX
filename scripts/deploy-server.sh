#!/bin/bash
# 把 nas-backend 部署到 alien-hub（/data/hazel）。安全做法：
#   1) 先在本机跑服务端测试，不过就不部署；
#   2) 同步 nas-backend 下的**全部**文件（只传一个文件会漏掉它依赖的另一个，服务直接起不来）；
#   3) 先构建新镜像（旧容器照常服务），构建成功才切换；
#   4) 切换后做健康检查；起不来就自动换回上一个镜像。
# 用法：scripts/deploy-server.sh [--skip-tests]
set -euo pipefail
cd "$(dirname "$0")/.."
HOST="${HAZEL_HOST:-alien-hub}"; REMOTE=/data/hazel; HEALTH="http://192.168.68.112:17680/health"

if [ "${1:-}" != "--skip-tests" ]; then
  for t in nas-auth nas-bootstrap nas-seek; do
    echo "· 测试 $t"; node "scripts/test-$t.mjs" > /tmp/hazel-deploy-test.log 2>&1 || { tail -20 /tmp/hazel-deploy-test.log; echo "✗ $t 没通过，取消部署"; exit 1; }
  done
  node --check nas-backend/server.mjs
fi

echo "· 同步文件"
ssh "$HOST" "mkdir -p $REMOTE/nas-backend.new && rm -rf $REMOTE/nas-backend.new/*"
scp -q nas-backend/*.mjs nas-backend/*.py nas-backend/docker-entrypoint.sh nas-backend/Dockerfile nas-backend/.dockerignore "$HOST:$REMOTE/nas-backend.new/"

ssh "$HOST" bash -s <<REMOTE_EOF
set -euo pipefail
cd $REMOTE
PREV=\$(docker images -q hazel-server:latest | head -1)
[ -n "\$PREV" ] && docker tag "\$PREV" hazel-server:previous
# 换上新文件（旧的留作 nas-backend.old），先构建——这一步旧容器仍在服务
rm -rf nas-backend.old; mv nas-backend nas-backend.old; mv nas-backend.new nas-backend
cd deploy
if ! docker compose build 2>&1 | tail -2; then
  echo "✗ 构建失败，文件已还原"; cd ..; rm -rf nas-backend; mv nas-backend.old nas-backend; exit 1
fi
docker compose up -d 2>&1 | tail -1
ok=""
for i in \$(seq 1 40); do
  if curl -s -m3 $HEALTH | grep -q ok && [ "\$(docker compose ps --format '{{.Status}}' hazel | grep -c Restarting)" = 0 ]; then ok=1; break; fi
  sleep 2
done
# 再确认一次它没有在重启循环里
sleep 4
if [ -z "\$ok" ] || ! curl -s -m3 $HEALTH | grep -q ok; then
  echo "✗ 新版本起不来，回滚到上一个镜像"; docker compose logs --tail 8 hazel 2>&1 | cut -c1-200
  cd ..; rm -rf nas-backend; mv nas-backend.old nas-backend
  [ -n "\$PREV" ] && docker tag hazel-server:previous hazel-server:latest
  cd deploy && docker compose up -d 2>&1 | tail -1
  exit 1
fi
docker compose ps --format '{{.Name}} {{.Status}}'
REMOTE_EOF
echo "· 外网检查：$(curl -s -m10 https://media.infer.ing/health | tr -d '\n')"
echo "✓ 已部署"
