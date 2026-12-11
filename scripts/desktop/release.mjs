#!/usr/bin/env node
/**
 * 一条命令发桌面新版（Flutter，工程在 flutter_proto/，和安卓共用 pubspec.yaml 的版本号）：
 * 改版本号并提交推送 → 构建：Windows 安装程序在 GitHub Actions「Desktop (Flutter)」（.github/workflows/desktop.yml），
 * macOS zip / dmg 默认在自己的 Mac（ssh 别名 mbp，跑 scripts/desktop/build-mac.sh，约 1.5 分钟，真机测硬件渲染），两边同时跑；
 * Mac 连不上就自动改用 CI 构建 macOS → 下载产物、校验 → 传到 get.infer.ing → 原子更新 latest.json 的 windows / macos 键。
 * 已安装的桌面版查 https://get.infer.ing/latest.json，自己会提示更新。
 *
 *   node scripts/desktop/release.mjs --bump patch --notes "……"
 *   node scripts/desktop/release.mjs --dry-run              # 构建、下载、校验，不上传
 *   node scripts/desktop/release.mjs --run-id <id>          # 不重新构建，用那次 CI 的产物（版本号必须一致；没跑完会等，没分到机器的会重跑）
 * 其它：--version x.y.z  --notes-file <路径>  --min-version-code <n>  --platforms both|windows|macos  --host <ssh 别名，默认 alien-hub>
 *       --mac-host <ssh 别名，默认 mbp>  --mac-ci（macOS 也用 CI 构建；用 --run-id 时默认就是这样）
 * 需要：gh（已登录，有 warlockee/HGhubX 的权限）、ssh 到 alien-hub。
 */
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync, openSync, readSync, closeSync } from "node:fs";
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
/* macOS 在哪构建：默认自己的 Mac；用 --run-id 接着发时默认用那次 CI 的 macOS 产物 */
let macHost = platforms === "windows" || flag("--mac-ci") ? null : opt("--mac-host") || (runId ? null : "mbp");
if (macHost && run("ssh", ["-o", "ConnectTimeout=8", "-o", "BatchMode=yes", macHost, "true"], { allowFail: true }).status !== 0) {
  if (opt("--mac-host")) die(`连不上 ${macHost}`);
  log(`连不上 ${macHost}，macOS 改用 CI 构建`);
  macHost = null;
}
const ciPlatforms = macHost ? (platforms === "macos" ? null : "windows") : platforms;
let buildSha;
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
  buildSha = head;
}
const macBuild = macHost ? startMacBuild(macHost, buildSha || JSON.parse(run("gh", ["run", "view", String(runId), "-R", REPO, "--json", "headSha"]).stdout).headSha) : null;
if (!runId && ciPlatforms) {

  /* ——— 2. 触发 CI，等它跑完 ——— */
  const since = Date.now() - 5000;
  run("gh", ["workflow", "run", "desktop.yml", "-R", REPO, "--ref", "main", "-f", `version=${version}`, "-f", `platforms=${ciPlatforms}`]);
  for (let i = 0; i < 30 && !runId; i++) {
    await sleep(4000);
    const runs = JSON.parse(run("gh", ["run", "list", "-R", REPO, "--workflow", "desktop.yml", "--limit", "10", "--json", "databaseId,headSha,createdAt,event"]).stdout);
    runId = runs.find((r) => r.event === "workflow_dispatch" && r.headSha === buildSha && Date.parse(r.createdAt) >= since)?.databaseId;
  }
  if (!runId) die("找不到刚触发的 CI");
  log(`CI 在跑（${ciPlatforms}）：https://github.com/${REPO}/actions/runs/${runId}（Windows 约 5 分钟，macOS 约 7 分钟，不算排队）`);
}
if (runId) await waitCi(runId);

