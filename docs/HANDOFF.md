# 榛子 Hazel 交接文档（2026-12-11 更新）

换电脑继续开发用。内容包括：代码在哪、怎么构建发版、现在做到哪、还剩什么。

**名字与视觉**：英文名 **Hazel**，中文名 **榛子**。安卓 / iPhone / Mac 的应用标识都是 `com.aimesh.player`。桌面上的应用名跟系统语言：中文「榛子」，其他「Hazel」；Windows / Mac 叫 Hazel。视觉是「暖榛」方案：标志、色板、图标生成脚本在 `brand/`（规范见 `brand/palette.md`；改标志后跑 `bash brand/gen.sh`），应用里的色板在 `flutter_proto/lib/brand.dart`。目前没有外部用户，改名、换格式都直接切，不做兼容和迁移。

**不在仓库里、新机器上要另外准备的东西**（都不能提交到仓库）：
- `~/.hazel/`：安卓签名 keystore 和密码（证书 `CN=Hazel`）。没有它就发不了能覆盖安装的更新包。请先备份。
- `ssh alien-hub`：服务器。服务器上的 `/data/hazel/deploy/.env`（NAS 账号密码）不要打印或外传。
- `ssh mbp`：Mac 编译机（用户的个人电脑）。苹果相关的密钥都在它的 `~/.appstoreconnect/`，签名钥匙串 `~/Library/Keychains/hazel-signing.keychain-db`。

---

## 1. 项目组成

| 部分 | 位置 | 说明 |
|---|---|---|
| 客户端 | `flutter_proto/`（Flutter） | 安卓、iPhone、Windows、macOS 一套代码。手机用系统播放器（video_player / ExoPlayer），桌面用 mpv（media_kit）。目录名是历史遗留 |
| 服务端 | `nas-backend/server.mjs`（零依赖 Node + ffmpeg） | 跑在 alien-hub 的 Docker 里（`/data/hazel`），对外 `https://media.infer.ing`；按需转码 HLS，封面、字幕、设备连接码、邀请链接、首次设置页、崩溃报告 |
| 下载站 | `deploy/web/` | `https://get.infer.ing`（alien-hub 的 `/data/hazel-web`，nginx），安装包 + `latest.json` + 邀请落地页 `/join` |
| 发版脚本 | `scripts/android/`、`scripts/desktop/`、`scripts/ios/` | 构建、校验、上传、改 `latest.json` |
| 视觉 | `brand/` | 标志源文件、色板、图标生成 |

### 服务端接口要点
- 只有一个接口入口：`POST /api/edge/request`。请求体是信封 `{method, path, body(base64 JSON), content_type}`，请求头带 `Authorization: Bearer <会话>`。
- 登录：`/api/account/loginByPassword`，参数 `{username, password: 连接码}`，返回 `token`。
- 列表：`/api/videos?page=&size=`；播放地址：`/api/videos/<id>/play?ep=1`。返回的 `video_url` 是 `https://media.infer.ing/k/<会话>/media/file/…mp4`（直接播放）或 `…/media/hls/<id>/<ep>/index.m3u8`（按需转码），会话在路径里，播放器不用带请求头。
- 邀请链接：`https://get.infer.ing/join#s=<服务器>&c=<连接码>`（参数在 `#` 后面，下载站收不到），App 链接 `hazel://connect?s=&c=`。
- 首次设置页 `/setup`：只在 `DATA_DIR/setup-pending` 存在、且是局域网直连（没有 Cloudflare / 反向代理的头、私有 IP）时显示管理员二维码；第一台管理员登录后关闭。

---

## 2. 常用操作

```bash
# 测试
node scripts/test-nas-auth.mjs && node scripts/test-nas-bootstrap.mjs && node scripts/test-nas-seek.mjs   # 服务端
node --test scripts/test-release.mjs        # 发版脚本的纯函数
node scripts/test-site.mjs                  # 线上下载站
(cd flutter_proto && flutter analyze && flutter test)

# 安卓发版（改 pubspec.yaml 版本号、构建 arm64、校验、上传、更新 latest.json 的 android 键）
source ~/.hazel-env && node scripts/android/release.mjs --bump patch --notes "更新说明"
# 发完提交 flutter_proto/pubspec.yaml："release(android): Hazel x.y.z"

# 桌面发版（Windows 在 CI，macOS 在 mbp，两边同时跑；共用版本号，不 --bump 就用当前版本）
node scripts/desktop/release.mjs --notes "……"

# iPhone 测试版（Ad Hoc，见第 5 节）
node scripts/ios/release.mjs --notes "……"

# 服务端部署（只用这个脚本：备份 → 构建 → 健康检查 → 失败自动回滚）
scripts/deploy-server.sh
# 下载站部署
deploy/web/deploy.sh

# 查看自动上报的崩溃报告
ssh alien-hub 'cd /data/hazel/deploy && docker compose exec -T hazel ls -t /data/diag'
```

