#!/usr/bin/env node
/**
 * 一条命令发桌面新版（Flutter，工程在 flutter_proto/，和安卓共用 pubspec.yaml 的版本号）：
 * 改版本号并提交推送 → 触发 GitHub Actions「Desktop (Flutter)」（.github/workflows/desktop.yml）构建
 * Windows 安装程序 + macOS zip / dmg → 下载产物、校验 → 传到 get.infer.ing → 原子更新 latest.json 的 windows / macos 键。
 * 已安装的桌面版查 https://get.infer.ing/latest.json，自己会提示更新。
 *
 *   node scripts/desktop/release.mjs --bump patch --notes "……"
 *   node scripts/desktop/release.mjs --dry-run              # 构建、下载、校验，不上传
 *   node scripts/desktop/release.mjs --run-id <id>          # 不重新构建，用已经跑完的那次 CI 的产物（版本号必须一致）
 * 其它：--version x.y.z  --notes-file <路径>  --min-version-code <n>  --platforms both|windows|macos  --host <ssh 别名，默认 alien-hub>
 * 需要：gh（已登录，有 warlockee/HGhubX 的权限）、ssh 到 alien-hub。
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync, openSync, readSync, closeSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { bumpVersion, cmpVersion, desktopEntries, desktopPruneList, sha256File, versionCodeOf } from "../android/release-lib.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const proj = join(root, "flutter_proto");
const REL = "/data/hghubx-web/releases";
const PUBLIC_URL = "https://get.infer.ing";
const REPO = "warlockee/HGhubX";

const argv = process.argv.slice(2);
const opt = (n) => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : undefined; };
const flag = (n) => argv.includes(n);
const host = opt("--host") || "alien-hub";
const dryRun = flag("--dry-run");
const platforms = opt("--platforms") || "both";
if (!["both", "windows", "macos"].includes(platforms)) throw new Error("--platforms 只能是 both | windows | macos");
const log = (m) => console.log(`[desktop] ${m}`);
const die = (m) => { console.error(`[desktop] 失败：${m}`); process.exit(1); };
function run(cmd, args, o = {}) {
  const r = spawnSync(cmd, args, { encoding: "utf8", stdio: o.inherit ? "inherit" : ["ignore", "pipe", "pipe"], cwd: o.cwd || root, maxBuffer: 64 << 20 });
  if (r.status !== 0 && !o.allowFail) die(`${cmd} ${args.slice(0, 3).join(" ")} 退出码 ${r.status}\n${((r.stdout || "") + (r.stderr || "")).split("\n").slice(-15).join("\n")}`);
  return r;
}
const git = (...a) => run("git", a).stdout.trim();
const ssh = (s, o) => run("ssh", [host, s], o);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* ——— 1. 版本号：改 pubspec.yaml，提交并推送（CI 从 main 构建） ——— */
const pubFile = join(proj, "pubspec.yaml");
const pub = readFileSync(pubFile, "utf8");
const cur = /^version:\s*(\d+\.\d+\.\d+)/m.exec(pub)?.[1] || die("pubspec.yaml 里没有 version");
const version = opt("--version") || (opt("--bump") ? bumpVersion(cur, opt("--bump")) : cur);
const versionCode = versionCodeOf(version);
const notes = opt("--notes-file") ? readFileSync(opt("--notes-file"), "utf8").trim() : (opt("--notes") || "");
const minVersionCode = Number(opt("--min-version-code") || 0);
if (cmpVersion(version, cur) < 0) die(`新版本 ${version} 比当前 ${cur} 还低`);

let runId = opt("--run-id");
if (!runId) {
  if (git("rev-parse", "--abbrev-ref", "HEAD") !== "main") die("要在 main 分支上发版");
  if (git("status", "--porcelain", "--", "flutter_proto")) die("flutter_proto/ 有没提交的改动：CI 从仓库构建，先提交");
  if (version !== cur) {
    writeFileSync(pubFile, pub.replace(/^version:.*$/m, `version: ${version}+${versionCode}`));
    git("add", pubFile);
    run("git", ["commit", "-q", "-m", `release(desktop): v${version}`]);
    log(`版本 ${cur} → ${version}（${versionCode}），已提交`);
  }
  run("git", ["push", "-q", "origin", "main"]);
  run("git", ["fetch", "-q", "origin", "main"]);
  const head = git("rev-parse", "HEAD");
  if (head !== git("rev-parse", "origin/main")) die("本地 main 和 origin/main 不一致");

  /* ——— 2. 触发 CI，等它跑完 ——— */
  const since = Date.now() - 5000;
  run("gh", ["workflow", "run", "desktop.yml", "-R", REPO, "--ref", "main", "-f", `version=${version}`, "-f", `platforms=${platforms}`]);
  for (let i = 0; i < 30 && !runId; i++) {
    await sleep(4000);
    const runs = JSON.parse(run("gh", ["run", "list", "-R", REPO, "--workflow", "desktop.yml", "--limit", "10", "--json", "databaseId,headSha,createdAt,event"]).stdout);
    runId = runs.find((r) => r.event === "workflow_dispatch" && r.headSha === head && Date.parse(r.createdAt) >= since)?.databaseId;
  }
  if (!runId) die("找不到刚触发的 CI");
  log(`CI 在跑：https://github.com/${REPO}/actions/runs/${runId}（Windows 约 15 分钟，macOS 约 20 分钟）`);
  const w = run("gh", ["run", "watch", String(runId), "-R", REPO, "--exit-status", "--interval", "30"], { allowFail: true });
  if (w.status !== 0) die(`CI 失败，看 https://github.com/${REPO}/actions/runs/${runId}`);
}

