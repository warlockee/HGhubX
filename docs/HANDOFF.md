# 榛子 Hazel 交接文档（2026-12-11 更新）

换电脑继续开发用。内容包括：代码在哪、怎么构建发版、现在做到哪、还剩什么。

**名字与视觉**：产品原名 HGhubX，1.6.0 起叫 **Hazel**（中文名 **榛子**）。安卓 / iPhone / Mac 的应用标识统一为 `com.aimesh.player`（和旧版不能覆盖安装；目前没有外部用户，所以没做迁移）。桌面上的应用名跟系统语言：中文「榛子」，其他「Hazel」；Windows / Mac 叫 Hazel。视觉是「暖榛」方案：标志、色板、图标生成脚本都在 `brand/`（`brand/palette.md`；改标志后跑 `bash brand/gen.sh`），应用里的色板在 `flutter_proto/lib/brand.dart`。仓库名、服务器目录（`/data/hghubx*`）、签名密钥（`~/.hghubx`）、mbp 上的 `~/hghubx-build` 等基础设施名字没改。

**不在仓库里、新机器上要另外准备的东西**（都不能提交到仓库）：
- `~/.hghubx/`：安卓签名 keystore 和密码。没有它就发不了能覆盖安装的更新包。请先备份到新机器。
- `ssh alien-hub`：服务器的 SSH 配置和密钥。服务器上的 `.env` 和 `.nas-cred` 不要打印或外传。

---

## 1. 项目组成

| 部分 | 位置 | 说明 |
|---|---|---|
| **安卓端（1.4.0 起）** | `flutter_proto/`（Flutter + ExoPlayer） | 原生界面 + 系统播放器，见第 4 节。目录名是历史遗留，就是正式安卓版 |
| 桌面端；安卓 1.3.x | `src/`（React + TypeScript）、`src-tauri/`（Rust，Tauri 2） | 界面跑在 WebView 里，Rust 负责接口、媒体代理和日志。安卓 1.3.6 是最后一个 Tauri 版 |
| 服务端 | `nas-backend/server.mjs`（零依赖 Node） | 跑在 alien-hub 的 Docker 里，对外地址 `https://media.infer.ing`；按需转码 HLS，提供封面、字幕、设备连接码、崩溃报告 |
| 安卓打包与发版 | `scripts/android/` | `release.mjs`（Flutter 版）打包、校验签名、上传到 `get.infer.ing`、更新 `latest.json`；旧的 Tauri 版是 `release-tauri.mjs` |

### 服务端接口要点
- 只有一个接口入口：`POST /api/edge/request`。请求体是信封 `{method, path, body(base64 JSON), content_type}`，请求头带 `Authorization: Bearer <会话>`。
- 登录：`/api/account/loginByPassword`，参数 `{username, password: 连接码}`，返回 `token`。
- 列表：`/api/videos?page=&size=`。
- 播放地址：`/api/videos/<id>/play?ep=1`。
  - 返回的 `video_url` 是 `https://media.infer.ing/k/<会话>/media/file/…mp4`（直接播放）或 `…/media/hls/<id>/<ep>/index.m3u8`（按需转码）。
  - 会话放在路径里，所以播放器不用额外带请求头。

---

## 2. 常用操作

```bash
# 前端 / Rust 测试
npm test                                   # 见 package.json 里的各个 test:* 脚本
cd src-tauri && cargo test --lib           # 目前 54 个全部通过

# 安卓发版（Flutter 版；会自动改 pubspec.yaml 版本号、构建 arm64、校验签名、上传、更新 latest.json）
source ~/.hghubx-env && node scripts/android/release.mjs --bump patch --notes "更新说明"
# 发完把 flutter_proto/pubspec.yaml 提交，提交信息写 "release: vX.Y.Z"

# 服务端部署（只用这个脚本）
scripts/deploy-server.sh

# 查看用户手机自动上报的崩溃报告
ssh alien-hub 'cd /data/hghubx/deploy && docker compose exec -T hghubx ls -t /data/diag'
ssh alien-hub 'cd /data/hghubx/deploy && docker compose exec -T hghubx cat /data/diag/<文件名>'
```

