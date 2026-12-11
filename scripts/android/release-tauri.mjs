#!/usr/bin/env node
/**
 * 一条命令发安卓新版：改版本号 → 构建签名 release APK → 校验 → 写 latest.json → 上传到下载站。
 *
 *   node scripts/android/release.mjs --bump patch --notes "修复了……"      # 升 patch 并发布
 *   node scripts/android/release.mjs --version 1.4.0 --notes "..."          # 指定版本
 *   node scripts/android/release.mjs                                         # 不改版本，发布当前版本
 *   node scripts/android/release.mjs --dry-run                               # 只构建、校验，不上传
 *
 * 其它：--notes-file <路径>  --min-version-code <n>（强制更新门槛，默认 0）  --host <ssh 别名，默认 alien-hub>
 *       --reuse-build（跳过 gradle，复用上次构建出的未签名 APK）
 *
 * 签名密钥在仓库之外：~/.hghubx/release.keystore（口令在 ~/.hghubx/keystore.properties，权限 600）。
 * 第一次运行会自动生成。**务必备份整个 ~/.hghubx/**：丢了就再也不能给已安装的用户做覆盖更新。
 * 零依赖，只需要 Node、Android SDK（build-tools）、JDK、ssh。
 */
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { chmodSync, copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { buildManifest, bumpVersion, cmpVersion, parseBadging, pruneList, sha256File, versionCodeOf } from "./release-lib.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const SITE_DIR = "/data/hghubx-web";
const PUBLIC_URL = "https://get.infer.ing";

/* ——— 参数 ——— */
const argv = process.argv.slice(2);
const opt = (name) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : undefined; };
const flag = (name) => argv.includes(name);
const dryRun = flag("--dry-run");
const host = opt("--host") || "alien-hub";
const log = (m) => console.log(`[release] ${m}`);
const die = (m) => { console.error(`[release] 失败：${m}`); process.exit(1); };

function run(cmd, args, o = {}) {
  const r = spawnSync(cmd, args, { encoding: "utf8", stdio: o.inherit ? "inherit" : ["ignore", "pipe", "pipe"], cwd: o.cwd || root, env: o.env || env, maxBuffer: 64 << 20 });
  if (r.status !== 0 && !o.allowFail) {
    const tail = ((r.stdout || "") + (r.stderr || "")).split("\n").slice(-15).join("\n");
    die(`${cmd} ${args.slice(0, 3).join(" ")} 退出码 ${r.status}${o.inherit ? "" : "\n" + tail}`);
  }
  return r;
}
const ssh = (script, o) => run("ssh", [host, script], o);

/* ——— 环境：Android SDK / JDK ——— */
const ANDROID_HOME = process.env.ANDROID_HOME || "/opt/homebrew/share/android-commandlinetools";
const JAVA_HOME = process.env.JAVA_HOME || "/opt/homebrew/opt/openjdk@17";
const env = {
  ...process.env, ANDROID_HOME, ANDROID_SDK_ROOT: ANDROID_HOME, JAVA_HOME,
  NDK_HOME: process.env.NDK_HOME || join(ANDROID_HOME, "ndk", "27.2.12479018"),
  PATH: [join(JAVA_HOME, "bin"), join(ANDROID_HOME, "platform-tools"), process.env.PATH].join(":"),
};
env.ANDROID_NDK_HOME = env.NDK_HOME;
delete env.VITE_HGHUBX_SERVER;          // 正式包默认连 https://media.infer.ing
delete env.VITE_HGHUBX_UPDATE_URL;      // 正式包用默认更新地址
const btRoot = join(ANDROID_HOME, "build-tools");
const buildTools = existsSync(btRoot) ? readdirSync(btRoot).filter((d) => /^\d/.test(d)).sort((a, b) => cmpVersion(b, a))[0] : null;
if (!buildTools) die(`找不到 Android build-tools（${btRoot}）`);
const bt = (n) => join(btRoot, buildTools, n);

