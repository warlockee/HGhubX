/** 应用内更新的纯逻辑（无 UI、无 IPC，Node 里可直接测）：清单解析、版本比较、冷却时间、校验、错误翻译。
 *  联网 / 下载 / 安装由 Rust（src-tauri/src/updater.rs）完成，流程编排见 updateFlow.ts。 */

export type Release = {
  version: string;
  versionCode: number;
  /** 绝对地址，或相对清单地址的路径 */
  url: string;
  sha256: string;
  size: number;
  notes: string;
  releasedAt: string;
  /** 当前 versionCode 低于它时必须更新（不能跳过）；0 = 从不强制 */
  minVersionCode: number;
};

export type ParseResult = { ok: true; release: Release } | { ok: false; reason: string };

const SEMVER = /^\d+\.\d+\.\d+$/;
const SHA256 = /^[0-9a-f]{64}$/;
const isInt = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v);

/** versionCode 规则（与 scripts/set-version.mjs 一致）：major*1_000_000 + minor*1_000 + patch */
export function versionCodeOf(version: string): number | null {
  const m = /^(\d+)\.(\d+)\.(\d+)/.exec(version.trim());
  if (!m) return null;
  const [a, b, c] = [Number(m[1]), Number(m[2]), Number(m[3])];
  if (b > 999 || c > 999) return null;
  return a * 1_000_000 + b * 1_000 + c;
}

/** 解析 latest.json 里的某个平台。缺字段、类型不对、哈希格式不对一律拒绝（宁可不更新也不装来路不明的包）。 */
export function parseRelease(raw: unknown, platform: "android" | "ios" | "macos" = "android"): ParseResult {
  if (!raw || typeof raw !== "object") return { ok: false, reason: "清单不是对象" };
  const e = (raw as Record<string, unknown>)[platform];
  if (e == null) return { ok: false, reason: "这个平台还没有发布" };
  if (typeof e !== "object") return { ok: false, reason: "清单格式不对" };
  const r = e as Record<string, unknown>;
  const version = typeof r.version === "string" ? r.version.trim() : "";
  if (!SEMVER.test(version)) return { ok: false, reason: "版本号无效" };
  if (!isInt(r.versionCode) || r.versionCode <= 0) return { ok: false, reason: "versionCode 无效" };
  if (versionCodeOf(version) !== r.versionCode) return { ok: false, reason: "版本号与 versionCode 对不上" };
  if (typeof r.url !== "string" || !r.url.trim()) return { ok: false, reason: "缺少下载地址" };
  const sha256 = typeof r.sha256 === "string" ? r.sha256.trim().toLowerCase() : "";
  if (!SHA256.test(sha256)) return { ok: false, reason: "SHA-256 无效" };
  if (!isInt(r.size) || r.size <= 0) return { ok: false, reason: "文件大小无效" };
  const min = r.minVersionCode == null ? 0 : r.minVersionCode;
  if (!isInt(min) || min < 0) return { ok: false, reason: "minVersionCode 无效" };
  return {
    ok: true,
    release: {
      version, versionCode: r.versionCode, url: r.url.trim(), sha256, size: r.size,
      notes: typeof r.notes === "string" ? r.notes : "",
      releasedAt: typeof r.releasedAt === "string" ? r.releasedAt : "",
      minVersionCode: min,
    },
  };
}

export type Verdict = "none" | "optional" | "forced";

/** 对比当前 versionCode：没有更高的版本 → none；当前低于 minVersionCode → forced（不可跳过） */
export function verdictFor(release: Release, currentCode: number): Verdict {
  if (release.versionCode <= currentCode) return "none";
  return release.minVersionCode > currentCode ? "forced" : "optional";
}

/* ——— 冷却：自动检查至多每 6 小时一次；「以后再说」同一版本 24 小时内不再弹 ——— */
export const CHECK_INTERVAL_MS = 6 * 3600_000;
export const SNOOZE_MS = 24 * 3600_000;

