#!/usr/bin/env node
/**
 * iPhone 设备登记（Ad Hoc 测试版用，一年最多 100 台）：
 *   用户在 iPhone 的 Safari 打开 get.infer.ing →「登记这台 iPhone」→ 装描述文件 → 设备号进服务器的等待名单
 *   （nas-backend 的 /ios/enroll，存在容器里的 /data/ios-devices.json）。这里把名单和苹果那边已登记的对一下：
 *
 *   node scripts/ios/devices.mjs                 列出：等待登记的、已登记的
 *   node scripts/ios/devices.mjs --approve <UDID 前几位>…   把这些登记到苹果（--approve all 全部）
 *
 * 登记完要重新发一次 iOS 包（node scripts/ios/release.mjs），新手机才装得上。
 */
import { spawnSync } from "node:child_process";

const argv = process.argv.slice(2);
const mac = "mbp", server = "alien-hub";
const die = (m) => { console.error(`[devices] 失败：${m}`); process.exit(1); };
function ssh(h, cmd) {
  const r = spawnSync("ssh", ["-o", "BatchMode=yes", h, cmd], { encoding: "utf8" });
  if (r.status !== 0) die(`${h}: ${(r.stderr || r.stdout).trim().split("\n").slice(-5).join("\n")}`);
  return r.stdout;
}
const asc = (args) => ssh(mac, `export PATH=/opt/homebrew/bin:$PATH; cd ~/hghubx-build && node scripts/ios/asc.mjs ${args}`);

const waiting = JSON.parse(ssh(server, "cd /data/hghubx/deploy && docker compose exec -T hghubx cat /data/ios-devices.json 2>/dev/null || echo '[]'") || "[]");
const apple = new Map(asc("devices").split("\n").filter(Boolean).map((l) => { const [udid, status, cls, ...n] = l.split("\t"); return [udid.toUpperCase(), { status, cls, name: n.join(" ") }]; }));
const pending = waiting.filter((d) => !apple.has(d.udid.toUpperCase()));

const approve = argv.includes("--approve") ? argv.slice(argv.indexOf("--approve") + 1) : null;
if (!approve) {
  console.log(`苹果那边已登记 ${apple.size} 台：`);
  for (const [u, d] of apple) console.log(`  ${u}  ${d.name}  ${d.cls}  ${d.status}`);
  console.log(`\n等待登记 ${pending.length} 台：`);
  for (const d of pending) console.log(`  ${d.udid}  ${d.name || "?"}  ${d.product}  iOS ${d.version}  ${d.at.slice(0, 16)}`);
  if (pending.length) console.log(`\n确认是自己人的设备后：node scripts/ios/devices.mjs --approve <UDID 前几位>…  （或 --approve all）`);
  process.exit(0);
}
const pick = approve.includes("all") ? pending : pending.filter((d) => approve.some((p) => d.udid.toUpperCase().startsWith(p.toUpperCase())));
if (!pick.length) die("没有匹配的等待登记设备");
for (const d of pick) {
  const name = `${d.name || d.product || "iPhone"}`.replace(/[^\p{L}\p{N} ._'-]/gu, "").slice(0, 50) || "iPhone";
  console.log(asc(`device ${JSON.stringify(name)} ${d.udid}`).trim(), d.udid);
}
console.log("\n现在重新发 iOS 包：node scripts/ios/release.mjs");