环境变量：alien-hub 上是 `~/.hghubx-env`（工具链在 `~/.local/opt`：JDK 17、Android SDK、Flutter、Node）；Mac 上是 `scripts/android/env.sh`。
长时间跑的东西（模拟器、测试服务器、构建）放在 tmux 会话 `hgdev` 里：会话断开时 `setsid nohup` 起的进程也会被一起杀掉。

### 约定
- 只推 `origin main`（`warlockee/HGhubX`），**不推 `upstream`**。
- `src-tauri/Cargo.lock` 每次构建都会变，不提交。
- 字幕生成全程在本地，音频和台词不发给任何外部服务。
- 崩溃报告只发到自己的服务器。
- 测试顺序：先派"非盲"的针对性测试员复现用户报过的问题，再做盲测（规程见 `scripts/android/BLIND-TEST.md`）。用户说"别测了直接发"时，直接发版。
- 用户的真机反馈优先于其他测试。

---

## 3. Tauri 版（安卓 1.3.6 是最后一版；桌面仍在用）

### 近期已完成
- **1.3.4**：
  - 安卓崩溃自动上报：用到系统记录的退出原因（ApplicationExitInfo）、WebView 渲染进程崩溃记录、Java 崩溃堆栈和诊断日志尾部，上报到 `/diag/report`。
  - WebView 渲染进程崩溃后自动重启应用。
  - 双击左右两侧 ±10 秒、横滑快进快退（往右滑快进）。
  - 修复上滑换片时残留上一部画面。
- **1.3.5**：
  - 长片跳转加速：安卓上视频直接从 `media.infer.ing` 播放，不再经过应用内代理；HLS 跳到未缓冲位置时对齐到分片开头；服务端改用 `superfast` 预设。
  - 发热优化：只有当前这一屏有进度条，屏幕外的闪光占位动画不再无限循环。
- **1.3.6**：修复播放中偶发闪退。
  - 原因：崩溃报告显示是 `OutOfMemoryError`。视频的 CORS 预检（OPTIONS）被代理当成普通请求转发，把整个文件（300～400MB）读进了内存。
  - 修法：预检请求在本地直接回 204；整片文件即使没带 Range 也按 `bytes=0-` 只取一段；补上 mkv、avi 等扩展名。见 `src-tauri/src/lib.rs`、`src-tauri/src/media.rs`。

### TODO（Tauri 版）
- [ ] 等用户反馈 1.3.6 是否还会闪退；如果还有，去 `/data/diag` 看报告。
- [ ] 直接播放 mp4 时，跳转对齐到关键帧（目前只有 HLS 做了对齐）。
- [ ] 播放进度每次变化都会让信息流里所有片子的组件重新渲染，可以再优化以降低发热。
- [ ] HLS 跳到目标分片前还有约 1 秒的网络和调度延迟。
- [ ] `copy` 模式的 HLS 仍然是顺序生成。
- [ ] 小问题：设置页措辞、设备列表换行、搜索结果卡片缺片长、`home-queue` 测试偶尔不稳定。
- [ ] iOS 版：见第 6 节。现在只有未签名测试包（Sideloadly 装）；等 App Store Connect API key 放到 mbp 后改成签名的 Ad Hoc 包。
- [ ] 服务器的转码缓存已经达到 20GB 上限，会自动淘汰最久没看的；需要时可以调大。
- [ ] 提醒：撤销以前在聊天里出现过的 Cloudflare API token。

### 注意事项（踩过的坑）
- 不要为了测试批量调用 `/play`：每次调用都可能拉起一个转码任务，曾经把服务器负载打到 50。
- `.cargo/config.toml` 必须放在仓库根目录才会生效，里面放的是注入 WebView 的 Kotlin 代码，即 `onRenderProcessGone`。
- 直接播放的媒体源必须同时满足两点：在 `src/api.ts` 的 `DIRECT_MEDIA_ORIGINS` 里，并且在 `tauri.conf.json` 的 CSP（`media-src` 和 `connect-src`）里。