/* 在自己的 Mac 上构建 + 冒烟测试。输出直接写进日志文件（spawnSync 等 CI 时事件循环是堵住的，不能走管道） */
function startMacBuild(h, sha) {
  const logFile = join(tmpdir(), `hghubx-mac-${version}.log`);
  const fd = openSync(logFile, "w");
  const remote = [
    "set -e",
    `[ -d ~/hghubx-build/.git ] || git clone -q https://github.com/${REPO}.git ~/hghubx-build`,
    "cd ~/hghubx-build",
    "git fetch -q origin",
    `git checkout -q --force --detach ${sha}`,
    `exec scripts/desktop/build-mac.sh ${version} ~/hghubx-out/${version}`,
  ].join("; ");
  const child = spawn("ssh", ["-o", "BatchMode=yes", "-o", "ServerAliveInterval=30", h, remote], { stdio: ["ignore", fd, fd] });
  log(`macOS 在 ${h} 上构建（${sha.slice(0, 7)}，日志 ${logFile}）`);
  return new Promise((res) => child.on("exit", (code) => { closeSync(fd); res({ code, logFile, host: h }); }));
}

/* 等 CI 跑完。GitHub 的 macOS 机器紧张时，任务会排队 15 分钟后以「没分到机器」失败（一步都没跑），
 * 这种只重跑失败的那一项，最多 3 次；真正的构建或测试失败直接停。用 --run-id 接着发时也走这里。 */
async function waitCi(id) {
  const url = `https://github.com/${REPO}/actions/runs/${id}`;
  for (let attempt = 0; ; attempt++) {
    const w = run("gh", ["run", "watch", String(id), "-R", REPO, "--exit-status", "--interval", "30"], { allowFail: true });
    if (w.status === 0) return;
    const { jobs } = JSON.parse(run("gh", ["run", "view", String(id), "-R", REPO, "--json", "jobs"]).stdout);
    const failed = jobs.filter((j) => j.conclusion && !["success", "skipped"].includes(j.conclusion));
    if (!failed.length) die(`CI 失败，看 ${url}`);
    const noRunner = (j) => {
      if ((j.steps || []).length === 0) return true;
      const r = run("gh", ["api", `repos/${REPO}/check-runs/${j.databaseId}/annotations`, "-q", ".[].message"], { allowFail: true });
      return /not acquired by Runner/i.test(r.stdout || "");
    };
    if (!failed.every(noRunner)) die(`CI 失败（${failed.map((j) => j.name).join("、")}），看 ${url}`);
    if (attempt >= 3) die(`GitHub 一直分不到机器（${failed.map((j) => j.name).join("、")}），已重试 3 次，过会儿用 --run-id ${id} 接着发`);
    log(`${failed.map((j) => j.name).join("、")} 没分到 GitHub 的机器（排队超时），重跑这一项（第 ${attempt + 1} 次）`);
    run("gh", ["run", "rerun", String(id), "-R", REPO, "--failed"]);
    await sleep(15000);
  }
}

/* ——— 3. 下载产物、校验 ——— */
const dl = mkdtempSync(join(tmpdir(), "hghubx-desk-"));
if (runId) run("gh", ["run", "download", String(runId), "-R", REPO, "-D", macHost ? join(dl, "windows") : dl, ...(macHost ? ["-n", "windows"] : [])]);
if (macBuild) {
  const { code, logFile, host: h } = await macBuild;
  if (code !== 0) die(`${h} 上 macOS 构建或冒烟测试失败（退出码 ${code}），日志 ${logFile}：\n${readFileSync(logFile, "utf8").split("\n").slice(-20).join("\n")}`);
  log(readFileSync(logFile, "utf8").match(/冒烟测试通过.*/)?.[0] || "macOS 冒烟测试通过");
  mkdirSync(join(dl, "macos"), { recursive: true });
  for (const n of [`HGhubX-${version}-macos.zip`, `HGhubX-${version}.dmg`]) run("scp", ["-q", `${h}:hghubx-out/${version}/${n}`, join(dl, "macos", n)]);
}
const files = {};
const want = {
  windows: [`HGhubX-${version}-setup.exe`],
  macos: [`HGhubX-${version}-macos.zip`, `HGhubX-${version}.dmg`],
};
for (const [plat, names] of Object.entries(want)) {
  if (platforms !== "both" && platforms !== plat) continue;
  for (const n of names) {
    const p = join(dl, plat, n);
    if (!existsSync(p)) die(`产物里没有 ${plat}/${n}（版本号对不上？）`);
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
