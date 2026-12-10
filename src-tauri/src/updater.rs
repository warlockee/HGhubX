//! 应用内更新（Android）：取清单 → 下载 APK（断点续传、可取消）→ 校验 SHA-256 与大小 → 调起系统安装器。
//!
//! 版本比较、清单解析、冷却时间这些纯逻辑在前端 `src/update.ts`（有单元测试）；
//! 这里只做必须在原生侧完成的事：联网（走 `net`，遵守严格安全模式）、写文件、算哈希、
//! 以及通过应用内的 Tauri mobile 插件（Kotlin `UpdaterPlugin`）调系统安装器。
//!
//! 错误一律返回 `update:<代码>`，前端翻译成人话（见 `friendlyUpdateError`）。

use once_cell::sync::Lazy;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use tauri::plugin::{Builder, TauriPlugin};
use tauri::{Manager, Runtime};

/// 清单默认地址；测试包构建时可用 `VITE_HGHUBX_UPDATE_URL` 覆盖（正式包不设）。
const DEFAULT_MANIFEST: &str = "https://get.infer.ing/latest.json";
/// 比安装包大得多的值，防止清单被篡改成无限大
const MAX_APK_BYTES: u64 = 600 * 1024 * 1024;
const MAX_MANIFEST_BYTES: usize = 256 * 1024;

pub fn manifest_url() -> String {
    option_env!("VITE_HGHUBX_UPDATE_URL")
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(DEFAULT_MANIFEST)
        .to_string()
}

/// 构建时覆盖了更新地址时，那台主机（如模拟器里的 10.0.2.2）在严格模式下也放行。
pub fn override_host() -> Option<String> {
    let raw = option_env!("VITE_HGHUBX_UPDATE_URL")?.trim();
    if raw.is_empty() {
        return None;
    }
    url::Url::parse(raw).ok()?.host_str().map(str::to_string)
}

/// major*1_000_000 + minor*1_000 + patch，与 `scripts/set-version.mjs` 一致。
pub fn version_code_of(version: &str) -> u64 {
    let mut it = version
        .split(['.', '-', '+'])
        .map(|s| s.parse::<u64>().unwrap_or(0));
    let (a, b, c) = (it.next().unwrap_or(0), it.next().unwrap_or(0), it.next().unwrap_or(0));
    a * 1_000_000 + b * 1_000 + c
}

static RECEIVED: AtomicU64 = AtomicU64::new(0);
static TOTAL: AtomicU64 = AtomicU64::new(0);
static CANCEL: AtomicBool = AtomicBool::new(false);
static BUSY: AtomicBool = AtomicBool::new(false);

/// 下载 URL 必须与清单同主机：清单被劫持时，不能把我们带去别的站（哈希本身也会拦住，这是第二道）。
fn resolve_download_url(manifest: &str, raw: &str) -> Result<String, String> {
    let base = url::Url::parse(manifest).map_err(|_| "update:manifest")?;
    let target = base.join(raw.trim()).map_err(|_| "update:manifest")?;
    if target.host_str() != base.host_str() || target.port_or_known_default() != base.port_or_known_default() {
        return Err("update:manifest".into());
    }
    if target.scheme() != "https" && override_host().is_none() {
        return Err("update:manifest".into());
    }
    if !target.path().to_ascii_lowercase().ends_with(".apk") {
        return Err("update:manifest".into());
    }
    Ok(target.to_string())
}

fn valid_sha256(s: &str) -> bool {
    s.len() == 64 && s.bytes().all(|b| b.is_ascii_hexdigit())
}

pub fn sha256_file(path: &Path) -> std::io::Result<(String, u64)> {
    let mut f = std::fs::File::open(path)?;
    let mut h = Sha256::new();
    let mut buf = vec![0u8; 256 * 1024];
    let mut n_total = 0u64;
    loop {
        let n = f.read(&mut buf)?;
        if n == 0 {
            break;
        }
        h.update(&buf[..n]);
        n_total += n as u64;
    }
    Ok((hex(&h.finalize()), n_total))
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

fn updates_dir<R: Runtime>(app: &tauri::AppHandle<R>) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .cache_dir()
        .map_err(|_| "update:disk")?
        .join("updates");
    std::fs::create_dir_all(&dir).map_err(io_err)?;
    Ok(dir)
}

