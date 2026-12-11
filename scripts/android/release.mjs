#!/usr/bin/env node
/**
 * 一条命令发安卓新版（1.4.0 起是 Flutter 版，工程在 flutter_proto/；旧的 Tauri 版发布脚本是 release-tauri.mjs）：
 * 改版本号（flutter_proto/pubspec.yaml）→ flutter build apk --release（gradle 用 ~/.hghubx 的正式密钥签名）
 * → 校验包名 / 版本 / 正式签名 → 先传 APK 再原子替换 latest.json → 线上核对。
 * 已安装的应用（不管是 Tauri 版还是 Flutter 版）都查 https://get.infer.ing/latest.json，自己会提示更新。
 *
 *   node scripts/android/release.mjs --bump patch --notes "……"
 *   node scripts/android/release.mjs --dry-run          # 只构建、校验，不上传
 * 其它：--version x.y.z  --notes-file <路径>  --min-version-code <n>  --host <ssh 别名，默认 alien-hub>  --reuse-build
 * 发完把 flutter_proto/pubspec.yaml 提交，提交信息写 "release: vX.Y.Z"。
 */
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync, copyFileSync, mkdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { buildManifest, bumpVersion, cmpVersion, parseBadging, pruneList, sha256File, versionCodeOf } from "./release-lib.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const proj = join(root, "flutter_proto");
const REL = "/data/hghubx-web/releases";
const PUBLIC_URL = "https://get.infer.ing";
const PKG = "com.hghubx.app";

const argv = process.argv.slice(2);
const opt = (n) => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : undefined; };
const flag = (n) => argv.includes(n);
const host = opt("--host") || "alien-hub";
const dryRun = flag("--dry-run");
const log = (m) => console.log(`[release] ${m}`);
const die = (m) => { console.error(`[release] 失败：${m}`); process.exit(1); };
function run(cmd, args, o = {}) {
  const r = spawnSync(cmd, args, { encoding: "utf8", stdio: o.inherit ? "inherit" : ["ignore", "pipe", "pipe"], cwd: o.cwd || root, maxBuffer: 64 << 20 });
  if (r.status !== 0 && !o.allowFail) die(`${cmd} ${args.slice(0, 3).join(" ")} 退出码 ${r.status}\n${((r.stdout || "") + (r.stderr || "")).split("\n").slice(-15).join("\n")}`);
  return r;
}
const ssh = (s, o) => run("ssh", [host, s], o);

const ANDROID_HOME = process.env.ANDROID_HOME || die("没有 ANDROID_HOME（先 source ~/.hghubx-env 或 scripts/android/env.sh）");
const btRoot = join(ANDROID_HOME, "build-tools");
const bt = (t) => join(btRoot, readdirSync(btRoot).filter((d) => /^\d/.test(d)).sort((a, b) => cmpVersion(b, a))[0], t);
if (!existsSync(join(process.env.HOME, ".hghubx", "keystore.properties"))) die("没有 ~/.hghubx/keystore.properties：没有正式密钥，不能发布");

/* ——— 1. 版本号（pubspec.yaml 的 version: x.y.z+versionCode，versionCode 规则与现役应用相同） ——— */
const pubFile = join(proj, "pubspec.yaml");
const pub = readFileSync(pubFile, "utf8");
const cur = /^version:\s*(\d+\.\d+\.\d+)/m.exec(pub)?.[1] || die("pubspec.yaml 里没有 version");
const version = opt("--version") || (opt("--bump") ? bumpVersion(cur, opt("--bump")) : cur);
const versionCode = versionCodeOf(version) ?? die(`版本号不对：${version}`);
const notes = opt("--notes-file") ? readFileSync(opt("--notes-file"), "utf8").trim() : (opt("--notes") || "");
const minVersionCode = Number(opt("--min-version-code") || 0);
if (cmpVersion(version, cur) < 0) die(`新版本 ${version} 比当前 ${cur} 还低`);
if (version !== cur) {
  writeFileSync(pubFile, pub.replace(/^version:.*$/m, `version: ${version}+${versionCode}`));
  log(`版本 ${cur} → ${version}（${versionCode}）`);
}

/* ——— 2. 构建 ——— */
const built = join(proj, "build/app/outputs/flutter-apk/app-release.apk");
if (!flag("--reuse-build")) {
  log("flutter build apk --release …");
  run("flutter", ["build", "apk", "--release", "--target-platform", "android-arm64"], { cwd: proj, inherit: true });   // 和旧版一样只要 arm64：安装包小一半多
}
if (!existsSync(built)) die(`没找到构建产物：${built}`);