---

## 4. 安卓 Flutter 版（`flutter_proto/`，1.4.0 起）

**现状（2026-12-11）**：**1.4.1 已发布**到 `get.infer.ing/latest.json`，1.3.6 用户会收到应用内更新提示。
- 1.4.0 也发出去过约 20 分钟，有打包问题：插件自带的 x86_64 / armeabi-v7a 小库进了包，支持这些架构的设备会按那个架构安装，找不到 libflutter.so，一打开就闪退。arm64 手机不受影响，1.3.6 本来就只支持 arm64。1.4.1 只打 arm64（`build.gradle.kts` 按 `target-platform` 去掉其他架构），`release.mjs` 也加了检查。
- 发布前做了：定向测试（真实服务器，覆盖升级、长片拖动、连刷、内存）；盲测 9 轮，覆盖新手、待播队列、管理员、磨人、字幕、日常，全部通过。待播队列测了 4 轮才过，过程中重写了首页播放顺序模型，见 `home.dart` 顶部注释。
- 最后用模拟器走了真实升级路径：1.3.6 → 应用内提示 → 下载、校验 → 开安装权限 → 系统安装 → 1.4.1，免输码，收藏和历史都在，续播位置对。
- 机器限制：`user.slice` 内存上限 6.5GB。模拟器约 3.7GB（跑 arm64 正式包时更多），gradle 守护进程约 2.3GB，同时开会被内核 OOM 杀掉，systemd 还会把整个 tmux 窗格一起停掉。构建完先 `./gradlew --stop`；被 OOM 过的 tmux 窗口别再用，新开一个。

**为什么换**：原型在真机上流畅度明显好于 WebView 版（用户 2026-12-10 确认）。服务端不用改。

### 结构（`lib/`）
| 文件 | 内容 |
|---|---|
| `main.dart` | 外壳：输码登录、三个标签（首页 / 搜索 / 我的）、返回键链、启动后崩溃上报和查更新 |
| `api.dart` | 接口封装（信封、`/k/<会话>/…` 路径类接口、会话失效回到输码页） |
| `store.dart` | 本地状态（收藏、历史、搜索历史、待播队列、设置），存在 SharedPreferences；**第一次启动从 1.3.x 迁移** |
| `feed.dart` | 竖滑信息流 + 播放器池（当前 + 下一部，下一部停稳 2.5 秒后才建）+ 全部手势 + 全屏 + 字幕 + 详情 + 「从别处点进来的播放页」 |
| `home.dart` / `library.dart` | 首页（打乱、续播、队列插队、片库更新提示）/ 片库与待播队列页 |
| `search.dart` / `profile.dart` | 搜索 / 我的、设置、设备管理 |
| `subtitles.dart` | 服务端字幕：状态轮询、显示、菜单 |
| `update.dart` / `crash.dart` / `native.dart` | 应用内更新 / 崩溃上报 / 原生通道 |
原生部分在 `android/app/src/main/kotlin/com/hghubx/app/MainActivity.kt`：安装更新包、ApplicationExitInfo + Java 崩溃堆栈、读旧版数据、横竖屏和物理朝向、震动。

### 从 1.3.x 升级（包名 `com.hghubx.app`、同一套签名、versionCode 1004000 > 1003006）
- 登录：读旧版 `dataDir/session.json` + `source.json`（origin 要和 base 一致），不用重新输码。读完删掉这两个文件。
- 收藏 / 历史 / 搜索历史 / 队列 / 设置 / 深浅色：旧版存在 WebView 的 localStorage（源 `http://tauri.localhost`）。原生层建一个隐藏 WebView，用同一个源加载空白页，执行 JS 读出来。旧 WebView 数据不删。
- 崩溃上报的「已报到哪」沿用旧版 SharedPreferences `hghubx_diag`，不会重复上报。
- 模拟器实测（2026-12-11）：1.3.6 登录、收藏 2 部、看一部到 0:15 → 覆盖装 1.4.0 → 免输码，收藏 2、历史 1，首页停在那部的 0:15。
  - 注意：旧版 localStorage 落盘有延迟；进程被硬杀（比如模拟器被杀）时最后的改动可能没落盘。正常升级没问题。