export type UpdateMemo = {
  lastCheckAt: number;
  snoozedCode: number;
  snoozedUntil: number;
  /** 上次运行时的 versionCode：变了说明刚升级过 */
  runCode: number;
};
export const emptyMemo = (): UpdateMemo => ({ lastCheckAt: 0, snoozedCode: 0, snoozedUntil: 0, runCode: 0 });

export const shouldAutoCheck = (m: UpdateMemo, now: number): boolean =>
  !(m.lastCheckAt > 0 && now >= m.lastCheckAt && now - m.lastCheckAt < CHECK_INTERVAL_MS);

export const isSnoozed = (m: UpdateMemo, versionCode: number, now: number): boolean =>
  m.snoozedCode === versionCode && now < m.snoozedUntil && now >= m.snoozedUntil - SNOOZE_MS;

export const snooze = (m: UpdateMemo, versionCode: number, now: number): UpdateMemo =>
  ({ ...m, snoozedCode: versionCode, snoozedUntil: now + SNOOZE_MS });

/** 启动时调用：应用刚升级过（versionCode 变了）就清掉旧的「以后再说」，不再弹旧提示 */
export function onLaunch(m: UpdateMemo, currentCode: number): UpdateMemo {
  if (m.runCode === currentCode) return m;
  return { ...m, runCode: currentCode, snoozedCode: 0, snoozedUntil: 0 };
}

const MEMO_KEY = "hg-update-memo";
type KV = Pick<Storage, "getItem" | "setItem">;

export function loadMemo(store: KV | null | undefined): UpdateMemo {
  try {
    const raw = store?.getItem(MEMO_KEY);
    if (!raw) return emptyMemo();
    const v = JSON.parse(raw) as Partial<UpdateMemo>;
    const n = (x: unknown) => (typeof x === "number" && Number.isFinite(x) ? x : 0);
    return { lastCheckAt: n(v.lastCheckAt), snoozedCode: n(v.snoozedCode), snoozedUntil: n(v.snoozedUntil), runCode: n(v.runCode) };
  } catch { return emptyMemo(); }
}
export function saveMemo(store: KV | null | undefined, m: UpdateMemo): void {
  try { store?.setItem(MEMO_KEY, JSON.stringify(m)); } catch { /* 存不了就算了 */ }
}

/* ——— 校验 ——— */
export type Verify = { ok: true } | { ok: false; reason: "size" | "sha256" };
/** 下载结果与清单是否一致（Rust 下载时已校验一遍；这里是同一规则的可测版本） */
export function verifyDownload(expected: { sha256: string; size: number }, actual: { sha256: string; size: number }): Verify {
  if (actual.size !== expected.size) return { ok: false, reason: "size" };
  if (actual.sha256.trim().toLowerCase() !== expected.sha256.trim().toLowerCase()) return { ok: false, reason: "sha256" };
  return { ok: true };
}

/* ——— 文案 ——— */
export function formatSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "";
  const mb = bytes / 1048576;
  return mb >= 1 ? `${mb.toFixed(mb >= 100 ? 0 : 1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

const MESSAGES: Record<string, string> = {
  network: "网络不通或太慢，请检查网络后重试",
  server: "更新服务器暂时不可用，请稍后再试",
  manifest: "更新信息不完整，请稍后再试",
  verify: "下载的安装包没有通过校验（可能下载损坏），已丢弃，请重试",
  disk: "手机存储空间不够，请清理一些空间后重试",
  io: "无法保存安装包，请检查存储空间后重试",
  cancelled: "已取消下载",
  install: "没能打开系统安装界面，请重试",
  busy: "正在下载中",
  unsupported: "当前设备不支持应用内更新",
};

/** Rust 返回 `update:<代码>`；其余未知错误一律给通用的人话，不暴露原始英文 */
export function friendlyUpdateError(raw: unknown): string {
  const s = typeof raw === "string" ? raw : raw instanceof Error ? raw.message : "";
  const code = /update:([a-z]+)/.exec(s)?.[1];
  return (code && MESSAGES[code]) || "更新没有成功，请稍后重试";
}
export const isCancelled = (raw: unknown): boolean => /update:cancelled/.test(String(raw instanceof Error ? raw.message : raw));