fn io_err(e: std::io::Error) -> String {
    // ENOSPC：磁盘满
    if e.kind() == std::io::ErrorKind::StorageFull || e.raw_os_error() == Some(28) {
        "update:disk".into()
    } else {
        "update:io".into()
    }
}

/// 取清单（走 net 层：遵守严格安全模式、系统代理）。返回原始 JSON，由前端解析校验。
#[tauri::command]
pub async fn update_fetch() -> Result<Value, String> {
    let url = manifest_url();
    let resp = crate::net::get(&url, std::time::Duration::from_secs(12), Some("application/json"), None)
        .await
        .map_err(|e| {
            crate::net::heal_client(&e);
            "update:network".to_string()
        })?;
    if !resp.status().is_success() {
        return Err("update:server".into());
    }
    let bytes = resp.bytes().await.map_err(|_| "update:network".to_string())?;
    if bytes.len() > MAX_MANIFEST_BYTES {
        return Err("update:manifest".into());
    }
    serde_json::from_slice::<Value>(&bytes).map_err(|_| "update:manifest".to_string())
}

#[tauri::command]
pub async fn update_env(app: tauri::AppHandle) -> Result<Value, String> {
    let version = env!("CARGO_PKG_VERSION").to_string();
    let mut code = version_code_of(&version);
    let mut can_install = false;
    #[cfg(target_os = "android")]
    {
        if let Ok(info) = native::call::<Value>(&app, "getInfo", json!({})).await {
            if let Some(c) = info.get("versionCode").and_then(Value::as_u64) {
                code = c;
            }
            can_install = info.get("canInstall").and_then(Value::as_bool).unwrap_or(false);
        }
    }
    let _ = &app;
    Ok(json!({
        "version": version,
        "versionCode": code,
        "native": cfg!(target_os = "android"),
        "canInstall": can_install,
        "manifestUrl": manifest_url(),
    }))
}

#[tauri::command]
pub fn update_progress() -> Value {
    json!({
        "received": RECEIVED.load(Ordering::Relaxed),
        "total": TOTAL.load(Ordering::Relaxed),
        "busy": BUSY.load(Ordering::Relaxed),
    })
}

#[tauri::command]
pub fn update_cancel() {
    CANCEL.store(true, Ordering::Relaxed);
}

struct BusyGuard;
impl Drop for BusyGuard {
    fn drop(&mut self) {
        BUSY.store(false, Ordering::SeqCst);
    }
}

