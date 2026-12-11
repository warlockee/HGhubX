# HGhubX 交接文档（2026-12-10）

换电脑继续开发用。内容包括：代码在哪、怎么构建发版、现在做到哪、还剩什么。

**不在仓库里、新机器上要另外准备的东西**（都不能提交到仓库）：
- `~/.hghubx/`：安卓签名 keystore 和密码。没有它就发不了能覆盖安装的更新包。请先备份到新机器。
- `ssh alien-hub`：服务器的 SSH 配置和密钥。服务器上的 `.env` 和 `.nas-cred` 不要打印或外传。

---

## 1. 项目组成

| 部分 | 位置 | 说明 |
|---|---|---|
| 桌面端 / 安卓端（现役） | `src/`（React + TypeScript）、`src-tauri/`（Rust，Tauri 2） | 界面跑在 WebView 里，Rust 负责接口、媒体代理和日志 |
| 服务端 | `nas-backend/server.mjs`（零依赖 Node） | 跑在 alien-hub 的 Docker 里，对外地址 `https://media.infer.ing`；按需转码 HLS，提供封面、字幕、设备连接码、崩溃报告 |
| 安卓打包与发版 | `scripts/android/` | `release.mjs` 负责打包、签名、上传到 `get.infer.ing`、更新 `latest.json` |
| **Flutter 原型（新）** | `flutter_proto/` | 信息流 + 原生播放器原型，见第 4 节 |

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

# 安卓发版（会自动加版本号、签名、上传、更新 latest.json）
node scripts/android/release.mjs --bump patch --notes "更新说明"
# 发完后把 package.json、src-tauri/Cargo.toml、src-tauri/tauri.conf.json 一起提交，提交信息写 "release: vX.Y.Z"

# 服务端部署（只用这个脚本）
scripts/deploy-server.sh

# 查看用户手机自动上报的崩溃报告
ssh alien-hub 'cd /data/hghubx/deploy && docker compose exec -T hghubx ls -t /data/diag'
ssh alien-hub 'cd /data/hghubx/deploy && docker compose exec -T hghubx cat /data/diag/<文件名>'
```

环境变量见 `scripts/android/env.sh`。JDK 17 和 Android SDK 用 Homebrew 安装，路径为 `/opt/homebrew/...`。

### 约定
- 只推 `origin main`（`warlockee/HGhubX`），**不推 `upstream`**。
- `src-tauri/Cargo.lock` 每次构建都会变，不提交。
- 字幕生成全程在本地，音频和台词不发给任何外部服务。
- 崩溃报告只发到自己的服务器。
- 测试顺序：先派"非盲"的针对性测试员复现用户报过的问题，再做盲测（规程见 `scripts/android/BLIND-TEST.md`）。用户说"别测了直接发"时，直接发版。
- 用户的真机反馈优先于其他测试。

---

## 3. 现役 Tauri 版的进度（最新 v1.3.6）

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
- [ ] iOS 版：没有 Xcode，被卡住。
- [ ] 服务器的转码缓存已经达到 20GB 上限，会自动淘汰最久没看的；需要时可以调大。
- [ ] 提醒：撤销以前在聊天里出现过的 Cloudflare API token。

### 注意事项（踩过的坑）
- 不要为了测试批量调用 `/play`：每次调用都可能拉起一个转码任务，曾经把服务器负载打到 50。
- `.cargo/config.toml` 必须放在仓库根目录才会生效，里面放的是注入 WebView 的 Kotlin 代码，即 `onRenderProcessGone`。
- 直接播放的媒体源必须同时满足两点：在 `src/api.ts` 的 `DIRECT_MEDIA_ORIGINS` 里，并且在 `tauri.conf.json` 的 CSP（`media-src` 和 `connect-src`）里。

---

## 4. Flutter 原型（`flutter_proto/`）

**目的**：验证"原生界面 + 系统播放器（安卓 ExoPlayer、iOS AVPlayer）"在真机上是否比 WebView 方案更流畅、跳转更快、更不烫、更稳定。如果明显更好，再考虑整体迁移，服务端不用改。

### 已完成
- 用 Flutter 3.50.1（`brew install --cask flutter`）创建项目，平台包括 android 和 ios，包名 `com.hghubx.hghubx_flutter`。
- 全部代码在 `lib/main.dart`，约 500 行，依赖 `video_player`、`http`、`shared_preferences`：
  - 连接码登录，会话保存在本地。
  - 竖滑信息流（`PageView`），按 20 部一页加载。
  - 播放器池只保留"当前"和"下一部"两个播放器，其余释放，以控制内存和发热。
  - 每屏先显示自己的封面，播放器就绪后盖上视频画面。
  - 只有当前这一屏有进度条和手势：单击暂停/继续，双击左右两侧 ±10 秒，横滑快进快退（往右滑快进），可拖动进度条，显示缓冲进度。
  - `.m3u8` 地址按 HLS 播放，其余按普通文件播放。
- 安卓清单已加 `INTERNET` 权限。调试版允许明文 http，用于连本机测试服务器。
- 已经构建出调试 APK：`flutter build apk --debug --dart-define=HG_SERVER=http://10.0.2.2:18080`。

