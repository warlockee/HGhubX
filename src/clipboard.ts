import { isTauri } from "@tauri-apps/api/core";
import { readText, writeText } from "@tauri-apps/plugin-clipboard-manager";

export async function copyText(text: string): Promise<void> {
  if (isTauri()) {
    await writeText(text);
    return;
  }
  if (!navigator.clipboard?.writeText) {
    throw new Error("当前环境不支持复制，请在应用中重试");
  }
  await navigator.clipboard.writeText(text);
}

/** 读剪贴板（首屏「粘贴」按钮用）。应用里走原生插件——安卓 WebView 的 navigator.clipboard.readText 常被拒绝；浏览器里回落到网页接口。 */
export async function pasteText(): Promise<string> {
  if (isTauri()) return (await readText()) ?? "";
  if (!navigator.clipboard?.readText) throw new Error("当前环境不支持读取剪贴板");
  return navigator.clipboard.readText();
}
