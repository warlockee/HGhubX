#!/usr/bin/env node
/**
 * 发 Flutter 原型的新版到 get.infer.ing（与现役应用分开：包名 com.hghubx.hghubx_flutter，清单 /flutter/latest.json）。
 * 改版本号 → flutter build apk --release（用 ~/.hghubx 的正式密钥签名，见 flutter_proto/android/app/build.gradle.kts）
 * → 校验包名/版本/签名 → 先传 APK 再原子替换清单 → 线上核对。应用启动时会自己来查这个清单（lib/update.dart）。
 *
 *   node scripts/android/release-flutter.mjs --bump patch --notes "……"
 *   node scripts/android/release-flutter.mjs --dry-run          # 只构建、校验，不上传
 * 其它：--version x.y.z  --min-version-code <n>  --host <ssh 别名，默认 alien-hub>  --reuse-build
 */
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync, copyFileSync, mkdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { bumpVersion, cmpVersion, parseBadging, sha256File, versionCodeOf } from "./release-lib.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const proj = join(root, "flutter_proto");
const REL = "/data/hghubx-web/releases/flutter";
const PUBLIC_URL = "https://get.infer.ing";
const PKG = "com.hghubx.hghubx_flutter";

const argv = process.argv.slice(2);
const opt = (n) => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : undefined; };
const flag = (n) => argv.includes(n);
const host = opt("--host") || "alien-hub";
const dryRun = flag("--dry-run");
const log = (m) => console.log(`[release-flutter] ${m}`);
const die = (m) => { console.error(`[release-flutter] 失败：${m}`); process.exit(1); };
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
const notes = opt("--notes") || "";
const minVersionCode = Number(opt("--min-version-code") || 0);
if (version !== cur) {
  writeFileSync(pubFile, pub.replace(/^version:.*$/m, `version: ${version}+${versionCode}`));
  log(`版本 ${cur} → ${version}（${versionCode}）`);
}

/* ——— 2. 构建 ——— */
const built = join(proj, "build/app/outputs/flutter-apk/app-release.apk");
if (!flag("--reuse-build")) {
  log("flutter build apk --release …");
  run("flutter", ["build", "apk", "--release"], { cwd: proj, inherit: true });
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
const outDir = join(root, "release-out"); mkdirSync(outDir, { recursive: true });
const name = `HGhubX-Flutter-${version}.apk`, apk = join(outDir, name);
copyFileSync(built, apk);
const sha256 = await sha256File(apk), size = statSync(apk).size;
log(`${name}  ${(size / 1048576).toFixed(1)} MB  sha256 ${sha256.slice(0, 16)}…`);

/* ——— 4. 清单：url 用站点绝对路径（清单在 /flutter/ 下，相对路径会解析错） ——— */
const manifest = {
  android: {
    version, versionCode,
    url: `/releases/flutter/${name}?v=${sha256.slice(0, 12)}`,
    sha256, size, notes, releasedAt: new Date().toISOString().replace(/\.\d+Z$/, "Z"), minVersionCode,
  },
};
const mf = join(outDir, "flutter-latest.json");
writeFileSync(mf, JSON.stringify(manifest, null, 2) + "\n");
if (dryRun) { log("--dry-run：不上传。产物在 release-out/"); process.exit(0); }

const live0 = ssh(`cat ${REL}/latest.json 2>/dev/null || true`, { allowFail: true }).stdout;
try { if (JSON.parse(live0).android.versionCode > versionCode) die("服务器上已经是更高的版本，不能降级发布"); } catch { /* 还没有清单 */ }

/* ——— 5. 上传：先 APK（核对哈希），最后原子替换清单 ——— */
const tmpApk = `${REL}/.upload-${name}`, tmpJson = `${REL}/.upload-latest.json`;
try {
  ssh(`mkdir -p ${REL} && chmod 755 ${REL}`);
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
// 只留最近 3 个安装包
ssh(`cd ${REL} && ls -1t HGhubX-Flutter-*.apk | tail -n +4 | grep -v '^${name}$' | xargs -r rm -f`, { allowFail: true });

/* ——— 6. 线上核对 ——— */
const live = await (await fetch(`${PUBLIC_URL}/flutter/latest.json?_=${Date.now()}`, { cache: "no-store" })).json().catch(() => null);
if (live?.android?.sha256 !== sha256) die(`线上清单不是刚发的版本：${JSON.stringify(live?.android?.version)}`);
const head = await fetch(new URL(live.android.url, `${PUBLIC_URL}/flutter/latest.json`), { method: "HEAD" });
if (!head.ok || Number(head.headers.get("content-length")) !== size) die(`线上安装包取不到或大小不对（HTTP ${head.status}）`);
log(`完成：v${version}。清单 ${PUBLIC_URL}/flutter/latest.json，安装包 ${PUBLIC_URL}/releases/flutter/${name}`);
