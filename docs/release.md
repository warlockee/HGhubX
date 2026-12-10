# 发布安卓新版

用户从 <https://get.infer.ing> 下载安装；已安装的 App 启动几秒后会自己检查新版本（至多每 6 小时一次），
在应用内下载、校验 SHA-256、调起系统安装器完成更新。

## 一条命令发版

```bash
node scripts/android/release.mjs --bump patch --notes "修复了……"     # 升 patch 并发布（也可 minor / major）
node scripts/android/release.mjs --version 1.4.0 --notes "……"          # 指定版本
node scripts/android/release.mjs --dry-run                              # 只构建、签名、校验，不上传（产物在 release-out/）
```

做的事：同步 `package.json` / `tauri.conf.json` / `Cargo.toml` 的版本号并按
`major*1000000 + minor*1000 + patch` 更新 `versionCode`（1.3.0 = 1003000）→ 构建 **arm64** release APK
（只打 arm64，体积小，覆盖现代手机）→ zipalign + apksigner 签名并校验 → `aapt` 核对包名 / 版本 / minSdk →
算 SHA-256 与大小 → 上传到 alien-hub 的 `/data/hghubx-web/releases/`（保留最近 5 个版本），
**最后**才原子替换 `latest.json`。任何一步失败，线上都还是旧版本。
发版后记得把版本号改动提交（`Cargo.lock` 不提交）。

强制更新：`--min-version-code <n>`，当前 versionCode 低于 n 的旧版本会收到不可跳过的更新窗口。

## 站点

- 位置：alien-hub `/data/hghubx-web`（compose 项目 `hghubx-web`，nginx，只监听 `192.168.68.112:17690`），
  外网经 Cloudflare Tunnel 到 `https://get.infer.ing`。
- 页面与 nginx 配置在仓库 `deploy/web/`，改动后运行 `deploy/web/deploy.sh` 部署（不会动 `releases/`）。
- 检查：`node scripts/test-site.mjs`（`SITE_URL=http://192.168.68.112:17690` 可指向内网端口）。
- 清单：`/latest.json`，`{ android: {version, versionCode, url, sha256, size, notes, releasedAt, minVersionCode}, ios: null, macos: null }`；
  App 里的检查地址默认就是它，测试包可在构建时用 `VITE_HGHUBX_UPDATE_URL` 指到别处。

## 签名密钥（务必备份）

`~/.hghubx/release.keystore` 与口令文件 `~/.hghubx/keystore.properties`（权限 600），第一次发版自动生成，**不在仓库里**。
**整个 `~/.hghubx/` 要备份到安全的地方**：Android 只允许同一把密钥签的包覆盖安装，丢了就没法再给已安装的用户做更新，
只能让大家卸载重装。

## 端到端测试（模拟器）

测试用调试包之间用同一把调试签名即可覆盖安装；把测试清单和 APK 放在本机临时静态服务器上，
模拟器里用 `http://10.0.2.2:<端口>/latest.json`（构建时 `VITE_HGHUBX_UPDATE_URL=…`）。
**不要把测试用的更高版本发布到真实网站。**
