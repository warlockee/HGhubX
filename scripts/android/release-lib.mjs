// 发布流水线里不依赖外部环境的纯函数（有单元测试：scripts/test-release.mjs）
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";

/** versionCode 规则（与 scripts/set-version.mjs、Tauri 内部一致）：major*1_000_000 + minor*1_000 + patch */
export function versionCodeOf(version) {
  const m = /^(\d+)\.(\d+)\.(\d+)$/.exec(String(version).trim());
  if (!m) throw new Error(`版本号格式不对：${version}（要 1.2.3）`);
  const [a, b, c] = m.slice(1).map(Number);
  if (b > 999 || c > 999) throw new Error("minor / patch 超过 999，versionCode 会撞车");
  return a * 1_000_000 + b * 1_000 + c;
}

export function bumpVersion(current, kind) {
  const m = /^(\d+)\.(\d+)\.(\d+)/.exec(current);
  if (!m) throw new Error(`当前版本号无法解析：${current}`);
  let [a, b, c] = m.slice(1).map(Number);
  if (kind === "major") { a++; b = 0; c = 0; }
  else if (kind === "minor") { b++; c = 0; }
  else if (kind === "patch") { c++; }
  else throw new Error(`--bump 只能是 patch | minor | major（收到 ${kind}）`);
  return `${a}.${b}.${c}`;
}

/** 返回 a 比 b 大(1)/小(-1)/相等(0) */
export function cmpVersion(a, b) {
  const x = a.split(".").map(Number), y = b.split(".").map(Number);
  for (let i = 0; i < 3; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0) ? 1 : -1;
  return 0;
}

export function sha256File(path) {
  return new Promise((resolve, reject) => {
    const h = createHash("sha256");
    createReadStream(path).on("data", (d) => h.update(d)).on("error", reject).on("end", () => resolve(h.digest("hex")));
  });
}

/** 生成 latest.json 内容：只改 android 条目（榛子 Hazel-x.y.z.apk），别的键原样保留 */
export function buildManifest({ version, sha256, size, notes, releasedAt, minVersionCode = 0, existing = null }) {
  const keep = existing && typeof existing === "object" ? existing : {};
  return {
    ...keep,
    android: {
      version,
      versionCode: versionCodeOf(version),
      // ?v=哈希前缀：Cloudflare 按完整 URL 缓存，同版本号重发（内容变了）时不会拿到边缘缓存里的旧包
      url: `releases/Hazel-${version}.apk?v=${sha256.slice(0, 12)}`,
      sha256,
      size,
      notes: notes || "",
      releasedAt,
      minVersionCode,
    },
    ios: keep.ios ?? null,
    macos: keep.macos ?? null,
    windows: keep.windows ?? null,
  };
}

/** 从 `aapt dump badging` 输出里取出关键字段 */
export function parseBadging(text) {
  const pkg = /package: name='([^']+)' versionCode='(\d+)' versionName='([^']*)'/.exec(text);
  if (!pkg) throw new Error("aapt 输出里没有 package 信息");
  return {
    name: pkg[1], versionCode: Number(pkg[2]), versionName: pkg[3],
    minSdk: Number(/sdkVersion:'(\d+)'/.exec(text)?.[1] ?? 0),
    targetSdk: Number(/targetSdkVersion:'(\d+)'/.exec(text)?.[1] ?? 0),
    debuggable: /application-debuggable/.test(text),
    abis: (/native-code: ([^\n]*)/.exec(text)?.[1] ?? "").split(/\s+/).map((s) => s.replace(/'/g, "")).filter(Boolean),
  };
}

/** 服务器上哪些旧 APK 该删：按版本从新到旧保留 keep 个，当前发布的永远保留 */
export function pruneList(fileNames, currentVersion, keep = 5) {
  const items = fileNames
    .map((n) => ({ n, v: /^Hazel-(\d+\.\d+\.\d+)\.apk$/.exec(n)?.[1] }))
    .filter((x) => x.v)
    .sort((a, b) => cmpVersion(b.v, a.v));
  const kept = new Set(items.slice(0, keep).map((x) => x.n));
  kept.add(`Hazel-${currentVersion}.apk`);
  return items.filter((x) => !kept.has(x.n)).map((x) => x.n);
}

/** 桌面版条目写进 latest.json：只动 windows / macos（没给的平台保留原样），别的键原样保留 */
export function desktopEntries({ existing = null, version, notes = "", releasedAt, minVersionCode = 0, windows = null, macos = null }) {
  const keep = existing && typeof existing === "object" ? existing : {};
  const q = (f) => `releases/${f.file}?v=${f.sha256.slice(0, 12)}`;
  const base = { version, versionCode: versionCodeOf(version), notes: notes || "", releasedAt, minVersionCode };
  return {
    ...keep,
    windows: windows ? { ...base, url: q(windows), sha256: windows.sha256, size: windows.size } : (keep.windows ?? null),
    macos: macos
      ? { ...base, url: q(macos), sha256: macos.sha256, size: macos.size, dmg: q(macos.dmg), dmgSha256: macos.dmg.sha256, dmgSize: macos.dmg.size }
      : (keep.macos ?? null),
  };
}

/** 服务器上哪些旧的桌面安装包该删：每种（-setup.exe / -macos.zip / .dmg）按版本留最新 keep 个，当前发布的永远保留 */
export function desktopPruneList(fileNames, currentVersion, keep = 3) {
  const out = [];
  for (const suffix of ["-setup.exe", "-macos.zip", ".dmg"]) {
    const re = new RegExp(`^Hazel-(\\d+\\.\\d+\\.\\d+)${suffix.replace(/\./g, "\\.")}$`);
    const items = fileNames.map((n) => ({ n, v: re.exec(n)?.[1] })).filter((x) => x.v).sort((a, b) => cmpVersion(b.v, a.v));
    const kept = new Set(items.slice(0, keep).map((x) => x.n));
    kept.add(`Hazel-${currentVersion}${suffix}`);
    out.push(...items.filter((x) => !kept.has(x.n)).map((x) => x.n));
  }
  return out;
}