/* ——— 3. 校验 ——— */
const ver = run(bt("apksigner"), ["verify", "--verbose", "--print-certs", built]).stdout;
if (!/Verified using v2 scheme[^\n]*true/.test(ver)) die("没有通过 v2 签名校验");
if (!/certificate DN: CN=HGhubX/.test(ver)) die("不是用正式密钥签的（可能退回了调试签名）");
const b = parseBadging(run(bt("aapt"), ["dump", "badging", built]).stdout);
if (b.name !== PKG) die(`包名不对：${b.name}`);
if (b.versionName !== version || b.versionCode !== versionCode) die(`APK 里的版本 ${b.versionName}/${b.versionCode} 与期望 ${version}/${versionCode} 不符`);
if (b.debuggable) die("这是 debuggable 的包，不能发布");
// 原生库：每个架构目录都得有 libflutter.so，否则装在那种设备上一打开就闪退（1.4.0 踩过）
const libs = run("unzip", ["-Z1", built]).stdout.split("\n").filter((l) => l.startsWith("lib/"));
const abis = [...new Set(libs.map((l) => l.split("/")[1]))];
const broken = abis.filter((a) => !libs.includes(`lib/${a}/libflutter.so`));
if (broken.length) die(`这些架构缺 libflutter.so：${broken.join(", ")}（检查 build.gradle.kts 的 abiFilters）`);
if (abis.join() !== "arm64-v8a") die(`原生库架构应只有 arm64-v8a，实际是 ${abis.join(", ")}`);
const outDir = join(root, "release-out"); mkdirSync(outDir, { recursive: true });
const name = `HGhubX-${version}.apk`, apk = join(outDir, name);
copyFileSync(built, apk);
const sha256 = await sha256File(apk), size = statSync(apk).size;
log(`${name}  ${(size / 1048576).toFixed(1)} MB  sha256 ${sha256.slice(0, 16)}…`);

/* ——— 4. latest.json：保留里面别的平台（ios / macos）的条目 ——— */
let existing = null;
if (!dryRun) {
  const cur0 = ssh(`cat ${REL}/latest.json 2>/dev/null || true`, { allowFail: true }).stdout;
  try { existing = cur0.trim() ? JSON.parse(cur0) : null; } catch { existing = null; }
  if (existing?.android?.versionCode > versionCode) die(`服务器上已经是更高的版本 ${existing.android.version}，不能降级发布`);
}
const manifest = buildManifest({ version, sha256, size, notes, releasedAt: new Date().toISOString().replace(/\.\d+Z$/, "Z"), minVersionCode, existing });
const mf = join(outDir, "latest.json");
writeFileSync(mf, JSON.stringify(manifest, null, 2) + "\n");
if (dryRun) { log("--dry-run：不上传。产物在 release-out/"); process.exit(0); }

/* ——— 5. 上传：先 APK（核对哈希），最后原子替换清单 ——— */
const tmpApk = `${REL}/.upload-${name}`, tmpJson = `${REL}/.upload-latest.json`;
try {
  ssh(`mkdir -p ${REL}`);
  log("上传 APK…");
  run("scp", ["-q", apk, `${host}:${tmpApk}`]);
  if (ssh(`sha256sum ${tmpApk} | cut -d' ' -f1`).stdout.trim() !== sha256) throw new Error("上传后服务器上的文件哈希对不上");
  ssh(`chmod 644 ${tmpApk} && mv -f ${tmpApk} ${REL}/${name}`);
  run("scp", ["-q", mf, `${host}:${tmpJson}`]);
  ssh(`chmod 644 ${tmpJson} && mv -f ${tmpJson} ${REL}/latest.json`);
} catch (e) {
  ssh(`rm -f ${tmpApk} ${tmpJson}`, { allowFail: true });
  die(`${e.message || e}（清单没有被替换，线上仍是旧版本）`);
}
const names = ssh(`ls -1 ${REL}`).stdout.split("\n").filter(Boolean);
const old = pruneList(names, version, 5);
if (old.length) { ssh(`cd ${REL} && rm -f ${old.map((n) => `'${n}'`).join(" ")}`); log(`清理旧版本：${old.join(", ")}`); }

/* ——— 6. 线上核对 ——— */
const live = await (await fetch(`${PUBLIC_URL}/latest.json?_=${Date.now()}`, { cache: "no-store" })).json().catch(() => null);
if (live?.android?.sha256 !== sha256) die(`线上清单不是刚发的版本：${JSON.stringify(live?.android?.version)}`);
const head = await fetch(new URL(live.android.url, `${PUBLIC_URL}/latest.json`), { method: "HEAD" });
if (!head.ok || Number(head.headers.get("content-length")) !== size) die(`线上安装包取不到或大小不对（HTTP ${head.status}）`);
log(`完成：v${version}。清单 ${PUBLIC_URL}/latest.json，安装包 ${PUBLIC_URL}/releases/${name}`);