环境变量：alien-hub 上是 `~/.hazel-env`（工具链在 `~/.local/opt`：JDK 17、Android SDK、Flutter、Node），桌面 Linux 构建是 `~/.hazel-desk-env`；Mac 上是 `scripts/android/env.sh`。

### 约定
- 只推 `origin main`（`warlockee/Hazel`），**不推 `upstream`**。
- 字幕生成全程在本地，音频和台词不发给任何外部服务；崩溃报告只发到自己的服务器。
- 不要为了测试批量调用 `/play`：每次调用都可能拉起一个转码任务，曾经把服务器负载打到 50。
- 机器限制：alien-hub 的 `user.slice` 内存上限 6.5GB。模拟器约 3.7GB，gradle 守护进程约 2.3GB，同时开会被内核杀掉。构建完先 `pkill -f GradleDaemon` 再开模拟器。
- 用户的真机反馈优先于其他测试。

---

## 3. 客户端（`flutter_proto/`）

### 结构（`lib/`）
| 文件 | 内容 |
|---|---|
| `main.dart` | 外壳：登录页（服务器 + 连接码，可粘贴邀请链接）、三个标签（首页 / 搜索 / 我的）、返回键链、启动后崩溃上报和查更新 |
| `api.dart` / `invite.dart` / `links.dart` | 接口封装 / 邀请链接解析 / App 链接（`hazel://`、`https://get.infer.ing/join`） |
| `store.dart` | 本地状态（登录、收藏、历史、搜索历史、待播队列、设置），存在 SharedPreferences |
| `feed.dart` | 竖滑信息流 + 播放器池（当前 + 下一部）+ 手势 + 全屏 + 字幕 + 详情 |
| `home.dart` / `library.dart` | 首页（打乱、续播、队列插队）/ 片库与待播队列 |
| `search.dart` / `profile.dart` | 搜索 / 我的、设置、设备管理（邀请二维码） |
| `subtitles.dart` / `update.dart` / `crash.dart` / `native.dart` | 字幕 / 应用内更新 / 崩溃上报 / 原生通道（`hazel/native`） |
| `brand.dart` / `logo.dart` | 色板 / 用 Canvas 画的标志和字标 |
| `desktop/` | 桌面专属：外壳、播放控制、mpv 后端、应用内更新、冒烟测试 |

### 安卓
- 原生部分 `android/app/src/main/kotlin/com/aimesh/player/MainActivity.kt`：安装更新包、ApplicationExitInfo + Java 崩溃堆栈、横竖屏和物理朝向、震动。
- 只打 arm64（插件自带的其他架构小库会让那些设备装上就闪退，1.4.0 踩过）；`usesCleartextTraffic=true`（局域网服务器是 http）。`release.mjs` 都会检查，还检查包名、应用名（默认 Hazel、中文 榛子）、签名证书 `CN=Hazel`。
- 测试：`node scripts/android/test-server.mjs --port 18095 --quick --info <文件>` 起合成测试服务器；模拟器 `emulator -avd hazel-pixel`；`scripts/android/ui.sh` 截图、点按、看日志。邀请链接可以直接 `adb shell am start -d 'hazel://connect?s=http%3A%2F%2F10.0.2.2%3A18095&c=<码>'`。
- 拖进度条、长按这类要「先按住再动」的手势，用 `adb shell input motionevent DOWN/MOVE/UP`。

### 桌面（Windows + macOS）
- Windows 安装到 `%LOCALAPPDATA%\Programs\Hazel`（不要管理员）；没有代码签名证书，SmartScreen 第一次会提示「更多信息 → 仍要运行」。
- macOS：不开沙盒（应用内更新要自己替换 .app），bundle id `com.aimesh.player`，最低 macOS 12，通用二进制；Developer ID 签名 + hardened runtime + 公证并钉票据（app 和 dmg），见 `scripts/desktop/build-mac.sh`。
- 发版：`scripts/desktop/release.mjs`。Windows 在 `.github/workflows/desktop.yml` 构建（约 5 分钟，带冒烟测试）；macOS 在 mbp 的单独克隆 `~/hazel-build` 里跑 `build-mac.sh`，产物在 `~/hazel-out/<版本>`（冒烟测试用 bundle id `com.aimesh.player.smoke` 的副本，测试时 Mac 屏幕上会弹窗半分钟）。mbp 连不上自动改用 CI；`--mac-ci` 强制 CI，`--dry-run` 不上传，`--run-id` 复用某次 CI。
- 播放器踩过的坑：没显卡时 mpv 报「Failed to allocate AVHWDeviceContext」会自己换软件解码，`mpv_backend.dart` 的 `_benign` 过滤掉；macOS 虚拟机给不出 OpenGL 像素格式时 media_kit 会崩，有 `hwaccel_trying / ok / off` 标记自动退回软件渲染。
- 冒烟模式（`lib/desktop/smoke.dart`，只在设置 `HAZEL_SMOKE_*` 环境变量时生效）：自动登录测试服务器，放起来后写报告。
- 本机 Linux 构建（界面和 Win/mac 一样）：`source ~/.hazel-desk-env`，显示用自己起的 Xvfb `:55`，截图 `ffmpeg -f x11grab`，操作 `xdotool`。

