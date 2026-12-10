/** 应用内更新的流程编排（Android）：检查 → 弹窗 → 下载（进度 / 取消 / 重试）→ 校验 → 调系统安装器；
 *  没开「安装未知应用」时先引导去设置，回到应用后自动继续。纯逻辑在 update.ts，联网与原生在 Rust（updater.rs）。 */
import { invoke } from "@tauri-apps/api/core";
import { useSyncExternalStore } from "react";
import {
  friendlyUpdateError, isCancelled, isSnoozed, loadMemo, onLaunch, parseRelease, saveMemo, shouldAutoCheck, snooze, verdictFor,
  type Release, type UpdateMemo,
} from "./update";

export type Phase = "closed" | "available" | "downloading" | "permission" | "installing" | "error";
export type UpdateState = {
  phase: Phase;
  release: Release | null;
  current: { version: string; code: number } | null;
  /** 当前版本低于 minVersionCode：不能跳过 */
  forced: boolean;
  received: number;
  total: number;
  error: string;
};
type Env = { version: string; versionCode: number; native: boolean; canInstall: boolean };

const initial: UpdateState = { phase: "closed", release: null, current: null, forced: false, received: 0, total: 0, error: "" };
let state: UpdateState = initial;
const listeners = new Set<() => void>();
const set = (patch: Partial<UpdateState>) => { state = { ...state, ...patch }; listeners.forEach((l) => l()); };
export const getUpdateState = () => state;
export const useUpdateState = (): UpdateState => useSyncExternalStore((l) => { listeners.add(l); return () => { listeners.delete(l); }; }, getUpdateState, getUpdateState);
/** 仅测试用：回到初始状态 */
export const resetUpdateState = () => { stopWatch(); stopPoll(); env = null; apkPath = ""; state = initial; listeners.forEach((l) => l()); };

const store = (): Storage | null => { try { return window.localStorage; } catch { return null; } };
const readMemo = (code: number): UpdateMemo => onLaunch(loadMemo(store()), code);
const writeMemo = (m: UpdateMemo) => saveMemo(store(), m);

let env: Env | null = null;
async function getEnv(): Promise<Env> {
  if (!env) env = await invoke<Env>("update_env");
  return env;
}

export type CheckResult = "available" | "latest" | "snoozed" | "skipped" | "busy" | "error";

/** 检查更新。manual=设置页手动点：不受 6 小时间隔与「以后再说」限制，并把失败原因返回给界面。 */
export async function checkForUpdate(manual: boolean, now = Date.now()): Promise<{ result: CheckResult; message?: string }> {
  if (state.phase !== "closed") return { result: "busy" };
  try {
    const e = await getEnv();
    let memo = readMemo(e.versionCode);
    if (!manual && !shouldAutoCheck(memo, now)) return { result: "skipped" };
    const raw = await invoke<unknown>("update_fetch");
    memo = { ...memo, lastCheckAt: now };
    const parsed = parseRelease(raw, "android");
    if (!parsed.ok) {
      writeMemo(memo);
      // 这个平台还没发布：当作没有更新；其余（坏数据）才算失败
      if (/还没有发布/.test(parsed.reason)) return { result: "latest" };
      return manual ? { result: "error", message: friendlyUpdateError("update:manifest") } : { result: "skipped" };
    }
    const release = parsed.release;
    const verdict = verdictFor(release, e.versionCode);
    if (verdict === "none") { writeMemo(memo); return { result: "latest" }; }
    if (verdict === "optional" && !manual && isSnoozed(memo, release.versionCode, now)) { writeMemo(memo); return { result: "snoozed" }; }
    writeMemo(memo);
    if (state.phase !== "closed") return { result: "busy" };
    set({ ...initial, phase: "available", release, current: { version: e.version, code: e.versionCode }, forced: verdict === "forced" });
    return { result: "available" };
  } catch (err) {
    return manual ? { result: "error", message: friendlyUpdateError(err) } : { result: "error" };
  }
}

/** 启动后延迟几秒自动检查，不影响首屏；顺便清理已安装版本留下的旧安装包 */
export function initAutoUpdate(delayMs = 6000): () => void {
  const t = window.setTimeout(async () => {
    try {
      const e = await getEnv();
      writeMemo(readMemo(e.versionCode));
      await invoke("update_cleanup", { currentCode: e.versionCode }).catch(() => {});
      await checkForUpdate(false);
    } catch { /* 自动检查失败不打扰用户 */ }
  }, delayMs);
  return () => window.clearTimeout(t);
}

