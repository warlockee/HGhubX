#!/usr/bin/env node
/**
 * 发 iOS 测试版到 get.infer.ing（Ad Hoc：登记过的 iPhone 在下载页点一下就能装）：
 *   在 Mac（ssh mbp）上：用全部已登记设备重新生成 Ad Hoc 描述文件（scripts/ios/asc.mjs adhoc）→
 *   scripts/ios/build-ipa.sh 构建并签名 → 拿回来校验 → 传 ipa 和安装清单（.plist）→ 改 latest.json 的 ios 键。
 * 一台设备都还没登记时出不了描述文件，退回未签名包（signed: false，页面显示「用 Sideloadly 装」）。
 * 版本号用 pubspec.yaml 里现在的（和安卓、桌面共用），构建的是 origin/main 的最新提交。
 * 新 iPhone 登记后要重新跑一次，新手机才能装（描述文件里要有它）。登记见 scripts/ios/devices.mjs。
 *
 *   node scripts/ios/release.mjs [--notes "……"] [--unsigned] [--mac-host mbp] [--host alien-hub] [--dry-run]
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
const BUNDLE_ID = "com.aimesh.player"; // 不带产品名：以后要改名（见 docs/HANDOFF.md 第 6 节）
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
const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

const version = /^version:\s*(\d+\.\d+\.\d+)/m.exec(readFileSync(join(root, "flutter_proto/pubspec.yaml"), "utf8"))?.[1] || die("pubspec.yaml 里没有 version");
run("git", ["fetch", "-q", "origin", "main"]);
const sha = run("git", ["rev-parse", "origin/main"]).stdout.trim();

const prep = [
  "set -e", "export PATH=/opt/homebrew/bin:$PATH",
  "[ -d ~/hghubx-build/.git ] || git clone -q https://github.com/warlockee/HGhubX.git ~/hghubx-build",
  "cd ~/hghubx-build", "git fetch -q origin", `git checkout -q --force --detach ${sha}`,
];
let signed = !argv.includes("--unsigned");
if (signed) {
  const r = ssh(mac, [...prep, `node scripts/ios/asc.mjs adhoc ${BUNDLE_ID} ~/.appstoreconnect/hazel-adhoc.mobileprovision`].join("; "), { allowFail: true });
  if (r.status !== 0) {
    if (!/还没有登记任何 iPhone/.test(r.stderr + r.stdout)) die(`生成描述文件失败：\n${(r.stderr || r.stdout).split("\n").slice(-12).join("\n")}`);
    log("还没有登记任何 iPhone，出未签名包");
    signed = false;
  } else log(`描述文件：${r.stdout.trim()}`);
}
const name = signed ? `Hazel-${version}-ios.ipa` : `Hazel-${version}-ios-unsigned.ipa`;
log(`在 ${mac} 上构建 ${version}（${sha.slice(0, 7)}，${signed ? "签名" : "未签名"}）`);
ssh(mac, [...prep, `scripts/ios/build-ipa.sh ${version} ~/hghubx-out/${version}${signed ? " ~/.appstoreconnect/hazel-adhoc.mobileprovision" : ""}`].join("; "));
const dl = mkdtempSync(join(tmpdir(), "hghubx-ios-"));
const ipa = join(dl, name);
run("scp", ["-q", `${mac}:hghubx-out/${version}/${name}`, ipa]);

// 校验：是 zip，里面有 Payload/Runner.app，bundle id 和版本号对；签名的要带描述文件
const b = Buffer.alloc(4); const fd = openSync(ipa, "r"); readSync(fd, b, 0, 4, 0); closeSync(fd);
if (b.toString("latin1") !== "PK\u0003\u0004") die("ipa 不是 zip");
const plist = run("unzip", ["-p", ipa, "Payload/Runner.app/Info.plist"]).stdout;
if (!plist.includes(BUNDLE_ID)) die(`ipa 的 bundle id 不是 ${BUNDLE_ID}`);
if (!plist.includes(version)) die(`ipa 的版本号不是 ${version}`);
const list = run("unzip", ["-l", ipa]).stdout;
if (signed && !/Runner\.app\/embedded\.mobileprovision/.test(list)) die("签名包里没有 embedded.mobileprovision");
if (signed && !/Runner\.app\/_CodeSignature\/CodeResources/.test(list)) die("签名包里没有签名");
const size = statSync(ipa).size, sha256 = await sha256File(ipa);
if (size < 5 << 20) die(`ipa 只有 ${size} 字节，太小了`);
log(`${name}  ${(size / 1048576).toFixed(1)} MB  sha256 ${sha256.slice(0, 16)}…`);

// 安装清单：itms-services://?action=download-manifest&url=<这个文件>；iOS 照里面的地址下载 ipa
const manifestName = `Hazel-${version}-ios.plist`;
if (signed) writeFileSync(join(dl, manifestName), `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>items</key>
  <array>
    <dict>
      <key>assets</key>
      <array>
        <dict>
          <key>kind</key><string>software-package</string>
          <key>url</key><string>${esc(`${PUBLIC_URL}/releases/${name}?v=${sha256.slice(0, 12)}`)}</string>
        </dict>
      </array>
      <key>metadata</key>
      <dict>
        <key>bundle-identifier</key><string>${BUNDLE_ID}</string>
        <key>bundle-version</key><string>${version}</string>
        <key>kind</key><string>software</string>
        <key>title</key><string>榛子</string>
      </dict>
    </dict>
  </array>
</dict>
</plist>
`);

const cur = ssh(host, `cat ${REL}/latest.json`).stdout;
let manifest;
try { manifest = JSON.parse(cur); } catch { die("服务器上的 latest.json 不是合法 JSON"); }
manifest.ios = {
  version, signed, ipa: `releases/${name}?v=${sha256.slice(0, 12)}`, size, sha256,
  ...(signed ? { install: `itms-services://?action=download-manifest&url=${encodeURIComponent(`${PUBLIC_URL}/releases/${manifestName}`)}` } : {}),
  notes: opt("--notes") || "", releasedAt: new Date().toISOString(),
};
const mf = join(dl, "latest.json");
writeFileSync(mf, JSON.stringify(manifest, null, 2) + "\n");
if (argv.includes("--dry-run")) { log(`--dry-run：不上传。${dl}\n${JSON.stringify(manifest.ios, null, 2)}`); process.exit(0); }

const up = (local, remoteName, hash) => {
  const tmp = `${REL}/.upload-${remoteName}`;
  run("scp", ["-q", local, `${host}:${tmp}`]);
  if (hash && ssh(host, `sha256sum '${tmp}' | cut -d' ' -f1`).stdout.trim() !== hash) die(`${remoteName} 上传后哈希对不上`);
  ssh(host, `chmod 644 '${tmp}' && mv -f '${tmp}' '${REL}/${remoteName}'`);
};
up(ipa, name, sha256);
if (signed) up(join(dl, manifestName), manifestName);
// 旧版本的 iOS 包各留最近 2 个
ssh(host, `cd ${REL} && for p in 'HGhubX-*-ios-unsigned.ipa' 'HGhubX-*-ios.ipa' 'HGhubX-*-ios.plist' 'Hazel-*-ios-unsigned.ipa' 'Hazel-*-ios.ipa' 'Hazel-*-ios.plist'; do ls -1 $p 2>/dev/null | sort -V | head -n -2 | xargs -r rm -f; done`);
up(mf, "latest.json");
for (const f of [name, ...(signed ? [manifestName] : [])]) {
  const r = await fetch(`${PUBLIC_URL}/releases/${f}`, { method: "HEAD" });
  if (!r.ok) die(`线上 ${f} 返回 ${r.status}（nginx 规则部署了吗？deploy/web/deploy.sh）`);
}
log(`完成：${signed ? "签名的 Ad Hoc 包，登记过的 iPhone 在下载页点「安装」" : "未签名包"} ${PUBLIC_URL}/releases/${name}`);
