# 榛子 Hazel 服务端

把本地影片目录包装成 Hazel 客户端能直接接入的服务。零依赖，需要 Node ≥ 18 和 ffmpeg/ffprobe。

    node server.mjs /path/to/media --port 8080 [--cache ./cache] [--cache-max-gb 20]

## 部署成服务（Docker，推荐）
Docker + 放影片的文件夹，就这些（群晖、飞牛、Unraid 的装法见 [`docs/install.md`](../docs/install.md)）：

    docker run -d --name hazel --restart unless-stopped -p 17680:8080 \
      -v /path/to/media:/media:ro -v hazel_data:/data ghcr.io/warlockee/hazel-server:latest

镜像由 `.github/workflows/server-image.yml` 在 `nas-backend/` 有改动时自动发布。自己构建：`docker build -t hazel-server nas-backend`。

- 用浏览器打开 `http://<这台机器的局域网 IP>:17680/setup`，用手机相机扫页面上的二维码，装好 App 就连上了（第一台设备是管理员，扫完这个页面就关闭）。命令行兜底：`docker logs hazel` 里有管理员连接码。
- 之后在 App「我的 → 设备管理」里邀请其它设备（二维码或邀请链接），或撤销丢失的设备。命令行：`docker exec hazel node codes.mjs add "设备名" [--admin] | list | revoke | set-admin`。
- 缓存、设备清单、会话签名密钥都在 `/data` 里，签名密钥自动生成。容器以 `PUID:PGID`（默认 1000:1000）的身份运行，读不到影片时改这两个。
- 外网访问：在 Cloudflare Zero Trust 建 Tunnel（Public Hostname → `http://hazel:8080`），用 `deploy/compose.yml`，把 token 写进 `.env` 的 `TUNNEL_TOKEN`，`docker compose --profile tunnel up -d`，不用开路由器端口。
- 没设 `DATA_DIR`（直接 `node server.mjs`）时是「内网信任」模式，不做鉴权，只适合自己本机测试。

## 自动分类
- 每个视频文件是一个条目，标题取文件名。
- 顶层文件夹名就是「分类」（客户端分类页动态展示），更深的子文件夹名是额外标签。
- 根目录下散放的视频归入「其他」。
- 封面：与视频同名的 `.jpg/.png/.webp`；没有就用 ffmpeg 截一帧，空闲时后台预生成并缓存。
- 以 `.` 开头的文件（如 AFP 留下的 `._xxx`）会被忽略。

## 客户端设置
登录页的服务器一栏点「更改」，填 `http://<服务器的局域网 IP>:17680`；或者直接点管理员发的邀请链接。

## 播放与性能
两条播放路径，后端按文件自动选择：
- **直连（mp4/m4v/mov + H.264 + AAC/MP3）**：直接提供原文件，靠 HTTP Range 取流。零等待、不占缓存、快进快退随意跳。客户端本地代理用 1MB 对齐的块缓存（小请求 0 毫秒命中、缺块并发获取、顺序播放预读 8 块、拖动后首块只给 1MB 让画面更早出来），切到下一个视频前会预热它的开头和文件尾。
- **HLS（mkv/avi/HEVC/AC3 等）**：首次播放用 ffmpeg 封装（H.264+AAC 直接拷贝，其它才转码），缓存在 `cache/hls`。大文件边切边播（切出 3 段就返回），小文件（≤48MB）多等几秒直接给完整列表。

通用：
- 网络盘带宽是瓶颈：刚被请求、还没开播的 HLS 任务独占带宽，其余 ffmpeg 暂停（SIGSTOP）；退出时清理所有子进程；客户端中断请求时立刻停止读文件。
- 时长、编码信息持久化到 `cache/probe.json`，重启后不用再读网络盘；空闲时后台预生成时长和封面。
- HLS 缓存超过 `--cache-max-gb`（默认 20GB）后按最近使用时间淘汰。

## 字幕生成（日语 / 西班牙语等外语片）
播放页的 **CC 按钮**（快捷键 `V`）→ 选视频里说的语言 → 生成字幕。**全程在本机运行，音频和台词都不会发到外部服务。**

流程：ffmpeg 抽音频 → whisper.cpp 识别（`large-v3`，Metal 加速，带静音检测，识别 99 种语言）→ 按句拆分、过滤“幻听” → 本地大模型（Qwen2.5-7B）翻译成中文（没装则回退 NLLB）→ 缓存到 `cache/subs/`。
在 M2 上，一部 69 分钟的影片约 2 分钟完成；生成期间可以继续观看，完成后自动显示，并提示“字幕已生成”。