/* ——— 下载 ——— */
let poll: number | undefined;
const stopPoll = () => { if (poll) { window.clearInterval(poll); poll = undefined; } };
let apkPath = "";

export async function startUpdate(): Promise<void> {
  const r = state.release;
  if (!r || state.phase === "downloading") return;
  set({ phase: "downloading", error: "", received: 0, total: r.size });
  stopPoll();
  poll = window.setInterval(() => {
    invoke<{ received: number; total: number }>("update_progress")
      .then((p) => { if (state.phase === "downloading") set({ received: p.received, total: p.total || r.size }); })
      .catch(() => {});
  }, 300);
  try {
    apkPath = await invoke<string>("update_download", { url: r.url, sha256: r.sha256, size: r.size, versionCode: r.versionCode });
  } catch (err) {
    stopPoll();
    if (isCancelled(err)) set({ phase: "available", received: 0, error: "" });
    else set({ phase: "error", error: friendlyUpdateError(err) });
    return;
  }
  stopPoll();
  set({ received: r.size, total: r.size });
  await install();
}

export async function cancelDownload(): Promise<void> {
  await invoke("update_cancel").catch(() => {});
}

/* ——— 安装 ——— */
async function install(): Promise<void> {
  try {
    const res = await invoke<{ status: string }>("update_install", { path: apkPath });
    if (res.status === "need_permission") { set({ phase: "permission" }); startWatch(); }
    else { stopWatch(); set({ phase: "installing" }); }
  } catch (err) {
    stopWatch();
    set({ phase: "error", error: friendlyUpdateError(err) });
  }
}

/** 重新调起系统安装器（用户在安装界面点了取消、或没看到界面时） */
export const reopenInstaller = () => install();

export async function openInstallSettings(): Promise<void> {
  try { await invoke("update_open_install_settings"); }
  catch (err) { set({ phase: "error", error: friendlyUpdateError(err) }); }
}

/* 回到应用后（可见 / 获得焦点 / 定时）检查是否已授权，授权了就自动继续安装 */
let watchTimer: number | undefined;
let watching = false;
const probe = async () => {
  if (state.phase !== "permission") { stopWatch(); return; }
  try {
    if (await invoke<boolean>("update_can_install")) { stopWatch(); await install(); }
  } catch { /* 下次再试 */ }
};
/* 刚从系统设置回来时窗口还没真正拿到前台，这时调起安装器会被系统当作「后台启动」拦掉；
   所以等页面可见且有焦点、再稍等一会儿才继续（定时探测同理）。 */
const foreground = () => document.visibilityState === "visible" && (typeof document.hasFocus !== "function" || document.hasFocus());
let settleTimer: number | undefined;
const onVisible = () => {
  if (document.visibilityState !== "visible") return;
  window.clearTimeout(settleTimer);
  settleTimer = window.setTimeout(() => { if (foreground()) void probe(); }, 800);
};
function startWatch() {
  if (watching) return;
  watching = true;
  document.addEventListener("visibilitychange", onVisible);
  window.addEventListener("focus", onVisible);
  watchTimer = window.setInterval(() => { if (foreground()) void probe(); }, 1500);
}
function stopWatch() {
  if (!watching) return;
  watching = false;
  document.removeEventListener("visibilitychange", onVisible);
  window.removeEventListener("focus", onVisible);
  window.clearTimeout(settleTimer);
  if (watchTimer) window.clearInterval(watchTimer);
  watchTimer = undefined;
}

/* ——— 关闭 ——— */
/** 「以后再说」：同一版本 24 小时内不再自动弹出。强制更新不能跳过。 */
export function dismissUpdate(): void {
  if (state.forced && state.phase !== "closed") return;
  const r = state.release, c = state.current;
  if (r && c && (state.phase === "available" || state.phase === "error")) writeMemo(snooze(readMemo(c.code), r.versionCode, Date.now()));
  stopWatch();
  set({ ...initial });
}
/** 取消「需要授权」这一步，回到更新说明 */
export function backToAvailable(): void { stopWatch(); set({ phase: "available", error: "" }); }
/** 安装界面已打开后用户关掉提示（不记「以后再说」） */
export function closeInstalling(): void { if (!state.forced) { stopWatch(); set({ ...initial }); } }