### 和旧版的差别
- 没做（服务端本来就是空的）：评论、点赞、关注、帖子、话题、排行、分享、多集切换、HEVC 开关、严格安全模式、网络诊断、播放诊断日志。
- 新增：详情页能「加入待播」，播放页右侧有「待播」按钮；返回键在片库、字幕菜单里也能正常关闭。
- 应用内更新查 `https://get.infer.ing/latest.json`（和旧版同一个清单），所以 1.3.6 用户会被提示更新到 1.4.0。

### 测试
- 发版：`node scripts/android/release.mjs --bump patch --notes-file …`。发完提交 `flutter_proto/pubspec.yaml`。
- 测试包（连本机合成测试服务器）：`flutter build apk --debug --target-platform android-x64 --dart-define=HG_SERVER=http://10.0.2.2:18080`；`node scripts/android/test-server.mjs --port 18080`（连接码在 `/tmp/hg-test-server.json`）。
- 模拟器：`emulator -avd hgflutter`（5554）和 `hgflutter2 -port 5556`，都放在 tmux `hgdev` 里起。`scripts/android/ui.sh` 照常用（包名同一个）。
- 模拟器镜像是 google_apis，`adb root` 可以看 `/data/data/com.hghubx.app`。
- 拖进度条、长按这类要「先按住再动」的手势，用 `adb shell input motionevent DOWN/MOVE/UP`，`input swipe` 一上来就移动，会被当成翻页。

### 原型阶段的记录（2026-12-10）
- 正式服务器：直连 mp4（31 分钟）拖到 22:52，1～3 秒内接着播；按需转码 HLS（2 小时片）拖到没缓存的位置，服务端出第一段 1.7～2.4 秒，画面约 3 秒内恢复。
- 503：服务端会先等分片最多 60 秒，超时才回 503；Media3 默认会重试 503。
- 原型曾单独发布在 `get.infer.ing/flutter/latest.json`（包名 `com.hghubx.hghubx_flutter`，0.1.1），现在不再更新；nginx 路由还在。

### TODO
- [ ] 真机上确认竖滑会不会偶尔弹回（模拟器上 18 次里有 1 次）。
- [ ] 往回滑时上一部从头播？现在会按观看历史续播，等真机体验再定。
- [ ] 格式覆盖：webm、AV1 等 ExoPlayer 放不了的，服务端已经转码兜底；真机上再确认。

## 5. 桌面 Flutter 版（Windows + macOS，同一个 `flutter_proto/`，2026-12-11 起）

界面和操作照旧版桌面端（Tauri）做。播放逻辑（`feed.dart` 的 `Slot`）、首页播放顺序（`home.dart`）、片库、搜索、我的、设置和安卓共用；桌面专属的在 `lib/desktop/`：
| 文件 | 内容 |
|---|---|
| `shell.dart` | 外壳：44px 自绘标题栏（macOS 用系统红绿灯，`macos/Runner/MainFlutterWindow.swift` 里垂直居中）、侧边栏（完整 / 图标 / 隐藏）、主区域里的子导航（`pageNavKey`，叠加页面不盖住标题栏和侧边栏）、全局快捷键、`deskInit()` |
| `player.dart` | `FeedView` 在桌面上的 State（`FeedView.createState` 按平台选）：控制条、右侧按钮列、自动隐藏、滚轮、快捷键、锁定、影院、全屏 |
| `state.dart` | 全屏 / 影院 / 侧边栏 / 片库抽屉的全局状态，键盘分发（后注册的先处理） |
| `theme.dart` | 旧版的色板（`Tok`）和 `isDesktop` |
| `mpv_backend.dart` | video_player → mpv（media_kit）。从 video_player_media_kit 拷来改：没有声音设备时静音照放（`audio-fallback-to-null`）、网络缓存、音频设备报错不算播放失败 |
| `update.dart` | 应用内更新：`latest.json` 的 `windows`（Inno Setup 安装程序，`/SILENT` 静默装，装完自动重开）/ `macos`（`.app` 的 zip，退出后脚本替换再打开） |
| `crashlog.dart` | 没接住的 Dart 异常记到 `crash.log`，下次启动由 `crash.dart` 发到自己的服务器 |