/* ——— 3. 下载产物、校验 ——— */
const dl = mkdtempSync(join(tmpdir(), "hghubx-desk-"));
run("gh", ["run", "download", String(runId), "-R", REPO, "-D", dl]);
const files = {};
const want = {
  windows: [`HGhubX-${version}-setup.exe`],
  macos: [`HGhubX-${version}-macos.zip`, `HGhubX-${version}.dmg`],
};
for (const [plat, names] of Object.entries(want)) {
  if (platforms !== "both" && platforms !== plat) continue;
  for (const n of names) {
    const p = join(dl, plat, n);
    if (!existsSync(p)) die(`CI 产物里没有 ${plat}/${n}（版本号对不上？）`);
    files[n] = { path: p, size: statSync(p).size, sha256: await sha256File(p) };
  }
}
function head(p, n, fromEnd = false) {
  const fd = openSync(p, "r"), b = Buffer.alloc(n), size = statSync(p).size;
  readSync(fd, b, 0, n, fromEnd ? size - n : 0); closeSync(fd);
  return b;
}
const exe = files[`HGhubX-${version}-setup.exe`];
if (exe) {
  if (head(exe.path, 2).toString("latin1") !== "MZ") die("Windows 安装程序不是 exe");
  if (exe.size < 8 << 20) die(`Windows 安装程序只有 ${exe.size} 字节，太小了`);
}
const zip = files[`HGhubX-${version}-macos.zip`];
if (zip) {
  const plist = run("unzip", ["-p", zip.path, "HGhubX.app/Contents/Info.plist"]).stdout;
  if (!plist.includes("<string>com.hghubx.app</string>")) die("macOS 包的 bundle id 不是 com.hghubx.app");
  if (!new RegExp(`<key>CFBundleShortVersionString</key>\\s*<string>${version.replace(/\./g, "\\.")}</string>`).test(plist)) die("macOS 包的版本号不对");
  const list = run("unzip", ["-l", zip.path]).stdout;
  if (!/HGhubX\.app\/Contents\/MacOS\/HGhubX/.test(list)) die("macOS 包里没有可执行文件");
  const dmg = files[`HGhubX-${version}.dmg`];
  if (head(dmg.path, 512, true).subarray(0, 4).toString("latin1") !== "koly") die("dmg 格式不对");
}
for (const [n, f] of Object.entries(files)) log(`${n}  ${(f.size / 1048576).toFixed(1)} MB  sha256 ${f.sha256.slice(0, 16)}…`);

/* ——— 4. latest.json：只改 windows / macos，别的平台原样保留 ——— */
const cur0 = ssh(`cat ${REL}/latest.json 2>/dev/null || true`, { allowFail: true }).stdout;
let existing = null;
try { existing = cur0.trim() ? JSON.parse(cur0) : null; } catch { die("服务器上的 latest.json 不是合法 JSON，先手动看一下"); }
const releasedAt = new Date().toISOString();
const manifest = desktopEntries({
  existing, version, notes, releasedAt, minVersionCode,
  windows: exe && { file: `HGhubX-${version}-setup.exe`, ...exe },
  macos: zip && { file: `HGhubX-${version}-macos.zip`, ...zip, dmg: { file: `HGhubX-${version}.dmg`, ...files[`HGhubX-${version}.dmg`] } },
});
const mf = join(dl, "latest.json");
writeFileSync(mf, JSON.stringify(manifest, null, 2) + "\n");
if (dryRun) { log(`--dry-run：不上传。产物在 ${dl}，清单预览：\n${readFileSync(mf, "utf8")}`); process.exit(0); }

/* ——— 5. 上传：先传安装包（临时名 → 校验 → 改名），最后原子替换 latest.json ——— */
ssh(`mkdir -p ${REL}`);
for (const [n, f] of Object.entries(files)) {
  const tmp = `${REL}/.upload-${n}`;
  run("scp", ["-q", f.path, `${host}:${tmp}`]);
  if (ssh(`sha256sum '${tmp}' | cut -d' ' -f1`).stdout.trim() !== f.sha256) die(`${n} 上传后哈希对不上`);
  ssh(`chmod 644 '${tmp}' && mv -f '${tmp}' '${REL}/${n}'`);
  log(`已上传 ${n}`);
}
run("scp", ["-q", mf, `${host}:${REL}/.upload-latest.json`]);
ssh(`chmod 644 ${REL}/.upload-latest.json && mv -f ${REL}/.upload-latest.json ${REL}/latest.json`);
log("latest.json 已更新");

/* ——— 6. 清理旧的桌面安装包（每种留最近 3 个版本） ——— */
const names = ssh(`ls -1 ${REL}`).stdout.split("\n").filter(Boolean);
const old = desktopPruneList(names, version, 3);
if (old.length) { ssh(`cd ${REL} && rm -f ${old.map((n) => `'${n}'`).join(" ")}`); log(`清理旧版本：${old.join(", ")}`); }

/* ——— 7. 线上核对 ——— */
const live = await (await fetch(`${PUBLIC_URL}/latest.json?_=${Date.now()}`, { cache: "no-store" })).json().catch(() => null);
for (const k of ["windows", "macos"]) {
  if (!manifest[k] || (platforms !== "both" && platforms !== k)) continue;
  if (live?.[k]?.version !== version) die(`线上 latest.json 的 ${k} 还不是 ${version}`);
  for (const u of [live[k].url, live[k].dmg].filter(Boolean)) {
    const r = await fetch(new URL(u, `${PUBLIC_URL}/latest.json`), { method: "HEAD" });
    if (!r.ok) die(`线上 ${u} 返回 ${r.status}`);
  }
}
log(`完成：桌面版 v${version}。下载页 ${PUBLIC_URL}/`);
