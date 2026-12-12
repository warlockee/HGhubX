# 安装 Hazel 服务器

服务器是一个 Docker 镜像：`ghcr.io/warlockee/hazel-server`（x86 和 ARM 都有）。给它一个放影片的文件夹，就能用。

## 一条命令

把 `/path/to/media` 换成放影片的文件夹：

    docker run -d --name hazel --restart unless-stopped \
      -p 17680:8080 \
      -v /path/to/media:/media:ro \
      -v hazel_data:/data \
      ghcr.io/warlockee/hazel-server:latest

然后：

1. 用浏览器打开 `http://<这台机器的局域网 IP>:17680/setup`。
2. 用手机相机扫页面上的二维码，按提示装 App，装好就连上了。第一台设备是管理员，扫完这个页面就关闭。
3. 以后在 App「我的 → 设备管理」里邀请其它设备（二维码或邀请链接）。

影片按文件夹自动分类：顶层文件夹名是分类，文件名是标题。

## Docker Compose

下载 [`deploy/compose.yml`](../deploy/compose.yml)，把里面的 `/path/to/media` 改成影片文件夹，然后 `docker compose up -d`。

## 群晖（DSM 7.2 及以上，Container Manager）

1. File Station 里建一个文件夹 `docker/hazel`，把 [`deploy/compose.yml`](../deploy/compose.yml) 传进去。
2. Container Manager →「项目」→「新增」：路径选 `docker/hazel`，来源选「使用现有的 docker-compose.yml」。
3. 在编辑框里把 `/path/to/media` 改成影片的实际路径，比如 `/volume1/video`。
4. 一路「下一步」→「完成」，等它拉取镜像并启动。
5. 浏览器打开 `http://<群晖 IP>:17680/setup`。

## 飞牛（fnOS）

1. 「Docker」→「Compose」→「新增项目」，项目名填 `hazel`，路径随意（比如 `/vol1/1000/docker/hazel`）。
2. 选「创建 docker-compose.yml」，把 [`deploy/compose.yml`](../deploy/compose.yml) 的内容贴进去，`/path/to/media` 改成影片的实际路径，比如 `/vol1/1000/video`。
3. 勾选「创建后立即启动」，确定。
4. 浏览器打开 `http://<飞牛 IP>:17680/setup`。

## Unraid

1. 把模板下载到 U 盘的模板目录：

       wget -O /boot/config/plugins/dockerMan/templates-user/my-hazel.xml \
         https://raw.githubusercontent.com/warlockee/Hazel/main/deploy/unraid/hazel.xml

2. 「Docker」→「Add Container」→ Template 选 `hazel`。
3. 「影片文件夹」改成你的共享，比如 `/mnt/user/media`，点「Apply」。
4. 在容器图标上点「WebUI」，或打开 `http://<Unraid IP>:17680/setup`。

## 常见问题

- **片库是空的 / 读不到影片**：服务默认以用户 1000:1000 的身份读文件。在 NAS 上用 `id <你的用户名>` 查到 UID 和 GID，设环境变量 `PUID`、`PGID`（compose 里已留好位置；Unraid 模板默认 99:100）。
- **忘了管理员连接码**：`docker exec hazel node codes.mjs show 管理员`。
- **从外网访问**：见 `deploy/compose.yml` 里 cloudflared 那一段，不用开路由器端口。有了外网地址后设 `HAZEL_PUBLIC_URL`，邀请链接会用它。
- **占多少空间**：转码缓存默认最多 20GB，超过后自动清最久没看的；用环境变量 `CACHE_MAX_GB` 调整。设备清单和密钥都在 `/data`，备份这一个目录就够。
- **更新**：`docker pull ghcr.io/warlockee/hazel-server:latest` 后重建容器（compose：`docker compose pull && docker compose up -d`）。数据在 `/data`，不会丢。
- **影片在另一台 NAS 的 SMB 共享里**：先在宿主机上把共享挂载成本地目录，再把这个目录映射到 `/media`。