### TODO
- [ ] 真机（Windows、Mac、iPhone）上过一遍：播放、快捷键、滚轮、全屏、应用内更新。
- [ ] 竖滑偶尔弹回（模拟器上 18 次里有 1 次），等真机确认。
- [ ] 界面目前只有中文（应用名已中英文）。

## 4. 服务端（alien-hub）

- 目录 `/data/hazel`：`deploy/compose.yml`（服务 `hazel`，镜像 `hazel-server`，NAS 用 cifs 卷挂载）、`deploy/.env`、`nas-backend/`（`deploy-server.sh` 同步过去的代码）、`old/`（以前的备份）。数据卷 `hazel_data`：设备清单 `codes.json`、会话签名密钥、崩溃报告 `diag/`、iPhone 登记名单、转码缓存（上限 20GB，按最近使用淘汰）。
- 只监听 `192.168.68.112:17680`；`media.infer.ing` 由 Cloudflare Tunnel 回源到这个地址。
- 下载站 `/data/hazel-web`（compose 项目 `hazel-web`，nginx，`192.168.68.112:17690`，`get.infer.ing`）。`releases/` 由发版脚本维护，`deploy/web/deploy.sh` 不碰。
- 给别人部署用：公开镜像 `ghcr.io/warlockee/hazel-server`（`.github/workflows/server-image.yml`，`nas-backend/` 有改动推到 main 就自动发 `latest` 和版本号标签，amd64 + arm64），`deploy/compose.yml`、Unraid 模板 `deploy/unraid/hazel.xml`，安装说明 `docs/install.md`。线上自己这台仍由 `deploy-server.sh` 在服务器上本地构建，不走公开镜像。

## 5. iOS（`flutter_proto/`）

- 在 mbp 上构建（Xcode 27），bundle id `com.aimesh.player`，和安卓、桌面共用版本号。桌面名称跟系统语言（`ios/Runner/*.lproj/InfoPlist.strings`）。
- 手机实际朝向（横过来自动全屏）由 `ios/Runner/AppDelegate.swift` 通过 `hazel/native` 通道报 `physical`。
- iOS 上 `Platform.environment` 是空的：冒烟测试的服务器地址和连接码用 `--dart-define` 编进去。`scripts/ios/sim-smoke.sh` 在 mbp 的模拟器里跑：登录、放视频、截图。
- **苹果账号**：团队 WYX5C275B5。App Store Connect API key（Admin）在 mbp 的 `~/.appstoreconnect/`（`hazel.json` 存 Key ID / Issuer ID）。签名钥匙串 `~/Library/Keychains/hazel-signing.keychain-db`（密码文件 `~/.appstoreconnect/hazel-keychain.pass`），里面有 Apple Distribution、Developer ID Application 证书和中间证书。
- **发布方式：Ad Hoc**（一年最多 100 台设备）：
  1. iPhone 的 Safari 打开 get.infer.ing →「登记这台 iPhone」→ 装描述文件 → iPhone 把 UDID 发到 `media.infer.ing/ios/enroll`（限大小、限频、最多 300 条，只进等待名单）。
  2. `node scripts/ios/devices.mjs` 看等待名单；确认后 `--approve <UDID 前几位>` 登记到苹果。
  3. `node scripts/ios/release.mjs`：用全部已登记设备重新生成 Ad Hoc 描述文件 → 构建签名 → 传 `Hazel-x.y.z-ios.ipa` 和安装清单 → `latest.json` 的 `ios.install` 是 `itms-services://` 链接。**新登记的设备要重新发一次才能装。**一台都没登记时自动出未签名包（Sideloadly 装）。
- **还没验证**：签名那条路要等第一台设备登记；真 iPhone 上还没装过；iOS 应用内更新还没做。