/* ——— 1. 版本号 ——— */
const conf = JSON.parse(readFileSync(join(root, "src-tauri/tauri.conf.json"), "utf8"));
let version = conf.version;
const wantVersion = opt("--version"), bump = opt("--bump");
if (wantVersion && bump) die("--version 和 --bump 只能给一个");
if (bump) version = bumpVersion(version, bump);
if (wantVersion) { versionCodeOf(wantVersion); version = wantVersion; }
const versionCode = versionCodeOf(version);
if (version !== conf.version) {
  if (cmpVersion(version, conf.version) < 0) die(`新版本 ${version} 比当前 ${conf.version} 还低`);
  log(`版本号 ${conf.version} → ${version}（versionCode ${versionCode}）`);
  run("node", ["scripts/set-version.mjs", version], { inherit: true });
} else if (conf.bundle?.android?.versionCode !== versionCode) {
  die(`tauri.conf.json 的 versionCode ${conf.bundle?.android?.versionCode} 与版本 ${version} 对不上（应为 ${versionCode}）`);
}
let notes = opt("--notes") ?? "";
if (opt("--notes-file")) notes = readFileSync(opt("--notes-file"), "utf8").trim();
const minVersionCode = Number(opt("--min-version-code") ?? 0);
if (!Number.isInteger(minVersionCode) || minVersionCode < 0) die("--min-version-code 必须是非负整数");

/* ——— 2. 签名密钥 ——— */
const keyDir = join(homedir(), ".hghubx");
const ksFile = join(keyDir, "release.keystore"), propFile = join(keyDir, "keystore.properties");
mkdirSync(keyDir, { recursive: true, mode: 0o700 }); chmodSync(keyDir, 0o700);
if (!existsSync(ksFile)) {
  if (existsSync(propFile)) die("有口令文件但没有密钥库，请先从备份恢复 ~/.hghubx/，不要覆盖生成");
  log("第一次发布：生成签名密钥库（~/.hghubx/release.keystore）");
  const pass = randomBytes(24).toString("base64url");
  writeFileSync(propFile, `storePassword=${pass}\nkeyPassword=${pass}\nkeyAlias=hghubx\n`, { mode: 0o600 });
  chmodSync(propFile, 0o600);
  run("keytool", ["-genkeypair", "-keystore", ksFile, "-alias", "hghubx", "-keyalg", "RSA", "-keysize", "3072", "-validity", "10000",
    "-dname", "CN=HGhubX, O=HGhubX", "-storepass:env", "HG_KS_PASS", "-keypass:env", "HG_KS_PASS"], { env: { ...env, HG_KS_PASS: pass } });
  chmodSync(ksFile, 0o600);
}
const props = Object.fromEntries(readFileSync(propFile, "utf8").split("\n").filter((l) => l.includes("=")).map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]));
if (!props.storePassword) die("keystore.properties 里没有 storePassword");
const signEnv = { ...env, HG_KS_PASS: props.storePassword };

/* ——— 3. 构建 ——— */
const outDir = join(root, "release-out");
mkdirSync(outDir, { recursive: true });
const unsigned = join(root, "src-tauri/gen/android/app/build/outputs/apk/universal/release/app-universal-release-unsigned.apk");
if (!flag("--reuse-build")) {
  log("构建 release APK（arm64；首次要几分钟）…");
  const shim = join(tmpdir(), `hg-pnpm-shim-${process.pid}`);
  mkdirSync(shim, { recursive: true });
  writeFileSync(join(shim, "pnpm"), '#!/bin/sh\nexec npm run -s "$@"\n', { mode: 0o755 });
  run("npx", ["tauri", "android", "build", "--apk", "--target", "aarch64"], { env: { ...env, PATH: `${shim}:${env.PATH}` }, inherit: true });
}
if (!existsSync(unsigned)) die(`没找到构建产物：${unsigned}`);

/* ——— 4. 对齐 + 签名 + 校验 ——— */
const aligned = join(outDir, "aligned.apk"), apk = join(outDir, `HGhubX-${version}.apk`);
run(bt("zipalign"), ["-p", "-f", "4", unsigned, aligned]);
run(bt("apksigner"), ["sign", "--ks", ksFile, "--ks-key-alias", props.keyAlias || "hghubx", "--ks-pass", "env:HG_KS_PASS", "--key-pass", "env:HG_KS_PASS",
  "--min-sdk-version", "24", "--out", apk, aligned], { env: signEnv });
