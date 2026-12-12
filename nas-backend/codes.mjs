#!/usr/bin/env node
// 设备连接码管理（运维兜底入口；日常由管理员设备在 App 里「设备管理」操作）。
//   node codes.mjs add "Erik 的手机" [--admin]   新增并打印连接码；--admin 让它成为管理员设备
//   node codes.mjs list                          列出（码只显示后 4 位）
//   node codes.mjs revoke <名称|编号|码>          吊销（立即生效，其它设备不受影响）
//   node codes.mjs set-admin <名称|编号|码>       设为管理员；加 --off 取消
//   node codes.mjs show <名称|编号>               再次显示完整的码
// 清单文件：HAZEL_CODES，或 DATA_DIR/codes.json（Docker 里已设好），否则 ./codes.json。服务 2 秒内自动重读，不用重启。
import { statSync } from "node:fs";
import { dirname } from "node:path";
import { addDevice, revokeDevice, setAdmin, listDevices, loadDoc, formatCode, normCode, idOf } from "./codes-lib.mjs";

const FILE = process.env.HAZEL_CODES || (process.env.DATA_DIR ? `${process.env.DATA_DIR}/codes.json` : "./codes.json");
// docker exec 进来是 root：降到清单所在目录的属主，免得写出一个服务读不了的 root 文件
if (process.getuid?.() === 0) {
  try { const st = statSync(dirname(FILE)); if (st.uid !== 0) { process.setgid(st.gid); process.setuid(st.uid); } } catch {}
}
const SERVER = process.env.HAZEL_PUBLIC_URL || "";
const args = process.argv.slice(2);
const flags = new Set(args.filter((a) => a.startsWith("--")));
const [cmd, ...rest] = args.filter((a) => !a.startsWith("--"));
const arg = rest.join(" ").trim();
const die = (m) => { console.error(m); process.exit(1); };

try {
  if (cmd === "add") {
    if (!arg) die('用法: codes.mjs add "设备名" [--admin]');
    const { code, entry } = addDevice(FILE, arg, { admin: flags.has("--admin") });
    console.log(`设备「${entry.name}」${entry.admin ? "（管理员）" : ""}的连接码：\n\n    ${formatCode(code)}\n\n${SERVER ? `邀请链接（发给对方，或做成二维码）：\n    https://get.infer.ing/join#s=${encodeURIComponent(SERVER)}&c=${code}` : "客户端首屏填服务器地址和这个码。设了 HAZEL_PUBLIC_URL 这里会给出邀请链接。"}`);
  } else if (cmd === "list") {
    const list = listDevices(FILE);
    for (const e of list) console.log(`${e.revoked ? "✗ 已吊销" : "✓       "}  ${e.id}  ····-····-${e.last4}  ${e.admin ? "[管理员] " : ""}${e.name}  ${e.created.slice(0, 10)}`);
    if (!list.length) console.log("（还没有连接码）");
  } else if (cmd === "show") {
    const e = loadDoc(FILE).codes.find((x) => !x.revoked && (x.name === arg || idOf(x.code) === arg || normCode(x.code) === normCode(arg)));
    if (!e) die("没有这个设备");
    console.log(formatCode(e.code));
  } else if (cmd === "revoke") {
    const hit = revokeDevice(FILE, arg);
    console.log(`已吊销 ${hit.length} 个：${hit.map((e) => e.name).join("、")}`);
  } else if (cmd === "set-admin") {
    const on = !flags.has("--off");
    const hit = setAdmin(FILE, arg, on);
    console.log(`${on ? "已设为管理员" : "已取消管理员"}：${hit.map((e) => e.name).join("、")}`);
  } else {
    die("用法: codes.mjs add <设备名> [--admin] | list | show <设备> | revoke <设备> | set-admin <设备> [--off]");
  }
} catch (e) { die(String(e.message || e)); }