/// 下载并校验。成功返回 APK 的本地路径。已下载且校验通过的直接复用。
#[tauri::command]
pub async fn update_download(
    app: tauri::AppHandle,
    url: String,
    sha256: String,
    size: u64,
    version_code: u64,
) -> Result<String, String> {
    let sha256 = sha256.trim().to_ascii_lowercase();
    if !valid_sha256(&sha256) || size == 0 || size > MAX_APK_BYTES {
        return Err("update:manifest".into());
    }
    let url = resolve_download_url(&manifest_url(), &url)?;
    if BUSY.swap(true, Ordering::SeqCst) {
        return Err("update:busy".into());
    }
    let _guard = BusyGuard;
    CANCEL.store(false, Ordering::SeqCst);
    RECEIVED.store(0, Ordering::Relaxed);
    TOTAL.store(size, Ordering::Relaxed);

    let dir = updates_dir(&app)?;
    let fin = dir.join(format!("HGhubX-{version_code}.apk"));
    let part = dir.join(format!("HGhubX-{version_code}.apk.part"));

    // 上次已经下好并通过校验
    if fin.is_file() {
        match sha256_file(&fin) {
            Ok((h, n)) if h == sha256 && n == size => {
                RECEIVED.store(size, Ordering::Relaxed);
                return Ok(fin.to_string_lossy().into_owned());
            }
            _ => {
                let _ = std::fs::remove_file(&fin);
            }
        }
    }

    let mut retried_416 = false;
    loop {
        let have = std::fs::metadata(&part).map(|m| m.len()).unwrap_or(0);
        let have = if have >= size { 0 } else { have };
        if have == 0 {
            let _ = std::fs::remove_file(&part);
        }
        let range = (have > 0).then(|| format!("bytes={have}-"));
        let mut resp = crate::net::stream_get(&url, range.as_deref()).await.map_err(|e| {
            crate::net::heal_client(&e);
            "update:network".to_string()
        })?;
        let status = resp.status().as_u16();
        if status == 416 && !retried_416 {
            // 本地残留的半截文件和服务器上的对不上：丢掉重来
            retried_416 = true;
            let _ = std::fs::remove_file(&part);
            continue;
        }
        if !(status == 200 || status == 206) {
            return Err("update:server".into());
        }
        // 服务器不支持 Range（回了 200 整个文件）就从头写
        let resume = status == 206 && have > 0;
        let mut file = std::fs::OpenOptions::new()
            .create(true)
            .write(true)
            .append(resume)
            .truncate(!resume)
            .open(&part)
            .map_err(io_err)?;
        let mut done = if resume { have } else { 0 };
        RECEIVED.store(done, Ordering::Relaxed);
        loop {
            if CANCEL.load(Ordering::Relaxed) {
                let _ = file.flush();
                return Err("update:cancelled".into());
            }
            let chunk = match tokio::time::timeout(std::time::Duration::from_secs(30), resp.chunk()).await {
                Ok(Ok(Some(c))) => c,
                Ok(Ok(None)) => break,
                _ => {
                    let _ = file.flush();
                    return Err("update:network".into());
                }
            };
            done += chunk.len() as u64;
            if done > size {
                // 比声明的还大：不是我们要的文件
                drop(file);
                let _ = std::fs::remove_file(&part);
                return Err("update:verify".into());
            }
            file.write_all(&chunk).map_err(io_err)?;
            RECEIVED.store(done, Ordering::Relaxed);
        }
        file.flush().map_err(io_err)?;
        drop(file);
        break;
    }

    // 校验。大小或哈希不对一律丢弃（半截文件续传后不对，下次从头来）
    let part2 = part.clone();
    let check = tokio::task::spawn_blocking(move || sha256_file(&part2))
        .await
        .map_err(|_| "update:io".to_string())?;
    match check {
        Ok((h, n)) if h == sha256 && n == size => {
            std::fs::rename(&part, &fin).map_err(io_err)?;
            Ok(fin.to_string_lossy().into_owned())
        }
        Ok(_) => {
            let _ = std::fs::remove_file(&part);
            Err("update:verify".into())
        }
        Err(e) => Err(io_err(e)),
    }
}

/// 只允许安装本模块自己下载到 updates 目录里的 .apk
fn checked_apk<R: Runtime>(app: &tauri::AppHandle<R>, path: &str) -> Result<PathBuf, String> {
    let dir = updates_dir(app)?.canonicalize().map_err(io_err)?;
    let p = PathBuf::from(path).canonicalize().map_err(|_| "update:io".to_string())?;
    if !p.starts_with(&dir) || p.extension().and_then(|e| e.to_str()) != Some("apk") {
        return Err("update:io".into());
    }
    Ok(p)
}

/// 调起系统安装器。返回 `{status: "started" | "need_permission"}`。
#[tauri::command]
pub async fn update_install(app: tauri::AppHandle, path: String) -> Result<Value, String> {
    let p = checked_apk(&app, &path)?;
    #[cfg(target_os = "android")]
    {
        return native::call::<Value>(&app, "install", json!({ "path": p.to_string_lossy() }))
            .await
            .map_err(|_| "update:install".to_string());
    }
    #[cfg(not(target_os = "android"))]
    {
        let _ = p;
        Err("update:unsupported".into())
    }
}

/// 是否已允许「安装未知应用」
#[tauri::command]
pub async fn update_can_install(app: tauri::AppHandle) -> Result<bool, String> {
    #[cfg(target_os = "android")]
    {
        let v = native::call::<Value>(&app, "getInfo", json!({})).await.map_err(|_| "update:install")?;
        return Ok(v.get("canInstall").and_then(Value::as_bool).unwrap_or(false));
    }
    #[cfg(not(target_os = "android"))]
    {
        let _ = app;
        Ok(false)
    }
}