run("rm", ["-f", aligned, apk + ".idsig"]);
const ver = run(bt("apksigner"), ["verify", "--verbose", "--print-certs", apk]);
if (!/Verified using v2 scheme[^\n]*true/.test(ver.stdout)) die("apksigner verify：没有通过 v2 签名校验\n" + ver.stdout);
const certSha = /certificate SHA-256 digest: ([0-9a-f]+)/.exec(ver.stdout)?.[1];
const badging = parseBadging(run(bt("aapt"), ["dump", "badging", apk]).stdout);
if (badging.name !== "com.hghubx.app") die(`包名不对：${badging.name}`);
if (badging.versionName !== version || badging.versionCode !== versionCode) die(`APK 里的版本 ${badging.versionName}/${badging.versionCode} 与期望 ${version}/${versionCode} 不符`);
if (badging.minSdk !== conf.bundle.android.minSdkVersion) die(`minSdk ${badging.minSdk} 与配置 ${conf.bundle.android.minSdkVersion} 不符`);
if (badging.debuggable) die("这是 debuggable 的包，不能发布");
log(`APK 校验通过：${badging.name} ${badging.versionName} (${badging.versionCode}) minSdk ${badging.minSdk} target ${badging.targetSdk} abi ${badging.abis.join(",") || "?"}；证书 SHA-256 ${certSha?.slice(0, 16)}…`);

/* ——— 5. latest.json ——— */
const sha256 = await sha256File(apk);
const size = statSync(apk).size;
let existing = null;
if (!dryRun) {
  const cur = ssh(`cat ${SITE_DIR}/releases/latest.json 2>/dev/null || true`, { allowFail: true }).stdout;
  try { existing = cur.trim() ? JSON.parse(cur) : null; } catch { existing = null; }
  if (existing?.android?.versionCode > versionCode) die(`服务器上已经是更高的版本 ${existing.android.version}，不能降级发布`);
}
const manifest = buildManifest({ version, sha256, size, notes, releasedAt: new Date().toISOString().replace(/\.\d+Z$/, "Z"), minVersionCode, existing });
const manifestFile = join(outDir, "latest.json");
writeFileSync(manifestFile, JSON.stringify(manifest, null, 2) + "\n");
log(`${apk.replace(root + "/", "")}  ${(size / 1048576).toFixed(1)} MB  sha256 ${sha256.slice(0, 16)}…`);
if (dryRun) { log("--dry-run：不上传。产物在 release-out/"); process.exit(0); }

/* ——— 6. 上传：先传 APK 并校验，最后才原子替换 latest.json；失败清理临时文件 ——— */
const rel = `${SITE_DIR}/releases`;
const tmpApk = `${rel}/.upload-HGhubX-${version}.apk`, tmpJson = `${rel}/.upload-latest.json`;
const cleanup = () => ssh(`rm -f ${tmpApk} ${tmpJson}`, { allowFail: true });
try {
  ssh(`mkdir -p ${rel}`);
  log("上传 APK…");
  run("scp", ["-q", apk, `${host}:${tmpApk}`]);
  const remoteSha = ssh(`sha256sum ${tmpApk} | cut -d' ' -f1`).stdout.trim();
  if (remoteSha !== sha256) throw new Error("上传后服务器上的文件哈希对不上");
  ssh(`chmod 644 ${tmpApk} && mv -f ${tmpApk} ${rel}/HGhubX-${version}.apk`);
  run("scp", ["-q", manifestFile, `${host}:${tmpJson}`]);
  ssh(`chmod 644 ${tmpJson} && mv -f ${tmpJson} ${rel}/latest.json`);   // 同一目录内 rename：原子
} catch (e) {
  cleanup();
  die(`${e.message || e}（latest.json 没有被替换，线上仍是旧版本）`);
}
const names = ssh(`ls -1 ${rel}`).stdout.split("\n").filter(Boolean);
const old = pruneList(names, version, 5);
if (old.length) { ssh(`cd ${rel} && rm -f ${old.map((n) => `'${n}'`).join(" ")}`); log(`清理旧版本：${old.join(", ")}`); }

/* ——— 7. 线上核对 ——— */
try {
  const live = await (await fetch(`${PUBLIC_URL}/latest.json?_=${Date.now()}`, { cache: "no-store" })).json();
  if (live.android?.sha256 === sha256) log(`线上 latest.json 已更新：${PUBLIC_URL}/latest.json（v${live.android.version}）`);
  else log(`警告：线上 latest.json 还不是刚发的版本（v${live.android?.version}），请稍后检查`);
} catch (e) { log(`警告：没能从 ${PUBLIC_URL} 读到 latest.json（${e.message}），服务器文件已就位`); }
log(`完成：v${version}。下载页 ${PUBLIC_URL}/`);
