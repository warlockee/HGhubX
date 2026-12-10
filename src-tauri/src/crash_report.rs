//! 崩溃报告：真机上崩了没法现场取日志，所以下次打开应用时，把
//!   · 系统记下的「上次进程是怎么没的」（崩溃 / 原生崩溃 / 无响应 / 内存不足被杀…，安卓 API 30+）、
//!   · WebView 渲染进程崩溃记录、Java 层崩溃堆栈、设备与内存信息（Kotlin 一半见 UpdaterPlugin.kt），
//!   · 崩溃前的诊断日志尾部（含 Rust panic 记录）
//! 打包发到用户自己的服务器（`/diag/report`），成功后标记已上报，不重复发。
//! 只发到当前连接的那台 NAS 服务，不发给任何第三方。

use serde_json::{json, Value};

/// 诊断日志只带最后这么多字节：够看崩溃前几分钟的事，又不至于太大
const LOG_TAIL: usize = 160 * 1024;

fn log_tail() -> String {
    match crate::playback_log::playback_log_read() {
        Ok(text) => {
            let start = text.len().saturating_sub(LOG_TAIL);
            // 别切在 UTF-8 字符中间
            let start = (start..text.len()).find(|&i| text.is_char_boundary(i)).unwrap_or(text.len());
            text[start..].to_string()
        }
        Err(e) => format!("(读诊断日志失败：{e})"),
    }
}

/// 有没有值得上报的东西
fn worth_reporting(info: &Value) -> bool {
    info["exits"].as_array().is_some_and(|a| !a.is_empty())
        || info.get("renderGone").is_some_and(|v| v.is_object())
        || info["javaCrash"].as_str().is_some_and(|s| !s.is_empty())
}

fn build_report(info: Value, log: String) -> Value {
    json!({
        "app": env!("CARGO_PKG_VERSION"),
        "os": std::env::consts::OS,
        "exits": info["exits"],
        "renderGone": info.get("renderGone").cloned().unwrap_or(Value::Null),
        "javaCrash": info.get("javaCrash").cloned().unwrap_or(Value::Null),
        "exitInfoError": info.get("exitInfoError").cloned().unwrap_or(Value::Null),
        "device": info["device"],
        "log": log,
    })
}

/// 有待上报的崩溃就发到 `url`（已带会话前缀的 `/diag/report`），返回是否发了。
/// 非安卓平台目前没有系统级的退出记录，直接返回 false。
#[tauri::command]
pub async fn crash_report_upload(app: tauri::AppHandle, url: String) -> Result<bool, String> {
    #[cfg(target_os = "android")]
    {
        let info: Value = crate::updater::native::call(&app, "exitInfo", json!({})).await?;
        if !worth_reporting(&info) {
            return Ok(false);
        }
        let newest = info["newest"].as_i64().unwrap_or(0);
        let report = build_report(info, log_tail());
        let status = crate::net::post_json(&url, &report).await?;
        if status != 200 {
            return Err(format!("上报失败（HTTP {status}）"));
        }
        let _: Value = crate::updater::native::call(&app, "ackExitInfo", json!({ "newest": newest })).await?;
        crate::playback_log::record("crash_report.sent", json!({ "newest": newest }));
        Ok(true)
    }
    #[cfg(not(target_os = "android"))]
    {
        let _ = (app, url);
        Ok(false)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_reports_when_something_happened() {
        assert!(!worth_reporting(&json!({ "exits": [], "device": {} })));
        assert!(worth_reporting(&json!({ "exits": [{ "reason": 6 }] })));
        assert!(worth_reporting(&json!({ "exits": [], "renderGone": { "at": 1, "crashed": true } })));
        assert!(worth_reporting(&json!({ "exits": [], "javaCrash": "java.lang.IllegalStateException" })));
        assert!(!worth_reporting(&json!({ "exits": [], "javaCrash": "" })));
    }

    #[test]
    fn report_carries_exits_device_and_log() {
        let r = build_report(json!({ "exits": [{ "reason": 5, "reasonName": "CRASH_NATIVE" }], "device": { "model": "X" }, "newest": 9 }), "tail".into());
        assert_eq!(r["exits"][0]["reasonName"], "CRASH_NATIVE");
        assert_eq!(r["device"]["model"], "X");
        assert_eq!(r["log"], "tail");
        assert_eq!(r["app"], env!("CARGO_PKG_VERSION"));
        assert!(r["renderGone"].is_null());
    }
}
