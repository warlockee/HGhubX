#!/usr/bin/env node
/**
 * 把未签名的 iOS 测试包放到 get.infer.ing：在 Mac（ssh mbp）上用 scripts/ios/build-ipa.sh 构建 →
 * 拿回来校验 → 传到 releases/ → 改 latest.json 的 ios 键（signed: false，页面据此显示「用 Sideloadly 装」）。
 * 版本号用 pubspec.yaml 里现在的（和安卓、桌面共用），构建的是 origin/main 的最新提交。
 *
 *   node scripts/ios/release-unsigned.mjs [--notes "……"] [--mac-host mbp] [--host alien-hub] [--dry-run]
 *
 * 等有了开发者证书，换成签名的 Ad Hoc 包（手机上点链接直接装）。
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, statSync, writeFileSync, openSync, readSync, closeSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { sha256File } from "../android/release-lib.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const REL = "/data/hghubx-web/releases";
const PUBLIC_URL = "https://get.infer.ing";
const argv = process.argv.slice(2);
const opt = (n) => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : undefined; };
const host = opt("--host") || "alien-hub";
const mac = opt("--mac-host") || "mbp";
const log = (m) => console.log(`[ios] ${m}`);
const die = (m) => { console.error(`[ios] 失败：${m}`); process.exit(1); };
function run(cmd, args, o = {}) {
  const r = spawnSync(cmd, args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], cwd: root, maxBuffer: 64 << 20 });
  if (r.status !== 0 && !o.allowFail) die(`${cmd} ${args.slice(0, 3).join(" ")} 退出码 ${r.status}\n${((r.stdout || "") + (r.stderr || "")).split("\n").slice(-20).join("\n")}`);
  return r;
}
const ssh = (h, s, o) => run("ssh", ["-o", "BatchMode=yes", h, s], o);

const version = /^version:\s*(\d+\.\d+\.\d+)/m.exec(readFileSync(join(root, "flutter_proto/pubspec.yaml"), "utf8"))?.[1] || die("pubspec.yaml 里没有 version");
run("git", ["fetch", "-q", "origin", "main"]);
const sha = run("git", ["rev-parse", "origin/main"]).stdout.trim();
const name = `HGhubX-${version}-ios-unsigned.ipa`;

log(`在 ${mac} 上构建 ${version}（${sha.slice(0, 7)}）`);
ssh(mac, [
  "set -e",
  "[ -d ~/hghubx-build/.git ] || git clone -q https://github.com/warlockee/HGhubX.git ~/hghubx-build",
  "cd ~/hghubx-build", "git fetch -q origin", `git checkout -q --force --detach ${sha}`,
  `scripts/ios/build-ipa.sh ${version} ~/hghubx-out/${version}`,
].join("; "));
const dl = mkdtempSync(join(tmpdir(), "hghubx-ios-"));
const ipa = join(dl, name);
run("scp", ["-q", `${mac}:hghubx-out/${version}/${name}`, ipa]);

// 校验：是 zip，里面有 Payload/Runner.app，bundle id 和版本号对
const b = Buffer.alloc(4); const fd = openSync(ipa, "r"); readSync(fd, b, 0, 4, 0); closeSync(fd);
if (b.toString("latin1") !== "PK\u0003\u0004") die("ipa 不是 zip");
const plist = run("unzip", ["-p", ipa, "Payload/Runner.app/Info.plist"]).stdout;
if (!plist.includes("com.hghubx.app")) die("ipa 的 bundle id 不是 com.hghubx.app");
if (!plist.includes(version)) die(`ipa 的版本号不是 ${version}`);
const size = statSync(ipa).size, sha256 = await sha256File(ipa);
if (size < 10 << 20) die(`ipa 只有 ${size} 字节，太小了`);
log(`${name}  ${(size / 1048576).toFixed(1)} MB  sha256 ${sha256.slice(0, 16)}…`);

const cur = ssh(host, `cat ${REL}/latest.json`).stdout;
let manifest;
try { manifest = JSON.parse(cur); } catch { die("服务器上的 latest.json 不是合法 JSON"); }
manifest.ios = {
  version, signed: false, ipa: `releases/${name}?v=${sha256.slice(0, 12)}`, size, sha256,
  notes: opt("--notes") || "", releasedAt: new Date().toISOString(),
};
const mf = join(dl, "latest.json");
writeFileSync(mf, JSON.stringify(manifest, null, 2) + "\n");
if (argv.includes("--dry-run")) { log(`--dry-run：不上传。${ipa}\n${JSON.stringify(manifest.ios, null, 2)}`); process.exit(0); }

const tmp = `${REL}/.upload-${name}`;
run("scp", ["-q", ipa, `${host}:${tmp}`]);
if (ssh(host, `sha256sum '${tmp}' | cut -d' ' -f1`).stdout.trim() !== sha256) die("上传后哈希对不上");
ssh(host, `chmod 644 '${tmp}' && mv -f '${tmp}' '${REL}/${name}'`);
// 旧的未签名包留最近 2 个
ssh(host, `cd ${REL} && ls -1 HGhubX-*-ios-unsigned.ipa 2>/dev/null | sort -V | head -n -2 | xargs -r rm -f`);
run("scp", ["-q", mf, `${host}:${REL}/.upload-latest.json`]);
ssh(host, `chmod 644 ${REL}/.upload-latest.json && mv -f ${REL}/.upload-latest.json ${REL}/latest.json`);
const r = await fetch(`${PUBLIC_URL}/releases/${name}`, { method: "HEAD" });
if (!r.ok) die(`线上 ${name} 返回 ${r.status}（nginx 规则部署了吗？deploy/web/deploy.sh）`);
log(`完成：${PUBLIC_URL}/releases/${name}`);
