import { invoke, isTauri } from "@tauri-apps/api/core";
import { keyed } from "./connectCode";

/** 崩溃报告（安卓）：上次应用崩溃 / 无响应 / 被系统杀掉时，打开后把系统记录与崩溃前的诊断日志
 *  发到当前连接的服务器（/diag/report，带会话前缀）。成功后原生层标记已上报，不会重复发；失败下次打开再试。
 *  收集与发送都在 Rust（src-tauri/src/crash_report.rs），这里只给出地址。 */
export function crashReportUrl(base: string): string {
  return `${base.replace(/\/+$/, "")}${keyed("/diag/report")}`;
}

export async function uploadCrashReport(base: string): Promise<boolean> {
  if (!isTauri() || !base) return false;
  try {
    return await invoke<boolean>("crash_report_upload", { url: crashReportUrl(base) });
  } catch {
    return false; // 网络不通等：下次打开再试
  }
}