### 模拟器实测结果（2026-12-10，alien-hub，AVD `hgflutter`，API 35 x86_64）
- **测试服务器**：登录、信息流、播放、单击暂停/继续、双击 ±10 秒、横滑 ±10 秒、拖进度条都正常；mkv（走 HLS 封装）能播。连刷约 20 部，进程没重启，内存稳定在 PSS 约 290MB。
- **正式服务器**（临时连接码 `flutter-emu-test`，测完已吊销）：
  - 直连 mp4（31 分钟）拖到 22:52，1～3 秒内接着播。
  - 按需转码 HLS（2 小时片）拖到没缓存的 1:21:08 和 17:49，服务端出第一段分别用 2.4 秒和 1.7 秒，画面约 3 秒内恢复，之后连续播放。
  - 关于 503：服务端会先等分片最多 60 秒，超时才回 503；Media3 默认的重试策略会重试 503，所以暂时不用另写重试逻辑。
- 竖滑：拖过半屏以上能稳定翻页。adb 快速短滑偶尔会弹回（18 次里有 1 次），时间点正好是下一部播放器在初始化。可能只是模拟器卡顿，**要在真机上确认**。
- 已修：缓冲转圈出现时会挤窄进度条，现在给转圈固定留了位置。
- 模拟器怎么起（无界面）：`emulator -avd hgflutter -no-window -no-audio -gpu swiftshader_indirect -no-snapshot`。用 `setsid nohup` 启动，会话断了也不会被杀掉。播放中 `uiautomator dump` 用不了，只能截图看。

### 发布与应用内更新（2026-12-10 起）
- 发布位置：get.infer.ing，和现役应用分开。
  - 清单：`https://get.infer.ing/flutter/latest.json`
  - 安装包：`https://get.infer.ing/releases/flutter/HGhubX-Flutter-x.y.z.apk`
  - 服务器上的目录：`/data/hghubx-web/releases/flutter/`。nginx 路由在 `deploy/web/nginx.conf`，用 `deploy/web/deploy.sh` 部署。
- 发版：`source ~/.hghubx-env && node scripts/android/release-flutter.mjs --bump patch --notes "……"`
  - 脚本会自动：改 `pubspec.yaml` 的版本号 → 构建 → 校验包名、版本和正式签名 → 先传 APK 再原子替换清单 → 线上核对。
  - 只保留最近 3 个安装包。
  - 发完把 `flutter_proto/pubspec.yaml` 提交，提交信息写 "release(flutter): vX.Y.Z"。
- 签名：用和现役应用同一套密钥（`~/.hghubx`），配置在 `android/app/build.gradle.kts`。以后发的新版都能直接覆盖安装。
- 应用内更新（`lib/update.dart` 加 `MainActivity.kt`）：
  - 每次启动都会去查清单。
  - 有新版就弹窗，下载后核对大小和 sha256，再交给系统安装器。
  - 第一次更新时，会引导用户打开「安装未知应用」权限。
  - 清单里的 `minVersionCode` 可以强制更新。
- 版本号规则和现役应用相同：versionCode = 主×1000000 + 次×1000 + 修订。
- 已在模拟器上走通：从网站装 0.1.0 → 弹窗 → 下载并校验 → 开权限 → 系统安装 → 变成 0.1.1。

### 怎么跑

```bash
source scripts/android/env.sh
cd flutter_proto
flutter pub get

# 连本机合成测试服务器（模拟器里用 10.0.2.2 访问电脑）
node ../scripts/android/test-server.mjs --port 18080 &   # 连接码写在 /tmp/hg-test-server.json
flutter run --dart-define=HG_SERVER=http://10.0.2.2:18080

# 连正式服务器（默认就是 https://media.infer.ing），打 release 包给真机
flutter build apk --release
```

### TODO（Flutter 原型）
- [x] 在模拟器上连测试服务器跑通：登录、滑动、播放、双击、横滑、拖进度条。
- [x] 用真实长片验证 HLS 按需转码时的跳转（见上面的实测结果）。
- [ ] 真机上确认竖滑会不会偶尔弹回。
- [ ] 往回滑时上一部从头播（播放器池只保留当前和下一部）。要不要记住播放位置，等真机体验后再决定。
- [x] 改用正式签名，发布到 get.infer.ing，加上应用内更新（见上）。
- [ ] 在真机上和 1.3.6 对比：首帧时间、跳转时间、连续刷 10 分钟后的温度和耗电、内存。
- [ ] 格式覆盖：mkv、webm、HEVC、AV1 在 ExoPlayer 下能否直接播放。不能的话由服务端转码兜底；或者换 `media_kit`（基于 libmpv，几乎支持所有格式，但包更大）。
- [ ] 如果决定迁移，还要补：搜索、分类、待播队列、字幕、设备管理（管理员）、应用内更新、崩溃上报。
- [ ] iOS：需要 Xcode。