- **安装组件**（一次性，约 3GB）：`./setup-subtitles.sh`。装 whisper.cpp（brew）、识别模型 `large-v3-turbo`、静音检测模型、Python 环境与翻译模型 NLLB-200 1.3B，默认放在服务器缓存目录下的 `cache/models`。没装时 CC 按钮里会提示。
- **显示模式**：关闭 / 中文 / 原文 / 双语；`V` 循环切换，`[` `]` 调整字幕快慢（每次 0.5 秒）。
- **语言**：自动识别在开头是音乐或没人说话时可能判错，已知语言时建议直接选。非英语片里孤零零的 “Thank you” 等常见幻听会被过滤。
- 未安装翻译组件或语言暂不支持翻译时，只生成原文字幕。
- **日语识别准确度（实测）**：用 ReazonSpeech（日本电视节目真实对话，带背景音乐与音效，有人工标注）前 50 条、读音级字错误率（越低越好）：
  turbo 18.2% → large-v3 16.9% → **large-v3 + 调灵敏的静音检测 14.0%（当前采用）**。
  静音检测默认阈值 0.5 会漏掉带背景音的短台词，调成阈值 0.3、两侧补 200ms、最短人声 100ms（见 `subtitles.mjs` 的 `WHISPER_VAD_ARGS`）；再调灵敏到 0.2 反而变差。
  试过但没采用：关闭上下文（更差 17.7%）、音量动态归一化（更差 19.5%）、日语提示词（无差别）、放宽无语音阈值（无差别）。
- **翻译**：首选本地大模型（llama.cpp 的 `llama-server`，只监听 127.0.0.1，翻译完即退出；`translate-llm.mjs`）。**日语用 Sakura-7B**（SakuraLLM，专门做日译简中；CC-BY-NC-SA 仅限非商用，个人使用没问题），其它语言用通用的 Qwen2.5-7B-Instruct，两者都没装则回退 NLLB。每批 10～15 条并带上前几条作为上下文；行数对不上 / 漏译 / 夹英文单词的条目逐条重问，仍不行再用 NLLB 补。
  同一批 28 句日语口语对比：NLLB 把“すごい / ダメ! / はい”译成“这太好了 / 没有 / 我可以”；Qwen 好很多，但仍有明显错误（“大丈夫ですか?”→“好吗？”、“ねえ、もう帰らなきゃ”→“喂，快回去”、“やばい、出ちゃう”→“好厉害，要射了”）；**Sakura 在这 28 句里没有一条比 Qwen 差**（“你没事吧？/ 呐，我得回去了 / 糟糕，要射了”），速度也快一倍（8s vs 18s）。
  没采用：Haas-ja-v1.0（自报开源最准，字错误率 6.12%）——它依赖 CUDA 内核，官方明确不支持 macOS / CPU，没有 ONNX / GGUF，在 M2 上跑不了；Qwen2.5-3B 在“编号. 译文”格式下会直接复述日文。
  两个 7B 各需要约 4～5GB 内存，8GB 机器上翻译期间会有明显的内存压力，播放可能略卡；不想用可以不装（`SKIP_LLM=1 ./setup-subtitles.sh`），会回退到 NLLB。
- **小声台词 / 呻吟 / 拟声词**：阈值 0.3 的静音检测对音量很小的台词和呻吟检测不到（实测一部 21 分钟的片子只出 0 条）。所以对白识别之后，再用阈值 0.1 的 `whisper-vad-speech-segments` 找出所有有人声的小段，扣掉对白已覆盖的，把相邻小段合并成 ≤12 秒的片段，**逐段单独识别**（`pendingRegions`），时间用小段在原片里的真实位置。整句都是呻吟类发声的（`isMoanText`），原文压缩成 `はぁはぁ…`，中文行直接给“啊…”，不交给翻译模型。
  同一部片：0 条 → 27 条，覆盖整部片，总耗时约 2.5 分钟；声音零碎的片子每个小段约多 4 秒。
  没采用：不开静音检测（whisper 会在安静处编出“次の動画でお会いしましょう”循环）；低阈值整段一起识别（被前面的“ああ”带偏，整段变成一条循环）。
  `kotoba-whisper-v2.0`（日语专用）逐条短音频识别很准（9.6%），但长音频会跳过内容，自己切块后整体并不比 large-v3 好（16.0%），而且要另外维护常驻服务，暂不采用。
  只装过旧版 turbo 模型的机器会自动回退到 turbo；可用环境变量 `WHISPER_MODEL` 指定模型文件名。
- 接口（GET + JSON，客户端经本地代理访问）：`/sub/capabilities`、`/sub/<id>/<ep>/status | start?lang=ja | cancel | remove | cues.json`。
- 可用 `--models-dir` 或环境变量 `MODELS_DIR` 指定组件目录。

## 注意
没有账号体系：登录接口接受任意用户名，点赞、收藏、评论只是占位。不要把端口暴露到公网。
