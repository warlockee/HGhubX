<div align="center">

<img src="brand/icon.svg" width="96" alt="">

# Hazel 榛子

**自带服务器的私人媒体库 · 安卓 / iPhone / Windows / macOS**

</div>

把自己硬盘或 NAS 里的影片变成一个随时能看的片库：在家里的电脑或 NAS 上跑服务端，手机和电脑装客户端，扫码就能连上。

- **服务端**（`nas-backend/`）：Node + ffmpeg，零依赖，Docker 一条命令起来。按文件夹自动分类、截封面；能直接播的直接给原文件，其余边转边播；可选在本机生成外语片的中文字幕（不发到任何外部服务）。设备用连接码 / 邀请链接加入，管理员随时撤销。
- **客户端**（`flutter_proto/`，Flutter）：竖屏信息流、片库、搜索、收藏、观看记录、待播队列；手机用系统播放器，桌面用 mpv。
- **下载站**（`deploy/web/`）：https://get.infer.ing ，各平台安装包和应用内更新的版本清单。

## 快速开始

    cd deploy && echo "MEDIA_DIR=/你的/影片目录" > .env
    docker compose up -d --build

然后用浏览器打开 `http://<这台机器的局域网 IP>:17680/setup`，用手机扫页面上的二维码，按提示装好 App 就连上了。详见 [`nas-backend/README.md`](nas-backend/README.md)。

## 开发

构建、发版、服务器部署和各平台的注意事项见 [`docs/HANDOFF.md`](docs/HANDOFF.md)；视觉规范见 [`brand/palette.md`](brand/palette.md)。

## 许可

[PolyForm Noncommercial 1.0.0](LICENSE)，仅限非商业用途。本项目最初分支自 [Minireel/HGhub](https://github.com/Minireel/HGhub)，按许可要求保留其版权声明（见 LICENSE 的 Required Notice）。