- 首页右侧片库抽屉 = `LibraryPage(onClose: …)`（嵌入模式，不 `Navigator.pop`）。
- Windows 安装到 `%LOCALAPPDATA%\Programs\Hazel`（不要管理员），AppId 是新的。安装程序会静默卸掉旧的 Tauri 版。
- macOS：不开沙盒（要读旧版数据、自己替换 .app），bundle id `com.hghubx.app`，最低 macOS 12，通用二进制。没有开发者证书，只做临时签名：第一次打开要右键→打开（下载页写了）；应用内更新下的文件没有隔离标记，之后不会再拦。
- Windows 没有代码签名证书：SmartScreen 第一次会提示「更多信息 → 仍要运行」。
- 播放器踩过的坑（都由 CI 冒烟测试抓到）：
  - 没显卡 / 显卡不支持某种编码时 mpv 报「Failed to allocate AVHWDeviceContext」，它自己会换软件解码，但 media_kit 当错误报出来 → `mpv_backend.dart` 的 `_benign` 过滤掉（还有音频设备）。
  - macOS 给不出 OpenGL 像素格式（虚拟机）时 media_kit 建硬件纹理会直接崩 → 第一次放视频前写 `hwaccel_trying` 标记，放起来后写 `hwaccel_ok`；启动时标记还在就写 `hwaccel_off`，以后用软件渲染。
- 冒烟模式（`lib/desktop/smoke.dart`，只在设置 `HGHUBX_SMOKE_*` 环境变量时生效）：自动登录测试服务器，放起来后写报告；CI 里配合 `test-server.mjs --quick --info`。

### 发版
`node scripts/desktop/release.mjs --bump minor --notes-file …`：改 `pubspec.yaml` 版本并提交推送 → Windows 在 `.github/workflows/desktop.yml` 构建（只手动触发，约 5 分钟，带冒烟测试），**macOS 同时在自己的 MacBook Pro 上构建**（ssh 别名 `mbp`，M1 Max；在单独的克隆 `~/hghubx-build` 里跑 `scripts/desktop/build-mac.sh`，产物在 `~/hghubx-out/<版本>`，约 1.5 分钟；冒烟测试用 bundle id `com.hghubx.smoke` 的副本，和真装的数据分开，要求真机硬件渲染正常；测试时那台 Mac 屏幕上会弹出窗口半分钟）。mbp 连不上会自动改用 CI 构建 macOS；`--mac-ci` 强制用 CI→ 下载产物校验 → 传到 `get.infer.ing/releases/` → 改 `latest.json` 的 `windows` / `macos`（`release-lib.mjs` 的 `desktopEntries`；安卓发版脚本会原样保留这两个键）。`--dry-run` 不上传；`--run-id` 复用某次 CI（没跑完会等）。GitHub 的 macOS 机器紧张时任务会排队 15 分钟后「没分到机器」失败，脚本会自动只重跑那一项，最多 3 次；真的构建或测试失败才停。安卓和桌面共用版本号。
下载页（`deploy/web/site`）在电脑上显示「电脑版」：按系统放主按钮，macOS 给 dmg（清单里 `macos.dmg`）。