/// 打开系统里本应用的「安装未知应用」设置页
#[tauri::command]
pub async fn update_open_install_settings(app: tauri::AppHandle) -> Result<(), String> {
    #[cfg(target_os = "android")]
    {
        return native::call::<Value>(&app, "openInstallSettings", json!({}))
            .await
            .map(|_| ())
            .map_err(|_| "update:install".to_string());
    }
    #[cfg(not(target_os = "android"))]
    {
        let _ = app;
        Err("update:unsupported".into())
    }
}

/// 清理已安装（版本号不高于当前）的旧安装包和下载残留。
#[tauri::command]
pub fn update_cleanup(app: tauri::AppHandle, current_code: u64) -> Result<u32, String> {
    let dir = updates_dir(&app)?;
    Ok(cleanup_dir(&dir, current_code))
}

fn cleanup_dir(dir: &Path, current_code: u64) -> u32 {
    let mut removed = 0;
    let Ok(rd) = std::fs::read_dir(dir) else { return 0 };
    for e in rd.flatten() {
        let name = e.file_name().to_string_lossy().into_owned();
        let code = name
            .strip_prefix("HGhubX-")
            .and_then(|s| s.split(".apk").next())
            .and_then(|s| s.parse::<u64>().ok());
        // 认不出的文件、版本不高于当前的都是旧东西
        if code.map_or(true, |c| c <= current_code) && std::fs::remove_file(e.path()).is_ok() {
            removed += 1;
        }
    }
    removed
}

#[cfg(target_os = "android")]
pub(crate) mod native {
    use super::*;
    use tauri::plugin::PluginHandle;

    pub struct Handle(pub PluginHandle<tauri::Wry>);

    pub(crate) async fn call<T: serde::de::DeserializeOwned>(
        app: &tauri::AppHandle,
        cmd: &str,
        payload: Value,
    ) -> Result<T, String> {
        let h = app.try_state::<Handle>().ok_or("插件未注册")?;
        h.0.run_mobile_plugin_async::<T>(cmd, payload)
            .await
            .map_err(|e| e.to_string())
    }
}

/// 应用内插件：Android 上注册 Kotlin `UpdaterPlugin`（scripts/android/templates/UpdaterPlugin.kt）。
pub fn plugin() -> TauriPlugin<tauri::Wry> {
    Builder::<tauri::Wry, ()>::new("hg-updater")
        .setup(|_app, _api| {
            #[cfg(target_os = "android")]
            {
                let handle = _api.register_android_plugin("com.hghubx.app", "UpdaterPlugin")?;
                _app.manage(native::Handle(handle));
            }
            Ok(())
        })
        .build()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn version_code_matches_release_rule() {
        assert_eq!(version_code_of("1.3.0"), 1_003_000);
        assert_eq!(version_code_of("1.10.3"), 1_010_003);
        assert_eq!(version_code_of("2.0.0+hg.1"), 2_000_000);
    }

    #[test]
    fn download_url_must_stay_on_manifest_host() {
        let m = "https://get.infer.ing/latest.json";
        assert_eq!(
            resolve_download_url(m, "releases/HGhubX-1.3.0.apk").unwrap(),
            "https://get.infer.ing/releases/HGhubX-1.3.0.apk"
        );
        assert!(resolve_download_url(m, "https://evil.example/a.apk").is_err());
        assert!(resolve_download_url(m, "http://get.infer.ing/a.apk").is_err());
        assert!(resolve_download_url(m, "/releases/a.zip").is_err());
    }

    #[test]
    fn sha256_checks() {
        let dir = std::env::temp_dir().join(format!("hg-upd-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let f = dir.join("HGhubX-1000000.apk");
        std::fs::write(&f, b"abc").unwrap();
        let (h, n) = sha256_file(&f).unwrap();
        assert_eq!(h, "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
        assert_eq!(n, 3);
        assert!(valid_sha256(&h));
        assert!(!valid_sha256("xyz"));
        // 清理：<= 当前版本的删掉，更新的保留
        std::fs::write(dir.join("HGhubX-1003001.apk"), b"x").unwrap();
        assert_eq!(cleanup_dir(&dir, 1_003_000), 1);
        assert!(dir.join("HGhubX-1003001.apk").exists());
        let _ = std::fs::remove_dir_all(&dir);
    }
}