### 本机测试（Linux 构建，界面和 Win/mac 一样）
- 工具链：`source ~/.hghubx-desk-env`（micromamba 环境 `~/.local/opt/desk`：clang、cmake、ninja、libmpv、xdotool）。`flutter build linux --debug --dart-define=HG_SERVER=http://127.0.0.1:18080`。
- 显示：自己起的 Xvfb `:55`（`~/.local/opt/xvfb`，从 deb 解出来的；它固定找 `/usr/bin/xkbcomp`，二进制里改成了 `/tmp/xk`，要有 `ln -s ~/.local/opt/xvfb/usr/bin /tmp/xk`）。中文字体放在 `XDG_DATA_HOME/fonts`。截图 `/usr/bin/ffmpeg -f x11grab -i :55 -frames:v 1 x.png`，操作用 `xdotool`。
- 软件渲染很慢，第一帧要几十秒；热重启会让 media_kit 崩，改完重新 `flutter run`。

### TODO
- [ ] 真机（Windows、Mac）上过一遍：播放、快捷键、滚轮、全屏、更新、从旧版迁移。
- [ ] 旧版桌面端的「内置 NAS（本机媒体文件夹）」没有移植，等用户说要不要。

## 6. iOS 版（同一个 `flutter_proto/`，2026-12-11 起）
- 在 mbp 上构建（Xcode 27）。**bundle id `com.aimesh.player`**：`com.hghubx.app` 被别的团队占了；产品以后要改名，所以 id 里不带产品名（用户要求）。和桌面、安卓共用版本号。
- 和安卓的差别：转屏用 `SystemChrome.setPreferredOrientations`、震动用 `HapticFeedback`；手机实际朝向（横过来自动全屏）由 `ios/Runner/AppDelegate.swift` 的 `HGNative` 通过 `hghubx/native` 通道报 `physical`。装 APK、旧版数据迁移、退出原因这些安卓专用的在 iOS 上不调。
- iOS 上 `Platform.environment` 是空的：冒烟测试的服务器地址和连接码用 `--dart-define` 编进去（`lib/desktop/smoke.dart`）。`scripts/ios/sim-smoke.sh` 在 mbp 的模拟器里跑：登录、放视频、截图。
- **苹果账号**：团队 WYX5C275B5。App Store Connect API key（Admin）在 mbp 的 `~/.appstoreconnect/`（`hghubx.json` 存 Key ID / Issuer ID）。`scripts/ios/asc.mjs` 在 mbp 上调 API。签名钥匙串 `~/Library/Keychains/hghubx-signing.keychain-db`（密码文件 `~/.appstoreconnect/hghubx-keychain.pass`），里面有 Apple Distribution 证书（到 2027-12-11）和 WWDR G3、Developer ID G2 中间证书。
- **发布方式：Ad Hoc**（用户选的；用户不多，一年最多 100 台设备）：
  1. 用户在 iPhone 的 Safari 打开 get.infer.ing →「登记这台 iPhone」→ 装描述文件（`site/ios/enroll.mobileconfig`，描述文件服务）→ iPhone 把 UDID 发到 `media.infer.ing/ios/enroll`（nas-backend，不用登录；限大小、限频、最多 300 条，只进等待名单 `/data/ios-devices.json`）。
  2. `node scripts/ios/devices.mjs` 看等待名单；确认是自己人后 `--approve <UDID 前几位>` 登记到苹果。
  3. `node scripts/ios/release.mjs`：用全部已登记设备重新生成 Ad Hoc 描述文件 → 构建、签名（`build-ipa.sh` 第三个参数）→ 传 `Hazel-x.y.z-ios.ipa` 和安装清单 `Hazel-x.y.z-ios.plist` → `latest.json` 的 `ios.install` 是 `itms-services://` 链接，下载页在 iPhone 上显示「安装」。**新登记的设备要重新发一次才能装。**
  一台设备都没登记时 release.mjs 自动出未签名包（`-ios-unsigned.ipa`，Sideloadly 装）。
- **还没验证**：签名那条路要等第一台设备登记后才能真正跑；真 iPhone 上还没装过（横屏自动全屏没测）；应用内更新在 iOS 上还没做（打算提示后打开安装链接）。
- **Mac 签名公证**：Developer ID 签名 + hardened runtime + 公证并钉票据（app 和 dmg），见 `scripts/desktop/build-mac.sh`。
